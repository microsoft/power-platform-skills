'use strict'; // @test area=build layer=unit kind=behaviour
// The sample-data phase writes its one warning (a group of sample rows with no idempotency key) through the writer's diagnostics
// port (`callInputs.ports.diagnostics.line`, engine/ports/writer.js), not to the process's stderr: the phase runs in engine/ with no
// host, so the line must reach whatever the host composed. On the local route that port is keep-primary's stderr report
// (sdk-build.js nodeWriterPorts), which writes the same text to the same stream, so the command line prints what it printed.
// A caller that hands the phase no diagnostics port is refused by name before the phase reads or sends anything.
const test = require('node:test');
const assert = require('node:assert/strict');

const { sampleDataPhase } = require('../../../../../plugins/model-apps/engine/build/writer/sample-data.js');
const { makeRunner } = require('../../../../../plugins/model-apps/engine/features/tables/entity-provision.js');
const { createMemoryWriterPorts } = require('./helpers/memory-writer-ports.js');

// One table whose sample rows have neither a single-column alternate key nor a non-empty primary name: the phase warns before it
// sends the group, as entity-provision.test.js's keyless case shows for the provisioning call itself.
const SPEC = Object.freeze({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_log', displayName: 'Log', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
  relationships: [],
  sampleData: { new_log: [{ new_tier: 'x' }, {}] },
});
const KEYLESS = 'WARNING: sample rows for new_log have no idempotency key (no single-column alternate key, and not every row has a non-empty new_name) '
  + '— a re-run or a retried insert will DUPLICATE these 2 row(s). Add a single-column alternate key or give every row a unique new_name value.\n';

function phaseInputs(ports, sent) {
  // Row ids as Dataverse answers them: a keyless insert is proved only by a valid id per row (engine/transport/insert-outcome.js).
  const sdk = {
    seedRecordGraph: async (group) => {
      sent.push(group);
      return { createdIds: { new_log: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'] } };
    },
  };
  const callInputs = { spec: SPEC, sdk, sampleData: SPEC.sampleData, provision: {}, has: () => true, opts: {}, ports };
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

test('sample data: the keyless warning goes through the diagnostics port, and nothing of the phase\'s own reaches process.stderr', async () => {
  const memory = createMemoryWriterPorts();
  const sent = [];
  const { callInputs, attemptState } = phaseInputs(memory.ports, sent);
  const direct = await processStderrDuring(() => sampleDataPhase(callInputs, attemptState));
  assert.deepEqual(memory.lines(), [KEYLESS]);
  assert.deepEqual(direct, []);
  assert.equal(sent.length, 1, 'the group is still sent once, after the warning');
  assert.deepEqual(attemptState.result.created.records, { new_log: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'] });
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
const { dataModelPhase } = require('../../../../../plugins/model-apps/engine/build/writer/data-model.js');
const { environment, serviceError, ticketSpec } = require('../../engine/tests/helpers/entity-provision-vectors.js');

// The columns' change set refused once with the lag of the table just made (as entity-provision-vectors.js's lagBatch, but once): the
// phase reads the table, waits, and resends. The change set's answer, as the service sends it (the batch response with the one refusal):
const CHANGE_SET_REFUSED = '--batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\n'
  + 'Content-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n'
  + '{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}\r\n--changesetresponse_1--\r\n--batchresponse_1--';
const lagOnce = () => environment({
  fail: { createColumns: (args, n) => (n === 1 ? Object.assign(serviceError(400, '0x80040216', 'An unexpected error occurred.'), { cause: CHANGE_SET_REFUSED }) : undefined) },
});

function dataModelInputs(ports, env) {
  const callInputs = { spec: ticketSpec(), opts: { preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], warn: () => {} }, sdk: env.sdk, apply: true, provision: env.provision, ports };
  const attemptState = {
    createdTables: new Set(), owed: { lengths: new Map(), barrier: undefined }, runner: makeRunner({ emit: () => {}, total: 9 }),
    checkLabelLanguagesEarly: false, result: { created: { entities: {} } },
  };
  return { callInputs, attemptState };
}

test('data model: the phase waits and draws its jitter through the lag port, and reads no Date.now or Math.random of its own', async () => {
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
  try {
    await dataModelPhase(callInputs, attemptState);
  } finally {
    Date.now = saved.now;
    Math.random = saved.random;
  }
  assert.deepEqual(env.log.filter((c) => c[0] === 'createColumns').length, 2, 'the refused change set was sent again');
  assert.ok(reads.now > 0 && reads.sleep > 0 && reads.random > 0, `the waits for the table just made went through the port: ${JSON.stringify(reads)}`);
  assert.deepEqual(ambient, { now: 0, random: 0 });
  assert.deepEqual(Object.keys(attemptState.result.created.entities), ['contoso_ticket']);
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
