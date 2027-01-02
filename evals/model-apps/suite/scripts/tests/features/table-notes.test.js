'use strict'; // @test area=features layer=root kind=behaviour
// Notes on a table whose App Spec asks for them (`hasNotes: true`). Measured live: Dataverse drops `HasNotes: true` from a create without activities and says nothing, so the Timeline
// takes no note; the definition read back and sent again with it turns them on. They can never be turned off again.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute } = require('../helpers/direct-writer-route.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');

const PHASES = ['solution', 'data-model'];
const spec = (change = () => {}) => {
  const s = {
    solution: { uniqueName: 'Notes', displayName: 'Notes', publisherPrefix: 'new' },
    app: { name: 'Notes App', description: 'd' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets', hasNotes: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [{ schemaName: 'new_code', displayName: 'Code', type: 'Text' }] }],
  };
  change(s.entities[0], s);
  return s;
};
const plain = (e) => { delete e.hasNotes; };
/** `answer(req, res)` may replace an answer; `old` makes the table as 2.32.0 left it: created, without the notes. */
function environment({ answer } = {}) {
  const state = { answer };
  const r = directWriterRoute({ transport: (request) => async (req) => (state.answer && await state.answer(req)) || request(req) });
  const run = async (s, options = {}) => {
    const said = [];
    const events = [];
    const out = await r.apply(s, { phases: PHASES, emit: (e) => events.push(e), warn: (line) => said.push(line), ...options });
    assert.ok(out.result && out.result.ok, String((out.error || out.refusal || {}).message));
    return { ...out, said, steps: events.filter((e) => e.status !== 'start' && / notes |^notes /.test(` ${e.label}`)).map((e) => `${e.status} ${e.label}`), events };
  };
  const table = () => r.org.metadata.tables.get('new_ticket');
  return { ...r, state, run, table, old: async () => { await run(spec(plain)); assert.equal(table().HasNotes, false); } };
}
const puts = (run) => run.sent.filter((q) => q.method === 'PUT');
const reads = (run) => run.sent.filter((q) => q.method === 'GET');
const ON = 'new_ticket was there before this app';

test('a new table that asks for notes has them after the build, and keeps its labels', async () => {
  const e = environment();
  const first = await e.run(spec());
  assert.equal(e.table().HasNotes, true);
  assert.equal(e.table().HasActivities, false, 'activities, which nobody asked for, stay off');
  assert.equal(e.table().DisplayName.UserLocalizedLabel.Label, 'Ticket');
  const [put] = puts(first);
  assert.equal(puts(first).length, 1);
  assert.equal(put.path.replace(/^.*\/EntityDefinitions/, 'EntityDefinitions'), `EntityDefinitions(${e.table().MetadataId})`, 'addressed by the id it was read with');
  assert.deepEqual([first.said, first.steps], [[], ['ok notes new_ticket']]);
  const again = await e.run(spec());
  assert.deepEqual([puts(again).length, again.said, again.steps], [0, [], ['skip notes new_ticket (already on)']]);
});

test('a table that does not ask for notes costs no request and gets none', async () => {
  const asks = environment();
  const not = environment();
  const first = await not.run(spec(plain));
  assert.deepEqual([not.table().HasNotes, first.steps, puts(first)], [false, [], []]);
  assert.equal((await asks.run(spec())).sent.length - first.sent.length, 3, 'a new one that asks: its definition read, sent, and read back');
  const again = [await asks.run(spec()), await not.run(spec(plain))].map((run) => run.sent.length);
  assert.equal(again[0] - again[1], 1, 'a later build: one read');
});

test('a table an earlier build made without them gets them on the next build', async () => {
  const e = environment();
  await e.old();
  const next = await e.run(spec());
  assert.deepEqual([e.table().HasNotes, next.said, next.steps], [true, [], ['ok notes new_ticket']]);
});

for (const [name, change, s] of [
  ['the App Spec calls existing', () => {}, spec((t) => { t.existing = true; })],
  ['is older than the solution', (e) => { e.table().CreatedOn = '2026-09-30T23:59:59Z'; }, spec()],
  ['is managed', (e) => { e.table().IsManaged = true; }, spec()],
  ['the solution does not hold', (e) => { for (const [key, c] of [...e.org.rowsOf('solutioncomponents')]) if (c.data.componenttype === 1) e.org.rowsOf('solutioncomponents').delete(key); }, spec()],
  ['the solution holds without its parts, as one that was there gets when a build adds a column', (e) => { for (const c of e.org.rowsOf('solutioncomponents').values()) if (c.data.componenttype === 1) c.data.rootcomponentbehavior = 1; }, spec()],
]) {
  test(`a table that ${name} is named and not changed`, async () => {
    const e = environment();
    await e.old();
    change(e);
    const next = await e.run(s);
    assert.deepEqual([e.table().HasNotes, puts(next)], [false, []]);
    assert.equal(next.said.length, 1);
    assert.ok(next.said[0].includes(ON) && /never be turned off/.test(next.said[0]), next.said[0]);
  });
}

test('a question that is not answered turns nothing on, and the build goes on', async () => {
  for (const [path, words] of [[/EntityDefinitions\(LogicalName='new_ticket'\)\?\$select=[^&]*HasNotes/, /could not be read/], [/\/solutioncomponents\?/, /could not be told/]]) {
    const e = environment();
    await e.old();
    e.state.answer = (req) => (req.method === 'GET' && path.test(decodeURIComponent(req.url)) ? { statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: '0x80040220', message: 'no access' } }) } : null);
    const next = await e.run(spec());
    assert.deepEqual([e.table().HasNotes, puts(next)], [false, []]);
    assert.ok(next.said.length === 1 && words.test(next.said[0]), JSON.stringify(next.said));
  }
});

test('notes that are refused, or dropped again, are said, and the next build tries again', async () => {
  for (const reply of [{ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040203', message: 'not allowed here' } }) }, { statusCode: 204, headers: {}, body: '' }]) {
    const e = environment({ answer: (req) => (req.method === 'PUT' ? reply : null) });
    const first = await e.run(spec());
    assert.ok(first.said.length === 1 && /notes could not be turned on for table new_ticket.*the next build tries again/i.test(first.said[0]), JSON.stringify(first.said));
    assert.equal(e.table().HasNotes, false);
    e.state.answer = null;
    assert.deepEqual([(await e.run(spec())).said, e.table().HasNotes], [[], true]);
  }
});

test('the check of a built app says when a table has none of the notes it asks for, and reads nothing for one that does not ask', async () => {
  const check = async (s, notes, options) => {
    const asked = [];
    const read = { sitemapXml: async () => '', findTable: async (logical) => ({ logicalName: logical }), findColumns: async () => [{ logicalName: 'new_code', attributeType: 'String' }], tableNotes: async (logical) => { asked.push(logical); return notes; } };
    const r = await verifySpec({ entities: s.entities }, read, options);
    return { asked, notes: r.checks.filter((c) => c.kind === 'table-notes').map((c) => [c.present, c.detail]), unverified: (r.unverified || []).filter((u) => u.startsWith('table-notes')) };
  };
  assert.deepEqual(await check(spec(), true), { asked: ['new_ticket'], notes: [[true, '']], unverified: [] });
  assert.deepEqual((await check(spec(), false)).notes, [[false, 'hasNotes is true in the App Spec and the table has no notes, so the Timeline takes none']]);
  assert.equal((await check(spec(), undefined)).unverified.length, 1);
  assert.deepEqual((await check(spec(plain), false)).asked, []);
  assert.deepEqual((await check(spec(), false, { insideBuild: true })).asked, [], 'the build has read and said it');
});

test('the plan counts the step', async () => {
  const e = environment();
  const { events } = await e.run(spec());
  const [last] = events.slice(-1);
  assert.equal(last.n, last.total);
});
