'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard whose create an earlier release recorded and could not finish, gone on with by this one. What the releases left is recorded from them
// (record-older-dashboard-attempts.js), with what the next build of 2.31.1 does then. Releases 2.21.0 to 2.31.1 plan a dashboard with the caption of a new tile in
// every installed language and do not say which language the proof is in; this one plans otherwise, and a build goes on only with the plan that was recorded. So the
// attempt is planned again as its release planned it, or it would be refused on every build from then on.
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { KEY, CASES, specOf, platformOf, languagesOf, contentWrites, replay, requestLine, LATER_MS } = require('../helpers/older-dashboard-attempts.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

// Later than the recording by as much as the recorder let its own next build be (older-dashboard-attempts.js LATER_MS), however new the fixture is.
mock.timers.enable({ apis: ['Date'], now: Date.now() + LATER_MS });

const RECORDED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'older-dashboard-attempts.json.gz'))));

async function goOn(left, { languages, more, authorize }, { unreadable = false } = {}) {
  const dir = makeTempDir('older-attempt-');
  for (const [name, text] of Object.entries(left.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const wire = createManagedWire({ platform: platformOf(languages) });
  await replay(wire, left.writes);
  const build = async (can = !unreadable) => {
    const at = wire.log.length;
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workspaceDir: dir });
    let stop = null;
    try {
      await runSdkBuild(specOf(more), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => { if (!can) throw new Error('not now'); return languagesOf(languages); }, ...authorize });
    } catch (e) { stop = String(e.message).split('\n')[0]; }
    return { stop, log: wire.log.slice(at) };
  };
  const group = () => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: specOf().app.uniqueName, solutionUniqueName: specOf().solution.uniqueName }).readGroup('dashboard', KEY);
  return { wire, build, group };
}

for (const [release, cases] of Object.entries(RECORDED)) {
  for (const [name, c] of Object.entries(CASES)) {
    const left = cases[name];
    test(`${release}, ${name}: this release does with it what 2.31.1 does`, async () => {
      const env = await goOn(left, c);
      const { stop, log } = await env.build();
      assert.equal(stop, left.next.stop);
      assert.deepEqual(log.map(requestLine), left.next.requests);
      assert.deepEqual(contentWrites(log), left.next.writes);
      if (stop) return;
      assert.ok(env.group().committed && !env.group().pending, 'the dashboard is proved and nothing of the attempt is left');
      const again = await env.build();
      assert.deepEqual([again.stop, contentWrites(again.log)], [null, []], 'and the next build leaves it alone');
    });
  }
}

test('with the installed languages unreadable a recorded create is not sent in fewer languages than planned: the build stops, and the next one sends it', async () => {
  const name = 'the create was refused before it started, two languages';
  const env = await goOn(RECORDED['2.31.1'][name], CASES[name], { unreadable: true });
  const { stop, log } = await env.build();
  assert.match(stop, /languages of the environment could not be read/);
  assert.deepEqual(contentWrites(log), []);
  const next = await env.build(true);
  assert.equal(next.stop, null);
  assert.deepEqual(contentWrites(next.log), [RECORDED['2.31.1'][name].sent]);
});
