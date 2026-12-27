'use strict';
// What the build writer's data-model phase (engine/build/writer/data-model.js) followed by its charts phase, the charts phase alone
// (engine/build/writer/charts.js, with view-defs.js's chartDef) and the sample-data phase
// (engine/build/writer/sample-data.js, with field-security-steps.js's check of the seeded secured columns) send, say and answer over
// a few scenarios: two tables made with their relationship and then their two charts (once with the lag of a table just made), a
// chart created and one that exists with another description, a description write the service refuses, sample rows seeded after
// their secured column is read as secured, the seed refused because a seeded secured column is not secured, and the seed refused,
// before any row is sent, because one customer has no key a re-run could match it by.
//
// The client is STRICT: a scenario declares every call it expects, in order and with its answer, before the phase runs, and a call
// that was not declared next is refused and recorded — so the two realms are held to the same requests, not just the same answers.
// Written to run in Node AND in a hosted realm (helpers/hosted-realm.js): the modules under test are handed in, and it requires only
// the helper loaded before it. Every answer is plain data, so the two realms' answers compare as JSON text.
const { plain, environment, serviceError } = require('./entity-provision-vectors.js');

const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const thrown = (err) => ({ threw: plain(err) });

// The provisioning client and the SDK the phases are handed, over one list of declared calls: `declare(name, answer)` queues a call
// and the function that answers it (its arguments in; a value out, or a throw).
function declaredClient(io) {
  const declared = [];
  const send = async (name, args) => {
    const next = declared[0];
    if (!next || next.name !== name) {
      io.undeclared.push([name, ...args.map((a) => plain(a))]);
      throw new Error(`undeclared send: ${name}${next ? ` (declared next: ${next.name})` : ''}`);
    }
    declared.shift();
    io.sent.push([name, ...args.map((a) => plain(a))]);
    return next.answer(...args);
  };
  const method = (name) => (...args) => send(name, args);
  const provision = {
    findArtifact: method('findArtifact'),
    createArtifact: method('createArtifact'),
    pushArtifact: method('pushArtifact'),
    addSolutionComponent: method('addSolutionComponent'),
    fetchArtifact: method('fetchArtifact'),
    getArtifact: method('getArtifact'),
    updateRecord: method('updateRecord'),
    dataverse: { get: method('dataverse.get') },
  };
  const sdk = { withTransport() { return this; }, seedRecordGraph: method('seedRecordGraph') };
  return {
    provision,
    sdk,
    declare: (name, answer) => { declared.push({ name, answer }); },
    left: () => declared.map((d) => d.name),
  };
}

const io = () => ({ sent: [], undeclared: [], events: [], warnings: [], lines: [], notes: [] });

const tablesSpec = ({ secured = false, keyless = false } = {}) => ({
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [
    { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [
        { schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', options: ['Basic', 'Pro'] },
        ...(secured ? [{ schemaName: 'contoso_creditlimit', displayName: 'Credit limit', type: 'Text', maxLength: 100, isSecured: true }] : []),
      ] },
    { schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_priority', displayName: 'Priority', type: 'Choice', options: ['Low', 'High'] }] },
  ],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_customer', referencing: 'contoso_ticket', lookup: { schemaName: 'contoso_CustomerId', displayName: 'Customer' } }],
  charts: [
    { entity: 'contoso_ticket', name: 'Tickets by priority', chartType: 'column', groupBy: 'contoso_priority', description: 'How many tickets each priority holds.' },
    { entity: 'contoso_customer', name: 'Customers by tier', chartType: 'pie', groupBy: 'contoso_tier', description: 'Customers per tier.' },
  ],
  sampleData: {
    // `keyless`: the second customer has no name, so a later build could not match it: the phase asks whether the table is empty first.
    contoso_customer: [{ contoso_name: 'Fabrikam', contoso_tier: 'Pro', ...(secured ? { contoso_creditlimit: '5000' } : {}) }, { ...(keyless ? {} : { contoso_name: 'Northwind' }), contoso_tier: 'Basic' }],
    contoso_ticket: [{ contoso_name: 'T1', contoso_priority: 'High', $parent: { entity: 'contoso_customer', match: { contoso_name: 'Fabrikam' } } }],
  },
});

const DATA_MODEL = {
  entities: {
    contoso_customer: { logicalName: 'contoso_customer', entitySetName: 'contoso_customers' },
    contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' },
  },
  statusReasonValues: {},
};

// One charts phase over the declared calls: the first chart is new, the second exists with `existing` as its description.
async function chartsRun({ charts, makeRunner }, { existing, refuseDescription = false }) {
  const out = io();
  const client = declaredClient(out);
  client.declare('findArtifact', () => null);
  client.declare('createArtifact', (type, def) => ({ id: 'workspace-chart-1', type, name: def.name }));
  client.declare('pushArtifact', () => ({ id: GUID(11), saved: true }));
  client.declare('addSolutionComponent', () => ({}));
  client.declare('findArtifact', () => GUID(12));
  client.declare('fetchArtifact', () => ({}));
  client.declare('getArtifact', () => ({ description: existing }));
  if (existing !== 'Customers per tier.') {
    client.declare('updateRecord', () => {
      if (refuseDescription) throw Object.assign(new Error('Principal user is missing prvWriteSavedQueryVisualization privilege.'), { statusCode: 403 });
      return {};
    });
  }
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 9 });
  const result = { created: { charts: {} } };
  const chartsToPublish = new Map();
  const callInputs = { spec: tablesSpec(), opts: { warn: (m) => out.warnings.push(String(m)) }, provision: client.provision, concurrency: 1, bound: false };
  const attemptState = {
    sol: { uniqueName: 'ContosoSolution' }, runner, result, stable: null, chartsToPublish,
    readFresh: (table, read) => read(),
    noteSaved: (table, what) => out.notes.push(['saved', table, what]),
    noteDescribed: (table, name) => out.notes.push(['described', table, name]),
    ensureInSolution: async (id, type, table) => { out.notes.push(['ensureInSolution', id, type, table]); },
  };
  try {
    await charts.chartsPhase(callInputs, attemptState);
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.result = plain(result);
  out.publish = plain(chartsToPublish);
  out.left = client.left();
  return out;
}

// One sample-data phase over the declared calls. `security`: the IsSecured the read answers for the seeded secured column, or null
// for a spec with none (and so no read). `keyless`: a customer has no key, and its table answers that it is empty.
async function sampleRun({ sampleData, makeRunner }, { security, keyless = false }) {
  const out = io();
  const client = declaredClient(out);
  if (security !== null) {
    client.declare('dataverse.get', () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_creditlimit', IsSecured: security }, { LogicalName: 'contoso_tier', IsSecured: false }] } }));
  }
  if (keyless) {
    client.declare('dataverse.get', () => ({ status: 200, body: { LogicalName: 'contoso_customer', EntitySetName: 'contoso_customers', PrimaryIdAttribute: 'contoso_customerid' } }));
    client.declare('dataverse.get', () => ({ status: 200, body: { '@odata.count': 0, value: [] } }));
  }
  // One seed per table, parents first: the customers, then the tickets bound to them.
  if (security !== false) {
    for (const base of [900, 910]) client.declare('seedRecordGraph', (groups) => ({ createdIds: { [groups[0].entityLogical]: groups[0].records.map((_, i) => GUID(base + i)) } }));
  }
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 9 });
  const result = { created: { records: {} } };
  const callInputs = {
    spec: tablesSpec({ secured: security !== null, keyless }), sdk: client.sdk, provision: client.provision, sampleData: true,
    has: (phase) => phase !== 'data-model', opts: {},
    ports: { diagnostics: { line: (text) => { out.lines.push(String(text)); } } },
  };
  try {
    await sampleData.sampleDataPhase(callInputs, { runner, result, dataModel: DATA_MODEL });
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.result = plain(result);
  out.left = client.left();
  return out;
}

// The data-model phase and then the charts phase, over one client whose every call is declared, in order, before the phases run: the
// table provisioning's calls are answered by entity-provision-vectors.js's stateful environment (a declared call with no answer of its
// own goes to it), the charts' by the answer declared with them. The phase is handed only the writer's `lag` port, on a timeline of the
// run's own: a wait moves its clock by what it asked and is recorded, and the jitter is a fixed draw, so both realms wait the same.
// `lagOnce`: the change set of the first table's columns is refused once with the lag of the table just made (HTTP 400 0x80040216, as the
// service answers a change set), so the phase reads the table, waits and resends.
const CHANGE_SET_REFUSED = '--batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\n'
  + 'Content-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n'
  + '{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}\r\n--changesetresponse_1--\r\n--batchresponse_1--';
const TABLE_CALLS = ['dataverse.get', 'createTable', 'createColumns', 'dataverse.get', 'dataverse.get', 'createTable', 'createColumns', 'dataverse.get', 'dataverse.get',
  'fetchEntityMetadata', 'createRelationship'];
const LAG_CALLS = ['dataverse.get', 'createTable', 'createColumns', 'dataverse.get', 'createColumns', ...TABLE_CALLS.slice(3)];

function gatedClient(out, env) {
  const declared = [];
  const send = (name, own) => async (...args) => {
    const next = declared[0];
    if (!next || next.name !== name) {
      out.undeclared.push([name, ...args.map((a) => plain(a))]);
      throw new Error(`undeclared send: ${name}${next ? ` (declared next: ${next.name})` : ''}`);
    }
    declared.shift();
    out.sent.push([name, ...args.map((a) => plain(a))]);
    return next.answer ? next.answer(...args) : own(...args);
  };
  const unanswered = (name) => () => { throw new Error(`${name}: declared with no answer`); };
  const gate = (methods) => Object.fromEntries(Object.entries(methods).filter(([, fn]) => typeof fn === 'function').map(([name, fn]) => [name, send(name, fn)]));
  const provision = { ...gate(env.provision), dataverse: { get: send('dataverse.get', env.provision.dataverse.get) } };
  for (const name of ['findArtifact', 'createArtifact', 'pushArtifact', 'addSolutionComponent', 'fetchArtifact', 'getArtifact', 'updateRecord']) provision[name] = send(name, unanswered(name));
  // A view of the SDK (`withTransport`) is no send: it passes as the environment's own, answering the gated SDK itself.
  return { sdk: { ...gate(env.sdk), withTransport: env.sdk.withTransport }, provision, declare: (name, answer) => { declared.push({ name, answer }); }, left: () => declared.map((d) => d.name) };
}

async function dataModelThenChartsRun({ dataModel, charts, makeRunner }, { lagOnce = false } = {}) {
  const out = { ...io(), waits: [] };
  const env = environment(lagOnce
    ? { fail: { createColumns: (args, n) => (n === 1 ? Object.assign(serviceError(400, '0x80040216', 'An unexpected error occurred.'), { url: 'https://contoso.crm.dynamics.com/api/data/v9.2/$batch', cause: CHANGE_SET_REFUSED }) : undefined) } }
    : {});
  const client = gatedClient(out, env);
  for (const name of lagOnce ? LAG_CALLS : TABLE_CALLS) client.declare(name);
  // Both charts are new.
  for (const id of [11, 12]) {
    client.declare('findArtifact', () => null);
    client.declare('createArtifact', (type, def) => ({ id: `workspace-chart-${id}`, type, name: def.name }));
    client.declare('pushArtifact', () => ({ id: GUID(id), saved: true }));
    client.declare('addSolutionComponent', () => ({}));
  }
  let t = 1000;
  const lag = { now: () => t, sleep: async (ms) => { out.waits.push(ms); t += ms; }, random: () => 0.5 };
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 9 });
  const result = { created: { entities: {}, charts: {} } };
  const chartsToPublish = new Map();
  const warn = (m) => out.warnings.push(String(m));
  const callInputs = {
    spec: tablesSpec(), opts: { preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], warn },
    sdk: client.sdk, apply: true, provision: client.provision, concurrency: 1, bound: false, ports: { lag },
  };
  const attemptState = {
    createdTables: new Set(), owed: { lengths: new Map(), barrier: undefined }, runner, checkLabelLanguagesEarly: false, result,
    sol: { uniqueName: 'ContosoSolution' }, stable: null, chartsToPublish,
    readFresh: (table, read) => read(),
    noteSaved: (table, what) => out.notes.push(['saved', table, what]),
    noteDescribed: (table, name) => out.notes.push(['described', table, name]),
    ensureInSolution: async (id, type, table) => { out.notes.push(['ensureInSolution', id, type, table]); },
  };
  try {
    await dataModel.dataModelPhase(callInputs, attemptState);
    await charts.chartsPhase(callInputs, attemptState);
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.dataModel = plain(attemptState.dataModel);
  out.result = plain(result);
  out.publish = plain(chartsToPublish);
  out.left = client.left();
  return out;
}
// `modules`: { dataModel, charts, sampleData, makeRunner } — engine/build/writer/data-model.js, charts.js, sample-data.js and the
// table provisioning's runner (engine/features/tables/entity-provision.js makeRunner), from the realm the vectors run in.
async function writerTablesVectors(modules) {
  return {
    dataModelThenCharts: {
      created: await dataModelThenChartsRun(modules),
      lagOnce: await dataModelThenChartsRun(modules, { lagOnce: true }),
    },
    charts: {
      describedAgain: await chartsRun(modules, { existing: 'An older description.' }),
      sameDescription: await chartsRun(modules, { existing: 'Customers per tier.' }),
      descriptionRefused: await chartsRun(modules, { existing: 'An older description.', refuseDescription: true }),
    },
    sampleData: {
      seeded: await sampleRun(modules, { security: null }),
      securedThenSeeded: await sampleRun(modules, { security: true }),
      refusedUnsecured: await sampleRun(modules, { security: false }),
      keyless: await sampleRun(modules, { security: null, keyless: true }),
    },
  };
}

module.exports = { writerTablesVectors };
