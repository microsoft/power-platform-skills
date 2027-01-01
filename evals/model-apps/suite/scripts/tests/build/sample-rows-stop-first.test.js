'use strict'; // @test area=build layer=root kind=behaviour
// Sample rows the sample-data step is certain to stop at, by what the App Spec says and the tables' own lookups: a status reason the table does not declare,
// and a parent whose rows are added later. The build stops before its first write and names them all;
// it used to stop after the tables were made. Where a build finishes - a row that is there already, rows that are left out - it still does, and asks
// for nothing it did not ask for before. Real SDK, client and build over the stateful fake environment.

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { PHASES, STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');

const table = (schemaName, more = {}) => ({ schemaName, displayName: schemaName, pluralName: `${schemaName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }], ...more });
const reasons = { statusReasons: [{ label: 'In Review', state: 'Active' }, { label: 'Closed early', state: 'Inactive' }] };
const lookup = (referenced, referencing, schemaName) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName, displayName: 'Above' } });
const below = (entity, name) => ({ $parent: { entity, match: { contoso_name: name } } });
const specOf = (sampleData, relationships = []) => ({
  schemaVersion: 2, solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' },
  entities: [table('contoso_log', reasons), table('contoso_entry')], relationships, sampleData,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const CIRCLE = [lookup('contoso_log', 'contoso_entry', 'contoso_LogId'), lookup('contoso_entry', 'contoso_log', 'contoso_EntryId')];
const RUNS = { 'a full build': PHASES, '--stage data': STAGES.data };
const world = () => { const org = createLifecycleOrg(); return { org, harness: createLifecycleHarness(org, makeTempDir('rows-stop-')) }; };
const writesOf = (org, from = 0) => org.requests.slice(from).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
const run = async (harness, spec, phases = STAGES.data) => { try { return (await harness.build(spec, { phases, verify: false, publish: phases === PHASES })).result; } catch (error) { return error; } };
const saidBy = (stopped) => String(stopped.message || stopped.error || JSON.stringify(stopped));

const STOPS = {
  'a status reason the table does not declare': [specOf({ contoso_log: [{ contoso_name: 'A' }, { contoso_name: 'B', statusReason: 'in review' }] }), /sampleData\['contoso_log'\]\[1\]: 'in review' is none of the status reasons contoso_log declares \('In Review', 'Closed early'\)/],
  'an undeclared reason on a row without a key, in a table of its own': [specOf({ contoso_log: [{ contoso_note: 'x', statusReason: 'Typo' }] }), /sampleData\['contoso_log'\]\[0\]: 'Typo' is none of the status reasons contoso_log declares/],
  'a parent whose rows are added later': [specOf({ contoso_log: [{ contoso_name: 'A', ...below('contoso_entry', 'E') }], contoso_entry: [{ contoso_name: 'E' }] }, CIRCLE), /sampleData\['contoso_log'\]\[0\]: its parent is a sample row of contoso_entry, whose rows are added after those of contoso_log/],
};
for (const [name, [spec, said]] of Object.entries(STOPS)) {
  for (const [how, phases] of Object.entries(RUNS)) {
    test(`${how} stops before its first write at ${name}`, { timeout: 240000 }, async () => {
      const { org, harness } = world();
      const stopped = await run(harness, spec, phases);
      assert.equal(stopped.code, 'sample-rows-refused', saidBy(stopped));
      assert.match(saidBy(stopped), said);
      assert.match(saidBy(stopped), /Nothing was written/);
      assert.deepEqual(writesOf(org), []);
    });
  }
}

test('every such row is named at once, and the dry run, which looks at no row, says that it is not certain', { timeout: 240000 }, async () => {
  const { org, harness } = world();
  const spec = specOf({ contoso_log: [{ contoso_name: 'A', statusReason: 'Nope', ...below('contoso_entry', 'E') }, { contoso_name: 'B', statusReason: 'Other' }, { contoso_name: 'C', statusReason: 'Nope' }], contoso_entry: [{ contoso_name: 'E' }] }, CIRCLE);
  const said = saidBy(await run(harness, spec));
  assert.deepEqual([...said.matchAll(/sampleData\['contoso_log'\]\[(\d)\]: (\S+ \S+)/g)].map((m) => [m[1], m[2]]), [['0', "'Nope' is"], ['1', "'Other' is"], ['0', 'its parent']], said);
  assert.match(said, /The same goes for row 2/);
  const { result } = await harness.build(spec, { apply: false, verify: false });
  const line = result.planItems.find((p) => p.phase === 'sample-data' && p.label.includes('contoso_log'));
  assert.deepEqual([line.state, line.wouldHalt], ['unknown', undefined]);
  assert.match(line.stateWhy, /^an apply that has to add these rows stops at them, and this plan did not look whether they are there: .*'Nope'.*'Other'.*its parent/s);
  assert.deepEqual(writesOf(org), []);
});

// The environment with a log that has no key and an entry below it, as an earlier build left them. `answers`: what the definition of the log is answered, once each, before the real one.
async function pairThere(answers) {
  const { org, harness } = world();
  const rows = (log, entry) => specOf({ contoso_log: [{ contoso_note: 'x', ...log }], contoso_entry: [{ contoso_name: 'E', ...entry, ...({ $parent: { entity: 'contoso_log', match: { contoso_note: 'x' } } }) }] }, [CIRCLE[0]]);
  const first = await run(harness, rows({}, {}), PHASES);
  assert.equal(first.ok, true, saidBy(first));
  const { request } = org;
  const left = [...answers];
  org.request = async (req) => (req.method === 'GET' && /\/EntityDefinitions\(LogicalName='contoso_log'\)\?/.test(decodeURIComponent(req.url)) && left.length ? left.shift() : request(req));
  return { org, left, rows, harness: createLifecycleHarness(org, makeTempDir('rows-stop-')) };
}
const NOT_THERE = { statusCode: 404, headers: {}, body: '{"error":{"code":"0x80060888","message":"does not exist"}}' };

test('a table that reads as missing for a moment refuses nothing: its rows are left out and those below are there, as 2.31.1 has it', { timeout: 240000 }, async () => {
  for (const answers of [[], [NOT_THERE], [NOT_THERE, NOT_THERE]]) {
    const { left, rows, harness } = await pairThere(answers);
    const done = await run(harness, rows({ statusReason: 'Nope' }, {}), PHASES);
    assert.equal(done.ok, true, `${answers.length}: ${saidBy(done)}`);
    assert.equal(left.length, 0);
  }
});

test('a table whose answer is unsure leaves out its own rows and those below them, and the others are judged', { timeout: 240000 }, async () => {
  const { org, rows, harness } = await pairThere([NOT_THERE]);
  // The unsure log and the entry below it have a reason nobody declared as well, which may never be looked at: only the other tables' are named.
  const spec = rows({ statusReason: 'Nope' }, { statusReason: 'Nope' });
  spec.entities.push(table('contoso_memo'), table('contoso_page'));
  spec.relationships.push(lookup('contoso_memo', 'contoso_page', 'contoso_MemoId'));
  Object.assign(spec.sampleData, { contoso_memo: [{ contoso_note: 'm', statusReason: 'Typo' }], contoso_page: [{ contoso_name: 'P', statusReason: 'Typo', $parent: { entity: 'contoso_memo', match: { contoso_note: 'm' } } }] });
  const from = org.requests.length;
  const stopped = await run(harness, spec, PHASES);
  assert.equal(stopped.code, 'sample-rows-refused', saidBy(stopped));
  assert.deepEqual([...saidBy(stopped).matchAll(/sampleData\['(\w+)'\]/g)].map((m) => m[1]), ['contoso_memo', 'contoso_page'], saidBy(stopped));
  assert.deepEqual(writesOf(org, from), []);
  // The same with the new table alone, which no row refers to.
  delete spec.sampleData.contoso_page;
  const again = await pairThere([NOT_THERE]);
  const alone = await run(again.harness, spec, PHASES);
  assert.deepEqual([alone.code, [...saidBy(alone).matchAll(/sampleData\['(\w+)'\]/g)].map((m) => m[1])], ['sample-rows-refused', ['contoso_memo']], saidBy(alone));
});

test('rows an apply does not come to stop nothing, and the plan does not say that they do', { timeout: 240000 }, async () => {
  const { rows, harness } = await pairThere([]);
  const spec = rows({}, { statusReason: 'Nope' });
  const { result } = await harness.build(spec, { apply: false, verify: false });
  const line = result.planItems.find((p) => p.phase === 'sample-data' && p.label.includes('contoso_entry'));
  assert.deepEqual([line.state, line.wouldHalt], ['unknown', undefined]);
  const done = await run(harness, spec, PHASES);
  assert.equal(done.ok, true, saidBy(done));
});

test('a build that finishes still does: a row with a declared reason, whatever its state, rows without a key that are left out, and no more requests than the same rows without the reason', { timeout: 240000 }, async () => {
  const built = async (rows) => { const w = world(); assert.equal((await run(w.harness, specOf(rows), PHASES)).ok, true); return w; };
  // The row is there by its name, whatever its status is by now: it is not sent.
  const there = await built({ contoso_log: [{ contoso_name: 'A' }] });
  const counted = async (rows) => { const from = there.org.requests.length; const done = await run(there.harness, specOf(rows)); assert.equal(done.ok, true, saidBy(done)); return there.org.requests.length - from; };
  const plain = await counted({ contoso_log: [{ contoso_name: 'A' }] });
  assert.equal(await counted({ contoso_log: [{ contoso_name: 'A', statusReason: 'In Review' }] }), plain);
  // An inactive one is looked up first, the table and its rows (inactive-sample-rows.js); this look adds nothing to it.
  assert.equal(await counted({ contoso_log: [{ contoso_name: 'A', statusReason: 'Closed early' }] }), plain + 2);
  // Rows without a key, in a table that has rows: left out, so nothing of them is asked.
  const left = await built({ contoso_log: [{ contoso_note: 'x' }] });
  const done = await run(left.harness, specOf({ contoso_log: [{ contoso_note: 'y', statusReason: 'Nope' }] }));
  assert.equal(done.ok, true, saidBy(done));
});
