'use strict'; // @test area=build layer=entry kind=pin
// A plan made from the spec alone whose build halts ends as it should: the caller gets the halt it was thrown — the very error, not
// one met while clearing up after it — and the journal it handed in is closed, once, as halted. Nothing is owed by a plan (it wrote
// nothing), so the settlement that follows a halt has nothing to settle and asks the environment for nothing.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const entry = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');

test('a plan made from the spec alone that halts rethrows the halt itself and closes its journal, asking the environment for nothing', async () => {
  const dir = makeTempDir('plan-halt-');
  const spec = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
  const original = Object.assign(new Error('ORIGINAL_HALT'), { phase: 'forms', code: 'planted-halt', recoverable: false });
  const closed = [];
  const asked = [];
  // An SDK that would answer: a settlement that reached it would show here.
  const sdk = new Proxy({}, { get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : (...args) => { asked.push(name); return Promise.resolve([]); }) });
  const journal = { path: null, statusPath: null, record() {}, close(entry_) { closed.push(entry_); } };
  let thrown;
  try {
    await entry.buildModelApp(spec, { apply: false, livePlan: false, appDir: dir, workspaceDir: path.join(dir, '.maker-workspace') }, {
      log() {}, warn() {}, journal, sdk, provisionSdk: sdk,
      runBuild: async () => { throw original; },
    });
  } catch (error) {
    thrown = error;
  }
  assert.equal(thrown, original, `the plan threw ${thrown && thrown.message}`);
  assert.equal(closed.length, 1, 'the journal is closed once');
  assert.deepEqual([closed[0].status, closed[0].phase, closed[0].code], ['halt', 'forms', 'planted-halt']);
  assert.deepEqual(asked, [], 'the settlement asked the environment for something');
  assert.ok(!fs.existsSync(path.join(dir, '.maker-workspace')), 'the plan made its workspace');
});
