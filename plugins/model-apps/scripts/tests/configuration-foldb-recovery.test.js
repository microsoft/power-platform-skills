'use strict'; // @test area=build layer=unit kind=golden
// The read-only recovery command (scripts/configuration-recovery.js) and the receipt guards (lib/configuration-create-guard.js) after
// a fault at each write of the default create writer (lib/configuration-create-writer.js through lib/configuration-build.js), pinned
// against answers recorded from the code before it moved into the engine (fixtures/configuration-foldb-recovery.json): each of the
// twelve writes of a first default build in turn has its answer lost after the org committed it (and, for accept-current, answers
// 500 without committing), then the guards answer, `inspect` reads the workspace, each open unit is prepared and resolved
// (accept-current with the private state acknowledged; defer once the App Spec no longer declares its root; cancel-unsent), the
// guards and `inspect` answer again, and the next build runs (helpers/configuration-foldb-vectors.js recoveryCase). Each case records
// the write it faulted, a summary of each answer, and a hash of the whole record. No bound value or connection may reach any of it.
//
// CONFIGURATION_FOLDB_RECOVERY_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('./helpers/configuration-foldb-vectors.js');
const { pinSuite, passSummary, sha } = require('./helpers/configuration-foldb-suite.js');

const { pin, env } = pinSuite({ fixture: 'configuration-foldb-recovery.json', record: process.env.CONFIGURATION_FOLDB_RECOVERY_RECORD === '1' });
// The writes a first default build sends with nothing faulted: every one of them is faulted in turn.
const WRITES = 12;

const code = (settled) => {
  if (!settled) return null;
  if (settled.threw) return `threw ${settled.threw.code}`;
  const p = settled.value && settled.value.payload;
  return p ? `${p.ok ? 'ok' : 'refused'} ${p.code || ''}`.trim() : null;
};
const guardCodes = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v.threw ? v.threw.code : 'clear']));
const units = (settled) => {
  const p = settled && settled.value && settled.value.payload;
  return p && Array.isArray(p.units) ? p.units.map((u) => `${u.state} ${u.root && u.root.kind} ${u.outcome}`) : null;
};

function summary(r) {
  return {
    first: passSummary(r.first),
    guards: guardCodes(r.guards),
    inspect: { answer: code(r.inspect), units: units(r.inspect), reads: r.inspectRequests.length },
    resolutions: r.resolutions.map((x) => ({ prepared: code(x.prepared), resolved: code(x.resolved), writes: [...x.preparedRequests, ...(x.resolvedRequests || [])].filter((q) => q[0] !== 'GET').length })),
    guardsAfter: guardCodes(r.guardsAfter),
    inspectAfter: { answer: code(r.inspectAfter), units: units(r.inspectAfter) },
    next: passSummary(r.next),
  };
}

test('a first default build sends the writes each case faults in turn', async () => {
  const c = await W.recoveryCase(env(), 'lost', WRITES + 1, 'accept-current');
  assert.equal(c.writes, WRITES);
  assert.equal(c.faulted, null);
});

for (const [kind, resolution] of [['lost', 'accept-current'], ['lost', 'defer'], ['lost', 'cancel-unsent'], ['500', 'accept-current']]) {
  test(`a ${kind} at each default write, then ${resolution} and the next build, answer the same`, async () => {
    for (let at = 1; at <= WRITES; at += 1) {
      const c = await W.recoveryCase(env(), kind, at, resolution);
      assert.deepEqual(c.h.org.unexpected, [], `${kind} at ${at}: every request is one the org models`);
      assert.deepEqual(W.leaks(c.record, c.dirs), [], `${kind} at ${at}: no bound value or connection reaches a record or a file`);
      pin(`${kind}@${at}:${resolution}`, { faulted: c.faulted, summary: summary(c.record), sha: sha(JSON.stringify(c.record)) });
    }
  });
}
