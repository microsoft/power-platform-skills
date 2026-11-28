'use strict';
// The download command line's resilience on its engine route (host/app-read-download.js) held to its older read (`legacyRead`), over
// the same caller transport (the lifecycle harness's fake environment) with one read made to fail as a socket or a service fails:
// a reset once and then an answer, a reset on every attempt, a throttle whose Retry-After is seconds or an HTTP date, an
// unavailable service once, a timeout once and on every attempt. Both routes must send that read as often, wait as often, and end the
// same — the same exit, the same result and lines, the same files — so a read that still fails after its retries surfaces exactly as it
// did, and never as a success with less data.
//
// What this does and does not prove. The older arm is the older read as this checkout keeps it (legacyRead, the --include-managed
// route), not a previous release: a change to that shared code moves both arms alike. It compares how many times the read was sent and
// how many waits there were; the length of each wait is compared only on the Retry-After rows, where the server names it (to the
// millisecond). The back-off of the other rows is counted, not timed.
// The loopback differential of the transport itself is run-transport-node-parity.test.js; this is the command line around it.
//
// One difference is declared, and approved for this test seam only: a request the caller's transport THROWS (the lifecycle harness
// can; the command line's own transport, makeRequest over a Node socket, answers every failure and never throws) whose message
// carries a reset's words ('read ECONNRESET') but no code is sent again on the engine route, which reads the words as a transient
// failure (host/request-http.js keeps them), where the older read sent it once. The seam serves only the download's read: the module
// that does this translation is reachable only from the download's engine route, which runs nothing but the read-only app.read, whose
// session refuses every request that is not a GET before it reaches a transport — so a write is never sent again by it. The last
// tests below hold that.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./helpers/lifecycle-harness.js');
const { main } = require('../download-model-app.js');

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

// The read made to fail: the app's site map, which both routes read once, by the same request — and whose loss the older read
// survives (the SDK reads the unpublished site map as well), so the download still succeeds, alike on both routes — or the
// environment's language, the first read of either route, without which neither downloads anything.
const SITEMAP = /\/api\/data\/v9\.\d\/sitemaps[?(]/;
const LANGUAGE = /\/api\/data\/v9\.\d\/organizations\?/;
const reset = { error: 'read ECONNRESET', code: 'ECONNRESET' };
const timedOut = { error: 'Request timed out' };
const answer = (statusCode, headers = {}) => ({ statusCode, headers, body: '' });
// Far enough ahead that both clients wait their cap, whatever the clock read when it was parsed.
const AHEAD = new Date(Date.now() + 86_400_000).toUTCString();

// Each scenario: the answers the target read is given, attempt by attempt (`always` for every attempt), before the environment's own.
const SCENARIOS = {
  'a reset once, then the answer': { first: [reset] },
  'a reset on every attempt': { always: reset },
  'a reset on every attempt of the language read': { always: reset, target: LANGUAGE, fatal: true },
  'a throttle with Retry-After in seconds, then the answer': { first: [answer(429, { 'Retry-After': '7' })] },
  'a throttle with Retry-After an HTTP date, then the answer': { first: [answer(429, { 'Retry-After': AHEAD })] },
  'an unavailable service once, then the answer': { first: [answer(503)] },
  'a timeout once, then the answer': { first: [timedOut] },
  'a timeout on every attempt': { always: timedOut },
  'a timeout on every attempt of the language read': { always: timedOut, target: LANGUAGE, fatal: true },
  // A request that throws (a transport of the caller's own; makeRequest answers each failure instead) went up once, unsent again.
  'a reset thrown with its code': { throws: { code: 'ECONNRESET' } },
};

let built = null;
async function builtApp() {
  if (built) return built;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-retry-parity-'));
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  built = { org, harness, spec };
  return built;
}

// Every file under `dir`, by its path relative to it, as the SHA-256 of its bytes.
function tree(dir) {
  const out = {};
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

async function download(legacy, scenario) {
  const { harness, spec } = await builtApp();
  const out = tmp('dl-retry-parity-out-');
  const base = harness.commandLineTransport();
  const sleeps = [];
  let targetSends = 0;
  const transport = {
    ...base,
    sleep: async (ms) => { sleeps.push(ms); },
    request: async (opts) => {
      if (opts && (scenario.target || SITEMAP).test(String(opts.url))) {
        targetSends += 1;
        const injected = scenario.always || (scenario.first || [])[targetSends - 1];
        if (scenario.throws) throw Object.assign(new Error(scenario.thrownWords || 'the transport threw'), scenario.throws);
        if (injected) return { ...injected, headers: injected.headers ? { ...injected.headers } : undefined };
      }
      return base.request(opts);
    },
  };
  const lines = [];
  const results = [];
  const exits = [];
  // runDownload writes its WARNING lines to process.stderr itself; main's `stderr` seam carries the rest. Both are what the maker reads.
  const write = process.stderr.write;
  process.stderr.write = (text) => { lines.push(String(text)); return true; };
  try {
    await main({
      argv: ['--env', built.org.origin, '--app', appUniqueName(spec), '--out', out],
      stderr: { write: (text) => { lines.push(String(text)); return true; } },
      exit: (code) => { exits.push(code); },
      emitResult: (ok, payload) => results.push({ ok, payload }),
      preflightAuth: async () => ({ ok: true }),
      transport,
      ...(legacy ? { legacyRead: true } : {}),
    });
  } catch (error) {
    results.push({ thrown: String(error && error.message) });
  } finally {
    process.stderr.write = write;
  }
  const mask = (text) => String(text).split(out).join('<out>').split(JSON.stringify(out).slice(1, -1)).join('<out>');
  return {
    exits, results: JSON.parse(mask(JSON.stringify(results))), said: mask(lines.join('')), files: tree(out), targetSends, sleeps,
  };
}

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`${name}: the engine route sends, waits and ends as the older read did`, async () => {
    const older = await download(true, scenario);
    const engine = await download(false, scenario);
    assert.ok(older.targetSends >= 1, 'the read was made');
    assert.equal(engine.targetSends, older.targetSends, 'the read was sent as often');
    assert.equal(engine.sleeps.length, older.sleeps.length, 'it waited as often');
    if (/Retry-After/.test(name)) assert.deepEqual(engine.sleeps, older.sleeps, 'the Retry-After waits, to the millisecond');
    assert.deepEqual(engine.exits, older.exits, 'the exit');
    assert.deepEqual(engine.results, older.results, 'the result');
    assert.equal(engine.said, older.said, 'the lines');
    assert.deepEqual(engine.files, older.files, 'the files');
    if (scenario.always) assert.equal(older.targetSends, 6, 'the older read sent it five times more before it gave up');
    if (scenario.fatal) {
      assert.notEqual(older.results[0] && older.results[0].ok, true, 'a read the download cannot do without is not a success');
      assert.deepEqual(older.files, {}, 'and nothing was written');
    } else {
      assert.equal(older.results[0] && older.results[0].ok, true, older.said);
    }
  });
}

test('a reset\'s words thrown with no code: the engine route sends the read again where the older read sent it once (the declared difference of this test seam)', async () => {
  const scenario = { throws: {}, thrownWords: 'read ECONNRESET' };
  const older = await download(true, scenario);
  const engine = await download(false, scenario);
  assert.deepEqual({ sends: older.targetSends, waits: older.sleeps.length }, { sends: 1, waits: 0 }, 'the older read: sent once, never again');
  assert.deepEqual({ sends: engine.targetSends, waits: engine.sleeps.length }, { sends: 6, waits: 5 }, 'the engine route: the words read as a reset');
  assert.deepEqual(engine.exits, older.exits, 'the exit');
  assert.deepEqual(engine.results, older.results, 'the result');
  assert.equal(engine.said, older.said, 'the lines');
  assert.deepEqual(engine.files, older.files, 'the files');
});

// The guard on that seam: the module that reads a thrown request's words is required by no production code but the download's engine
// route, which runs app.read alone and hands that module's reading to it alone.
test('the thrown-words reading is reachable only from the download\'s read-only engine route', () => {
  const { scriptsMatching } = require('./helpers/production-scripts.js');
  assert.deepEqual(scriptsMatching(/require\([^)]*request-http(?:\.js)?['"]/), ['host/app-read-download.js'], 'required by the download\'s engine route alone');
  assert.deepEqual(scriptsMatching(/request-http/), ['host/app-read-download.js'], 'and named nowhere else, so no computed load reaches it either');
  const source = fs.readFileSync(path.join(__dirname, '..', 'host', 'app-read-download.js'), 'utf8');
  assert.deepEqual([...source.matchAll(/\bop:\s*'([^']+)'/g)].map((m) => m[1]), ['app.read'], 'the route runs app.read and nothing else');
  assert.equal(source.match(/\brequestReading\(/g).length, 1, 'one reading made, the read\'s');
  const { OPERATIONS } = require('../../engine/operations/registry.js');
  const { readsThroughSession } = require('../../engine/transport/read-policy.js');
  const appRead = Object.values(OPERATIONS).find((op) => op.id === 'app.read');
  assert.equal(appRead.mutates, false);
  assert.equal(readsThroughSession('app.read'), true, 'its every request passes the read-only session\'s policy');
});

test('the read-only session refuses a write before any transport is asked, so the thrown-words reading never sends one again', () => {
  const { createReadPolicy, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../engine/transport/read-policy.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const policy = createReadPolicy({ origin, operation: 'app.read', makeError: (code, message) => Object.assign(new Error(message), { code }) });
  const signed = { Authorization: 'Bearer t', Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'MERGE']) {
    assert.throws(() => policy.admitSend(null, { method, url: `${origin}/api/data/v9.2/appmodules`, headers: { ...signed }, body: undefined }), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, method);
  }
});