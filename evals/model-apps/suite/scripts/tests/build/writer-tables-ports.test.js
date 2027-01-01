'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The sample-data phase says what it has to say through the writer's diagnostics port (`callInputs.ports.diagnostics.line`,
// engine/ports/writer.js), never to the process's stderr: the phase runs in engine/ with no host, so a line must reach whatever the
// host composed. On the local route that port is keep-primary's stderr report (sdk-build.js nodeWriterPorts). The one line it
// writes is the warning of a group of sample rows with no key a later build could match, so a keyed group writes nothing there. A caller that hands the phase no diagnostics port is refused by name before the phase reads
// or sends anything.
const test = require('node:test');
const assert = require('node:assert/strict');

const { sampleDataPhase } = require('../../../../../../plugins/model-apps/engine/build/writer/sample-data.js');
let { makeRunner } = require('../../../../../../plugins/model-apps/engine/features/tables/entity-provision.js');
let { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');

// One table whose two sample rows are keyed by their primary name; KEYLESS_SPEC's rows have neither a single-column alternate key nor
// a non-empty primary name, as entity-provision.test.js's keyless case has for the provisioning call itself.
const SPEC = Object.freeze({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_log', displayName: 'Log', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
  relationships: [],
  sampleData: { new_log: [{ new_name: 'A' }, { new_name: 'B' }] },
});
const KEYLESS_SPEC = Object.freeze({ ...SPEC, sampleData: { new_log: [{ new_tier: 'x' }, {}] } });

function phaseInputs(ports, sent, spec = SPEC) {
  // Row ids as Dataverse answers them: an insert is proved only by a valid id per row (engine/transport/insert-outcome.js).
  const sdk = {
    withTransport() { return this; }, // no transport to read: the sample-data phase seeds through it as it is
    seedRecordGraph: async (group) => {
      sent.push(group);
      return { createdIds: { new_log: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'] } };
    },
  };
  const callInputs = { spec, sdk, sampleData: spec.sampleData, provision: {}, has: () => true, opts: {}, ports };
  const attemptState = {
    runner: makeRunner({ emit: () => {}, total: 1 }),
    result: { created: { records: {} } },
    dataModel: { entities: { new_log: { logicalName: 'new_log', entitySetName: 'new_logs' } }, statusReasonValues: {} },
  };
  return { callInputs, attemptState };
}

// Whatever reaches the process's stderr while `fn` runs, so a test can show the phase did not write there itself.
async function processStderrDuring(fn) {
  const write = process.stderr.write;
  const seen = [];
  process.stderr.write = (text) => { seen.push(String(text)); return true; };
  try { await fn(); } finally { process.stderr.write = write; }
  return seen;
}

test('sample data: a keyed group is sent once and says nothing, and nothing of the phase\'s own reaches process.stderr', async () => {
  const memory = createMemoryWriterPorts();
  const sent = [];
  const { callInputs, attemptState } = phaseInputs(memory.ports, sent);
  const direct = await processStderrDuring(() => sampleDataPhase(callInputs, attemptState));
  assert.deepEqual(memory.lines(), []);
  assert.deepEqual(direct, []);
  assert.equal(sent.length, 1, 'the group is sent once');
  assert.deepEqual(attemptState.result.created.records, { new_log: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'] });
});

test('sample data: the warning of a group with no key goes to the diagnostics port, and never to process.stderr', async () => {
  const memory = createMemoryWriterPorts();
  const sent = [];
  const { callInputs, attemptState } = phaseInputs(memory.ports, sent, KEYLESS_SPEC);
  // The table was made by this run, so its rows are added without a read.
  callInputs.opts.env = 'https://contoso.crm.dynamics.com';
  attemptState.createdTables = new Set(['new_log']);
  const direct = await processStderrDuring(() => sampleDataPhase(callInputs, attemptState));
  assert.equal(sent.length, 1);
  assert.deepEqual([memory.lines().length, direct], [1, []]);
  assert.match(String(memory.lines()[0].text || memory.lines()[0]), /WARNING: the 2 sample row\(s\) for new_log have no key/);
});

test('sample data: with no diagnostics port the phase is refused by name, before it reads the spec or sends a row', async () => {
  const memory = createMemoryWriterPorts();
  const { diagnostics, ...withoutDiagnostics } = memory.ports;
  assert.ok(diagnostics, 'control: the memory composition has the port this case takes away');
  for (const ports of [undefined, Object.freeze(withoutDiagnostics), Object.freeze({ ...memory.ports, diagnostics: Object.freeze({}) })]) {
    const sent = [];
    const { callInputs, attemptState } = phaseInputs(ports, sent);
    const err = await sampleDataPhase(callInputs, attemptState).then(() => null, (e) => e);
    assert.ok(err, 'refused');
    assert.equal(err.code, 'PORT_MISSING');
    assert.deepEqual(err.ports, ['diagnostics.line']);
    assert.equal(sent.length, 0);
    assert.deepEqual(memory.lines(), []);
  }
});

// The data-model phase waits for a table just made with the writer's `lag` port (engine/ports/writer.js): its clock, its plain timer and
// its jitter reach the table provisioning as `now`, `sleep` and `random`, not Date.now, setTimeout and Math.random read ambiently. A caller
// that hands the phase no `lag` port is refused by name before the phase sends anything.
let { dataModelPhase } = require('../../../../../../plugins/model-apps/engine/build/writer/data-model.js');
let { environment, serviceError, ticketSpec } = require('../../../engine/tests/helpers/entity-provision-vectors.js');

// The phase is driven directly here, so it holds no write permission (engine/transport/write-outcome.js): only a stock apply composition
// mints one, and without it a refused change set is settled by reading its columns by key, never sent again. The test that pins the waits
// of a resend is a decision control: its body runs over the authorized graph (helpers/authorized-decision-graph.js), a fresh copy of the
// plugin in which only that verdict says yes. The other tests run over the plugin as it is.
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { authorizedDecisionGraph } = require('../helpers/authorized-decision-graph.js');
const GRAPH = authorizedDecisionGraph();
async function authorized(body) {
  const normal = { makeRunner, createMemoryWriterPorts, dataModelPhase, environment, serviceError, ticketSpec };
  return GRAPH.run(async (load) => {
    ({ makeRunner } = load(path.join(PLUGIN_ROOT, 'engine', 'features', 'tables', 'entity-provision.js')));
    ({ dataModelPhase } = load(path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'data-model.js')));
    ({ createMemoryWriterPorts } = load(path.join(SORTED_TESTS_DIR, 'helpers', 'memory-writer-ports.js')));
    ({ environment, serviceError, ticketSpec } = load(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'entity-provision-vectors.js')));
    try {
      return await body();
    } finally {
      ({ makeRunner, createMemoryWriterPorts, dataModelPhase, environment, serviceError, ticketSpec } = normal);
    }
  });
}
const decision = (name, ...rest) => { const body = rest.pop(); return test(name, ...rest, (...args) => authorized(() => body(...args))); };

// The columns' change set refused once with the lag of the table just made (as entity-provision-vectors.js's lagBatch, but once): the
// phase reads the table, waits, and resends. The change set's answer, as the service sends it (the batch response with the one refusal):
const CHANGE_SET_REFUSED = '--batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\n'
  + 'Content-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n'
  + '{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}\r\n--changesetresponse_1--\r\n--batchresponse_1--';
const lagOnce = () => environment({
  fail: { createColumns: (args, n) => (n === 1 ? Object.assign(serviceError(400, '0x80040216', 'An unexpected error occurred.'), { url: 'https://contoso.crm.dynamics.com/api/data/v9.2/$batch', cause: CHANGE_SET_REFUSED }) : undefined) },
});

function dataModelInputs(ports, env) {
  const callInputs = { spec: ticketSpec(), opts: { preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], warn: () => {} }, sdk: env.sdk, apply: true, provision: env.provision, ports };
  const attemptState = {
    createdTables: new Set(), owed: { lengths: new Map(), barrier: undefined }, runner: makeRunner({ emit: () => {}, total: 9 }),
    checkLabelLanguagesEarly: false, result: { created: { entities: {} } },
  };
  return { callInputs, attemptState };
}

decision('data model: the phase waits and draws its jitter through the lag port, and reads no Date.now or Math.random of its own', async () => {
  const memory = createMemoryWriterPorts();
  const reads = { now: 0, sleep: 0, random: 0 };
  const lag = Object.freeze({
    now: () => { reads.now += 1; return memory.ports.lag.now(); },
    sleep: async () => { reads.sleep += 1; },
    random: () => { reads.random += 1; return 0.5; },
  });
  const env = lagOnce();
  const { callInputs, attemptState } = dataModelInputs(Object.freeze({ ...memory.ports, lag }), env);
  const saved = { now: Date.now, random: Math.random };
  const ambient = { now: 0, random: 0 };
  Date.now = () => { ambient.now += 1; return saved.now(); };
  Math.random = () => { ambient.random += 1; return saved.random(); };
  let stopped = null;
  try {
    await dataModelPhase(callInputs, attemptState);
  } catch (err) {
    // The phase stopping instead of sending the change set again is the decision this pins failing: asserted below, not thrown.
    if (!err || err.name !== 'BuildHalt') throw err;
    stopped = err;
  } finally {
    Date.now = saved.now;
    Math.random = saved.random;
  }
  assert.deepEqual(env.log.filter((c) => c[0] === 'createColumns').length, 2, 'the refused change set was sent again');
  assert.equal(stopped && stopped.message, null, 'the phase runs to its end');
  assert.ok(reads.now > 0 && reads.sleep > 0 && reads.random > 0, `the waits for the table just made went through the port: ${JSON.stringify(reads)}`);
  assert.deepEqual(ambient, { now: 0, random: 0 });
  assert.deepEqual(Object.keys(attemptState.result.created.entities), ['contoso_ticket']);
});

// The same call over the plugin as it is: driven directly, the phase holds no write permission, so the lag's refusal neither sends the change
// set again nor a column on its own - each column is read by its key, three rounds, none is found, and the phase stops.
test('data model: driven directly with no write permission, the refused change set is read by key, not sent again, and no column is sent on its own', async () => {
  const memory = createMemoryWriterPorts();
  const lag = Object.freeze({ now: () => memory.ports.lag.now(), sleep: async () => {}, random: () => 0.5 });
  const env = lagOnce();
  const { callInputs, attemptState } = dataModelInputs(Object.freeze({ ...memory.ports, lag }), env);
  const err = await dataModelPhase(callInputs, attemptState).then(() => null, (e) => e);
  assert.ok(err, 'the phase stops');
  assert.equal(env.log.filter((c) => c[0] === 'createColumns').length, 1, 'the change set is sent once');
  assert.deepEqual(env.log.filter((c) => c[0] === 'createColumn'), [], 'no column is sent on its own');
  const keyed = env.log.filter((c) => c[0] === 'raw.get' && /\/Attributes\(LogicalName='[^']+'\)/.test(c[1]));
  assert.equal(keyed.length, 6, 'each of the two columns is read by its key, three rounds');
});

test('data model forwards the last-applied schema text to the column warning without fetching labels', async () => {
  const env = environment({ tables: { contoso_ticket: { schemaName: 'contoso_ticket', entitySetName: 'contoso_tickets', metadataId: 'aaaaaaaa-0000-4000-8000-000000000001', primary: 'contoso_name', columns: { contoso_name: {}, contoso_title: {}, contoso_priority: {} } } } });
  const { callInputs, attemptState } = dataModelInputs(createMemoryWriterPorts().ports, env);
  const warnings = [];
  callInputs.opts.warn = (text) => warnings.push(text);
  callInputs.opts.baselineSpec = { schemaText: { contoso_ticket: { columns: { contoso_title: { 1033: 'Old title' } } } } };
  await dataModelPhase(callInputs, attemptState);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /column contoso_ticket\.contoso_title.*live display name stays/);
  assert.ok(!env.log.some(([, url]) => typeof url === 'string' && url.includes('$select=DisplayName')));
});

test('data model: with no lag port the phase is refused by name, before it sends anything', async () => {
  const memory = createMemoryWriterPorts();
  const { lag, ...withoutLag } = memory.ports;
  assert.ok(lag, 'control: the memory composition has the port this case takes away');
  for (const [ports, missing] of [[undefined, ['lag.now', 'lag.sleep', 'lag.random']], [Object.freeze(withoutLag), ['lag.now', 'lag.sleep', 'lag.random']], [Object.freeze({ ...memory.ports, lag: Object.freeze({ now: lag.now }) }), ['lag.sleep', 'lag.random']]]) {
    const env = environment();
    const { callInputs, attemptState } = dataModelInputs(ports, env);
    const err = await dataModelPhase(callInputs, attemptState).then(() => null, (e) => e);
    assert.ok(err, 'refused');
    assert.equal(err.code, 'PORT_MISSING');
    assert.deepEqual(err.ports, missing);
    assert.deepEqual(env.log, []);
  }
});
