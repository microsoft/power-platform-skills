'use strict'; // @test area=build layer=unit kind=behaviour
// The sample-data phase writes its one warning (a group of sample rows with no idempotency key) through the writer's diagnostics
// port (`callInputs.ports.diagnostics.line`, engine/ports/writer.js), not to the process's stderr: the phase runs in engine/ with no
// host, so the line must reach whatever the host composed. On the local route that port is keep-primary's stderr report
// (sdk-build.js nodeWriterPorts), which writes the same text to the same stream, so the command line prints what it printed.
// A caller that hands the phase no diagnostics port is refused by name before the phase reads or sends anything.
const test = require('node:test');
const assert = require('node:assert/strict');

const { sampleDataPhase } = require('../../engine/build/writer/sample-data.js');
const { makeRunner } = require('../../engine/features/tables/entity-provision.js');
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
