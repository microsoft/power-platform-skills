'use strict'; // @test area=build layer=root kind=behaviour
// The engine route's one publication barrier: the write parts' own, which the root binds to the run's transport. The root hands it
// to the command as `publicationBarrier` (build-root.js) and, through each lease's seal, to the build body (engine/build/entry-pair.js), so
// the command's unchanged deps seam (build-model-app.js buildModelApp) loads the binding store's persisted holds into the very
// barrier that screens the run's publishes, and reports from it what the run withheld, as the root's own end does.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { appFolder, command } = require('../helpers/build-command-harness.js');
const { secureBuildRoot, ORG } = require('../helpers/secure-build-root.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
const { settleNet } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { createPublicationBarrier, describeWithheld } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const SPEC = Object.freeze({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Barrier Probe', uniqueName: 'contoso_barrierprobe' },
  entities: [{ schemaName: 'contoso_item', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});
const ITEM = Object.freeze({ type: 'table', table: 'contoso_item' });
const FORM = '11111111-1111-4111-8111-111111111111';
const PUBLISH = '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>';
const stop = (message) => new BuildHalt(message, { phase: 'publish', retry: RETRY.NEVER });

// One invocation through the command's deps seam as the command composes it on the engine route (build-model-app.js runBuildCommand):
// the root's engine deps, its `publicationBarrier` and its latch. `body(spec, opts)` is the build body each attempt runs on its lease;
// what the command warns is kept. The root is the real one over a loopback Dataverse, its write parts' barrier the one given.
async function invocation(folder, body, barrier) {
  const pair = entriesOver(async (spec, o) => body(spec, o)).createEngineEntry();
  const r = await secureBuildRoot({ managed: false, barrier, seal: pair.seal });
  const warned = [];
  const net = settleNet(r.built, { report: require('../../../../../../plugins/model-apps/scripts/host/keep-primary.js').reportToStderr });
  try {
    const deps = {
      log: () => {}, warn: (m) => warned.push(m),
      ...engineBuildDeps(r.built, pair.run, { opts: { checkCollisions: false }, disposed: () => {}, journal: net.closing(null), complete: net.complete }),
      publicationBarrier: r.built.publicationBarrier, latchBindingGroups: r.built.latchBindingGroups,
    };
    const error = await command(folder).cli.exports.buildModelApp(JSON.parse(JSON.stringify(SPEC)), {
      apply: true, maxRetries: 0, checkCollisions: false, env: ORG, appDir: folder.appDir, workspaceDir: folder.workspaceDir,
    }, deps).then(() => null, (e) => e);
    return { error, warned, built: r.built, posts: r.posts().map((p) => p.path) };
  } finally { await r.close().catch(() => {}); }
}

test('a hold an earlier run left in the binding store is loaded into the root\'s own barrier, which withholds this run\'s publish of its table unsent, and the final halt reports it as the root ends with it', async () => {
  const folder = appFolder(SPEC);
  const handed = [];
  // The earlier run: its attempt prepares a managed change of a form on contoso_item and stops before proving it, so the store keeps it pending.
  const first = createPublicationBarrier();
  const earlier = await invocation(folder, async (spec, o) => {
    handed.push(o.publicationBarrier);
    o.bindingGroups.store.prepareAttempt({ family: 'form', key: 'contoso_item/main', baseGeneration: null, root: { kind: 'form', key: 'contoso_item/main', id: FORM }, knownScopes: [ITEM], declarationSha256: 'e'.repeat(64) });
    throw stop('the earlier run stopped before proving its change');
  }, first);
  assert.match(String(earlier.error && earlier.error.message), /stopped before proving/);
  // This run: its body publishes contoso_item through the lease's SDK, over the root's transport, and then halts for good.
  const second = createPublicationBarrier();
  const answers = [];
  const now = await invocation(folder, async (spec, o) => {
    handed.push(o.publicationBarrier);
    answers.push(await o.provisionSdk.dataverse.post('/PublishXml', { ParameterXml: PUBLISH }).then((a) => (a && a.status) || 'answered', (e) => e.code || e.message));
    throw stop('this run stopped after its publish');
  }, second);
  assert.deepEqual(handed, [first, second], 'each run\'s body is handed its root\'s own barrier, the write parts\' one');
  assert.equal(earlier.built.publicationBarrier, first);
  assert.equal(now.built.publicationBarrier, second);
  assert.equal(now.posts.filter((p) => /PublishXml/.test(p)).length, 0, `the held table's publish never left: ${JSON.stringify(now.posts)} ${JSON.stringify(answers)}`);
  const withheld = second.withheld();
  assert.deepEqual(withheld.map((w) => w.table), ['contoso_item'], 'the earlier run\'s hold withholds the table');
  assert.deepEqual(now.built.withheld(), withheld, 'the root\'s end reports what the barrier withheld');
  assert.deepEqual(now.warned.filter((m) => withheld.some((w) => m === describeWithheld(w))), withheld.map(describeWithheld), `the final halt reports it: ${JSON.stringify(now.warned)}`);
});
