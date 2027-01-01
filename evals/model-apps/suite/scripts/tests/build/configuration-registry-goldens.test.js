'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The two configuration registries a build keeps by object identity — the protected body's creation adapter and the create writer's
// bridge — answer as they did before their logic moved into the engine. The vectors (helpers/configuration-registry-vectors.js) were run
// on the library modules as they were before, and fixtures/configuration-registry-goldens.json is what they answered. Here they run
// again over the library bindings every importer still requires, and in a bare V8 realm over the engine halves, and each answer must
// be that fixture byte for byte.
//
// `node scripts/tests/build/configuration-registry-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE,
// before the change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../helpers/configuration-registry-vectors.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'configuration-registry-goldens.json');

async function nodeAnswers() {
  const { childSdk } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-child-sdk.js');
  const { exactEditOf } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-exact-edit.js');
  return {
    bodyCreates: await V.bodyCreatesVectors(require('../../../../../../plugins/model-apps/scripts/host/configuration-body-creates.js')),
    bridge: V.bridgeVectors(require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bridge.js')),
    // The edge groups were recorded later, from the same modules as they were before their logic moved (the two registries before
    // their split, the child SDK and the exact edit before their move), and appended to the fixture.
    bodyCreatesEdges: await V.bodyCreatesEdgeVectors(require('../../../../../../plugins/model-apps/scripts/host/configuration-body-creates.js')),
    bridgeEdges: V.bridgeEdgeVectors(require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bridge.js')),
    childAndEdit: await V.childAndEditVectors(childSdk, exactEditOf),
  };
}

if (process.argv.includes('--write')) {
  nodeAnswers().then((answers) => {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, JSON.parse(v)])), null, 1)}\n`);
    process.stdout.write(`wrote ${path.basename(FIXTURE)}\n`);
  });
} else {
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const same = (group, answer) => assert.deepStrictEqual(JSON.parse(answer), golden[group], group);

  test('Node: the library registries answer as they did before their logic moved', async () => {
    const answers = await nodeAnswers();
    assert.deepStrictEqual(Object.keys(answers).sort(), Object.keys(golden).sort());
    for (const [group, answer] of Object.entries(answers)) same(group, answer);
  });

  // The engine halves, bundled and run in the strict realm a hosting worker's V8 is: each makes its own table there and answers the
  // goldens, reaching for nothing the realm does not offer. The other two configuration modules moved beside them hold no table; they
  // are called there too, over their own vectors.
  test('hosted V8: the engine halves answer the goldens with a table of their own', async () => {
    const { realm, engine, trespass } = createHostedRealm({
      entries: {
        bodyCreates: 'features/configuration/configuration-body-creates.js',
        bridge: 'features/configuration/configuration-create-bridge.js',
        childSdk: 'features/configuration/configuration-child-sdk.js',
        exactEdit: 'features/configuration/configuration-exact-edit.js',
      },
    });
    const run = (fn, ...args) => realm.evaluate(`(${fn})`, { filename: 'configuration-registry-vectors.js', owner: 'harness' })(...args);
    const bind = (source) => realm.evaluate(`(${source})`, { filename: 'configuration-registry-binding.js', owner: 'harness' });
    const bodyCreates = bind('function (E) { var t = E.createBodyCreates(); return { familyAnswer: E.familyAnswer, bindBodyCreates: t.bindBodyCreates, bodyCreatesOf: t.bodyCreatesOf }; }')(engine.bodyCreates);
    same('bodyCreates', await run(V.bodyCreatesVectors, bodyCreates));
    same('bodyCreatesEdges', await run(V.bodyCreatesEdgeVectors, bind('function (E) { var t = E.createBodyCreates(); return { familyAnswer: E.familyAnswer, bindBodyCreates: t.bindBodyCreates, bodyCreatesOf: t.bodyCreatesOf }; }')(engine.bodyCreates)));
    same('bridge', run(V.bridgeVectors, bind('function (E) { return E.createConfigurationCreateBridges(); }')(engine.bridge)));
    same('bridgeEdges', run(V.bridgeEdgeVectors, bind('function (E) { return E.createConfigurationCreateBridges(); }')(engine.bridge)));
    same('childAndEdit', await run(V.childAndEditVectors, engine.childSdk.childSdk, engine.exactEdit.exactEditOf));
    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });

  // Each table belongs to the one factory call that made it: a context bound in one is unknown to another.
  test('each factory call makes its own table', () => {
    const { createBodyCreates } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-body-creates.js');
    const { createConfigurationCreateBridges } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-bridge.js');
    const [a, b] = [createBodyCreates(), createBodyCreates()];
    const ctx = {};
    a.bindBodyCreates(ctx, undefined);
    assert.notStrictEqual(a.bodyCreatesOf(ctx), null);
    assert.strictEqual(b.bodyCreatesOf(ctx), null);
    assert.doesNotThrow(() => b.bindBodyCreates(ctx, undefined), 'binding in another table is not a second binding');
    const [x, y] = [createConfigurationCreateBridges(), createConfigurationCreateBridges()];
    const sdk = {};
    x.attachConfigurationCreateBridge(sdk, { httpClient: { post() {} }, apiUrl: () => '' });
    assert.notStrictEqual(x.configurationCreateBridgeOf(sdk), null);
    assert.strictEqual(y.configurationCreateBridgeOf(sdk), null);
  });
}
