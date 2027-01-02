'use strict';
// The sample-data operations (engine/operations/data-plan.js data.plan, data-add.js data.add) run through the engine itself
// (engine/index.js createEngine), and the build's sample-data phase (engine/build/writer/sample-data.js) called directly as the build
// calls it, over the same stand-in SDK and reads: the steps, the warning lines, every insert sent, the ids recorded and the refusal must
// be the phase's own, call for call. Plain ECMAScript, so the SAME vectors run in Node and inside a hosted realm (helpers/hosted-realm.js).
//
// The scenarios: a plan with and without the data-model phase in the same build; an insert of two keyed groups; a keyless group (rows a
// later build could not match), added while its table is empty and left out, with a warning, once it has rows; an insert whose answer is lost (a dropped connection after the request left),
// which must stop with SAMPLE_DATA_OUTCOME_UNKNOWN and not send the insert again; a re-run after that stop, which must find the keyed rows
// already there and insert none of them twice; a re-run within one invocation after a later step stopped, which must insert neither group
// twice. Then a host missing a port method:
// refused CAPABILITY_UNAVAILABLE, naming it, before any row is read or any request is sent.

const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
// The engine these vectors run through: the public entry's, unless a caller hands another for the length of its call (a test of what
// the command line is answered hands the command line's: helpers/command-line-engine.js). One call at a time.
let makeEngine = createEngine;
async function withEngine(given, body) {
  const before = makeEngine;
  makeEngine = given || createEngine;
  try {
    return await body();
  } finally {
    makeEngine = before;
  }
}
const { makeRunner } = require('../../../../../../plugins/model-apps/engine/features/tables/entity-provision.js');
const { sampleDataPhase } = require('../../../../../../plugins/model-apps/engine/build/writer/sample-data.js');
const { sampleSteps } = require('../../../../../../plugins/model-apps/engine/build/sample-rows.js');

const ORG = 'https://contoso.crm.dynamics.com';
const INSERT_URL = (set) => `${ORG}/api/data/v9.0/${set}/Microsoft.Dynamics.CRM.CreateMultiple`;
const CAPABILITIES = ['environment'];
const plain = (value) => (value === undefined ? '<undefined>' : JSON.parse(JSON.stringify(value)));
const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A customer and a ticket table whose rows are keyed by their name; KEYLESS_TICKETS have no name (no key a re-run can match them by).
const SPEC = {
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [
    { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_tier', displayName: 'Tier', type: 'Text', maxLength: 100 }] },
    { schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 100 }] },
  ],
  relationships: [],
};
const ROWS = {
  contoso_customer: [{ contoso_name: 'Fabrikam', contoso_tier: 'Pro' }, { contoso_name: 'Northwind', contoso_tier: 'Basic' }],
  contoso_ticket: [{ contoso_name: 'T1', contoso_note: 'first' }, { contoso_name: 'T2', contoso_note: 'second' }],
};
const KEYLESS_TICKETS = [{ contoso_note: 'first' }, { contoso_note: 'second' }];
const DATA_MODEL = {
  entities: {
    contoso_customer: { logicalName: 'contoso_customer', entitySetName: 'contoso_customers' },
    contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' },
  },
  globalChoiceIds: {}, statusReasonValues: {}, columns: {}, relationships: [], lookupLabels: {},
};

// The environment's tables, as the stand-in SDK keeps them across runs: `rows[table]` the rows written, by id.
function environment() {
  return { rows: {}, next: 1 };
}

// A stand-in Maker SDK over `env`: seedRecordGraph inserts a group's rows as CreateMultiple does — a keyed group (matchOn) finds each
// row already there by its key and inserts only the rest, a group without one inserts every
// row — and answers one id per row. `lose` names a
// table whose insert leaves and whose answer is lost (the rows are written, the connection drops): the SDK's ConnectionError of status 0.
function standInSdk(env, log, { lose = null } = {}) {
  return {
    withTransport() { return this; }, // no transport to read: the sample-data phase seeds through it as it is
    async seedRecordGraph(groups) {
      const group = groups[0];
      const table = group.entityLogical;
      const held = env.rows[table] || (env.rows[table] = []);
      const ids = [];
      let inserted = 0;
      for (const record of group.records) {
        const fields = record.body;
        const key = group.matchOn ? fields[group.matchOn] : undefined;
        const found = key !== undefined ? held.find((row) => row.fields[group.matchOn] === key) : undefined;
        if (found) { ids.push(found.id); continue; }
        const id = GUID(env.next++);
        held.push({ id, fields: plain(fields) });
        ids.push(id);
        inserted += 1;
      }
      log.push(`seed ${table} matchOn=${group.matchOn || '-'} rows=${group.records.length} inserted=${inserted}`);
      if (lose === table && inserted > 0) {
        const url = INSERT_URL(DATA_MODEL.entities[table].entitySetName);
        throw Object.assign(new Error(`Transport failure reaching ${url}: Request failed: socket hang up`), { name: 'ConnectionError', statusCode: 0, url, cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
      }
      return { createdIds: { [table]: ids } };
    },
  };
}

// The provisioning library's reads the phase may make: a table and how many rows it has (`env.rows`), for a keyless group alone. An entity's
// metadata for a table the data model does not name: none here.
const NAMES_READ = /^\/EntityDefinitions\?\$select=LogicalName,EntitySetName,CreatedOn&/;
function provisionFor(env, log) {
  const get = async (url) => {
    log.push(`provision.dataverse.get ${url}`);
    if (NAMES_READ.test(url)) return { status: 200, body: { value: [] } };
    const table = (/LogicalName='([^']+)'/.exec(url) || /^\/(\w+)s\?/.exec(url))[1];
    if (url.startsWith('/EntityDefinitions')) return { status: 200, body: { LogicalName: table, EntitySetName: `${table}s`, PrimaryIdAttribute: `${table}id` } };
    const rows = env.rows[table] || [];
    return { status: 200, body: { '@odata.count': rows.length, value: rows.slice(0, 1).map((row) => ({ [`${table}id`]: row.id })) } };
  };
  return { fetchEntityMetadata: async () => { log.push('provision.fetchEntityMetadata'); throw new Error('unexpected provision.fetchEntityMetadata'); }, dataverse: { get } };
}

function failureOf(error) {
  return { code: error && error.code !== undefined ? error.code : '<none>', message: String(error && error.message) };
}

// The phase called directly, as the build calls it (sdk-build.js), over a runner whose events are recorded.
async function direct(env, { spec, dataModelInRun = false, seeded = null, lose = null }) {
  const out = { events: [], lines: [], log: [], records: {} };
  const runner = makeRunner({ emit: (event) => out.events.push(plain(event)), total: sampleSteps(spec, dataModelInRun).length });
  const callInputs = {
    spec, sdk: standInSdk(env, out.log, { lose }), provision: provisionFor(env, out.log),
    has: (phase) => phase === 'sample-data' || (phase === 'data-model' && dataModelInRun),
    opts: { seededSamples: seeded, env: ORG },
    ports: { diagnostics: { line: (text) => out.lines.push(String(text)) } },
  };
  try {
    await sampleDataPhase(callInputs, { runner, result: { created: { records: out.records } }, dataModel: DATA_MODEL });
    out.answer = { tables: Object.keys(out.records).map((table) => ({ table, rows: out.records[table].length })) };
  } catch (error) { out.failure = failureOf(error); }
  out.records = plain(out.records);
  return out;
}

// The engine's ports for one run: the rows by reference, the session's SDK, reads, data model, seeded map and records object.
function enginePorts(env, out, { rows, seeded = null, lose = null }) {
  return {
    environment: {
      sampleRows: () => rows,
      withSampleRun: (work) => work({ origin: ORG, sdk: standInSdk(env, out.log, { lose }), provision: provisionFor(env, out.log), dataModel: DATA_MODEL, seeded, records: out.records }),
      emit: (event) => out.events.push(plain(event)),
      line: (text) => out.lines.push(String(text)),
    },
  };
}

function engineOver(ports) {
  return makeEngine(ports, { profile: 'local', capabilities: CAPABILITIES, diagnostics: 'full', services: {} });
}

// The same run through the engine's data.add: the spec without its rows in the request, the rows by reference through the port.
async function viaOp(env, { spec, dataModelInRun = false, seeded = null, lose = null }) {
  const out = { events: [], lines: [], log: [], records: {} };
  const { sampleData: rows, ...rest } = spec;
  const engine = engineOver(enginePorts(env, out, { rows, seeded, lose }));
  const envelope = await engine.run({ op: 'data.add', input: { spec: rest, ...(dataModelInRun ? { dataModelInRun } : {}) } });
  if (envelope.ok) out.answer = plain(envelope.result);
  else out.failure = failureOf(envelope.error.cause !== undefined ? envelope.error.cause : envelope.error);
  out.records = plain(out.records);
  // data.add asks for the collection names itself where no build did, before the phase: that read is counted apart, so that the rest is the phase's own.
  const isNames = (line) => NAMES_READ.test(line.replace('provision.dataverse.get ', ''));
  const names = { reads: out.log.filter(isNames).length, first: out.log.length > 0 && isNames(out.log[0]) };
  out.log = out.log.filter((line) => !isNames(line));
  return { out, names };
}

async function planOf(spec, dataModelInRun) {
  const { sampleData: rows, ...rest } = spec;
  const engine = engineOver({ environment: { sampleRows: () => rows } });
  const envelope = await engine.run({ op: 'data.plan', input: { spec: rest, ...(dataModelInRun ? { dataModelInRun } : {}) } });
  return { viaOp: envelope.ok ? plain(envelope.result) : failureOf(envelope.error.cause !== undefined ? envelope.error.cause : envelope.error), direct: { steps: plain(sampleSteps(spec, dataModelInRun)).map(({ phase, label }) => ({ phase, label })) } };
}

// Each scenario, run directly and through the operation, each over its own copy of the environment: the two must match.
async function both(name, setup, options) {
  const a = environment(), b = environment();
  if (setup) { await setup(a); await setup(b); }
  const seededA = options.seeded ? new Map() : null, seededB = options.seeded ? new Map() : null;
  if (options.seeded) { await direct(a, { ...options, seeded: seededA, lose: options.firstLose }); await viaOp(b, { ...options, seeded: seededB, lose: options.firstLose }); }
  const d = await direct(a, { ...options, seeded: seededA });
  const { out: o, names } = await viaOp(b, { ...options, seeded: seededB });
  return { name, direct: d, viaOp: o, names, dataModelInRun: options.dataModelInRun === true, held: { direct: plain(a.rows), viaOp: plain(b.rows) } };
}

async function missingPort(method) {
  const log = [];
  const env = environment();
  const out = { events: [], lines: [], log, records: {} };
  const ports = enginePorts(env, out, { rows: ROWS });
  if (method === null) ports.environment = null;
  else delete ports.environment[method];
  const { sampleData, ...rest } = { ...SPEC, sampleData: ROWS };
  const envelope = await engineOver(ports).run({ op: 'data.add', input: { spec: rest } });
  return { code: envelope.ok ? null : envelope.error.code, message: envelope.ok ? null : String(envelope.error.message), log, events: out.events, held: plain(env.rows) };
}

// The host's row port decides: a request whose spec still carries rows, while the host answers none (undefined or null), plans no
// sample-data step and inserts nothing. Through the engine only: the phase called directly has no such port.
async function rowsWithheld(answer) {
  const env = environment();
  const out = { events: [], lines: [], log: [], records: {} };
  const ports = enginePorts(env, out, { rows: answer });
  const input = { spec: { ...SPEC, sampleData: ROWS } };
  const planned = await engineOver({ environment: { sampleRows: () => answer } }).run({ op: 'data.plan', input });
  const added = await engineOver(ports).run({ op: 'data.add', input });
  return {
    plan: planned.ok ? plain(planned.result) : failureOf(planned.error),
    add: added.ok ? plain(added.result) : failureOf(added.error),
    log: out.log, records: plain(out.records), held: plain(env.rows),
  };
}

// The host's `records` already holds an entry of its own and a member that throws when read: the answer counts this run's tables only,
// and the run's ids still land in the host's object.
async function sharedRecords() {
  const env = environment();
  const out = { events: [], lines: [], log: [], records: { contoso_earlier: [GUID(900)] } };
  Object.defineProperty(out.records, 'contoso_unreadable', { enumerable: true, get() { throw new Error('not this run\'s to read'); } });
  const { sampleData: rows, ...rest } = { ...SPEC, sampleData: ROWS };
  const envelope = await engineOver(enginePorts(env, out, { rows })).run({ op: 'data.add', input: { spec: rest } });
  return {
    answer: envelope.ok ? plain(envelope.result) : failureOf(envelope.error),
    keys: Object.keys(out.records),
    ids: { contoso_earlier: out.records.contoso_earlier, contoso_customer: out.records.contoso_customer, contoso_ticket: out.records.contoso_ticket },
  };
}

const sampleDataOpVectors = ({ createEngine: given } = {}) => withEngine(given, allVectors);
async function allVectors() {
  const spec = { ...SPEC, sampleData: ROWS };
  // A seeded secured column: the plan secures it first, unless the data-model phase runs in the same build (it secures it itself).
  const secured = { ...spec, entities: [{ ...SPEC.entities[0], columns: [...SPEC.entities[0].columns, { schemaName: 'contoso_limit', displayName: 'Limit', type: 'Text', maxLength: 100, isSecured: true }] }, SPEC.entities[1]],
    sampleData: { ...ROWS, contoso_customer: ROWS.contoso_customer.map((row) => ({ ...row, contoso_limit: '5000' })) } };
  const plans = { alone: await planOf(spec, false), withDataModel: await planOf(spec, true), secured: await planOf(secured, false), securedWithDataModel: await planOf(secured, true) };
  // The plan of a keyless group: its step, as for any other (the plan reads nothing, so it cannot say whether the table is empty).
  const keylessPlan = (await planOf({ ...spec, sampleData: { ...ROWS, contoso_ticket: KEYLESS_TICKETS } }, false)).viaOp;
  const scenarios = [];
  scenarios.push(await both('insert two keyed groups', null, { spec }));
  const keylessSpec = { ...spec, sampleData: { ...ROWS, contoso_ticket: KEYLESS_TICKETS } };
  scenarios.push(await both('a keyless group into an empty table', null, { spec: keylessSpec }));
  scenarios.push(await both('a keyless group whose table has rows', (env) => direct(env, { spec: keylessSpec }), { spec: keylessSpec }));
  scenarios.push(await both('with the data model in the same build', null, { spec, dataModelInRun: true }));
  scenarios.push(await both('an insert whose answer is lost', null, { spec, lose: 'contoso_customer' }));
  // The re-run after that stop: the customers were written by the lost insert; found by their key, none is inserted again.
  scenarios.push(await both('a re-run after a lost answer', (env) => direct(env, { spec, lose: 'contoso_customer' }), { spec }));
  // One invocation's whole-run retry: the first attempt inserted both groups, then stopped on a later step; neither is inserted twice.
  scenarios.push(await both('a re-run in the same invocation', null, { spec, seeded: true }));
  const refusals = {};
  for (const method of ['sampleRows', 'withSampleRun', 'emit', 'line', null]) refusals[method || 'no environment port'] = await missingPort(method);
  const withheld = { undefined: await rowsWithheld(undefined), null: await rowsWithheld(null) };
  return { plans, keylessPlan, scenarios: plain(scenarios), refusals, withheld, shared: plain(await sharedRecords()) };
}

// One run's request and a factory of fresh ports for it (the result-schema tests): data.plan or data.add over the spec's rows, a fresh
// stand-in environment per run.
function sampleDataCase(op) {
  const { sampleData, ...spec } = { ...SPEC, sampleData: ROWS };
  const ports = () => {
    const out = { events: [], lines: [], log: [], records: {} };
    const given = enginePorts(environment(), out, { rows: ROWS });
    return op === 'data.plan' ? { environment: { sampleRows: given.environment.sampleRows } } : given;
  };
  return { input: { spec }, ports };
}

module.exports = { sampleDataOpVectors, sampleDataCase, SPEC, ROWS, DATA_MODEL, ORG, standInSdk, environment };
