'use strict'; // @test area=teardown layer=unit kind=golden
// The teardown apply decides, per kind, what a delete that fails does: a 403, 409, 429 or 5xx answer, a cut connection or a timeout,
// a row already gone, a dependency or system-managed refusal, the last main form, a lost transaction — which rows are counted deleted,
// absent or skipped, which error is passed on, and that no row after a failed one is sent. It deletes in a user's environment.
// Pinned as a golden of plain data (engine/tests/helpers/teardown-apply-vectors.js makes them), captured from the module before it
// moved, so a move or a port change that alters one verdict, call, wait or word fails. Regenerate (only for an intended change) with
// UPDATE_GOLDENS=1. The comparison ignores how git checked the golden out (LF or CRLF).
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertGolden, GOLDEN_DIR } = require('../helpers/golden.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const fs = require('node:fs');
const path = require('node:path');
const { applyVectors, portedVectors, vectorText } = require('../../../engine/tests/helpers/teardown-apply-vectors.js');
const runGuard = require('../../../../../../plugins/model-apps/engine/teardown/run-guard.js');

const NAME = 'teardown-apply-vectors.json';

// The command line's timer is the global one, looked up at each wait: replaced here so a wait settles at once and says how long it was.
async function withRecordedTimer(body) {
  const waits = [];
  const real = global.setTimeout;
  global.setTimeout = (fn, ms) => { waits.push(ms); return real(fn, 0); };
  try {
    return await body(waits);
  } finally {
    global.setTimeout = real;
  }
}

test('teardown apply vectors match the golden (Node, the command line binding)', async () => {
  const subject = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
  const vectors = await withRecordedTimer((waits) => applyVectors(subject, runGuard, waits));
  assertGolden(NAME, vectorText(vectors));
});

test('the golden compares the same under a CRLF checkout', () => {
  // A Windows checkout may write the committed LF golden with CRLF: the shared reader gives the same text for both.
  const lf = readGoldenText(path.join(GOLDEN_DIR, NAME));
  const crlfFile = path.join(makeTempDir('golden-crlf-'), NAME);
  fs.writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
  assert.notEqual(fs.readFileSync(crlfFile, 'utf8'), lf);
  assert.equal(readGoldenText(crlfFile), lf);
  assert.ok(!lf.includes('\r\n'));
});

test('teardown apply vectors match the golden (Node, the engine module over ports)', async () => {
  assertGolden(NAME, vectorText(await portedVectors(require('../../../../../../plugins/model-apps/engine/teardown/apply.js'), runGuard)));
});

// Each port and method is read ONCE, when the module is made: a getter-backed port set that answers undefined from its second read on
// (scripts/tests/helpers/flipping-ports.js) gives the same golden, and no port was read twice.
test('the teardown apply reads each port once, when it is made', async () => {
  const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');
  let reads;
  const wrap = (ports) => { const flipped = flippingPorts(ports); reads = flipped.reads; return flipped.ports; };
  assertGolden(NAME, vectorText(await portedVectors(require('../../../../../../plugins/model-apps/engine/teardown/apply.js'), runGuard, wrap)));
  assert.deepEqual(readAgain(reads), []);
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only): the module, the run guard and the vector
// maker come from one engine bundle, so nothing the module reaches for can come from Node.
test('teardown apply vectors match the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { subject: 'teardown/apply.js', runGuard: 'teardown/run-guard.js' },
    helpers: { vectors: 'teardown-apply-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.portedVectors);
  const vectors = await run(copy.toHost(hosted.engine.subject), copy.toHost(hosted.engine.runGuard));
  assertGolden(NAME, vectorText(vectors));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

test('a host that hands the teardown apply too few ports is refused by name, before anything is made', () => {
  const { createTeardownApply } = require('../../../../../../plugins/model-apps/engine/teardown/apply.js');
  const calls = [];
  const spy = (name) => () => { calls.push(name); };
  const state = {
    files: Object.fromEntries(['resolve', 'safeDir', 'join', 'readText', 'appSource', 'lstat', 'readdir', 'unlink', 'writeAtomic'].map((m) => [m, spy(`files.${m}`)])),
    url: { parse: spy('url.parse') },
    redact: { text: spy('redact.text') },
  };
  const wait = { wait: spy('wait') };
  for (const ports of [undefined, null, {}, { wait }, { state }, { wait: null, state }, { wait, state: null }, { wait: {}, state }, { wait, state: { ...state, url: {} } }, { wait, state: { ...state, files: { ...state.files, writeAtomic: undefined } } }]) {
    assert.throws(() => createTeardownApply(ports), (err) => err.code === 'PORT_MISSING' && /createTeardownApply/.test(err.message));
  }
  const made = createTeardownApply({ wait, state });
  assert.deepEqual(Object.keys(made).sort(), ['KIND_HANDLERS', 'handlersFor', 'runTeardownSteps']);
  assert.deepEqual(calls, [], 'checking and making read, write and wait for nothing');
});
