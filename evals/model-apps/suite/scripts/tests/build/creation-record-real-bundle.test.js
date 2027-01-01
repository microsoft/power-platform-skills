'use strict'; // @test area=build layer=root kind=behaviour
// The solution's creation record over the REAL vendored SDK and the stateful fake Dataverse the lifecycle tests share: a build writes down
// what the environment then holds as made by it, and a build that makes nothing sends nothing for it and leaves it alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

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

const recordRows = (org) => org.find('webresourceset', (w) => /_buildrecord_/.test(w.name));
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
  assert.deepEqual(forRecord(org, from), ['GET', 'POST', 'GET', 'GET', 'PATCH', 'GET', 'GET', 'PATCH', 'publish', 'GET'], 'after the tables, right before the app, and at the end');

  const again = await build(first);
  assert.deepEqual(forRecord(org, again.mark), [], 'nothing was made, so nothing is read or written');

  const more = await build(grown);
  assert.deepEqual(forRecord(org, more.mark), ['GET', 'GET', 'PATCH', 'GET', 'GET', 'publish', 'GET'], 'the app is known from the start');
  await build(second);

  const [row, ...others] = recordRows(org);
  assert.deepEqual(others, []);
  const members = org.find('solutioncomponents', (c) => c.objectid === row.webresourceid);
  assert.equal(members.length, 1, 'it is in the solution');
  const publishes = org.requests.filter((r) => r.path === '/PublishXml' && JSON.stringify(r.body).includes(row.webresourceid));
  assert.ok(publishes.length === 3 && publishes.every((r) => (JSON.stringify(r.body).match(/<\w+>\{?[0-9a-f-]{36}/g) || []).length === 1 && !/<entities>|<appmodules>/.test(JSON.stringify(r.body))), 'published once a build that wrote it, by itself');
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
