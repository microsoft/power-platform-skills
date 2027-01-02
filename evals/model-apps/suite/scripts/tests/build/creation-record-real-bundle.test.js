'use strict'; // @test area=build layer=root kind=behaviour
// The solution's creation record over the REAL vendored SDK and the stateful fake Dataverse the lifecycle tests share: a build writes down
// what the environment then holds as made by it, and a build that makes nothing sends nothing for it and leaves it alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('../helpers/lifecycle-harness.js');

const table = (name) => ({ schemaName: `contoso_${name}`, displayName: name, pluralName: `${name}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] });
const specOf = (app, tables, more = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoRecord', displayName: 'Contoso Record', publisherPrefix: 'contoso' },
  app: { name: app, description: 'An app.' },
  entities: tables,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Tables', subAreas: tables.map((t) => ({ entity: t.schemaName.toLowerCase() })) }] }] },
  ...more,
});
const lookup = { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } };
const first = specOf('First', [table('project')]);
const grown = specOf('First', [table('project'), table('task')], { relationships: [lookup] });
const second = specOf('Second', [table('project'), table('note')]);

const recordRows = (org) => org.creationRecords();
const forRecord = (org, from) => org.since(from).filter((r) => {
  const [row] = recordRows(org);
  return row && (r.path.includes(row.webresourceid) || (r.method === 'POST' && /^\/(webresourceset|PublishXml)/.test(r.path) && JSON.stringify(r.body || '').includes(row.webresourceid)));
}).map((r) => (r.path === '/PublishXml' ? 'publish' : r.method));

test('what builds of two apps made in one solution, each under its app; a rebuild sends nothing for it', async () => {
  const org = createLifecycleOrg({ webResourceLayers: true });
  const harness = createLifecycleHarness(org, makeTempDir('creation-record-'));
  const build = async (spec) => {
    const step = await harness.measure(() => harness.build(spec, { sampleData: false }));
    if (step.error) throw step.error;
    assert.equal(step.value.result.ok, true, JSON.stringify(step.value.result.error || step.value.result.errors));
    assert.deepEqual(step.unexpected, []);
    assert.deepEqual(step.value.warnings.filter((w) => /list of what/i.test(w)), []);
    return step;
  };
  const from = org.mark();
  await build(first);
  assert.deepEqual(forRecord(org, from), ['GET', 'POST'], 'at the end, and a create needs no publish');
  const sent = org.since(from).map((r) => `${r.method} ${r.path}`);
  assert.ok(sent.findIndex((r) => /^POST .*appmodules/.test(r)) < sent.findIndex((r) => r.includes(recordRows(org)[0].webresourceid)), 'nothing of it before the app is made');

  const again = await build(first);
  assert.deepEqual(forRecord(org, again.mark), [], 'nothing was made, so nothing is read or written');

  const more = await build(grown);
  assert.deepEqual(forRecord(org, more.mark), ['GET', 'GET', 'PATCH', 'publish', 'GET']);
  await build(second);

  const [row, ...others] = recordRows(org);
  assert.deepEqual(others, []);
  const members = org.find('solutioncomponents', (c) => c.objectid === row.webresourceid);
  assert.equal(members.length, 1, 'it is in the solution');
  const publishes = org.requests.filter((r) => r.path === '/PublishXml' && JSON.stringify(r.body).includes(row.webresourceid));
  assert.ok(publishes.length === 2 && publishes.every((r) => (JSON.stringify(r.body).match(/<\w+>\{?[0-9a-f-]{36}/g) || []).length === 1 && !/<entities>|<appmodules>/.test(JSON.stringify(r.body))), 'published once by each build that changed it, by itself');
  assert.ok(!org.requests.some((r) => /PublishAllXml/.test(r.path)));
  org.loseSaved('webresourceset', row.webresourceid);
  const appId = (name) => org.find('appmodules', (a) => a.name === name)[0].appmoduleid;
  const { entries } = JSON.parse(Buffer.from(recordRows(org)[0].content, 'base64').toString('utf8'));
  assert.deepEqual(entries.map((e) => [e.kind, e.name, e.app]), [
    ['table', 'contoso_project', appId('First')],
    ['app', 'contoso_first', appId('First')],
    ['table', 'contoso_task', appId('First')],
    ['lookup', entries[3].name, appId('First')],
    ['table', 'contoso_note', appId('Second')],
    ['app', 'contoso_second', appId('Second')],
  ], 'the table the second app only uses stays the first app\u2019s');
  assert.deepEqual([entries[3].table, entries[3].column], ['contoso_task', 'contoso_projectid']);
});

test('a record a build could not publish is brought up by the next build from its workspace, which makes nothing; the one after that sends nothing', async () => {
  const plain = createLifecycleOrg({ webResourceLayers: true });
  let refusing = false;
  const org = { ...plain, request: async (sent) => (refusing && /\/PublishXml$/.test(sent.url) && /<webresource>/.test(sent.body)
    ? { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Principal user is missing prvPublishCustomization privilege"}}' } : plain.request(sent)) };
  const harness = createLifecycleHarness(org, makeTempDir('creation-record-owed-'));  const build = async (spec) => {
    const step = await harness.measure(() => harness.build(spec, { sampleData: false }));
    if (step.error) throw step.error;
    assert.equal(step.value.result.ok, true, JSON.stringify(step.value.result.error || step.value.result.errors));
    return { sent: forRecord(org, step.mark), warnings: step.value.warnings.filter((w) => /list of what/i.test(w)) };
  };
  const kept = () => fs.readdirSync(harness.workspaceDir).filter((f) => f.startsWith('creation-record'));
  await build(first);
  assert.deepEqual(kept(), [], 'published, so nothing is owed');

  const [row] = recordRows(org);
  refusing = true;
  const more = await build(grown);
  assert.deepEqual([more.sent, more.warnings.length, kept().length], [['GET', 'GET', 'PATCH'], 1, 1]);
  assert.match(more.warnings[0], /publishing the list answered 403 0x80040220\): entries may be missing/);
  refusing = false;
  org.loseSaved('webresourceset', row.webresourceid);

  const next = await build(grown);
  assert.deepEqual([next.sent, next.warnings, kept()], [['GET', 'GET', 'PATCH', 'publish', 'GET'], [], []]);
  org.loseSaved('webresourceset', row.webresourceid);
  assert.match(Buffer.from(recordRows(org)[0].content, 'base64').toString('utf8'), /contoso_task/, 'it is what is published');
  assert.deepEqual((await build(grown)).sent, []);
});

test('a dashboard, a command button and a column visualization are in the list by their ids; a form, a view and a chart are not', async () => {
  const org = createLifecycleOrg({ webResourceLayers: true });
  // The organization does not keep a visualization's column, which the SDK finds it by: its rows are made and answered here.
  const ask = org.request.bind(org);
  org.request = async (req) => {
    const on = new URL(req.url).pathname.endsWith('/controlconfigurations');
    if (on && req.method === 'GET' && /expand=Attribute/.test(decodeURIComponent(req.url))) return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: org.find('controlconfigurations', () => true).map((row) => ({ ...row, Attribute: { name: 'Rating', logicalname: 'contoso_rating' } })) }) };
    if (!on || req.method !== 'POST') return ask(req);
    const { name, uniquename, metadatajson, entitylogicalname } = JSON.parse(req.body);
    org.seedRow('controlconfigurations', { name, uniquename, metadatajson, entitylogicalname, controlconfigurationid: 'cccccccc-0000-4000-8000-000000000001' });
    return { statusCode: 204, headers: { 'odata-entityid': `${req.url}(cccccccc-0000-4000-8000-000000000001)`, date: 'Thu, 01 Oct 2026 00:00:00 GMT' }, body: '' };
  };
  const harness = createLifecycleHarness(org, makeTempDir('creation-record-kinds-'));
  const spec = kitchenSinkSpec();
  spec.entities.find((one) => !one.existing).columns.push({ schemaName: 'contoso_rating', displayName: 'Rating', type: 'Integer', visualization: 'StarRating' });
  const { result } = await harness.build(spec, { authorize: KITCHEN_SINK_GRANT_KEYS });
  assert.equal(result.ok, true, JSON.stringify(result.error || result.errors));
  const { entries } = JSON.parse(Buffer.from(recordRows(org)[0].content, 'base64').toString('utf8'));
  const made = (kind) => entries.filter((entry) => entry.kind === kind);
  for (const [kind, set, key, mine, of] of [
    ['dashboard', 'systemforms', 'formid', (row) => row.type === 0, null],
    ['button', 'appactions', 'appactionid', () => true, 'contextvalue'],
    ['visualization', 'controlconfigurations', 'controlconfigurationid', () => true, 'entitylogicalname'],
  ]) {
    const rows = org.find(set, mine);
    assert.ok(rows.length, `the app has a ${kind}`);
    assert.deepEqual(made(kind).map((entry) => [entry.id, entry.table]).sort(), rows.map((row) => [row[key], of && row[of]]).sort(), kind);
    assert.ok(made(kind).every((entry) => entry.app && entry.answeredAt), `${kind}: with its app and the time of the answer`);
  }
  assert.deepEqual(['form', 'view', 'chart'].flatMap(made), []);
  const teardown = (await harness.teardown(spec)).result;
  assert.equal(teardown.ok, true, JSON.stringify(teardown.errors));
  assert.equal(teardown.offer, undefined, 'each is proved by the list');
  assert.equal(org.find('controlconfigurations', () => true).length, 0);
});

test('a download and a teardown neither name nor change the list: the one leaves it out of what it writes, the other reads it and leaves it behind, alone', async () => {
  const org = createLifecycleOrg({ webResourceLayers: true });
  const harness = createLifecycleHarness(org, makeTempDir('creation-record-after-'));
  const seed = org.inventory();
  const done = async (what) => { const step = await harness.measure(what); if (step.error) throw step.error; return step; };
  await done(() => harness.build(grown, { sampleData: false }));
  const [record] = org.creationRecords();
  const before = JSON.stringify(record);

  const out = makeTempDir('creation-record-download-');
  const download = await done(() => harness.download('contoso_first', out));
  const written = fs.readdirSync(out, { recursive: true }).map(String).filter((f) => /\.json$/.test(f));
  assert.ok(written.length > 0);
  for (const file of written) assert.doesNotMatch(fs.readFileSync(path.join(out, file), 'utf8'), /buildrecord/, file);
  const teardown = await done(() => harness.teardown(grown));
  for (const step of [download, teardown]) {
    const named = org.requests.slice(step.mark, step.end).filter((r) => r.path.includes(record.webresourceid)).map((r) => r.method);
    assert.deepEqual(named, step === teardown ? ['GET'] : [], 'a teardown reads what it proves (engine/teardown/creation-proof.js)');
    assert.doesNotMatch(JSON.stringify(step.value), /buildrecord/);
  }
  assert.deepEqual(org.creationRecords().map((r) => JSON.stringify(r)), [before], 'as the build left it');
  const after = org.inventory();
  const { publishers, ...rows } = after.rows;
  assert.deepEqual([after.tables, after.solutionComponents, rows.webresourceset, rows.solutions], [seed.tables, seed.solutionComponents, seed.rows.webresourceset, seed.rows.solutions], 'and everything else of the build is gone');
});

test('each entry has the time the service answered its create with, on the service\u2019s clock: of a table, a lookup, a link of two tables, a process flow and an app', async () => {
  // A process flow's create asks for the row: the service answers it 201 with the row and no OData-EntityId (`serviceRepresentation`, as measured live).
  const plain = createLifecycleOrg({ webResourceLayers: true, serviceRepresentation: true });
  const answers = new Map(); // what was created -> the second its create was answered
  let second = Date.UTC(2031, 0, 1);
  const org = { ...plain, request: async (sent) => {
    const answer = await plain.request(sent);
    second += 1000;
    const made = sent.method === 'POST' && answer.statusCode < 300 && /\/(EntityDefinitions|RelationshipDefinitions|workflows|appmodules)(?:\?|$)/.exec(sent.url);
    if (made) answers.set(`${made[1]} ${answers.size}`, new Date(second).toISOString());
    return { ...answer, headers: { ...answer.headers, date: new Date(second).toUTCString() } };
  } };
  const harness = createLifecycleHarness(org, makeTempDir('creation-record-time-'));
  const spec = { ...grown, relationships: [lookup, { type: 'ManyToMany', entity1: 'contoso_project', entity2: 'contoso_task', schemaName: 'contoso_project_task' }],
    businessProcessFlows: [{ name: 'Task flow', entity: 'contoso_task', stages: [{ name: 'Plan', steps: [{ name: 'Name', field: 'contoso_name' }] }, { name: 'Do', steps: [{ name: 'Name', field: 'contoso_name' }] }] }] };
  const step = await harness.measure(() => harness.build(spec, { sampleData: false }));
  if (step.error) throw step.error;
  assert.equal(step.value.result.ok, true, JSON.stringify(step.value.result.error || step.value.result.errors || step.unexpected));
  const { entries } = JSON.parse(Buffer.from(org.creationRecords()[0].content, 'base64').toString('utf8'));
  assert.deepEqual(entries.map((e) => e.kind).sort(), ['app', 'flow', 'lookup', 'many-to-many', 'table', 'table']);
  assert.deepEqual(entries.map((e) => [e.kind, e.answeredAt]), entries.map((e) => [e.kind, [...answers.values()].find((at) => at === e.answeredAt)]), 'each the answer of a create');
  assert.equal(new Set(entries.map((e) => e.answeredAt)).size, entries.length, 'and each its own');
});
