'use strict';
// The world the fenced-dispatch and journal-sequence tests share: the Web API fake with the journal's tables, an
// item table, a layered form with a published layer, and the plan entries the scenarios admit.

const { createFakeDataverseHttp, defineJournalTables, FAKE_API } = require('./fake-dataverse-http.js');
const { createDataverseRows } = require('../../journal/dataverse-rows.js');
const { createRunJournal } = require('../../journal/run-rows.js');
const { createFencedTransport } = require('../../journal/fenced-transport.js');

const ITEM_SET = 'cr0f_items';
const FORM = '11111111-1111-4111-8111-111111111111';
const id = (n) => `00000000-0000-4000-8000-${String(900000 + n).padStart(12, '0')}`;
const tick = () => new Promise((r) => setImmediate(r));
// The change set that carries an entry's own write (a publish is preceded by its own `publishing` mark).
const effectSet = (e) => (req) => Boolean(req.batch) && (e.class !== 'publish' || /^POST \S*\/Publish(All)?Xml HTTP/m.test(req.body));

const TABLES_THERE = [id(480), id(481)];
async function world(opts = {}) {
  const fake = createFakeDataverseHttp(opts);
  const tables = defineJournalTables(fake);
  fake.defineSet(ITEM_SET, { idField: 'cr0f_itemid', keys: { cr0f_k_item: ['cr0f_name'] } });
  fake.defineSet('EntityDefinitions', { idField: 'MetadataId', keys: { k_schema: ['SchemaName'] } });
  fake.defineSet('systemforms', { idField: 'formid', layered: true });
  fake.defineSet('appsettings', { idField: 'appsettingid' });
  fake.defineSet('GlobalOptionSetDefinitions', { idField: 'MetadataId', keys: { k_name: ['Name'] } });
  let n = 0;
  const batchIds = () => { n += 1; return `t${String(n).padStart(6, '0')}`; };
  const open = (runId, { http = fake.http, ...journalOptions } = {}) => {
    const rows = createDataverseRows({ http, apiUrl: FAKE_API, tables, batchIds });
    const journal = createRunJournal({ rows, runId, ...journalOptions });
    const transport = createFencedTransport({ inner: fake.http, journal, apiUrl: FAKE_API, batchIds });
    return { rows, journal, transport };
  };
  const items = () => fake.rows(ITEM_SET);
  const tablesMade = () => fake.rows('EntityDefinitions').filter((r) => !TABLES_THERE.includes(r.id));
  const published = () => fake.rows('systemforms', { published: true }).find((r) => r.id === FORM);
  const draft = () => fake.rows('systemforms').find((r) => r.id === FORM);
  // The tables that exist before any run: what an entry's set is checked against (its owning table).
  await fake.http.post(`${FAKE_API}/EntityDefinitions`, { MetadataId: TABLES_THERE[0], SchemaName: 'cr0f_item', LogicalName: 'cr0f_item', EntitySetName: ITEM_SET });
  await fake.http.post(`${FAKE_API}/EntityDefinitions`, { MetadataId: TABLES_THERE[1], SchemaName: 'cr0f_other', LogicalName: 'cr0f_other', EntitySetName: 'cr0f_others' });
  // A form with a published layer, made outside any run (the maker's existing form).
  await fake.http.post(`${FAKE_API}/systemforms`, { formid: FORM, name: 'Main', objecttypecode: 'cr0f_item', formxml: '<form v="0"/>' });
  await fake.http.post(`${FAKE_API}/PublishXml`, { ParameterXml: '<importexportxml><entities><entity>cr0f_item</entity></entities></importexportxml>' });
  return { fake, open, items, tablesMade, published, draft, tables };
}

const PUBLISH_BODY = { ParameterXml: '<importexportxml><entities><entity>cr0f_item</entity></entities></importexportxml>' };
const E = {
  row: (n, name = `item ${n}`) => ({ key: `row:${n}`, kind: 'row.create', op: 'create', class: 'transactional', request: { method: 'POST', path: `/${ITEM_SET}`, set: ITEM_SET, table: 'cr0f_item', idField: 'cr0f_itemid', id: id(n) }, body: { cr0f_itemid: id(n), cr0f_name: name } }),
  table: (schema, n = 500) => ({ key: `table:${schema}`, kind: 'table.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/EntityDefinitions', nameField: 'SchemaName', name: schema, idField: 'MetadataId', id: id(n) }, body: { MetadataId: id(n), SchemaName: schema } }),
  save: (v) => ({ key: `form:${FORM}:v${v}`, kind: 'form.update', op: 'update', class: 'transactional', request: { method: 'PATCH', path: `/systemforms(${FORM})`, table: 'cr0f_item', ifMatch: null }, body: { formxml: `<form v="${v}"/>` } }),
  // A choice: the service chooses its id; it is found again by its unique name.
  choice: (name) => ({ key: `choice:${name}`, kind: 'choice.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/GlobalOptionSetDefinitions', nameField: 'Name', name, idField: 'MetadataId' }, body: { Name: name } }),
  publish: () => ({ key: 'publish:cr0f_item', kind: 'publish', op: 'publish', class: 'publish', request: { method: 'POST', path: '/PublishXml' }, body: PUBLISH_BODY }),
};
// The plan a run is admitted with: each entry with the content it is sent with (the journal keeps only its digest).
const plan = (entries) => entries;
// A member of an SDK change set: entries sent together in one $batch are declared as one group at admission.
const G = (e, group = 'sdk') => ({ ...e, group });
const send = (t, e) => (e.request.method === 'PATCH' ? t.patch(`${FAKE_API}${e.request.path}`, e.body) : t.post(`${FAKE_API}${e.request.path}`, e.body));

async function admitted(w, runId, entries, { digest = 'd1', solution = 's1' } = {}) {
  const p = w.open(runId);
  await p.journal.admit({ digest, solution, entries: plan(entries) });
  return p;
}

module.exports = { ITEM_SET, FORM, PUBLISH_BODY, id, tick, effectSet, world, E, G, plan, send, admitted };
