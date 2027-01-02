'use strict'; // @test area=build layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What host/verify-spec.js takes from the host and when, pinned from the code before the pass moved into the engine:
//   extractNavTargets, strayPageRefs   host/pageref-resolver.js's, taken when verify-spec.js loads;
//   webResourceContentState            host/web-resource-content.js's, taken when verify-spec.js loads;
//   proveAppOverride                   host/ai-app-settings.js's, taken when verify-spec.js loads;
//   stableViewIdentityFor              host/creates-stable-build.js's, read where a pass first needs it, every pass.
// A function replaced on its module BEFORE verify-spec.js loads is the one the pass calls, and it is called bare (no receiver); one
// replaced after is never called. And the old path's export shape: its names in order, and each export's kind and arity.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { replay } = require('../../../engine/tests/helpers/verify-goldens-replay.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'golden', 'verify-spec-goldens.json.gz');
const { records } = JSON.parse(zlib.gunzipSync(fs.readFileSync(FIXTURE)).toString('utf8'));
const VERIFY = require.resolve('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const lib = (name) => require(`../../../../../../plugins/model-apps/scripts/${name}`);

const smallest = (pred) => records.filter(pred).sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length)[0];
const portCalled = (p) => (r) => r.ports.some((x) => x.p === p) && !r.opts?.appDir;
const CASES = [
  { module: 'host/pageref-resolver.js', name: 'extractNavTargets', rec: smallest(portCalled('pageRefs.extractNavTargets')) },
  { module: 'host/pageref-resolver.js', name: 'strayPageRefs', rec: smallest(portCalled('pageRefs.strayPageRefs')) },
  { module: 'host/web-resource-content.js', name: 'webResourceContentState', rec: smallest(portCalled('webResources.contentState')) },
  { module: 'host/ai-app-settings.js', name: 'proveAppOverride', rec: smallest((r) => r.calls.some((c) => c.k === 'retrieveSetting')) },
];

function freshVerify() {
  delete require.cache[VERIFY];
  return require(VERIFY);
}

// Replaces `mod[name]` with a spy over the original for the length of `run`, recording each call's receiver.
async function withSpy(mod, name, run) {
  const original = mod[name];
  const receivers = [];
  mod[name] = function (...args) {
    receivers.push(this);
    return original.apply(this, args);
  };
  try {
    return await run(receivers);
  } finally {
    mod[name] = original;
  }
}

async function sameReport(verifySpec, rec) {
  const got = await replay(rec, verifySpec);
  assert.deepEqual(got.report !== undefined ? { report: got.report } : { error: got.error }, rec.report !== undefined ? { report: rec.report } : { error: rec.error }, rec.source);
  assert.deepEqual(got.log.mismatches, [], rec.source);
}

test.after(() => freshVerify());

for (const { module, name, rec } of CASES) {
  test(`${name}: replaced before verify-spec loads, it is the one the pass calls, bare`, async () => {
    assert.ok(rec, `a golden pass calls ${name}`);
    await withSpy(lib(module), name, async (receivers) => {
      const { verifySpec } = freshVerify();
      await sameReport(verifySpec, rec);
      assert.ok(receivers.length > 0, `${name} was called`);
      assert.deepEqual(receivers.filter((r) => r !== undefined), []);
    });
  });

  test(`${name}: replaced after verify-spec loads, it is never called`, async () => {
    const { verifySpec } = freshVerify();
    await withSpy(lib(module), name, async (receivers) => {
      await sameReport(verifySpec, rec);
      assert.equal(receivers.length, 0);
    });
  });
}

test('stableViewIdentityFor is read where each pass first needs it, and called bare', async () => {
  const rec = smallest((r) => r.ports.some((x) => x.p === 'stableViewIdentityFor'));
  assert.ok(rec, 'a golden pass calls stableViewIdentityFor');
  const { verifySpec } = freshVerify();
  const stable = lib('host/creates-stable-build.js');
  await withSpy(stable, 'stableViewIdentityFor', async (first) => {
    await sameReport(verifySpec, rec);
    assert.ok(first.length > 0);
    assert.deepEqual(first.filter((r) => r !== undefined), []);
  });
  // A replacement made between two passes of the same loaded module is the one the next pass calls.
  await withSpy(stable, 'stableViewIdentityFor', async (second) => {
    await sameReport(verifySpec, rec);
    assert.ok(second.length > 0);
  });
});

// In a process of its own, since this file's other tests load the build's module: loading the old path, and a pass over views
// that never needs a stable identity, leave host/creates-stable-build.js unloaded; the first pass that needs one loads it.
test('creates-stable-build.js stays unloaded until a pass needs a stable view identity', () => {
  const without = smallest((r) => !r.ports.some((x) => x.p === 'stableViewIdentityFor') && !r.opts?.appDir && r.calls.some((c) => c.k === 'queryRecords' && JSON.stringify(c.a).includes('savedquery')));
  const withIt = smallest((r) => r.ports.some((x) => x.p === 'stableViewIdentityFor') && !r.opts?.appDir);
  assert.ok(without && withIt, 'golden passes with and without a stable view identity');
  const child = `
    const { replay } = require(${JSON.stringify(require.resolve('../../../engine/tests/helpers/verify-goldens-replay.js'))});
    const { records } = JSON.parse(require('node:zlib').gunzipSync(require('node:fs').readFileSync(${JSON.stringify(FIXTURE)})).toString('utf8'));
    const pick = (source) => records.find((r) => r.source === source);
    const loaded = () => Object.keys(require.cache).some((f) => /[\\\\/]creates-stable-build\\.js$/.test(f));
    (async () => {
      const { verifySpec } = require(${JSON.stringify(VERIFY)});
      const seen = [loaded()];
      seen.push((await replay(pick(${JSON.stringify(without.source)}), verifySpec)).report !== undefined, loaded());
      seen.push((await replay(pick(${JSON.stringify(withIt.source)}), verifySpec)).report !== undefined, loaded());
      process.stdout.write(JSON.stringify(seen));
    })();`;
  const run = spawnSync(process.execPath, ['-e', child], { encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [false, true, false, true, true]);
});

test('the old path exports what it exported, in order, each of the same kind and arity', () => {
  const exported = freshVerify();
  const shape = Object.entries(exported).map(([k, v]) => {
    let constructible = true;
    try {
      Reflect.construct(String, [], v);
    } catch {
      constructible = false;
    }
    return [k, typeof v, v.length, Object.getPrototypeOf(v).constructor.name, constructible];
  });
  assert.deepEqual(shape, [
    ['verifySpec', 'function', 2, 'AsyncFunction', false],
    ['hasElement', 'function', 3, 'Function', true],
    ['subareaHasDashboard', 'function', 2, 'Function', true],
    ['subareaDashboardHasLauncher', 'function', 2, 'Function', true],
    ['liveNavEntries', 'function', 1, 'Function', true],
    ['subareaHasGenPage', 'function', 2, 'Function', true],
    ['appShellReferencesPage', 'function', 2, 'Function', true],
    ['layoutColumnNames', 'function', 1, 'Function', true],
    ['parseFetchXml', 'function', 1, 'Function', true],
    ['notesHostInspector', 'function', 3, 'Function', true],
  ]);
  assert.equal(Object.isFrozen(exported), false);
});
