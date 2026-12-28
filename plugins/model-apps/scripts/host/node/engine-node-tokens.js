'use strict';
// The Node host's token source for the engine (engine/tokens.js): the Azure CLI read every script makes today, plus the two things the
// engine's per-instance cache needs that the per-process memo (host/dataverse-auth.js authTokenMemo) never had - WHO the token is for, and
// WHEN it expires. Used by the one-process dispatcher (host/engine-node-host.js, `defaults: true`) and by the download's engine run
// (host/app-read-download.js, `reuseProcessToken`); every other one-process-per-step CLI keeps host/dataverse-auth.js getAuthToken exactly
// as it is.
//
// Why this is a separate read rather than a call to getAuthToken: getAuthToken fills a process-wide memo keyed by RESOURCE only. In a
// dispatcher that serves several operations, a token one operation read there would be handed to any later caller in the process that
// asks for the same environment without going through the engine - whatever account that caller runs as. This read touches neither that
// memo nor its failure record (but for the download command's first token, which is read as its sign-in check always read it: see
// createAzTokenSource `reuseProcessToken`); dataverse-auth.js is subset-copied into plugins/pcf, so it is wrapped here instead of being changed.
// The Azure CLI call itself is the same one, with the same arguments, timeout and failure kinds (tests pin both).
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runner = require('../process-runner.js');
const { runSync } = runner;
const { azTimeoutMs, azTimeoutAdvice, cliFailureKind } = require('../cli-failure.js');
const { dataverseOrigin, getAuthToken, peekAuthToken, tokenFailureKind, POWER_APPS_RESOURCE } = require('../dataverse-auth.js');
const outputRedaction = require('../output-redaction.js');
const { DEFAULT_REFRESH_BEFORE_MS, IDENTITY_CHANGED_MESSAGE, createTokenCache, tokensForCall } = require('../../../engine/tokens.js');

// See: https://learn.microsoft.com/cli/azure/account#az-account-get-access-token - the arguments readAzToken passes, character for character.
const azTokenArgs = (resource) => ['account', 'get-access-token', '--resource', resource, '--query', 'accessToken', '-o', 'tsv'];
// And the options it passes, read at the call: the budget is a setting of the environment (host/cli-failure.js azTimeoutMs).
const azTokenOptions = () => ({ encoding: 'utf8', timeout: azTimeoutMs(), stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * The process runner's tree call (`runSync(name, args, options, { tree: true })`), started without waiting for it, for a caller with work of
 * its own to do before it needs the answer. The same helper process makes the call, with the same options and limits, and its deadline is the
 * helper's own: the call's tree is ended on time even while this process is too busy to turn its event loop. For the same reason the call
 * starts as this returns, not at a later turn: the options are written with a line break after them, which the helper takes as their end,
 * where closing the pipe would wait for this process's loop. The pipe stays open for as long as the call runs, and the helper ends the
 * call's tree when it closes: when `end()` gives the call up, or when this process is killed first. A process that ends in a way JavaScript
 * sees - Ctrl+C, another signal, process.exit - ends the tree itself and then ends as it would have (exit-cleanup.js). Not covered, as for
 * runSync: a process killed on Windows, where Node's children are in a job that ends with their parent (libuv,
 * https://docs.libuv.org/en/v1.x/process.html), so the helper goes before it can end what a batch launcher started.
 *
 * `settled` resolves, never rejects, once the call has ended; `take()` then answers what runSync would have: the output text, or its thrown
 * error (asked before that, it throws ETREERUNNING and starts nothing). Null when runSync has been replaced (process-runner.js openTree).
 * @returns {{ settled: Promise<void>, take: () => string, end: () => void } | null}
 */
function startTree(name, args, options = {}) {
  let call = null;
  let result = null;
  const [out, err] = [[], []];
  let settle;
  const settled = new Promise((resolve) => {
    settle = (status, signal, error) => {
      if (result !== null) return;
      result = { status, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ...(error ? { error } : {}) };
      resolve();
    };
  });
  const take = () => {
    if (result === null) throw Object.assign(new Error(`spawn ${name}: the call has not ended yet`), { code: 'ETREERUNNING' });
    if (call === null) throw result.error;
    return call.answer(result);
  };
  try {
    call = runner.openTree(name, args, options);
    if (call === null) return null;
  } catch (error) {
    settle(null, null, error);
    return Object.freeze({ settled, take, end() {} });
  }
  const { child, input, timeout, maxBuffer } = call;
  // Only for a helper that hangs or writes without end: the call's own deadline and limit are the helper's to keep.
  const stop = (code) => {
    if (result !== null) return;
    runner.killProcessTree(child);
    settle(null, 'SIGKILL', Object.assign(new Error(`spawn ${name} ${code}`), { code }));
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
    child.unref();
  };
  // The timer can come due while this process was busy, with the answer already waiting to be read: it is read first.
  const timer = timeout > 0 ? setTimeout(() => setImmediate(stop, 'ETIMEDOUT'), timeout) : null;
  const release = require('./exit-cleanup.js').onProcessEnd(() => { if (result === null) runner.killProcessTree(child); });
  settled.then(() => { clearTimeout(timer); release(); });
  child.on('error', (error) => settle(null, null, error));
  child.on('close', (status, signal) => settle(status, signal));
  if (child.stdin) { // EMFILE and ENFILE leave the pipes unset; 'error' says so
    let written = 0;
    const collect = (chunks) => (chunk) => {
      chunks.push(chunk);
      written += chunk.length;
      if (written > maxBuffer) stop('ENOBUFS');
    };
    child.stdout.on('data', collect(out));
    child.stderr.on('data', collect(err));
    child.stdin.on('error', () => {}); // a helper that has gone: 'close' says how
    child.stdin.write(`${input}\n`);
  }
  return Object.freeze({ settled, take, end() { if (result === null && child.stdin) child.stdin.end(); } });
}

/**
 * A command's first token read of an environment, started while the command still has modules to load. The Azure CLI takes from a fifth of a
 * second to several, and the read used to leave this process idle for all of it and load the rest of the command's modules only then.
 *
 * It is the read getAuthToken makes (host/dataverse-auth.js), not another one: `exec` stands in for the process runner's runSync and hands
 * getAuthToken this call's answer, once, so the token memo, the failure record and the words for a slow or missing CLI are getAuthToken's own.
 * Every later read - a fresh token after a 401 - goes to runSync. The call keeps its helper process and that helper's deadline
 * (startTree), so a CLI that hangs is ended on time whatever this process is doing.
 *
 * `begin()` starts it, once; `settled()` resolves when it has ended (at once when it was never started), and the caller waits for that before
 * it lets anything ask for the token: asked too soon the read fails, as a second CLI is never started for it. `end()` gives it up.
 * `getToken` can use the early answer on its first ordinary read; the factory of a client that is made before the token is there is given `begin` to
 * call once it has made it (host/sdk-http-client.js `beginSignIn`), so a client made some other way starts no CLI.
 *
 * Null when there is nothing to start: `environment` is no Dataverse origin (then no CLI may be asked for it), or this process already
 * holds its token.
 * @param {string} environment
 */
function signInAhead(environment) {
  const resource = dataverseOrigin(environment);
  if (!resource || peekAuthToken(resource)) return null;
  let call = null;
  let asked = false;
  const begin = () => {
    if (call === null && !asked) call = startTree('az', azTokenArgs(resource), azTokenOptions());
  };
  const getToken = (envUrl, options) => {
    if (asked || dataverseOrigin(envUrl) !== resource) return getAuthToken(envUrl, options);
    // The first ask spends the early answer even when the process memo satisfies it without running exec.
    asked = true;
    return getAuthToken(envUrl, options?.fresh || call === null ? options : { ...options, exec: () => call.take() });
  };
  return Object.freeze({
    begin, getToken,
    settled: () => (call === null ? Promise.resolve() : call.settled),
    end: () => { if (call !== null) call.end(); },
  });
}

/**
 * The claims of an access token, decoded and NOT verified - or null for a value that is not a JWT with a JSON object as its payload.
 * A Microsoft Entra access token is a JWT: `<base64url header>.<base64url payload>.<signature>`, the payload e.g.
 *   {"aud":"https://contoso.crm.dynamics.com","exp":1767225600,"oid":"...","tid":"...", ...}
 * The signature is not checked: there is nothing here to check it against, and nothing is granted on what the claims say. The
 * service verifies every token it is sent; this host reads two things from one (tokenExpiry, tokenPrincipal), each only to decide
 * what it does with its OWN tokens. See: https://learn.microsoft.com/en-us/entra/identity-platform/access-token-claims-reference
 */
function tokenClaims(token) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims !== null && typeof claims === 'object' && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

/**
 * The expiry of an access token, from its `exp` claim, in epoch milliseconds - or null for a value that is not a JWT with one.
 * The claim is read, never trusted: it only decides when this cache stops REUSING a token; the service still decides whether it is
 * valid (a 401 then asks for a fresh one, as before).
 */
function tokenExpiry(token) {
  const claims = tokenClaims(token);
  return claims && Number.isFinite(claims.exp) ? claims.exp * 1000 : null;
}

// The principal of a token that names none this host can compare: not a JWT, or one with no tenant or no subject identifier.
const UNIDENTIFIED_PRINCIPAL = 'unidentified';

/**
 * WHO a token was issued to, as a comparison key: a digest of its tenant (`tid`) and the principal's object id (`oid`, a user's or,
 * in an app-only token, the service principal's), or, in a token that carries no object id, its subject (`sub`) - or
 * UNIDENTIFIED_PRINCIPAL when the token names neither. The client application (`appid` in a v1.0 token, `azp` in a v2.0 one) is never
 * part of the key: it is what the token was requested through, not whom it was issued to - two users signed in through one
 * application are two principals, and one service principal is named the same whichever claim names its application.
 * See the claims reference linked at tokenClaims.
 * Decoded locally and never verified, because it is only ever compared for EQUALITY between two tokens the Azure CLI handed one
 * command: a token that claims a principal it was not issued to is refused by the service it is sent to, and matching it against
 * another of the same command's tokens grants it nothing. The claims themselves are neither kept, logged nor returned - the digest is
 * the only thing held, and only for the command's life. Only two KNOWN principals are compared (createAzTokenSource): a pair in which
 * either token is unidentified - two such tokens, or one such and one that names a principal, either way round - is accepted as the
 * command line accepted every token before the engine read for it. That is a limit of this comparison, not a check.
 */
function tokenPrincipal(token) {
  const claims = tokenClaims(token);
  if (!claims || typeof claims.tid !== 'string' || claims.tid === '') return UNIDENTIFIED_PRINCIPAL;
  const subject = ['oid', 'sub'].find((name) => typeof claims[name] === 'string' && claims[name] !== '');
  if (!subject) return UNIDENTIFIED_PRINCIPAL;
  return crypto.createHash('sha256').update(JSON.stringify([claims.tid, subject, claims[subject]])).digest('hex');
}

// The ids a token names its account by (the claims at tokenPrincipal), those it has: { tid, oid, sub }. A renewed token need not carry
// every id the one before it did, so two accounts are compared by an id both name (their tenant, then the object id, else the subject)
// and two that share none are not told apart.
const accountOf = (token) => Object.fromEntries(Object.entries(tokenClaims(token) || {}).filter(([k, v]) => ['tid', 'oid', 'sub'].includes(k) && typeof v === 'string' && v !== ''));
const namesAccount = (who) => who.tid !== undefined && (who.oid !== undefined || who.sub !== undefined);
function isAnotherAccount(first, now) {
  if (!namesAccount(first) || !namesAccount(now)) return false;
  if (first.tid !== now.tid) return true;
  const shared = ['oid', 'sub'].find((id) => first[id] !== undefined && now[id] !== undefined);
  return shared !== undefined && first[shared] !== now[shared];
}

/** What a run's token reader (host/build-apply-ports.js heldToOneAccount) compares accounts with; loaded at the run's second token. */
const ACCOUNTS = Object.freeze({ accountOf, namesAccount, isAnotherAccount, changed: IDENTITY_CHANGED_MESSAGE });

/**
 * Who `az account get-access-token` would sign in as right now, as an opaque digest - or null when it cannot be told.
 * Read from the Azure CLI's own profile file (no `az` process: one would cost the seconds this cache exists to save). Its shape:
 *   { "installationId": "...", "subscriptions": [ { "id": "...", "isDefault": true, "tenantId": "...", "user": { "name": "maker@contoso.com", "type": "user" }, ... } ] }
 * written with a UTF-8 byte-order mark. `az login`, `az logout` and `az account set` rewrite it, and AZURE_CONFIG_DIR names another one -
 * so a change of any of them between two operations is a new identity, and the next operation reads its own token: what a process per
 * step has always done. The digest keeps the account name out of anything this cache holds as a key.
 * See: https://learn.microsoft.com/cli/azure/azure-cli-configuration#cli-configuration-file
 */
function azProfileIdentity({ env = process.env, readFile = fs.readFileSync, homedir = os.homedir } = {}) {
  const configDir = env.AZURE_CONFIG_DIR || path.join(homedir(), '.azure');
  try {
    const profile = JSON.parse(String(readFile(path.join(configDir, 'azureProfile.json'), 'utf8')).replace(/^\uFEFF/, ''));
    const current = (profile.subscriptions || []).find((s) => s && s.isDefault === true);
    if (!current || !current.user || typeof current.user.name !== 'string' || typeof current.tenantId !== 'string') return null;
    return crypto.createHash('sha256').update(JSON.stringify([path.resolve(configDir), current.tenantId, current.user.type || '', current.user.name])).digest('hex');
  } catch {
    return null;
  }
}

// The two keys the download's source answers (createAzTokenSource `reuseProcessToken`): the command's principal, and any other one.
const COMMAND_PRINCIPAL = 'command';
const ANOTHER_PRINCIPAL = 'another';

/**
 * The `tokens` port of the engine (engine/tokens.js) over the Azure CLI.
 * @param {{ env?: object, exec?: Function, now?: () => number, readFile?: Function, homedir?: () => string, reuseProcessToken?: boolean }} [deps]
 *   test seams, and `reuseProcessToken` for the download's command line
 */
function createAzTokenSource(deps = {}) {
  const exec = deps.exec || runSync;
  const now = deps.now || Date.now;
  const env = deps.env || process.env;
  // `reuseProcessToken` (the download's command line, host/app-read-download.js): ONE command, signed in once, by the sign-in probe.
  //  - ONE token memo for the command, by resource, as the older read's per-process memo was: the first read of a resource in each
  //    run (`openRun`) answers the token the command already holds for it - the sign-in check's (that check reads through this
  //    source, commandSignIn below; its first token is read through getAuthToken, so the process memo holds it as it did) or the
  //    last one the CLI handed out to the command's principal - so
  //    the run the download opens again for an app named by id or display name signs with the first run's token rather than start
  //    the CLI once more. Every later read of it in a run - the engine reads again only for a fresh token - starts the CLI, as below;
  //    a token it hands out for another account is never kept.
  //  - A token is kept until the service refuses it, however near its `exp`: the older read's memo (host/dataverse-auth.js
  //    readAzToken) never asked the CLI again but after a 401, and a call more is seconds on Windows and a run that fails when the
  //    CLI is gone. So the memo ignores the expiry and the engine is told none (`expiresOn: null`), which it keeps until a 401
  //    asks for a fresh one (engine/tokens.js).
  //  - The command runs as ONE principal: the first one a token it is handed names (tokenPrincipal, read from that token's claims).
  //    identity() answers the same key for every run the command opens, and a read answers that key only for a token of that
  //    principal - any other token is labelled as someone else's, which the engine refuses before it is sent (IDENTITY_CHANGED, a
  //    fault of the run's session: nothing more is sent, nothing is published). Read from the token rather than from the Azure CLI's
  //    profile, because the profile is not what signed the token: an `az login` between the CLI's read of it and ours would pass
  //    another account's token off as the first one's, and it costs no extra process.
  // Off for the dispatcher: there one process serves several callers (see the header), each of whom identity() names from the profile.
  const command = deps.reuseProcessToken === true;
  const memo = new Map();
  let served = new Set();
  let firstToken = deps.firstToken;
  const good = (held) => held && (command || held.expiresOn === null || now() < held.expiresOn - DEFAULT_REFRESH_BEFORE_MS);
  let principal = null;
  // Another account only when both the command's principal and this token's are known and differ (the limit at tokenPrincipal). The
  // command's principal is the first one a token NAMES: an unidentified token never becomes it, or a token that names nobody, read
  // first, would leave every later account unnamed against it and let a second account through after a first.
  const whose = (token) => {
    const of = tokenPrincipal(token);
    if (of === UNIDENTIFIED_PRINCIPAL) return COMMAND_PRINCIPAL;
    if (principal === null) principal = of;
    return of !== principal ? ANOTHER_PRINCIPAL : COMMAND_PRINCIPAL;
  };
  const observed = () => azProfileIdentity({ env, readFile: deps.readFile, homedir: deps.homedir });
  return Object.freeze({
    identity: () => (command ? COMMAND_PRINCIPAL : observed()),
    now,
    // A run of the command begins: the first read of each resource in it is answered from the memo again (above).
    openRun() {
      served = new Set();
    },
    // `identity` (the operation's snapshot) cannot steer the Azure CLI: it signs in as whoever its profile names when it runs. So the
    // answer says whom the token is for, and the engine refuses a token that is not the snapshot's (engine/tokens.js). For the
    // dispatcher that is the profile read again right after the call; what that cannot see is an account changed and changed back
    // between the CLI's own read of the profile and this one, a window of milliseconds. For the download it is the token's own
    // principal (above), which has no such window.
    read({ resource, fresh }) {
      // The same allow-list getAuthToken and getPowerAppsToken keep: a Dataverse environment origin or the Power Apps service, never a
      // caller's text as a `--resource`.
      if (resource !== POWER_APPS_RESOURCE && dataverseOrigin(resource) !== resource) return { token: null, failure: 'failed' };
      // A fresh first read must also retire the early answer, even if the refresh fails and the command opens another run.
      const early = command && resource === deps.firstTokenResource ? firstToken : null;
      if (early) firstToken = undefined;
      if (command && !fresh && !served.has(resource)) {
        served.add(resource);
        if (!memo.has(resource)) {
          // The command's first token for an environment is read as the sign-in check read it before the engine did - through
          // getAuthToken, the same CLI call - so the process's memo and failure record hold it as they did: the check words a missing
          // or slow CLI from that record, and the usage event after the run (lib/telemetry/skill-completed.js) reads that memo.
          const environment = resource !== POWER_APPS_RESOURCE;
          const probed = environment ? (early || getAuthToken)(resource, { exec }) : null;
          if (!probed && environment) return { token: null, failure: tokenFailureKind(resource) || 'failed' };
          if (probed && whose(probed) === COMMAND_PRINCIPAL) memo.set(resource, { token: probed, expiresOn: null });
        }
        const held = memo.get(resource);
        if (good(held)) return { ...held, identity: COMMAND_PRINCIPAL };
      }
      if (command) served.add(resource);
      try {
        // A TREE call (process-runner.js runSync `tree`), as readAzToken makes it (host/dataverse-auth.js): on Windows `az` is a batch shim
        // run under cmd.exe, and a plain timeout ends only that wrapper, leaving the CLI's Python process running past the operation.
        const out = exec('az', azTokenArgs(resource), azTokenOptions(), { tree: true });
        const token = String(out || '').trim() || null;
        if (!token) return { token: null, failure: 'failed' };
        // As readAzToken does: a token is known to the process's output guard from the moment it exists. That guard is process-wide
        // (host/output-redaction.js, a pcf copy) - the per-run scope in the engine is what keeps one caller's result free of another's.
        outputRedaction.noteToken(token);
        const expiresOn = command ? null : tokenExpiry(token);
        if (!command) return { token, expiresOn, identity: observed() };
        const identity = whose(token);
        if (identity === COMMAND_PRINCIPAL) memo.set(resource, { token, expiresOn });
        return { token, expiresOn, identity };
      } catch (e) {
        return { token: null, failure: cliFailureKind(e) || 'failed' };
      }
    },
  });
}


/**
 * The words for a token that could not be had, from the failure kind the engine's cache kept for THIS run - the same words
 * dataverse-auth.js tokenFailureMessage says from the process-wide record (a test holds the two equal).
 */
function tokenFailureText(origin, kind) {
  if (kind === 'timeout') return `Could not get an Azure CLI token for ${origin}: ${azTimeoutAdvice('az account get-access-token')}`;
  if (kind === 'missing') return `Could not get an Azure CLI token for ${origin}: Azure CLI (\`az\`) is not on PATH. Install it from https://aka.ms/azure-cli and run \`az login\`.`;
  return null;
}

/**
 * The run's tokens (engine/tokens.js tokensForCall) as the `getToken(orgUrl, { fresh })` the legacy HTTP client takes
 * (host/sdk-http-client.js createAzHttpClient deps.getToken: synchronous, a string or null).
 * A slow or missing Azure CLI is thrown with its own words, which the client lets through; any other failure answers null, so the client
 * words it as it always has ("Failed to get / refresh Azure CLI token ... Run 'az login' first.") - its tokenFailureMessage reads the
 * process-wide record, which this path no longer fills.
 */
function legacyTokenGetter(tokens) {
  return (orgUrl, options = {}) => {
    const origin = dataverseOrigin(String(orgUrl));
    if (!origin) return null;
    const token = tokens.get(origin, { fresh: options.fresh === true });
    if (token) return token;
    const text = tokenFailureText(origin, tokens.failure(origin));
    if (text) throw new Error(text);
    return null;
  };
}

/**
 * The download command's sign-in (host/app-read-download.js signInCheck): the command's token source, made before the sign-in check so
 * that check's token is the command's first and pins its principal, and a `getToken(origin, { fresh })` over it for that check
 * (host/dataverse-auth.js preflightAuth and the 401 refresh of its request). A token the Azure CLI hands out for another account is
 * refused there as in every run (`changed()` then answers the engine's words for it), so the check stops the command instead of
 * going on as that account.
 * @param {object} [deps] createAzTokenSource's test seams
 */
function commandSignIn(deps = {}) {
  const source = createAzTokenSource({ ...deps, reuseProcessToken: true });
  const makeCache = () => createTokenCache({ read: source.read, now: source.now });
  const tokens = tokensForCall({ source, cache: makeCache(), makeCache, scope: { note: () => {} } });
  return { source, getToken: legacyTokenGetter(tokens), changed: () => (tokens.identityChanged() ? IDENTITY_CHANGED_MESSAGE : null) };
}

/**
 * commandSignIn for a command whose run still has modules to load: its first token read is started first, `load` loads them meanwhile, and the
 * read is waited for last (signInAhead), so whatever is sent with the sign-in, the first request included, comes after the token. Only for a
 * sign-in check that reads its token through it: another one may ask for none, or for one of its own.
 * @param {string} env the environment URL
 * @param {() => void} load what it cannot load is left alone: the run loads it again where it always did, and says why it cannot
 */
async function signInLoading(env, load) {
  const ahead = signInAhead(env);
  if (ahead === null) return commandSignIn({ env: process.env });
  ahead.begin();
  try { load(); } catch { /* the run says it */ }
  await ahead.settled();
  return commandSignIn({ env: process.env, firstToken: ahead.getToken, firstTokenResource: dataverseOrigin(env) });
}

module.exports = { commandSignIn, signInLoading, createAzTokenSource, signInAhead, startTree, azProfileIdentity, tokenExpiry, tokenPrincipal, ACCOUNTS, legacyTokenGetter, tokenFailureText, azTokenArgs };
