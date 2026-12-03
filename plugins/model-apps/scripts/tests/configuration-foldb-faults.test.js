'use strict'; // @test area=build layer=unit kind=golden
// The faults of the protected configuration route (lib/configuration-protected.js through lib/configuration-build.js), pinned against
// answers recorded from the code before it moved into the engine (fixtures/configuration-foldb-faults.json): each of the nine writes
// of a first protected build is faulted in turn (an answer lost after the org committed it, a 400 refusal with a Dataverse code, 401, 412, 429,
// 500), then the next build
// runs twice with nothing faulted (helpers/configuration-foldb-vectors.js protectedFaultCase). Each case records the write it
// faulted, what each run decided and sent (helpers/configuration-foldb-suite.js passSummary), and a hash of every run's whole record
// (each request with a hash of its body, the stop, the files under the store). No bound value or connection may reach any of it.
//
// CONFIGURATION_FOLDB_FAULTS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('./helpers/configuration-foldb-vectors.js');
const { pinSuite, passSummary, sha } = require('./helpers/configuration-foldb-suite.js');

const { pin, env } = pinSuite({ fixture: 'configuration-foldb-faults.json', record: process.env.CONFIGURATION_FOLDB_FAULTS_RECORD === '1' });
// The writes a first protected build sends with nothing faulted: every one of them is faulted in turn.
const WRITES = 9;

test('a first protected build sends the writes each case faults in turn', async () => {
  const c = await W.protectedFaultCase(env(), 'lost', WRITES + 1);
  assert.equal(c.writes, WRITES);
  assert.equal(c.faulted, null);
});

for (const kind of ['lost', '400', '401', '412', '429', '500']) {
  test(`a ${kind} at each protected write, then the next builds, answer the same`, async () => {
    for (let at = 1; at <= WRITES; at += 1) {
      const c = await W.protectedFaultCase(env(), kind, at);
      assert.deepEqual(c.h.org.unexpected, [], `${kind} at ${at}: every request is one the org models`);
      assert.deepEqual(W.leaks(c.runs, c.dirs), [], `${kind} at ${at}: no bound value or connection reaches a record or a file`);
      pin(`${kind}@${at}`, { faulted: c.faulted, runs: c.runs.map(passSummary), sha: sha(JSON.stringify(c.runs)) });
    }
  });
}
