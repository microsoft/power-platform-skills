'use strict'; // @test area=hosts layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the token path does TODAY, in a process per step — pinned before the one-process dispatcher was given a token cache of its own
// (engine/tokens.js, host/node/engine-node-tokens.js), so a change to either is a deliberate one:
//   - host/dataverse-auth.js readAzToken starts `az account get-access-token … --query accessToken -o tsv`: it asks for the token alone,
//     so the token's expiry is never read; the memo is keyed by RESOURCE only, lives as long as the process, and keeps a token past its
//     expiry (only a 401 replaces it, through `{ fresh: true }`);
//   - a change of signed-in account (AZURE_CONFIG_DIR, `az login`, `az account set`) is not seen by a process that already holds a
//     token for the resource; the next process — the next step of a skill — reads it again and sees it;
//   - a failure is never memoised: the next ask starts `az` again; the kind of the last failure is kept only for the words of the
//     error, and the next success clears it;
//   - host/output-redaction.js keeps every token the process obtained for the life of the process, scrubs all of them from everything
//     the process writes, and installs a process-wide uncaughtException handler the first time it is given one.
// The dispatcher's source reads with the same arguments and words its failures the same way; that is pinned here too.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { azTimeoutMs } = require('../../../../../../plugins/model-apps/scripts/host/cli-failure.js');
const { azTokenArgs, tokenFailureText, createAzTokenSource } = require('../../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js');

// A JWT-shaped synthetic token (not a credential) whose `exp` claim is `expSeconds`.
const jwt = (label, expSeconds) => [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'synthetic', exp: expSeconds, test: label })).toString('base64url'),
  `synthetic-signature-${label}-not-a-credential`,
].join('.');

// The memo is process-wide, so each test asks for an origin of its own.
let n = 0;
const origin = () => `https://characterize${++n}.crm.dynamics.com`;

function recordingExec(answers) {
  const calls = [];
  const exec = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return next;
  };
  return { exec, calls };
}

test('today: the Azure CLI is asked for the access token alone — the arguments, the timeout and the stdio — and the dispatcher asks the same', () => {
  const env = origin();
  const { exec, calls } = recordingExec([`${jwt('a', 1)}\n`]);
  auth.getAuthToken(env, { exec });
  assert.deepStrictEqual(calls, [{
    cmd: 'az',
    args: ['account', 'get-access-token', '--resource', env, '--query', 'accessToken', '-o', 'tsv'],
    options: { encoding: 'utf8', timeout: azTimeoutMs(), stdio: ['ignore', 'pipe', 'pipe'] },
  }]);
  // `--query accessToken`: no expiresOn comes back, so nothing in the per-process path can know when a token expires.
  assert.ok(!calls[0].args.some((a) => /expires/i.test(a)));

  const dispatcher = recordingExec([`${jwt('a', 1)}\n`]);
  createAzTokenSource({ exec: dispatcher.exec, env: {} }).read({ resource: env });
  assert.deepStrictEqual(dispatcher.calls, calls);
  assert.deepStrictEqual(azTokenArgs(env), calls[0].args);
});

test('today: the memo is keyed by resource only, outlives the token, and a second environment is a second start', () => {
  const contoso = origin();
  const fabrikam = origin();
  // Expired an hour before the epoch-second this test runs at.
  const expired = jwt('expired', Math.floor(Date.now() / 1000) - 3600);
  const { exec, calls } = recordingExec([expired, jwt('second', 1), jwt('third', 1)]);
  assert.strictEqual(auth.getAuthToken(contoso, { exec }), expired);
  assert.strictEqual(auth.getAuthToken(contoso, { exec }), expired, 'an expired token is handed out again: its expiry is never read');
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(auth.getAuthToken(fabrikam, { exec }), jwt('second', 1));
  assert.strictEqual(calls.length, 2);
  // Only a caller that was refused (a 401) replaces it.
  assert.strictEqual(auth.getAuthToken(contoso, { exec, fresh: true }), jwt('third', 1));
  assert.strictEqual(calls.length, 3);
});

test('today: a changed signed-in account is not seen by a process that already holds a token for the resource', () => {
  const env = origin();
  const { exec, calls } = recordingExec([jwt('alice', 1), jwt('bob', 1)]);
  const saved = process.env.AZURE_CONFIG_DIR;
  try {
    process.env.AZURE_CONFIG_DIR = path.join(SORTED_TESTS_DIR, 'alice-profile');
    assert.strictEqual(auth.getAuthToken(env, { exec }), jwt('alice', 1));
    process.env.AZURE_CONFIG_DIR = path.join(SORTED_TESTS_DIR, 'bob-profile');
    assert.strictEqual(auth.getAuthToken(env, { exec }), jwt('alice', 1), 'the memo has no notion of who signed in');
    assert.strictEqual(calls.length, 1);
  } finally {
    if (saved === undefined) delete process.env.AZURE_CONFIG_DIR;
    else process.env.AZURE_CONFIG_DIR = saved;
  }
});

test('today: a failure is never memoised; its kind is kept for the words of the error and cleared by the next success', () => {
  const env = origin();
  const timeout = Object.assign(new Error('spawnSync az ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const { exec, calls } = recordingExec([timeout, '', jwt('ok', 1)]);
  assert.strictEqual(auth.getAuthToken(env, { exec }), null);
  assert.strictEqual(auth.tokenFailureKind(env), 'timeout');
  assert.strictEqual(auth.getAuthToken(env, { exec }), null, 'the next ask starts az again');
  assert.strictEqual(auth.tokenFailureKind(env), 'failed', 'an empty answer is a failure of its own kind');
  assert.strictEqual(auth.getAuthToken(env, { exec }), jwt('ok', 1));
  assert.strictEqual(auth.tokenFailureKind(env), null);
  assert.strictEqual(calls.length, 3);
});

test('the dispatcher words a slow or missing Azure CLI exactly as tokenFailureMessage does, and leaves every other failure to the client\'s own words', () => {
  for (const [error, kind] of [
    [Object.assign(new Error('spawnSync az ETIMEDOUT'), { code: 'ETIMEDOUT' }), 'timeout'],
    [Object.assign(new Error('spawnSync az ENOENT'), { code: 'ENOENT' }), 'missing'],
    [Object.assign(new Error('az exited 1'), { code: 'EFAILED' }), 'failed'],
  ]) {
    const env = origin();
    auth.getAuthToken(env, { exec: () => { throw error; } });
    assert.strictEqual(auth.tokenFailureKind(env), kind);
    const source = createAzTokenSource({ exec: () => { throw error; }, env: {} });
    assert.deepStrictEqual(source.read({ resource: env }), { token: null, failure: kind });
    const fallback = 'FALLBACK';
    assert.strictEqual(tokenFailureText(env, kind) || fallback, auth.tokenFailureMessage(env, fallback), kind);
  }
});

test('today: output-redaction keeps every token the process obtained for its whole life, scrubs all of them, and installs a process-wide crash handler', () => {
  // In a child: the guard this installs wraps the process's own stdout and adds an uncaughtException handler, which the test runner's
  // process must not be given.
  const script = `
    const auth = require(${JSON.stringify(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'))});
    const redaction = require(${JSON.stringify(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'output-redaction.js'))});
    const before = process.listeners('uncaughtException').length;
    const a = auth.getAuthToken('https://contoso.crm.dynamics.com', { exec: () => ${JSON.stringify(jwt('first-caller', 1))} });
    const after = process.listeners('uncaughtException').length;
    auth.getAuthToken('https://fabrikam.crm.dynamics.com', { exec: () => ${JSON.stringify(jwt('second-caller', 1))} });
    const text = 'second caller output quoting ' + a;
    process.stderr.write(JSON.stringify({ before, after, obtained: redaction.obtainedTokens().length, scrubbed: !redaction.redactOutput(text).includes(a) }));
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stderr);
  assert.deepStrictEqual(seen, { before: 0, after: 1, obtained: 2, scrubbed: true });
});
