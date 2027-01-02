'use strict'; // @test area=download layer=recorded kind=golden
// The download command line's resilience (host/app-read-download.js) held to the older read it replaced, over a caller transport (the
// lifecycle harness's fake environment) with one read made to fail as a socket or a service fails: a reset once and then an answer, a
// reset on every attempt, a throttle whose Retry-After is seconds or an HTTP date, an unavailable service once, a timeout once and on
// every attempt. It must send that read as often, wait as often, and end the same — the same exit, the same result and lines, the same
// files — so a read that still fails after its retries surfaces exactly as it did, and never as a success with less data.
//
// What this does and does not prove. The older read is golden/older-read/download-retry-parity.json, recorded on it over this same
// fake before it was removed; the ids in its lines and files are named by order of appearance (byIdOrder), as the fake's are made
// afresh each run. It compares how many times the read was sent and how many waits there were; the length of each wait is compared
// only on the Retry-After rows, where the server names it (to the millisecond). The back-off of the other rows is counted, not timed.
// The loopback differential of the transport itself is run-transport-node-parity.test.js; this is the command line around it.
//
// One difference is declared, and approved for this test seam only: a request the caller's transport THROWS (the lifecycle harness
// can; the command line's own transport, makeRequest over a Node socket, answers every failure and never throws) whose message
// carries a reset's words ('read ECONNRESET') but no code is sent again by the command line, which reads the words as a transient
// failure (host/request-http.js keeps them), where the older read sent it once. The seam serves only the download's read: the module
// that does this translation is reachable only from the download's engine route, which runs nothing but the read-only app.read, whose
// session refuses every request that is not a GET before it reaches a transport — so a write is never sent again by it. The last
// tests below hold that.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { main } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { byIdOrder } = require('../helpers/app-read-replay.js');
const { olderCase } = require('../helpers/older-read-golden.js');
const OLDER = require('../golden/older-read/download-retry-parity.json');

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

// The read made to fail: the app's site map, which the command line reads once, by the request the older read made — and whose loss
// the older read survived (the SDK reads the unpublished site map as well), so the download still succeeds, as it did — or the
// environment's language, the first read, without which nothing is downloaded.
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

// Every file under `dir`, by its path relative to it, as its bytes.
function tree(dir) {
  const out = {};
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = fs.readFileSync(full);
    }
  };
  walk(dir);
  return out;
}

async function download(scenario) {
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
    });
  } catch (error) {
    results.push({ thrown: String(error && error.message) });
  } finally {
    process.stderr.write = write;
  }
  const mask = (text) => String(text).split(out).join('<out>').split(JSON.stringify(out).slice(1, -1)).join('<out>');
  // The exit, result, lines and files with their ids named by order of appearance, the files as the SHA-256 of those bytes: the form
  // the older read's outcome was recorded in.
  const named = byIdOrder({
    '<exits>': JSON.stringify(exits), '<results>': mask(JSON.stringify(results)), '<said>': mask(lines.join('')),
    ...Object.fromEntries(Object.entries(tree(out)).map(([name, bytes]) => [`file:${name}`, bytes])),
  });
  return {
    exits: JSON.parse(named['<exits>']),
    results: JSON.parse(named['<results>']),
    said: named['<said>'],
    files: Object.fromEntries(Object.entries(named).filter(([k]) => k.startsWith('file:')).map(([k, v]) => [k.slice(5), crypto.createHash('sha256').update(v).digest('hex')])),
    targetSends,
    sleeps,
  };
}
// The older read's run of one scenario, as recorded (the output folder's separator this platform's: helpers/older-read-golden.js).
const older = (name) => olderCase(OLDER, name);

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`${name}: the command line sends, waits and ends as the older read did`, async () => {
    const was = older(name);
    const engine = await download(scenario);
    assert.ok(was.targetSends >= 1, 'the read was made');
    assert.equal(engine.targetSends, was.targetSends, 'the read was sent as often');
    assert.equal(engine.sleeps.length, was.waits, 'it waited as often');
    if (/Retry-After/.test(name)) assert.deepEqual(engine.sleeps, was.sleeps, 'the Retry-After waits, to the millisecond');
    assert.deepEqual(engine.exits, was.exits, 'the exit');
    assert.deepEqual(engine.results, was.results, 'the result');
    assert.equal(engine.said, was.said, 'the lines');
    assert.deepEqual(engine.files, was.files, 'the files');
    if (scenario.always) assert.equal(was.targetSends, 6, 'the older read sent it five times more before it gave up');
    if (scenario.fatal) {
      assert.notEqual(engine.results[0] && engine.results[0].ok, true, 'a read the download cannot do without is not a success');
      assert.deepEqual(engine.files, {}, 'and nothing was written');
    } else {
      assert.equal(engine.results[0] && engine.results[0].ok, true, engine.said);
    }
  });
}

test('a reset\'s words thrown with no code: the command line sends the read again where the older read sent it once (the declared difference of this test seam)', async () => {
  const scenario = { throws: {}, thrownWords: 'read ECONNRESET' };
  const was = older('a reset\'s words thrown with no code');
  const engine = await download(scenario);
  assert.deepEqual({ sends: was.targetSends, waits: was.waits }, { sends: 1, waits: 0 }, 'the older read: sent once, never again');
  assert.deepEqual({ sends: engine.targetSends, waits: engine.sleeps.length }, { sends: 6, waits: 5 }, 'the command line: the words read as a reset');
  assert.deepEqual(engine.exits, was.exits, 'the exit');
  assert.deepEqual(engine.results, was.results, 'the result');
  assert.equal(engine.said, was.said, 'the lines');
  assert.deepEqual(engine.files, was.files, 'the files');
});

// The guard on that seam: the module that reads a thrown request's words is required by no production code but the download's engine
// route, which runs app.read alone and hands that module's reading to it alone.
test('the thrown-words reading is reachable only from the download\'s read-only engine route', () => {
  const { scriptsMatching } = require('../helpers/production-scripts.js');
  assert.deepEqual(scriptsMatching(/require\([^)]*request-http(?:\.js)?['"]/), ['host/app-read-download.js'], 'required by the download\'s engine route alone');
  assert.deepEqual(scriptsMatching(/request-http/), ['host/app-read-download.js'], 'and named nowhere else, so no computed load reaches it either');
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-read-download.js'), 'utf8');
  assert.deepEqual([...source.matchAll(/\bop:\s*'([^']+)'/g)].map((m) => m[1]), ['app.read'], 'the route runs app.read and nothing else');
  assert.equal(source.match(/\brequestReading\(/g).length, 1, 'one reading made, the read\'s');
  const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
  const { readsThroughSession } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');
  const appRead = Object.values(OPERATIONS).find((op) => op.id === 'app.read');
  assert.equal(appRead.mutates, false);
  assert.equal(readsThroughSession('app.read'), true, 'its every request passes the read-only session\'s policy');
});

test('the read-only session refuses a write before any transport is asked, so the thrown-words reading never sends one again', () => {
  const { createReadPolicy, READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const policy = createReadPolicy({ origin, operation: 'app.read', makeError: (code, message) => Object.assign(new Error(message), { code }) });
  const signed = { Authorization: 'Bearer t', Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE', 'MERGE']) {
    assert.throws(() => policy.admitSend(null, { method, url: `${origin}/api/data/v9.2/appmodules`, headers: { ...signed }, body: undefined }), (e) => e.code === READ_ONLY_SESSION_WRITE_REFUSED, method);
  }
});