'use strict';
// What the build writer's charts phase (engine/build/writer/charts.js, with view-defs.js's chartDef) and sample-data phase
// (engine/build/writer/sample-data.js, with field-security-steps.js's check of the seeded secured columns) send, say and answer over
// a few scenarios: a chart created and one that exists with another description, a description write the service refuses, sample
// rows seeded after their secured column is read as secured (one group without an idempotency key, whose warning goes to the
// writer's diagnostics port), and the seed refused because a seeded secured column is not secured.
//
// The client is STRICT: a scenario declares every call it expects, in order and with its answer, before the phase runs, and a call
// that was not declared next is refused and recorded — so the two realms are held to the same requests, not just the same answers.
// Written to run in Node AND in a hosted realm (helpers/hosted-realm.js): the modules under test are handed in, and it requires only
// the helper loaded before it. Every answer is plain data, so the two realms' answers compare as JSON text.
const { plain } = require('./entity-provision-vectors.js');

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
  const sdk = { seedRecordGraph: method('seedRecordGraph') };
  return {
    provision,
    sdk,
    declare: (name, answer) => { declared.push({ name, answer }); },
    left: () => declared.map((d) => d.name),
  };
}

const io = () => ({ sent: [], undeclared: [], events: [], warnings: [], lines: [], notes: [] });

const tablesSpec = ({ secured = false } = {}) => ({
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
    // The second customer has no name to match a row on, so its group goes without an idempotency key, and the phase warns.
    contoso_customer: [{ contoso_name: 'Fabrikam', contoso_tier: 'Pro', ...(secured ? { contoso_creditlimit: '5000' } : {}) }, { contoso_tier: 'Basic' }],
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
// for a spec with none (and so no read).
async function sampleRun({ sampleData, makeRunner }, { security }) {
  const out = io();
  const client = declaredClient(out);
  if (security !== null) {
    client.declare('dataverse.get', () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_creditlimit', IsSecured: security }, { LogicalName: 'contoso_tier', IsSecured: false }] } }));
  }
  // One seed per table, parents first: the customers, then the tickets bound to them.
  if (security !== false) {
    for (const base of [900, 910]) client.declare('seedRecordGraph', (groups) => ({ createdIds: { [groups[0].entityLogical]: groups[0].records.map((_, i) => GUID(base + i)) } }));
  }
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 9 });
  const result = { created: { records: {} } };
  const callInputs = {
    spec: tablesSpec({ secured: security !== null }), sdk: client.sdk, provision: client.provision, sampleData: true,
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

// `modules`: { charts, sampleData, makeRunner } — engine/build/writer/charts.js, engine/build/writer/sample-data.js and the table
// provisioning's runner (engine/features/tables/entity-provision.js makeRunner), from the realm the vectors run in.
async function writerTablesVectors(modules) {
  return {
    charts: {
      describedAgain: await chartsRun(modules, { existing: 'An older description.' }),
      sameDescription: await chartsRun(modules, { existing: 'Customers per tier.' }),
      descriptionRefused: await chartsRun(modules, { existing: 'An older description.', refuseDescription: true }),
    },
    sampleData: {
      seeded: await sampleRun(modules, { security: null }),
      securedThenSeeded: await sampleRun(modules, { security: true }),
      refusedUnsecured: await sampleRun(modules, { security: false }),
    },
  };
}

module.exports = { writerTablesVectors };
