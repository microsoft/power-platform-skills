'use strict';

// The fault pins and recovery pins of the protected configuration write modules, dealt over several test files by fault kind
// (configuration-foldb-faults*.test.js) and by resolution (configuration-foldb-recovery*.test.js). In one file each, a slow Windows
// runner took about 70 s for the faults and 46 s for the recovery, and the bare-V8 proofs run every pin file again in a child
// `node --test` that cuts a file at 60 s (helpers/bare-engine-swap.js): so each group holds what takes about 20 s there, and each file
// runs in a process of its own, beside the others. Every case is the one the single file ran; the groups together hold every kind at
// every write, and the first file of each fixture checks that they cover each section of the fixture once (groupsCoverFixture).
//
// A case records the write it faulted, what each run decided and sent (helpers/configuration-foldb-suite.js passSummary), and a hash of
// every run's whole record. No bound value or connection may reach any of it.
//
// CONFIGURATION_FOLDB_FAULTS_RECORD=1 / CONFIGURATION_FOLDB_RECOVERY_RECORD=1 rewrite the sections a file pins; only ever from the code
// the pins are meant to hold, and one file at a time (helpers/configuration-foldb-suite.js pinSuite `shared`).
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('./configuration-foldb-vectors.js');
const { pinSuite, passSummary, sha } = require('./configuration-foldb-suite.js');

// The writes a first protected build sends with nothing faulted, and those of a first default build: every one is faulted in turn.
const PROTECTED_WRITES = 9;
const DEFAULT_WRITES = 12;

// Fault kind -> file. Paired by the time each kind took on the slowest runner, so the files take about as long.
const FAULT_GROUPS = Object.freeze({
  'lost-429': Object.freeze(['lost', '429']),
  '400-401': Object.freeze(['400', '401']),
  '412-500': Object.freeze(['412', '500']),
});
// [fault kind, resolution] -> file, the same way.
const RECOVERY_GROUPS = Object.freeze({
  'accept-cancel': Object.freeze([Object.freeze(['lost', 'accept-current']), Object.freeze(['lost', 'cancel-unsent'])]),
  'defer-500': Object.freeze([Object.freeze(['lost', 'defer']), Object.freeze(['500', 'accept-current'])]),
});

const groupOf = (groups, name) => {
  if (!Object.hasOwn(groups, name)) throw new Error(`configuration-foldb-fault-groups: no group ${JSON.stringify(name)} (${Object.keys(groups).join(', ')})`);
  return groups[name];
};

// The sections of the groups together, in order, each once.
const faultSections = () => Object.values(FAULT_GROUPS).flat().flatMap((kind) => Array.from({ length: PROTECTED_WRITES }, (_, i) => `${kind}@${i + 1}`));
const recoverySections = () => Object.values(RECOVERY_GROUPS).flat()
  .flatMap(([kind, resolution]) => Array.from({ length: DEFAULT_WRITES }, (_, i) => `${kind}@${i + 1}:${resolution}`));

// A split must not drop a case: the groups' sections are the fixture's, each once. Not while recording, when the fixture is rewritten.
function groupsCoverFixture(label, sections, fixtureSections, record) {
  test(`the ${label} files together pin every section of the fixture, each once`, { skip: record && 'recording' }, () => {
    const listed = sections();
    assert.equal(new Set(listed).size, listed.length, 'a section is pinned by two files');
    assert.deepEqual([...listed].sort(), [...fixtureSections()].sort());
  });
}

const RECORD_FAULTS = () => process.env.CONFIGURATION_FOLDB_FAULTS_RECORD === '1';
const RECORD_RECOVERY = () => process.env.CONFIGURATION_FOLDB_RECOVERY_RECORD === '1';

// The fault pins of one group: each of the nine writes of a first protected build is faulted in turn (an answer lost after the org
// committed it, a 400 refusal with a Dataverse code, 401, 412, 429, 500), then the next build runs twice with nothing faulted
// (helpers/configuration-foldb-vectors.js protectedFaultCase). The first group also checks the count of writes and the coverage.
function protectedFaultPins(name) {
  const kinds = groupOf(FAULT_GROUPS, name);
  const record = RECORD_FAULTS();
  const { pin, env, sections } = pinSuite({ fixture: 'configuration-foldb-faults.json', record, shared: true });
  if (name === Object.keys(FAULT_GROUPS)[0]) {
    groupsCoverFixture('protected fault', faultSections, sections, record);
    test('a first protected build sends the writes each case faults in turn', async () => {
      const c = await W.protectedFaultCase(env(), 'lost', PROTECTED_WRITES + 1);
      assert.equal(c.writes, PROTECTED_WRITES);
      assert.equal(c.faulted, null);
    });
  }
  for (const kind of kinds) {
    test(`a ${kind} at each protected write, then the next builds, answer the same`, async () => {
      for (let at = 1; at <= PROTECTED_WRITES; at += 1) {
        const c = await W.protectedFaultCase(env(), kind, at);
        assert.deepEqual(c.h.org.unexpected, [], `${kind} at ${at}: every request is one the org models`);
        assert.deepEqual(W.leaks(c.runs, c.dirs), [], `${kind} at ${at}: no bound value or connection reaches a record or a file`);
        pin(`${kind}@${at}`, { faulted: c.faulted, runs: c.runs.map(passSummary), sha: sha(JSON.stringify(c.runs)) });
      }
    });
  }
}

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

function recoverySummary(r) {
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

// The recovery pins of one group: each of the twelve writes of a first default build in turn has its answer lost after the org
// committed it (and, for accept-current, answers 500 without committing), then the guards answer, `inspect` reads the workspace, each
// open unit is prepared and resolved, the guards and `inspect` answer again, and the next build runs
// (helpers/configuration-foldb-vectors.js recoveryCase). The first group also checks the count of writes and the coverage.
function recoveryPins(name) {
  const cases = groupOf(RECOVERY_GROUPS, name);
  const record = RECORD_RECOVERY();
  const { pin, env, sections } = pinSuite({ fixture: 'configuration-foldb-recovery.json', record, shared: true });
  if (name === Object.keys(RECOVERY_GROUPS)[0]) {
    groupsCoverFixture('recovery', recoverySections, sections, record);
    test('a first default build sends the writes each case faults in turn', async () => {
      const c = await W.recoveryCase(env(), 'lost', DEFAULT_WRITES + 1, 'accept-current');
      assert.equal(c.writes, DEFAULT_WRITES);
      assert.equal(c.faulted, null);
    });
  }
  for (const [kind, resolution] of cases) {
    test(`a ${kind} at each default write, then ${resolution} and the next build, answer the same`, async () => {
      for (let at = 1; at <= DEFAULT_WRITES; at += 1) {
        const c = await W.recoveryCase(env(), kind, at, resolution);
        assert.deepEqual(c.h.org.unexpected, [], `${kind} at ${at}: every request is one the org models`);
        assert.deepEqual(W.leaks(c.record, c.dirs), [], `${kind} at ${at}: no bound value or connection reaches a record or a file`);
        pin(`${kind}@${at}:${resolution}`, { faulted: c.faulted, summary: recoverySummary(c.record), sha: sha(JSON.stringify(c.record)) });
      }
    });
  }
}

module.exports = { FAULT_GROUPS, RECOVERY_GROUPS, protectedFaultPins, recoveryPins };
