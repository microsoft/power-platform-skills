'use strict'; // @test area=build layer=unit kind=golden
// `--preview-push` (host/push-preview.js): what a push of each prepared artifact would do, read in a throwaway folder over a read-only
// client. Pinned here as a golden of plain data, captured from the module before it took its folder and its SDK loader as ports, so a
// change that alters one finding, one projected field, one SDK call or its order, or when the folder is made and removed fails: each
// case's SDK is scripted through the module's own `deps.makerSdk` seam and its every call traced, beside the folder's make and
// remove (engine/tests/helpers/push-preview-vectors.js). The comparison ignores how git checked the golden out (LF or CRLF).
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { assertGolden, GOLDEN_DIR } = require('../helpers/golden.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { pushPreviewCases, pushPreviewVectors } = require('../../../engine/tests/helpers/push-preview-vectors.js');

const NAME = 'push-preview-vectors.json';
const vectorText = (v) => `${[
  JSON.stringify({ constants: v.constants }),
  ...v.run.map((r) => JSON.stringify(r)),
  ...v.staged.map((s) => JSON.stringify(s)),
  ...v.validate.map((x) => JSON.stringify({ validate: x })),
  ...v.plans.map((x) => JSON.stringify({ plan: x })),
  ...v.summaries.map((x) => JSON.stringify({ summary: x })),
].join('\n')}\n`;

// The Node folder: host/temp-workspace.js's maker and fs.rmSync, both traced and neither touching the disk. The maker is replaced
// before the module is loaded (it may take it at load), and fs.rmSync is replaced for the case's own folder only.
function nodeObserver() {
  const observe = { trace: [] };
  const temp = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
  let n = 0;
  temp.makeTempWorkspace = (prefix) => {
    n += 1;
    observe.made = path.join('no-such-root', `${prefix}${n}`);
    observe.trace.push(`make ${prefix}`);
    return observe.made;
  };
  const rmSync = fs.rmSync;
  fs.rmSync = (dir, options) => {
    if (dir !== observe.made) return rmSync(dir, options);
    observe.trace.push(`remove <ws>${JSON.stringify(options) === '{"recursive":true,"force":true}' ? '' : ` ${JSON.stringify(options)}`}`);
    if (observe.removeFails) throw new Error('EBUSY');
    return undefined;
  };
  return observe;
}

test('the push preview findings, projections, SDK calls and throwaway folder match the golden (Node)', async () => {
  const observe = nodeObserver();
  assertGolden(NAME, vectorText(await pushPreviewVectors(require('../../../../../../plugins/model-apps/scripts/host/push-preview.js'), pushPreviewCases(), observe)));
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

// The engine module over plain ports (engine/tests/helpers/push-preview-vectors.js): a scratch port that traces as the Node hooks above
// do, and a loader no case reaches (each hands its SDK in) — the same golden, in Node and INSIDE a hosted realm (the hosting worker's
// globals only), where neither fs, a temp folder nor the SDK bundle is there to be reached for.
test('the push preview over plain ports matches the golden (Node, the engine module)', async () => {
  const { pushPreviewPortVectors } = require('../../../engine/tests/helpers/push-preview-vectors.js');
  assertGolden(NAME, vectorText(await pushPreviewPortVectors(require('../../../../../../plugins/model-apps/engine/build/push-preview.js'), pushPreviewCases())));
});

// Each port and method is read ONCE, when the module is made: a getter-backed port set that answers undefined from its second read on
// (scripts/tests/helpers/flipping-ports.js) gives the same golden, and no port was read twice.
test('the push preview reads each port once, when it is made', async () => {
  const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');
  let reads;
  const wrap = (ports) => { const flipped = flippingPorts(ports); reads = flipped.reads; return flipped.ports; };
  const { pushPreviewPortVectors } = require('../../../engine/tests/helpers/push-preview-vectors.js');
  assertGolden(NAME, vectorText(await pushPreviewPortVectors(require('../../../../../../plugins/model-apps/engine/build/push-preview.js'), pushPreviewCases(), wrap)));
  assert.deepEqual(readAgain(reads), []);
});

test('the push preview over plain ports matches the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'build/push-preview.js' }, helpers: { vectors: 'push-preview-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.pushPreviewPortVectors);
  assertGolden(NAME, vectorText(await run(copy.toHost(hosted.engine.subject), pushPreviewCases())));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

test('a host that hands the push preview too few ports is refused by name, before any folder is made', () => {
  const { createPushPreview } = require('../../../../../../plugins/model-apps/engine/build/push-preview.js');
  const calls = [];
  const scratch = { make: () => { calls.push('scratch.make'); return 'dir'; }, remove: () => { calls.push('scratch.remove'); } };
  const loadMakerSdk = () => { calls.push('loadMakerSdk'); return {}; };
  for (const [ports, missing] of [[undefined, ['scratch.make', 'scratch.remove', 'loadMakerSdk']], [null, ['scratch.make', 'scratch.remove', 'loadMakerSdk']], [{ scratch: null, loadMakerSdk }, ['scratch.make', 'scratch.remove']], [{ scratch, loadMakerSdk: null }, ['loadMakerSdk']], [{ scratch }, ['loadMakerSdk']], [{ loadMakerSdk }, ['scratch.make', 'scratch.remove']], [{ scratch: { make: scratch.make }, loadMakerSdk }, ['scratch.remove']], [{ scratch, loadMakerSdk: {} }, ['loadMakerSdk']]]) {
    assert.throws(() => createPushPreview(ports), (err) => err.code === 'PORT_MISSING' && /createPushPreview/.test(err.message) && JSON.stringify(err.ports) === JSON.stringify(missing));
  }
  const made = createPushPreview({ scratch, loadMakerSdk });
  assert.deepEqual(Object.keys(made).sort(), ['preparePushPreview', 'runPushPreview']);
  assert.deepEqual(calls, [], 'checking and making ask nothing');
});

// The SDK module is loaded only when a preview is prepared without the test seam, after the items are checked and the folder made, and
// once per preparation; items that fail the check load nothing and make no folder.
test('the push preview loads the SDK module only when it prepares without the seam, after the folder is made', async () => {
  const { createPushPreview } = require('../../../../../../plugins/model-apps/engine/build/push-preview.js');
  const calls = [];
  const scratch = { make: (prefix) => { calls.push(`make ${prefix}`); return 'dir'; }, remove: (dir) => { calls.push(`remove ${dir}`); } };
  const loadMakerSdk = () => {
    calls.push('loadMakerSdk');
    return {
      createNodeWorkspaceStorage: (dir) => { calls.push(`storage ${dir}`); return {}; },
      createMakerSdk: () => ({ initWorkspace: async () => { calls.push('initWorkspace'); }, dispose: () => { calls.push('dispose'); } }),
    };
  };
  const { runPushPreview } = createPushPreview({ scratch, loadMakerSdk });
  await assert.rejects(runPushPreview({ env: 'https://contoso.crm.dynamics.com', httpClient: { get: async () => ({}) }, items: [{ key: '' }] }), { code: 'PREVIEW_ITEMS_INVALID' });
  assert.deepEqual(calls, []);
  const result = await runPushPreview({ env: 'https://contoso.crm.dynamics.com', httpClient: { get: async () => ({}) }, items: [] });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['make push-preview-', 'loadMakerSdk', 'storage dir', 'initWorkspace', 'dispose', 'remove dir']);
});
