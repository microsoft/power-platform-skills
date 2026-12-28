#!/usr/bin/env node

// Shared helpers for talking to the Dataverse Web API from model-apps scripts.
// Uses Azure CLI (`az account get-access-token`) for auth - same MSAL cache that pac CLI uses.
// All operation scripts (provision-entities.js, provision-solution.js, etc.) import from this module.

// Shared with the App Spec + CLI so the provisioned-language probe and the validator cannot disagree
// about what counts as an LCID. app-spec.js does not require this module, so there is no cycle. Required at the call: app-spec.js
// and the contract it loads are some 35 modules, and a script's `--help` and argument refusals, which load this module, never use it.
const { normalizeLanguageCode } = require('../../engine/support/lazy-functions.js').lazyFunctions(() => require('./app-spec.js'));
const { nearestName } = require('../../engine/contract/nearest-name.js');
const { execFileAsync, runSync, endCall } = require('./process-runner.js');
const { azTimeoutMs, azTimeoutAdvice, cliFailureKind } = require('./cli-failure.js');
// Every access token read from the Azure CLI below is noted, so that nothing the process writes can carry it (host/output-redaction.js). That module requires nothing of the plugin but the token list (engine/support/token-scrub.js, which requires nothing), so it can be required here at the top, which
// host/sdk-http-client.js - it requires this file - cannot be.
const outputRedaction = require('./output-redaction.js');
// What `dataverseRequest` hands back when it fails is scrubbed of the tokens it sent by the same scrubber the plugin's Dataverse HttpClient uses. It is a module of
// its own (it requires only the list of what is taken out of a token), so this file can require it at the top without requiring host/sdk-http-client.js, which
// requires this one.
const { scrub, scrubAnswer, MIN_SCRUBBED_TOKEN_LENGTH } = require('../../engine/support/token-scrub.js');
const { mayResend, rawPostCapture, RAW_REQUEST } = require('../../engine/transport/answer-evidence.js');

// The environment origin and the Web API URL checks (host/dataverse-origin.js): every token below is requested only for such an origin, and every request URL is built with them.
const { dataverseOrigin, requireDataverseOrigin, webApiUrl, webApiRest } = require('./dataverse-origin.js');
const navigationLanguage = () => require('../../engine/read/navigation-language.js'); // loaded at the first organization-language read

/**
 * Gets an Azure CLI access token for the given Dataverse environment URL.
 * Returns null if `az` is missing, the user isn't logged in, the resource is unreachable, or the
 * value is not a Dataverse environment origin (then no process is started at all).
 * @param {string} envUrl - e.g. "https://contoso.crm.dynamics.com"
 * @param {object} [opts]
 * @param {boolean} [opts.fresh=false] bypass the process memo and replace it with a new token
 * @param {Function} [opts.exec=runSync] test seam for the Azure CLI subprocess
 * @returns {string|null}
 */
const authTokenMemo = new Map();
// Why the last token read for an origin failed - 'timeout' | 'missing' | 'failed' (cli-failure.js) -
// so the caller that then throws can say which, instead of "run az login" for a slow Azure CLI.
const tokenFailures = new Map();
const noteTokenFailure = (resource, error) => tokenFailures.set(resource, cliFailureKind(error) || 'failed');

function getAuthToken(envUrl, opts = {}) {
  const resource = dataverseOrigin(envUrl);
  if (!resource) return null;
  return readAzToken(resource, opts);
}

// The token this process has ALREADY read for the environment (the memo getAuthToken fills), or null. It never starts the Azure CLI:
// for work that must not cost the user a CLI start of seconds - usage telemetry after a script's real work is done
// (lib/telemetry/skill-completed.js) - and for which "no token yet" simply means "do without".
function peekAuthToken(envUrl) {
  const resource = dataverseOrigin(envUrl);
  return resource && authTokenMemo.has(resource) ? authTokenMemo.get(resource) : null;
}

// The Azure CLI read behind every token this plugin uses - a Dataverse environment's (getAuthToken, above) and the Power Apps
// service's (getPowerAppsToken, below) - so both share one memo, one failure record and one budget. `resource` is the `--resource` of
// `az account get-access-token`; the callers decide which resources are allowed (a Dataverse origin is checked by dataverseOrigin, the
// Power Apps one is a constant), so nothing here accepts a caller's text as a resource. A TREE call (process-runner.js runSync `tree`):
// a timeout ends az's whole process tree before the read returns (getAuthTokenAsync, below, says why that matters).
// See: https://learn.microsoft.com/cli/azure/account#az-account-get-access-token
function readAzToken(resource, opts = {}) {
  const exec = opts.exec || runSync;
  if (!opts.fresh && authTokenMemo.has(resource)) {
    return authTokenMemo.get(resource);
  }
  try {
    const out = exec(
      'az',
      ['account', 'get-access-token', '--resource', resource, '--query', 'accessToken', '-o', 'tsv'],
      { encoding: 'utf8', timeout: azTimeoutMs(), stdio: ['ignore', 'pipe', 'pipe'] }, { tree: true }
    );
    const token = out.trim() || null;
    // `az account get-access-token` is expensive on a cold Windows process, but an immediate
    // re-call returns the same MSAL-cached token (see the ensureOk 401 note below). Reusing that
    // non-null token within this Node process removes repeated CLI cold-starts without changing
    // Dataverse semantics; a caller that just saw a 401 passes `{ fresh: true }` to replace it.
    if (token) { authTokenMemo.set(resource, token); tokenFailures.delete(resource); outputRedaction.noteToken(token); }
    else { authTokenMemo.delete(resource); noteTokenFailure(resource, null); }
    return token;
  } catch (e) {
    if (opts.fresh) authTokenMemo.delete(resource);
    noteTokenFailure(resource, e);
    return null;
  }
}

// `opts.signal` (an AbortSignal) lets a caller that started this read beside other probes cancel it when
// one of them already decides the run (check-auth: an `az account show` verdict ends it before the token
// matters); `opts.onProcessEnd` (host/node/exit-cleanup.js's, handed in by a caller that has it) cancels it when
// the process ends. The child is started as a TREE call (process-runner.js execFileAsync `tree`), so a cancel
// and the timeout both end the whole PROCESS TREE before the read settles: on Windows `az` is a batch shim run
// under cmd.exe, and Node's own signal or timeout reaches only that wrapper, leaving `az`'s Python process
// running after this one exits - which is why the signal is NOT handed to the child's start. A cancelled read
// resolves null WITHOUT noting a failure and without keeping what the CLI answered: nothing was wrong with the
// Azure CLI, a remembered 'failed' would be reported later as if it were, and an answer that comes after the
// cancel is one the caller has stopped waiting for.
function getAuthTokenAsync(envUrl, opts = {}) {
  const resource = dataverseOrigin(envUrl);
  if (!resource) return Promise.resolve(null);
  return readAzTokenAsync(resource, opts);
}

// The asynchronous twin of readAzToken, with the same memo and failure record.
function readAzTokenAsync(resource, opts = {}) {
  const exec = opts.execFile || execFileAsync;
  if (!opts.fresh && authTokenMemo.has(resource)) {
    return Promise.resolve(authTokenMemo.get(resource));
  }
  if (opts.signal && opts.signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    let child = null;
    let settled = false;
    let ended = false;
    const stop = () => (opts.killTree || endCall)(child);
    const release = opts.onProcessEnd ? opts.onProcessEnd(() => { ended = true; stop(); }) : () => {};
    const stopListening = () => { settled = true; release(); if (opts.signal) opts.signal.removeEventListener('abort', stop); };
    try {
      child = exec(
        'az',
        ['account', 'get-access-token', '--resource', resource, '--query', 'accessToken', '-o', 'tsv'],
        { encoding: 'utf8', timeout: azTimeoutMs(), windowsHide: true },
        (error, stdout) => {
          stopListening();
          if (ended || (opts.signal && opts.signal.aborted)) { resolve(null); return; }
          if (error) {
            if (opts.fresh) authTokenMemo.delete(resource);
            noteTokenFailure(resource, error);
            resolve(null);
            return;
          }
          const token = String(stdout || '').trim() || null;
          // Shares the synchronous helper's memo deliberately: check-auth can pre-warm the token
          // without blocking the event loop, and later synchronous Dataverse callers in the same
          // process still avoid a second Azure CLI cold start.
          if (token) { authTokenMemo.set(resource, token); tokenFailures.delete(resource); outputRedaction.noteToken(token); }
          else { authTokenMemo.delete(resource); noteTokenFailure(resource, null); }
          resolve(token);
        },
        { tree: true }
      );
      if (opts.signal && !settled) opts.signal.addEventListener('abort', stop, { once: true });
    } catch (e) {
      stopListening();
      if (opts.fresh) authTokenMemo.delete(resource);
      noteTokenFailure(resource, e);
      resolve(null);
    }
  });
}

/**
 * Why the last token read for `envUrl` failed: 'timeout' | 'missing' | 'failed', or null when it did
 * not (or none was attempted in this process).
 */
function tokenFailureKind(envUrl) {
  return tokenFailures.get(dataverseOrigin(envUrl)) || null;
}

/**
 * The message to throw when no token could be had for `envUrl`: a slow or missing Azure CLI said as
 * such, and anything else as `fallback` - the sign-in advice each caller already gives.
 */
function tokenFailureMessage(envUrl, fallback) {
  const origin = dataverseOrigin(envUrl) || String(envUrl);
  const kind = tokenFailureKind(envUrl);
  if (kind === 'timeout') return `Could not get an Azure CLI token for ${origin}: ${azTimeoutAdvice('az account get-access-token')}`;
  if (kind === 'missing') return `Could not get an Azure CLI token for ${origin}: Azure CLI (\`az\`) is not on PATH. Install it from https://aka.ms/azure-cli and run \`az login\`.`;
  return fallback;
}

// The audience of the Power Apps service - the Business Application Platform API that names an environment's runtime endpoint, and the
// classic Power Apps API behind it, which lists connections and serves a connector's definition. It is not a Dataverse origin, so it
// cannot go through getAuthToken (which refuses anything but one); it is a fixed constant here so no caller's text is ever a `--resource`.
// Only host/power-apps-service-client.js uses the token, and sends it only to the hosts it allows.
const POWER_APPS_RESOURCE = 'https://service.powerapps.com/';

/** The Azure CLI token for the Power Apps service, or null - `az` missing, slow or signed out. Same memo and `opts` as getAuthToken. */
function getPowerAppsToken(opts = {}) {
  return readAzToken(POWER_APPS_RESOURCE, opts);
}

/** getPowerAppsToken without blocking the event loop, so it can run beside the Dataverse token's own read. */
function getPowerAppsTokenAsync(opts = {}) {
  return readAzTokenAsync(POWER_APPS_RESOURCE, opts);
}

/** Why the last Power Apps token read failed - 'timeout' | 'missing' | 'failed' - or null when it did not (or none was made). */
function powerAppsTokenFailureKind() {
  return tokenFailures.get(POWER_APPS_RESOURCE) || null;
}

/** The sentence to say when no Power Apps token could be had: a slow or missing Azure CLI is said as such, anything else is a sign-in problem. */
function powerAppsTokenFailureMessage() {
  const kind = powerAppsTokenFailureKind();
  if (kind === 'timeout') return `Could not get an Azure CLI token for the Power Apps service: ${azTimeoutAdvice('az account get-access-token')}`;
  if (kind === 'missing') return 'Could not get an Azure CLI token for the Power Apps service: Azure CLI (`az`) is not on PATH. Install it from https://aka.ms/azure-cli and run `az login`.';
  return `Could not get an Azure CLI token for the Power Apps service (${POWER_APPS_RESOURCE}). Run \`az login\` first.`;
}

/**
 * Reads the Azure CLI identity that will supply the Dataverse token. Best-effort and never throws -
 * it exists to make a failure explicable, so it must not become a failure of its own.
 * @returns {{user: string, tenantId: string}|null}
 */
function azIdentity(deps = {}) {
  try {
    const out = (deps.exec || runSync)(
      'az',
      ['account', 'show', '--query', '{user:user.name,tenantId:tenantId}', '-o', 'json'],
      { encoding: 'utf8', timeout: azTimeoutMs(), stdio: ['ignore', 'pipe', 'pipe'] }, { tree: true }
    );
    const parsed = JSON.parse(out);
    return parsed && parsed.user ? { user: parsed.user, tenantId: parsed.tenantId || '(unknown)' } : null;
  } catch {
    return null;
  }
}

/**
 * AB#6686427 - prove, before any real work, that the ambient Azure CLI context can actually talk to
 * the requested org.
 *
 * The skill flow selects a PAC profile, but every script here authenticates through the
 * INDEPENDENTLY active `az` account. In a normal multi-tenant workflow `pac auth` and `az login`
 * legitimately point at different tenants: `pac org who` succeeds, `az` mints a token for the wrong
 * tenant, and Dataverse answers 401. That reads as a permission problem, so the user goes looking at
 * security roles and PAC profiles instead of at `az account show`.
 *
 * `WhoAmI` is the probe because it is the cheapest authenticated call and needs no privilege beyond
 * being a valid user of the org - so a 401 here is about IDENTITY, not about what that identity may
 * do. That distinction is the whole value: a 403 or a 5xx is deliberately NOT blamed on the tenant,
 * because misattributing those would send the user down exactly the wrong path, which is the bug
 * this fixes, mirrored.
 *
 * `deps.transport` is the caller's socket (`{ request }`, host/node-transport.js), handed to the WhoAmI request.
 * Dependencies are injected for tests. Returns `{ ok: true, identity }` or `{ ok: false, error }`
 * and never throws - it is a diagnostic.
 *
 * `deps.identityOnSuccess: false` drops `identity` from a SUCCESSFUL result. Reading it costs an
 * `az account show` - a cold Azure CLI start, seconds on Windows - and build and download paid that on
 * every run for a value they then discarded. A 401 still reads it: naming the rejected identity is the
 * whole point of that message.
 * WhoAmI: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/whoami
 */
async function preflightAuth(envUrl, deps = {}) {
  const getToken = deps.getToken || getAuthToken;
  const request = deps.request || dataverseRequest;
  const readIdentity = deps.azIdentity || azIdentity;

  // Memoized, because reading it costs an `az` subprocess and BOTH the success path (to report which
  // identity was accepted) and the 401 path (to name the one that was rejected) want it. Without the
  // cache the 401 path could read it twice.
  let identityRead = false;
  let cachedIdentity = null;
  const who = () => {
    if (!identityRead) {
      identityRead = true;
      try { cachedIdentity = readIdentity(); } catch { cachedIdentity = null; }
    }
    return cachedIdentity;
  };

  // Normalize to the validated ORIGIN and use it from here on. Validating one string and then
  // requesting with another is how a check becomes decorative.
  const origin = dataverseOrigin(envUrl);
  if (!origin) {
    return {
      ok: false,
      error: `refusing to authenticate against '${envUrl}': the environment must be a Dataverse https:// ORIGIN `
        + '(scheme + host only, no path, query or fragment). A bearer token is attached to this request, so a '
        + 'non-HTTPS, path-bearing or malformed target is rejected before any token is acquired.',
    };
  }

  let token = null;
  try { token = getToken(origin); } catch { token = null; }
  if (!token) {
    // A slow or missing Azure CLI is said as such: it is not a sign-in problem, and `az login` fixes
    // neither. Only a failure the CLI actually reported gets the sign-in advice.
    return {
      ok: false,
      error: tokenFailureMessage(origin, `no Azure CLI access token could be obtained for ${origin}. This is a sign-in problem, not a `
        + `permissions one \u2014 run \`az login\` (add \`--tenant <id>\` if this org lives in another tenant), then retry.`),
    };
  }

  let res;
  try {
    // Headers are requested because a 401's `WWW-Authenticate` is the only thing that distinguishes a
    // Conditional Access / CAE claims challenge from a plain wrong-identity rejection.
    // The token acquired above is HANDED OVER rather than re-fetched: `dataverseRequest` would
    // otherwise shell out to `az account get-access-token` a second time for the same origin, and
    // that call cold-starts the Azure CLI runtime - seconds, on the path a user is waiting on.
    res = await request(origin, 'GET', 'WhoAmI', null, { includeHeaders: true, token, ...(deps.transport || {}) });
  } catch (e) {
    // A transport failure says nothing about identity, so it must not be reported as one - and must
    // not BLOCK. See the `inconclusive` contract below.
    return { ok: false, inconclusive: true, error: `the identity check could not reach ${origin}: ${(e && e.message) || e}` };
  }

  const status = res && (res.status !== undefined ? res.status : res.statusCode);
  if (status >= 200 && status < 300) {
    const userId = res.data && (res.data.UserId || res.data.userId);
    if (deps.identityOnSuccess === false) return { ok: true, userId };
    return { ok: true, identity: who() || { user: '(unknown)', tenantId: '(unknown)' }, userId };
  }

  if (status === 401) {
    // A 401 is NOT proof of tenant divergence. Conditional Access and Continuous Access Evaluation
    // return 401 with `WWW-Authenticate: ... error="insufficient_claims"`, and a revoked token or a
    // disabled user land here too - none of which `az login --tenant` fixes. Naming tenant divergence
    // as a certainty would be the same misattribution this bug is about, pointed somewhere new.
    // See: https://learn.microsoft.com/en-us/entra/identity-platform/claims-challenge
    const authenticate = String((res.headers && (res.headers['www-authenticate'] || res.headers['WWW-Authenticate'])) || '');
    if (/insufficient_claims|claims=/i.test(authenticate)) {
      return {
        ok: false,
        error: `Dataverse returned a CLAIMS CHALLENGE for ${origin} (401 with \`${outputRedaction.composedText(authenticate).slice(0, 160)}\`). This is a `
          + 'Conditional Access / CAE requirement, not a wrong-tenant problem \u2014 re-authenticate so the requested claims '
          + 'are satisfied (for example an interactive `az login`); switching tenant will not help.',
      };
    }
    const id = who();
    const whoText = id
      ? `The token is being issued to '${id.user}' in tenant ${id.tenantId}.`
      : 'The active Azure CLI identity could not be read, so the token source is unknown.';
    return {
      ok: false,
      error: `Dataverse rejected the Azure CLI token for ${origin} (WhoAmI returned 401). ${whoText} `
        + 'The most likely cause is that these scripts authenticate through the ACTIVE Azure CLI account rather than '
        + `the selected PAC profile, so \`pac org who\` can succeed while this fails \u2014 run \`az login --tenant <the `
        + `tenant that owns ${origin}>\` and retry. A revoked token or a disabled account would also land here.`,
    };
  }

  // INCONCLUSIVE, never blocking. This probe goes through `dataverseRequest`, which retries fewer
  // statuses and fewer times than the `createAzHttpClient` the real work uses (that one also retries
  // 504 and backs off longer). So a transient 429/5xx the caller's own client would ride out can fail
  // HERE - and turning that into a hard stop would make a diagnostic the reason a previously working
  // download fails. Report it, do not block: only a definitive verdict (bad URL, no token, or a 401)
  // is worth refusing to start over. The server's own message is preserved because a 403 usually
  // explains itself (IP firewall, licensing, missing role) and discarding it hides the real cause.
  const serverMsg = res && res.data && (res.data.error?.message || (typeof res.data === 'string' ? res.data : null));
  return {
    ok: false,
    inconclusive: true,
    error: `the identity check against ${envUrl} returned HTTP ${status}${serverMsg ? ` \u2014 ${serverMsg}` : ''}, which is not an `
      + 'authentication failure \u2014 proceeding anyway; if the run then fails, investigate that response rather than the Azure CLI tenant.',
  };
}

/**
 * Makes a raw HTTPS request and resolves with `{ statusCode, body, headers? }` or `{ error }`.
 * @param {object} options
 * @param {string} options.url
 * @param {string} [options.method='GET']
 * @param {object} [options.headers={}]
 * @param {string} [options.body=null]
 * @param {boolean} [options.includeHeaders=false]
 * @param {number} [options.timeout=60000]
 * @param {boolean} [options.binary=false] - resolve the body as the Buffer it arrived as, never decoded: a file's content (a
 *   generative page's rows, an image) is bytes, and decoding it as UTF-8 would corrupt anything that is not valid UTF-8
 * @returns {Promise<{statusCode: number, body: string|Buffer, headers?: object} | {error: string, code?: string, incompleteResponse?: boolean, statusCode?: number}>}
 */
function makeRequest({ url, method = 'GET', headers = {}, body = null, includeHeaders = false, timeout = 60000, binary = false }) {
  const capture = rawPostCapture(headers); // a raw POST's or governed publish's attempt: a private mark on its headers (answer-evidence.js)
  return new Promise((resolve) => {
    const https = require('https');
    const http = require('http');
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    // Set once the status line and headers arrive. Every failure after that point is reported as an incomplete RESPONSE, not as a request that never reached
    // the server: the server answered, so a POST may already have been applied and must not be replayed blindly (see dataverseRequest and sdk-http-client).
    // That includes a timeout or a socket error that fires while the body is still streaming - they are delivered on the request, not the response, but the
    // answer had arrived.
    let answeredStatus = null;
    // `code` is Node's own code for a failure of the request itself - `ECONNRESET`, `ETIMEDOUT`, `EAI_AGAIN`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `ERR_TLS_CERT_ALTNAME_INVALID` - and is reported beside the message
    // only when Node gave one (`req.on('error')` below). The message cannot say what the failure was: a certificate that does not verify quotes the host and the certificate's names, and a name can spell anything
    // (`DNS:ECONNRESET.example.com` is a valid one), so a caller that decides whether the request is worth sending again (host/sdk-http-client.js, isTransientTransportFailure) reads the code. The failures this function words
    // itself - a timeout, a response cut off - have none, and are read by their words.
    // See https://nodejs.org/api/errors.html#common-system-errors and https://nodejs.org/api/tls.html#x509-certificate-error-codes
    const fail = (error, code) => resolve({
      error,
      ...(typeof code === 'string' && code ? { code } : {}),
      ...(answeredStatus === null ? {} : { incompleteResponse: true, statusCode: answeredStatus }),
    });
    const req = mod.request(
      {
        method,
        headers,
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        timeout,
      },
      (res) => {
        answeredStatus = res.statusCode;
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          const result = { statusCode: res.statusCode, body: binary ? bytes : bytes.toString('utf8') }; if (!binary && /\/\$batch(?:\?|$)/.test(url) && result.body.includes('\uFFFD')) result.body = require('../../engine/transport/grouped-answer.js').groupedBody(bytes, result.body, res.headers); // text that is not UTF-8 stays bytes: decoded, a damaged answer could read as a refusal
          // Keep damaged PublishXml bytes so the reply cannot be mistaken for a success.
          if (method === 'POST' && /\/PublishXml$/i.test(u.pathname) && !binary && result.body.includes('\uFFFD')
            && !Buffer.from(result.body, 'utf8').equals(bytes)) result.body = bytes;
          if (capture) capture.finish(result, res, includeHeaders, http); else if (includeHeaders) result.headers = res.headers;
          resolve(result);
        });
        // A response cut off after its headers (the connection reset or closed mid-body) emits 'aborted' / 'error' / 'close' but never 'end', and the socket
        // timeout cannot fire on a closed socket - so without these the promise never settled. A bounded fan-out that waits for its in-flight writes before
        // reporting a failure (mapLimit) then waited forever. Resolving `{ error }` is the same contract as a request-level failure; a later call is a no-op.
        res.on('aborted', () => fail('Response aborted before it completed'));
        res.on('error', (e) => fail(`Response failed before it completed: ${e.message}`));
        res.on('close', () => {
          if (!res.complete) fail('Connection closed before the response completed');
        });
      }
    );
    if (capture) capture.open(req, http);
    req.on('error', (e) => fail(e.message, e.code));
    req.on('timeout', () => {
      req.destroy();
      fail(answeredStatus === null ? 'Request timed out' : 'Request timed out before the response completed');
    });
    if (body) req.write(body);
    req.end();
  });
}

// The methods Node's request client sends a body for with no framing at all - neither Content-Length nor Transfer-Encoding: the bytes follow the head as they
// are (`useChunkedEncodingByDefault` is false for them in lib/_http_client.js; https://github.com/nodejs/node/blob/main/lib/_http_client.js). The Node http
// adapter (scripts/host/node-transport.js) frames every body by its length.
const SENT_UNFRAMED = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);
// The methods the adapter takes (engine/ports/http.js METHOD), where Node's request client sends any HTTP token.
const PORT_METHOD = /^[A-Z]+$/;

/**
 * The socket for one request of dataverse-request.js: `chosen` (the entry script's Node socket), except for a request of a
 * method Node sends a body for unframed WITH a body, which keeps the socket it always went out on (makeRequest), so the bytes
 * on the wire stay as they were; and so does a method the adapter does not take (the user's, upper-cased), sent or refused as
 * Node did. The script sends that one request and nothing else, so its process never mixes the two.
 * `body` is what dataverseRequest is given: null, and '' (which makeRequest never wrote), are no body.
 * @param {string} method @param {any} body @param {{ request: Function }} chosen @returns {{ request: Function }}
 */
function socketForBody(method, body, chosen) {
  const hasBody = body != null && body !== '';
  return (hasBody && SENT_UNFRAMED.has(String(method).toUpperCase())) || !PORT_METHOD.test(String(method)) ? { request: makeRequest } : chosen;
}

/**
 * Makes a Dataverse Web API request with built-in auth, retry, and JSON handling.
 * Retries up to 2 times: refreshes token on 401, backs off on 429/500/502/503 - but a raw POST, as host/raw-post-send.js rules.
 * @param {string} envUrl - Dataverse environment URL (no trailing slash needed)
 * @param {string} method - GET, POST, PATCH, DELETE
 * @param {string} apiPath - Path after /api/data/v9.2/ (e.g. "EntityDefinitions")
 * @param {object|string|null} [body=null] - Request body (object -> JSON.stringify)
 * @param {object} [opts={}]
 * @param {boolean} [opts.includeHeaders=false] - Include response headers in result
 * @param {object} [opts.extraHeaders={}] - Extra request headers (e.g. Prefer)
 * @param {number} [opts.timeout=60000]
 * @param {boolean} [opts.refreshOn401=true] - On a 401, replace the token (`getAuthToken(.., { fresh: true })` is a SYNCHRONOUS Azure CLI
 *   call: seconds on a cold Windows process, with the whole event loop - every other probe's timers included - frozen) and send again.
 *   `false` hands the 401 back as it is, for a caller that is running other work alongside and will decide where to retry (check-auth's early WhoAmI).
 * @returns {Promise<{status: number, data: any, headers?: object}>}
 */
async function dataverseRequest(envUrl, method, apiPath, body = null, opts = {}) {
  // The validated origin, never the caller's text, is what the token is requested for and sent to,
  // and the path is checked against the Web API root before a token is even read.
  const cleanUrl = requireDataverseOrigin(envUrl);
  const url = webApiUrl(cleanUrl, apiPath);
  const bodyStr = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
  const { includeHeaders = false, extraHeaders = {}, timeout = 60000, token: presetToken = null, refreshOn401 = true, once = false } = opts;
  // Test seams, matching `preflightAuth`'s injection style. Without them the token-reuse behaviour
  // below could only be exercised against a live Azure CLI and a real org.
  const acquireToken = opts.getToken || getAuthToken;
  const send = opts.request || makeRequest;

  // `token` lets a caller that has ALREADY acquired one hand it over instead of paying for a second `az account get-access-token`, which cold-starts the Azure
  // CLI's Python runtime (seconds, not milliseconds, on Windows). `preflightAuth` is the case that matters: it deliberately fetches a token first so it can
  // tell "not signed in" apart from "signed in but rejected" - two genuinely different diagnoses - and would otherwise fetch the very same token twice in a
  // row. The 401 refresh path below still re-acquires from the CLI, because a preset token that has just been rejected is exactly the thing that must not be
  // retried.
  let token = presetToken || acquireToken(cleanUrl, { fresh: false });
  if (!token) {
    throw new Error(tokenFailureMessage(cleanUrl, `Failed to get Azure CLI token for ${cleanUrl}. Run 'az login' first.`));
  }

  // What this call hands back or throws is what its callers print when it fails - `ensureOk` quotes `data.error.message`, and list-connections.js prints the failure of its connection-references read - and
  // an authorization layer, or a gateway, that rejects a token may repeat it in the answer: whole, or one part of it, in the body or in a header. The text of a transport failure can repeat the request it was
  // sending, too. So every token this call sent (the one a 401 replaced as well: a service may repeat either) is taken out of an answer that is NOT a success, and out of that text, by the scrubber the
  // plugin's Dataverse HttpClient uses - the one scrubber, in engine/support/token-scrub.js. A success is
  // the caller's data and is returned exactly as it came, whatever it holds. A value shorter than MIN_SCRUBBED_TOKEN_LENGTH is no access token and is never taken out (a test's stand-in token is one).
  const tokensSent = new Set();
  const scrubText = (text) => [...tokensSent].reduce((out, sent) => scrub(out, sent), String(text));
  const scrubValue = (value) => [...tokensSent].reduce((out, sent) => scrubAnswer(out, sent), value);

  const maxRetries = once === true ? 0 : 2; // opts.once (dataverse.read's): one attempt, as every retry is gated on it
  const nextOptions = () => {
    if (token.length >= MIN_SCRUBBED_TOKEN_LENGTH) tokensSent.add(token);
    outputRedaction.noteToken(token);
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      ...extraHeaders,
    };
    if (bodyStr) headers['Content-Type'] = 'application/json; charset=utf-8';
    return { url, method, headers, body: bodyStr, includeHeaders, timeout };
  };

  // A POST but the root AddSolutionComponent action, as sent, follows the raw request's send rule (host/raw-post-send.js, loaded for it alone); all else runs the loop below.
  const rest = typeof method === 'string' && /^post$/i.test(method) ? webApiRest(url) : undefined;
  if (rest !== undefined && !RAW_REQUEST.isExempt(rest)) return require('./raw-post-send.js').sendRawPost({ rest, send, nextOptions, attempts: maxRetries + 1, refreshOn401, includeHeaders,
    scrubText, scrubValue, freshToken: () => (token = acquireToken(cleanUrl, { fresh: true })), refreshFailed: () => tokenFailureMessage(cleanUrl, "Token refresh failed. Run 'az login' again.") });
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await send(nextOptions());

    if (res.error) {
      // The server answered and the body was then cut off (makeRequest's incompleteResponse). A POST that reaches this loop (the root
      // AddSolutionComponent action) may already have been applied, so it is reported, not re-sent; reads and idempotent methods still retry.
      if (res.incompleteResponse && String(method).toUpperCase() === 'POST') {
        throw new Error(`Request failed: ${scrubText(res.error)} \u2014 the server had already answered ${res.statusCode}, so this POST may have been applied; it was not re-sent. Check the result before running it again.`);
      }
      // Not re-sent: a failure the port decided alone once the request may have been sent (engine/transport/answer-evidence.js).
      if (attempt < maxRetries && mayResend(res)) continue;
      throw new Error(`Request failed: ${scrubText(res.error)}`);
    }

    if (res.statusCode === 401 && refreshOn401 && attempt < maxRetries) {
      token = acquireToken(cleanUrl, { fresh: true });
      if (!token) throw new Error(tokenFailureMessage(cleanUrl, "Token refresh failed. Run 'az login' again."));
      continue;
    }

    if ([429, 500, 502, 503].includes(res.statusCode) && attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }

    let data = null;
    if (res.body) {
      try { data = JSON.parse(res.body); } catch { data = res.body; }
    }
    // Only an answer that is not a success is cleaned (see the scrubber above): a 2xx is the caller's data.
    const success = res.statusCode >= 200 && res.statusCode < 300;
    const out = { status: res.statusCode, data: success ? data : scrubValue(data) };
    if (includeHeaders) out.headers = success ? res.headers : scrubValue(res.headers);
    return out;
  }
  throw new Error('Unreachable retry loop');
}

/**
 * Throws if the response is not 2xx. Returns the response untouched on success.
 * Pulls Dataverse's structured error message out of `data.error.message` when present.
 *
 * AB#6686424 - a surviving 401 names the identity whose token was refused. Both auth paths already
 * retry a 401 once, and that retry is NOT the gap: measured, `az account get-access-token` serves
 * from the MSAL cache, so an immediate re-call returns a byte-identical token. A retry therefore
 * cannot fix a token rejected for WHO it belongs to - only one that expired in a narrow window. The
 * reporter's own workaround was `az login`, i.e. AB#6686427's cause. So what a terminal 401 needs is
 * not another attempt but an explanation, or the reader goes looking at Dataverse security roles.
 *
 * Scoped to 401 only. A 403 is a genuine privilege problem and a 4xx/5xx is something else entirely;
 * attaching identity advice to those would send the reader to `az login` for something it cannot fix.
 * The identity is read lazily so a successful call never shells out to `az`.
 */
function ensureOk(res, context, deps = {}) {
  if (res.status >= 200 && res.status < 300) return res;
  // A 401 from Dataverse frequently carries NO body at all, so `data` is null and interpolating it yields the literal "HTTP 401 - null". Found by live
  // verification; the unit fixtures all supplied a message, so nothing caught it.
  const raw = res?.data?.error?.message || (typeof res.data === 'string' ? res.data : (res.data == null ? null : JSON.stringify(res.data)));
  const msg = raw || '(no response body)';
  if (res.status === 401) {
    const readIdentity = deps.azIdentity || azIdentity;
    let id = null;
    try { id = readIdentity(); } catch { id = null; }
    const whoText = id
      ? `The token was issued to '${id.user}' in tenant ${id.tenantId}.`
      : 'The active Azure CLI identity could not be read.';
    throw new Error(
      `${context} failed: HTTP 401 \u2014 ${msg}. ${whoText} These scripts authenticate through the ACTIVE `
      + 'Azure CLI account, not the selected PAC profile, so this is an identity problem rather than a '
      + 'Dataverse privilege issue \u2014 run `az login --tenant <the tenant that owns this org>` and retry.'
    );
  }
  throw new Error(`${context} failed: HTTP ${res.status} \u2014 ${msg}`);
}

/**
 * Builds a Dataverse verbose Label object.
 * @param {string} text
 * @param {number} [lang=1033]
 */
function label(text, lang = 1033) {
  return {
    '@odata.type': 'Microsoft.Dynamics.CRM.Label',
    LocalizedLabels: [{ '@odata.type': 'Microsoft.Dynamics.CRM.LocalizedLabel', Label: text, LanguageCode: lang }],
  };
}

/**
 * Standard RequiredLevel block.
 * @param {'None'|'ApplicationRequired'|'Recommended'|'SystemRequired'} level
 */
function requiredLevel(level = 'None') {
  return {
    Value: level,
    CanBeChanged: true,
    ManagedPropertyLogicalName: 'canmodifyrequirementlevelsettings',
  };
}

/**
 * The set of LCIDs this organization actually has provisioned.
 *
 * `RetrieveProvisionedLanguages` is an unbound OData *function*, so it is not something the maker SDK
 * models - this is the sanctioned `dataverseRequest` hatch (see the "Dataverse Access From Scripts"
 * policy), the same class of read as `WhoAmI`.
 * See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveprovisionedlanguages
 *
 * Fail-soft by design: this is a *diagnostic* used to turn a silently-ignored language override into
 * a clear message, so every failure mode resolves to `null` ("unknown") rather than throwing. A build
 * must never break because the diagnostic could not run.
 *
 * @param {string} envUrl
 * @param {Function} [request=dataverseRequest] injectable transport, so the status gate below is
 *   testable without a network or a live org
 * @returns {Promise<number[]|null>} provisioned LCIDs, or null when they could not be determined
 */
async function readProvisionedLanguages(envUrl, request = dataverseRequest) {
  try {
    const res = await request(envUrl, 'GET', 'RetrieveProvisionedLanguages');
    // `dataverseRequest` has TWO failure surfaces and both must land on null:
    //   * an HTTP response, including 4xx/5xx, is RESOLVED as { status, data } - it does not throw.
    //     Without this status gate an error envelope would parse as "zero languages provisioned",
    //     indistinguishable from a real empty list, and would reject every otherwise-valid LCID.
    //   * token acquisition, transport, and retry exhaustion THROW - handled by the catch below,
    //     which is why that catch is load-bearing rather than defensive padding.
    if (!res || res.status < 200 || res.status >= 300) return null;
    // Live-verified shape:
    //   { "@odata.context": ".../$metadata#Microsoft.Dynamics.CRM.RetrieveProvisionedLanguagesResponse",
    //     "RetrieveProvisionedLanguages": [1033] }
    const list = res.data && res.data.RetrieveProvisionedLanguages;
    if (!Array.isArray(list)) return null;
    // Parse with the SAME normalizer the App Spec and the CLI flag use, rather than `Number()`.
    // `Number()` coerces far too much and every one of these previously produced a plausible LCID:
    //   [null] -> 0      [true] -> 1        [[1033]] -> 1033      ['1e3'] -> 1000      [''] -> 0
    // `normalizeLanguageCode` accepts only a real integer or a digits-only string (app-spec.js), so
    // the probe and the validator cannot disagree about what an LCID is.
    //
    // ALL-OR-NOTHING on purpose. `checkProvisioned` treats any non-empty list as COMPLETE and
    // authoritative (entity-provision.js), so silently dropping the elements we could not parse would
    // hand it a SHORTER list and make it reject languages the organization may well have. A payload
    // we do not fully understand is "unknown" - null - not "here is the subset I liked".
    const lcids = [];
    for (const raw of list) {
      const lcid = normalizeLanguageCode(raw);
      if (!lcid) return null;
      lcids.push(lcid);
    }
    // An org always has at least its base language, so an empty array is a payload we did not
    // understand too - "unknown", not "zero languages provisioned" (which would reject every LCID).
    return lcids.length ? lcids : null;
  } catch {
    return null;
  }
}

/**
 * The organization's base language (LCID), read at transport level.
 *
 * Needed *before* the maker SDK exists: `MakerSdkOptions.languageCode` is a construction-time
 * option, but the SDK's own `queryRecords` is the usual way to read `organization.languagecode` -
 * a chicken-and-egg the transport hatch resolves. Same class of read as `WhoAmI`.
 *
 * Fail-soft, for the same reason as {@link readProvisionedLanguages}: a caller that cannot learn the
 * base language must say so, not crash; `failed(why)`, when given, is told why no row could be read (orgLanguageCode).
 *
 * @param {string} envUrl
 * @param {Function} [request=dataverseRequest] injectable transport for tests
 * @returns {Promise<number|null>} the base LCID, or null when it could not be determined
 */
function readOrgLanguageCode(envUrl, request = dataverseRequest, failed) {
  // Status-gated for the same reason as readProvisionedLanguages: dataverseRequest resolves { status, data } for every HTTP
  // response, so an error envelope would otherwise read as "no rows": a language the organization lacks (orgLanguageCode).
  // Not `async`: it hands on orgLanguageCode's own promise, so the read settles on the promise turn it did before it moved to
  // engine/read (an `async` wrapper returning a promise adds turns, which reorders a run's concurrent reads).
  const { ORG_LANGUAGE_QUERY, orgLanguageCode } = navigationLanguage(); return orgLanguageCode(() => request(envUrl, 'GET', ORG_LANGUAGE_QUERY), failed && { failed });
}

/**
 * Parses CLI args. Accepts both space-separated (`--flag value`) and
 * equals-separated (`--flag=value`) forms, plus bare boolean flags (`--bool`).
 *   <positional> [--flag value] [--flag=value] [--bool]
 * Returns { positional: [...], flags: { key: value } }. Repeated --flag overwrites.
 * For `--flag=value`, only the first `=` is treated as the separator so values
 * containing `=` (e.g. OData filters) are preserved.
 */
function parseArgs(argv) {
  outputRedaction.guardCommand();
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq !== -1) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[body] = true;
      } else {
        flags[body] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

/**
 * Validates a CLI's raw argv against its declared flag contract.
 * Returns a usage-error message, or null when the argv is acceptable.
 *
 * WHY this is shared rather than per-CLI: parseArgs accepts ANY `--name`, and an unrecognised flag
 * both (a) disappears silently and (b) swallows the following token. On a phase-selecting build
 * that combination is dangerous rather than merely untidy - measured on build-model-app.js,
 * `--stage ui` plans 3 steps while the one-letter typo `--stagee ui` plans all 9 and still exits 0,
 * so a caller who believed they had scoped an apply to the UI phases gets a full data-model apply
 * against a live environment with no diagnostic. Every CLI in this directory had that hole; only
 * lint-app-spec.js had grown its own guard, and a per-CLI guard is one each new CLI can forget.
 *
 * @param {string[]} argv          process.argv.slice(2)
 * @param {object}   contract
 * @param {Iterable<string>} contract.known      every flag this CLI accepts, without the leading --
 * @param {Iterable<string>} contract.needValue  the subset that must carry a value
 * @param {Object<string,string>} [contract.hints]  per-flag text appended to a missing-value error,
 *        for flags whose accepted values are a closed set worth naming ("one of: design, plan, ...").
 *        A generic "requires a value" is correct but strictly less useful than one that says what
 *        the value may be, and that detail should not be lost when a CLI adopts this helper.
 * @returns {string|null}
 */
function validateFlags(argv, { known, needValue = [], hints = {} } = {}) {
  const knownSet = known instanceof Set ? known : new Set(known);
  const needValueSet = needValue instanceof Set ? needValue : new Set(needValue);
  // A value-bearing flag that is not also accepted is a contradiction in the CLI's own declaration,
  // and the likeliest cause is a rename applied to one list but not the other. Fail loudly at the
  // call site rather than silently never enforcing the value requirement.
  for (const n of needValueSet) {
    if (!knownSet.has(n)) throw new Error(`validateFlags: '${n}' is in needValue but not in known`);
  }

  // Read names from argv rather than Object.keys(parseArgs(argv).flags): assigning to
  // flags['__proto__'] goes through the inherited setter and never becomes an own property, so
  // `--__proto__ deploy` would escape an own-keys allow-list AND swallow the next token.
  const passed = [];
  for (const a of argv) {
    if (typeof a !== 'string' || !a.startsWith('--')) continue;
    passed.push(a.slice(2).split('=')[0]);
  }

  // Unknown flags are reported BEFORE missing values, because an unknown flag consumes the next
  // token: `--stagee ui --workspace` leaves --workspace looking value-less, and reporting that
  // instead would name a symptom and hide the typo that caused it.
  const unknown = [...new Set(passed.filter((k) => !knownSet.has(k)))];
  if (unknown.length > 0) {
    const parts = unknown.map((k) => {
      const near = nearestName(k, knownSet);
      return near && near !== k ? `--${k} (did you mean --${near}?)` : `--${k}`;
    });
    return `unknown flag(s): ${parts.join(', ')}`;
  }

  // parseArgs yields boolean `true` for a bare `--flag`, and '' for `--flag=` or `--flag ""`. For a
  // value-taking flag all three are a caller who asked for something and did not say what; none may
  // fall through to a default, which is how a bare `--only` became "select every phase".
  const { flags } = parseArgs(argv);
  for (const name of needValueSet) {
    const v = flags[name];
    if (v === undefined) continue; // absent is fine - whether it is REQUIRED is the caller's call
    if (v === true || (typeof v === 'string' && !v.trim())) {
      const hint = hints[name];
      return `--${name} requires a value${hint ? ` \u2014 ${hint}` : ''}`;
    }
  }
  return null;
}

/**
 * Read a flag that has both kebab-case and camelCase spellings, rejecting a conflicting pair.
 *
 * `flags[kebab] ?? flags[camel]` silently prefers one and discards the other, which is the wrong
 * answer when the two disagree - the user passed both and believes one is in effect, so guessing
 * either way produces a build they did not ask for with no indication why.
 *
 * Comparison is on the TRIMMED string. Surrounding whitespace in a shell argument is never
 * meaningful (`--language-code " 1031"` and `--languageCode 1031` are the same request), so
 * treating it as a conflict would reject a pair the user got right.
 *
 * Value-domain equivalence is deliberately NOT collapsed: `1031` and `01031` stay a conflict even
 * though both normalize to the same LCID downstream. This helper is domain-agnostic - it has no way
 * to know whether a caller's flag is a number, a name, or an id where `007` differs from `7` - and
 * the two outcomes are not symmetric. A false conflict is a loud error the user fixes in seconds; a
 * wrong guess is a silent, wrong build. So it errs toward the loud one.
 */
function readAliasedFlag(flags, kebab, camel) {
  const a = flags[kebab];
  const b = flags[camel];
  const same = (x, y) => String(x).trim() === String(y).trim();
  if (a !== undefined && b !== undefined && !same(a, b)) {
    throw new Error(`--${kebab} '${a}' and --${camel} '${b}' disagree \u2014 pass only one`);
  }
  return a !== undefined ? a : b;
}

/**
 * The `--language-code` / `--languageCode` flag as an LCID: `undefined` when neither is given, otherwise a positive integer up to 65535.
 * Reads the pair the way the build does (a conflicting pair is refused, not resolved by guessing) and holds the value to the same
 * rule as the App Spec's `languageCode` (`normalizeLanguageCode`), so the flag means the same thing to every script that takes it. Throws,
 * naming the flag, for a value that is not an LCID.
 */
function readLanguageCodeFlag(flags) {
  const raw = readAliasedFlag(flags, 'language-code', 'languageCode');
  if (raw === undefined) return undefined;
  const lcid = normalizeLanguageCode(raw);
  if (lcid === null) throw new Error(`--language-code / --languageCode must be digits only, a positive integer LCID up to 65535 (got '${raw}')`);
  return lcid;
}

/** Reads a JSON value either inline or from a file via @path syntax. */
function readJsonArg(raw) {
  if (raw == null || typeof raw !== 'string') return raw == null ? null : raw;
  try {
    return JSON.parse(raw.startsWith('@') ? require('fs').readFileSync(raw.slice(1), 'utf8') : raw);
  } catch (err) { // an error of this module's own: Node prints the source line of an error nothing catches, and for JSON.parse's that is the line of the FILE
    const said = outputRedaction.composedText(err.message); throw err instanceof SyntaxError ? new SyntaxError(said) : said === err.message ? err : Object.assign(new Error(said), { code: err.code });
  }
}

/**
 * `JSON.stringify` with every character above U+007E written as a `\uXXXX` escape: the same document to any JSON
 * parser, but bytes a console code page cannot garble. Windows PowerShell 5.1 decodes a child's stdout with the OEM
 * code page, so a raw U+2014 em dash reaches the reader as "\u0393\u00c7\u00f6" (UTF-8 bytes E2 80 94 read as code page 437).
 * Each UTF-16 unit is escaped on its own, which is how JSON writes a character outside the BMP too
 * (https://www.rfc-editor.org/rfc/rfc8259#section-7: a surrogate pair of two escapes). `replacer` is JSON.stringify's.
 */
function asciiJson(value, replacer) {
  return JSON.stringify(value, replacer).replace(/[^\x00-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Writes a result to stdout and exits.
 *   ok=true -> JSON payload to stdout, exit 0
 *   ok=false + Error -> message to stderr, exit 1
 *   ok=false + object -> JSON payload to stdout (caller can parse partial-failure
 *                       details like `errors: [...]`), short note to stderr, exit 1
 *   ok=false + string -> string to stderr, exit 1
 * `options.ascii` writes the stdout JSON through `asciiJson`, for a script whose output an agent reads off a console.
 * `options.failureExitCode` (an integer above 1) is the exit status of a failure instead of 1, for a script whose caller must tell one kind of refusal from the rest.
 * (stderr is for people and is never escaped.)
 * Every text it writes is printed as the tool prints a text it composed (host/output-redaction.js composedJson, composedText: no token the process obtained, no token SHAPE, no query
 * on a URL in a diagnostic), also where a caller has replaced `process.stdout.write` (a host that runs a script in its own process, a test that captures it) and so replaced the guard too.
 * Both streams are made blocking before the first write (makeWritesBlocking): the process exits right after the writes, and on Linux and macOS a pipe's writes are otherwise queued, so `process.exit` cut a large
 * result short. It still never returns: the exit follows the writes at once.
 */
function emitResult(ok, payload, options = {}) {
  const toJson = (value) => outputRedaction.composedJson(value, options && options.ascii ? asciiJson : JSON.stringify);
  const errorText = outputRedaction.composedText;
  outputRedaction.makeWritesBlocking(process.stdout, process.stderr);
  if (ok) {
    process.stdout.write(toJson(payload) + '\n');
    process.exit(0);
  }
  if (payload instanceof Error) {
    process.stderr.write(errorText(payload.message) + '\n');
  } else if (payload !== null && typeof payload === 'object') {
    // Structured failure. Emit the payload to stdout so callers can parse it, and exit 1 so shells
    // still treat it as a failure.
    process.stdout.write(toJson(payload) + '\n');
    if (Array.isArray(payload.errors)) {
      // A genuine PARTIAL failure (bulk insert with some rows rejected): the count is the useful
      // summary and the detail is per-row on stdout.
      process.stderr.write(`Operation completed with ${payload.errors.length} error(s); see stdout JSON\n`);
    } else if (typeof payload.error === 'string' && payload.error.trim()) {
      // A single, already-explained failure - an auth preflight rejection, an unresolvable app id.
      // These carry a message written specifically to tell the operator what to DO, so print IT.
      // The old branch printed "completed with unknown error(s)" for every one of them, burying the
      // diagnostic under boilerplate that is both less informative and actively misleading: nothing
      // "completed", and the error is not unknown.
      process.stderr.write(errorText(payload.error.trim()) + '\n');
    } else {
      process.stderr.write('Operation failed with an unstructured error; see stdout JSON\n');
    }
  } else {
    process.stderr.write(errorText(String(payload)) + '\n');
  }
  process.exit(options && Number.isInteger(options.failureExitCode) && options.failureExitCode > 1 ? options.failureExitCode : 1);
}

module.exports = {
  dataverseOrigin,
  requireDataverseOrigin,
  webApiUrl,
  preflightAuth,
  azIdentity,
  getAuthToken,
  peekAuthToken,
  getAuthTokenAsync,
  getPowerAppsToken,
  getPowerAppsTokenAsync,
  powerAppsTokenFailureKind,
  powerAppsTokenFailureMessage,
  POWER_APPS_RESOURCE,
  tokenFailureKind,
  tokenFailureMessage,
  makeRequest,
  socketForBody,
  dataverseRequest,
  ensureOk,
  label,
  requiredLevel,
  readProvisionedLanguages,
  readOrgLanguageCode,
  parseArgs,
  validateFlags,
  readAliasedFlag,
  readLanguageCodeFlag,
  readJsonArg,
  emitResult,
};
