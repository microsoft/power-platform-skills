'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The writer's page-checks, app-shell and plan parts (engine/build/writer/) run where the hosting worker runs the engine. Proofs:
//   - bundled the way a host bundles the engine and loaded in the hosted realm, the three reach for nothing the realm does not offer —
//     the bare loader would also run a module the bundler refuses, so passing in bare V8 alone is not enough;
//   - the plan, loaded with its whole engine closure in a bare V8 context and in the hosted realm, says for every spec of the plan's
//     golden (writer-plan-golden.test.js) exactly what the copy Node loads says: the same plan items, live states, reads and warnings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
const { planVectorsText } = require('../../../engine/tests/helpers/writer-plan-vectors.js');
const { migrateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { readGoldenText } = require('../helpers/golden-text.js');

const PARTS = { pageChecks: 'build/writer/page-checks.js', appShell: 'build/writer/app-shell.js', plan: 'build/writer/plan.js' };
const SPEC = 'contract/app-spec.js';
const specsText = JSON.stringify(JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'writer-plan-specs.json'), 'utf8')));
const golden = readGoldenText(path.join(SORTED_TESTS_DIR, 'golden', 'writer-plan-vectors.json'));
const nodePlan = require(`../../../../../../plugins/model-apps/engine/${PARTS.plan}`);

test('the page-checks, app-shell and plan parts bundle and load in the hosted realm, reaching for nothing it does not offer', () => {
  const { engine, trespass } = createHostedRealm({ entries: PARTS });
  for (const [name, rel] of Object.entries(PARTS)) {
    assert.deepStrictEqual(Object.keys(engine[name]).sort(), Object.keys(require(`../../../../../../plugins/model-apps/engine/${rel}`)).sort(), name);
  }
  assert.deepStrictEqual(trespass(), []);
});

test('the build plan in bare V8 says what it says on Node, for every spec of the golden', async () => {
  const onNode = await planVectorsText(nodePlan, migrateAppSpec, specsText);
  assert.equal(onNode, golden, 'the Node plan is the golden (writer-plan-golden.test.js pins it)');
  const { exports } = loadBare({ plan: PARTS.plan, spec: SPEC, vectors: 'tests/helpers/writer-plan-vectors.js' });
  const bare = await exports.vectors.planVectorsText(exports.plan, exports.spec.migrateAppSpec, specsText);
  assert.equal(typeof bare, 'string');
  assert.equal(bare, onNode);
});

test('the build plan in the hosted realm says what it says on Node, for every spec of the golden', async () => {
  const { engine, helpers, trespass } = createHostedRealm({ entries: { plan: PARTS.plan, spec: SPEC }, helpers: { vectors: 'writer-plan-vectors.js' } });
  const hosted = await helpers.vectors.planVectorsText(engine.plan, engine.spec.migrateAppSpec, specsText);
  assert.equal(hosted, golden);
  assert.deepStrictEqual(trespass(), []);
});
