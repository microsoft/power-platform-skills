'use strict'; // @test area=engine-core layer=unit kind=guard
// What the engine does to an error its host throws is fixed: the same reads and writes, in the same order, as it has always made. An
// answer may be corrected only from what the engine itself holds of the run (that a write call returned, that the run made a folder),
// never by reading a member or descriptor of the host's error it did not read before, or writing to it what it did not write before —
// so a frozen error, a Proxy that revokes itself, or an error the host throws again later is answered as it always was.
// (docs/architecture/hosted-operations.md, "What a failure says it changed".)
//
// This drives every operation in the registry (enumerated here, so a new one is covered without being listed), for each input
// (helpers/catalogue-inputs.js), with and without the caller's hooks and under both diagnostics levels, through each host call point
// throwing — plainly, after its effect, each also with an error that cannot be marked — and the SDK's projector throwing; every error
// a host function throws is a Proxy that records each access (helpers/catalogue-world.js `recordErrors`). The catalogue's host answers
// every call with undefined, so no run reaches spec.writeDoc's write or gets past prepare-compiler-refresh's first check: those calls
// are driven too, by hosts that answer enough to reach them (helpers/thrown-error-targets.js). The access sequences are pinned per
// operation (fixtures/thrown-error-access.json): how many runs make each sequence, and a digest of which run made which, so one access
// more, less or reordered in any run fails here. They were recorded on the engine this unit started from, and are equal there, run for
// run. THROWN_ERROR_ACCESS_WRITE=<path> writes what this run saw, to review and copy over the fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createEngineWithProfile, CAPABILITIES } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { INPUTS } = require('./helpers/catalogue-inputs.js');
const { PROFILE, world, callPointRefusals } = require('./helpers/catalogue-world.js');
const { targetedRuns } = require('./helpers/thrown-error-targets.js');
const engineIndex = require('../../../../../plugins/model-apps/engine/index.js');

const PINNED_FILE = path.join(__dirname, 'fixtures', 'thrown-error-access.json');
const PINNED = JSON.parse(fs.readFileSync(PINNED_FILE, 'utf8'));

async function accesses(op, input, refusal, { hooksGiven, diagnostics }) {
  const w = world({ ...refusal, recordErrors: true });
  const engine = createEngineWithProfile(w.ports, PROFILE, { capabilities: [...CAPABILITIES, 'legacy'], services: w.services, sdk: w.sdk, diagnostics });
  try {
    await engine.run({ op: op.id, input }, hooksGiven ? w.hooks : undefined);
  } catch {
    // Under full diagnostics a throw outside an operation rejects run(), as it always did; what was read of the error is still recorded.
  }
  return { calls: w.calls(), sequence: w.errorLog.join('; ') };
}

// Per operation: each access sequence and how many runs made it, and a digest of the sorted (run, sequence) lines.
const seen = {};
const summary = (runs) => {
  const counts = {};
  for (const sequence of Object.values(runs)) counts[sequence || '(none)'] = (counts[sequence || '(none)'] || 0) + 1;
  const lines = Object.keys(runs).sort().map((run) => `${run}\t${runs[run]}`).join('\n');
  return { runs: Object.keys(runs).length, digest: crypto.createHash('sha256').update(lines).digest('hex').slice(0, 16),
    sequences: Object.fromEntries(Object.keys(counts).sort().map((s) => [s, counts[s]])) };
};

for (const op of OPERATIONS) {
  test(`${op.id}: every error a host function throws is read and written as it always was`, async () => {
    const runs = {};
    for (const [i, input] of INPUTS[op.id].entries()) {
      for (const hooksGiven of [false, true]) {
        for (const diagnostics of ['safe', 'full']) {
          const modes = { hooksGiven, diagnostics };
          const given = await accesses(op, input, {}, modes);
          for (const refusal of callPointRefusals(given.calls)) {
            runs[`#${i} ${refusal.name} | ${diagnostics}${hooksGiven ? '+hooks' : ''}`] = (await accesses(op, input, refusal, modes)).sequence;
          }
        }
      }
    }
    seen[op.id] = summary(runs);
    assert.deepEqual(seen[op.id], PINNED[op.id], `${op.id}: the engine's accesses to a thrown host error are not the pinned ones (fixtures/thrown-error-access.json)`);
  });
}

test('the host calls the catalogue cannot reach, each throwing, have the thrown error read and written as it always was', async (t) => {
  const runs = await targetedRuns(engineIndex);
  seen['(targeted)'] = summary(Object.fromEntries(Object.entries(runs).map(([run, { sequence }]) => [run, sequence])));
  t.diagnostic(`targeted runs: ${seen['(targeted)'].runs}`);
  assert.deepEqual(seen['(targeted)'], PINNED['(targeted)'], 'the engine\'s accesses to a thrown host error are not the pinned ones (fixtures/thrown-error-access.json)');
});

test('every operation was driven, and no pinned operation is gone', (t) => {
  const total = Object.values(seen).reduce((n, s) => n + s.runs, 0);
  t.diagnostic(`runs with a thrown host error: ${total}, over ${OPERATIONS.length} operations and the calls the catalogue cannot reach`);
  if (process.env.THROWN_ERROR_ACCESS_WRITE) {
    const ordered = Object.fromEntries(Object.keys(seen).sort().map((id) => [id, seen[id]]));
    fs.writeFileSync(process.env.THROWN_ERROR_ACCESS_WRITE, `${JSON.stringify(ordered, null, 2)}\n`);
  }
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(PINNED).sort());
  assert.ok(total > 0);
});
