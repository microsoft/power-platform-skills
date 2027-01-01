'use strict'; // @test area=build layer=root kind=behaviour
// A table the App Spec marks `existing: true` and the environment does not have. A download marks every table, and its spec builds them in another environment; nothing tells such a
// mark from a maker's own. So the build makes the table, as it always did, with a warning: a full build and `--stage data` alike. It is missing only when it was asked about
// again, and one that cannot be read is never made. Real SDK, client and build over the stateful fake environment.

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { PHASES, STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');

const table = (schemaName, more = {}) => ({ schemaName, displayName: schemaName, pluralName: `${schemaName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [], ...more });
const specOf = (entities, more = {}) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' }, entities,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_own', title: 'Own' }] }] }] }, ...more,
});
const GHOST = () => specOf([table('contoso_own'), table('contoso_ghost', { existing: true }), table('contoso_spook', { existing: true })]);
const THERE = () => specOf([table('contoso_own'), table('contoso_ghost'), table('contoso_spook')]);
const RUNS = { 'a full build': PHASES, '--stage data': STAGES.data };
const NOT_THERE = { statusCode: 404, headers: {}, body: '{"error":{"code":"0x80060888","message":"does not exist"}}' };
const REFUSED = { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"no"}}' };
// The environment as built before, whose definition of `logical` is answered by `answers`, one after the other, before the real one.
async function builtBefore(logical, answers) {
  const { org, harness } = world();
  assert.equal((await harness.build(THERE(), { verify: false })).result.ok, true);
  const { request } = org;
  const left = [...answers];
  org.request = async (req) => (req.method === 'GET' && decodeURIComponent(req.url).includes(`/EntityDefinitions(LogicalName='${logical}')?`) && left.length ? left.shift() : request(req));
  return { org, left, harness: createLifecycleHarness(org, makeTempDir('existing-table-')), mark: org.requests.length };
}
const world = () => { const org = createLifecycleOrg(); return { org, harness: createLifecycleHarness(org, makeTempDir('existing-table-')) }; };
const writesOf = (org) => org.requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
const readsOf = (org, logical) => org.requests.filter((r) => r.method === 'GET' && decodeURIComponent(r.path).startsWith(`/EntityDefinitions(LogicalName='${logical}')?$select=LogicalName,EntitySetName`));

const creates = (org, from = 0) => org.requests.slice(from).filter((r) => r.method === 'POST' && /^\/EntityDefinitions(\?|$)/.test(r.path)).length;
const build = async (harness, spec, phases) => { try { const { result, warnings: warned } = await harness.build(spec, { phases, verify: false, publish: phases === PHASES }); return { result, warned }; } catch (error) { return { error }; } };

for (const [name, phases] of Object.entries(RUNS)) {
  test(`${name} makes tables marked existing that are not there, and says so once, of a maker's own spec as of a downloaded one`, { timeout: 240000 }, async () => {
    for (const more of [{}, { descriptionInventory: {} }]) {
      const { org, harness } = world();
      const { result, warned, error } = await build(harness, { ...GHOST(), ...more }, phases);
      assert.equal(result && result.ok, true, String(error || JSON.stringify(result.errors)));
      assert.deepEqual(Object.keys(result.created.entities).sort(), ['contoso_ghost', 'contoso_own', 'contoso_spook']);
      const said = warned.filter((line) => /"existing": true/.test(line));
      assert.equal(said.length, 1);
      assert.match(said[0], /^contoso_ghost and contoso_spook are marked "existing": true in the App Spec and are not in this environment\. The build makes them/);
    }
  });
}

test('where the tables are there, nothing is said and each is asked about once, as before', { timeout: 240000 }, async () => {
  for (const phases of Object.values(RUNS)) {
    const { org, harness, mark } = await builtBefore('contoso_ghost', []);
    const { result, warned } = await build(harness, GHOST(), phases);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual([warned.filter((line) => /existing/.test(line)), creates(org, mark)], [[], 0]);
    assert.deepEqual(['contoso_own', 'contoso_ghost', 'contoso_spook'].map((logical) => readsOf({ requests: org.requests.slice(mark) }, logical).length), [1, 1, 1]);
  }
});

test('a table that reads as missing for a moment is asked about again and used; one that cannot be read is said to be unreadable, and nothing is made', { timeout: 240000 }, async () => {
  for (const answers of [[NOT_THERE], [NOT_THERE, NOT_THERE], [NOT_THERE, REFUSED], [NOT_THERE, REFUSED, NOT_THERE], [REFUSED, NOT_THERE, NOT_THERE]]) {
    const { org, harness, mark, left } = await builtBefore('contoso_ghost', answers);
    const { result, warned, error } = await build(harness, GHOST(), STAGES.data);
    const is = JSON.stringify(answers.map((a) => a.statusCode));
    assert.equal(result && result.ok, true, `${is}: ${error || JSON.stringify(result.errors)}`);
    assert.deepEqual([warned.filter((line) => /"existing": true/.test(line)), creates(org, mark)], [[], 0], is);
    assert.ok(left.length < answers.length);
  }
  for (const answers of [[NOT_THERE, NOT_THERE, REFUSED], [NOT_THERE, REFUSED, REFUSED]]) {
    const { org, harness, mark } = await builtBefore('contoso_ghost', answers);
    const { error } = await build(harness, GHOST(), STAGES.data);
    assert.equal(error && error.code, 'table-probe-inconclusive', String(error));
    assert.match(error.message, /could not read whether contoso_ghost is in this environment \(HTTP 403\)\. .*makes nothing in its place/);
    assert.equal(creates(org, mark), 0);
  }
});

test('the dry run looked once, and says that a build asks again', { timeout: 240000 }, async () => {
  const { org, harness } = world();
  const { result, warnings: warned } = await harness.build(GHOST(), { apply: false, verify: false });
  assert.deepEqual(result.planItems.filter((p) => /^table /.test(p.label)).map((p) => p.state), ['create', 'create', 'create']);
  assert.match(warned.filter((line) => /existing/.test(line)).join('\n'), /^contoso_ghost and contoso_spook: marked "existing": true .* A build asks again, and makes those where they are still not there\.$/);
  assert.deepEqual(writesOf(org), []);
});
