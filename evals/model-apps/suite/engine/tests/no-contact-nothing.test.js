'use strict'; // @test area=engine-core layer=unit kind=guard
// A failed run answers 'nothing' on one of two grounds. Either the failure says so by a mechanism the engine has always had — a refusal,
// a read-only operation's failure, an operation's own statement of what it left — or the failure says only that what changed is not
// known and the engine's own record of the invocation shows no contact with its host: no member read, no function called, of the
// host's ports, token source, services or the maker SDK. Nothing a host says turns an 'unknown' into a 'nothing'. This drives every
// operation in the registry (enumerated here, so a new one is covered without being listed) through each refusal it can give, over a
// host whose every member read and every call is recorded:
//   - invalid input at each field the operation's input declares (a value of the wrong type), and without each required one;
//   - each port it needs missing: undeclared (refused at admission, before anything is read), and declared but bound to nothing
//     (refused once it is read); and the URL service missing, for one that needs it;
//   - the run as the recording host answers it, then each host call point throwing — plainly, and after it did its effect (an
//     SdkError, so the SDK's projector is asked about it), each also with an error that cannot be marked (frozen, sealed, not
//     extensible), so an answer that depends on marking the host's error is driven both ways;
//   - the SDK's projector throwing, and one that records an effect of its own;
// each with and without the caller's hooks and under both diagnostics levels, and asserts: outcome 'nothing' ⇒ the recording saw no
// contact in that invocation, or the run is one of STATED — every run pinned that answers 'nothing' after contact by the operations'
// own statements, so one more cannot appear unnoticed. An outcome inside the error's details never names another outcome than the
// envelope's.
//
// The caller's own code is not host contact (docs/architecture/hosted-operations.md): traps on its request object (the requests here
// are plain data) and its hooks — their reads and calls are recorded apart and not counted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEngineWithProfile, CAPABILITIES } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { SERVICES } = require('./helpers/node-url-facts.js');
const { INPUTS } = require('./helpers/catalogue-inputs.js');
const { PROFILE, world, inputRefusals, callPointRefusals } = require('./helpers/catalogue-world.js');

const OUTCOMES = ['nothing', 'partial', 'unknown'];
// The runs that answer 'nothing' after contact with the host, each on a ground the engine has always had: 'refusal' — a refusal the
// engine or the operation makes once its ports are read (CAPABILITY_UNAVAILABLE for a port bound to nothing, INVALID_INPUT,
// SPEC_INVALID); 'read-only' — the failure of an operation that changes nothing; 'statement' — a mutating operation's own statement
// that it changed nothing (a lease refused before it called back, a stop before the operation ran). Pinned at the grain of the run:
// for each (operation, ground, error code), exactly which (input, refusal) answered so, and in which modes (diagnostics level, with or
// without hooks) — so one more such run, anywhere and in any mode, fails here, and no gain in one mode is offset by a loss in another.
// NO_CONTACT_STATED_WRITE=<path> writes what this run saw, to review and copy over the fixture.
const STATED_FILE = path.join(__dirname, 'fixtures', 'no-contact-stated.json');
const STATED = JSON.parse(fs.readFileSync(STATED_FILE, 'utf8'));

// The (operation, refusal) pairs and every run's outcome, gathered over the per-operation tests.
const tally = { pairs: 0, runs: 0, nothing: 0, unknown: 0, partial: 0, ok: 0, rejected: 0, noContact: 0, stated: 0, hooksOnly: 0 };
const statedSeen = {};

// The outcomes the error's details name, wherever they sit (page.command's printed failure carries one).
function innerOutcomes(value, path = 'details', out = []) {
  if (value === null || typeof value !== 'object') return out;
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'outcome' && OUTCOMES.includes(inner)) out.push(`${path}.${key}`);
    else innerOutcomes(inner, `${path}.${key}`, out);
  }
  return out;
}

async function drive(op, input, refusal, { hooksGiven, diagnostics, at }) {
  const w = world(refusal);
  const declared = [...CAPABILITIES, 'legacy'].filter((name) => name !== refusal.undeclared);
  const services = refusal.noUrl ? { facts: SERVICES.facts } : w.services;
  const engine = createEngineWithProfile(w.ports, PROFILE, { capabilities: declared, services, sdk: w.sdk, diagnostics });
  w.log.length = 0;
  w.hookLog.length = 0;
  let answer;
  try {
    answer = await engine.run({ op: op.id, input: refusal.input || input }, hooksGiven ? w.hooks : undefined);
  } catch {
    // Under full diagnostics a throw outside an operation rejects run(), as it always did: no outcome is answered.
    tally.rejected += 1;
    return { calls: w.calls() };
  }
  tally.runs += 1;
  const where = `${op.id} ${refusal.name} (${hooksGiven ? 'hooks' : 'no hooks'}, ${diagnostics})`;
  if (answer.ok) {
    tally.ok += 1;
    return { calls: w.calls() };
  }
  const { outcome } = answer.error;
  tally[outcome] += 1;
  if (outcome === 'nothing') {
    if (w.log.length === 0) {
      tally.noContact += 1;
      if (w.hookLog.length) tally.hooksOnly += 1;
    } else {
      const ground = answer.error.code !== 'OPERATION_FAILED' ? 'refusal' : (op.mutates ? 'statement' : 'read-only');
      const triple = `${op.id} ${ground} ${answer.error.code}`;
      const seen = statedSeen[triple] || (statedSeen[triple] = {});
      (seen[`${at} ${refusal.name}`] = seen[`${at} ${refusal.name}`] || []).push(`${diagnostics}${hooksGiven ? '+hooks' : ''}`);
      tally.stated += 1;
    }
  }
  for (const path of innerOutcomes(answer.error.details)) {
    const named = path.split('.').slice(1).reduce((v, k) => v[k], answer.error.details);
    assert.equal(named, outcome, `${where}: ${path} says '${named}' beside the envelope's '${outcome}'`);
  }
  return { calls: w.calls() };
}

// The runs that answered 'nothing' after contact, as the fixture holds them: for each (input, refusal), the modes it did so in — its
// diagnostics level, '+hooks' when the caller's hooks were given — sorted and joined, so the order of the drive does not matter and a
// run gained in one mode cannot hide one lost in another.
const pinned = (map, prefix = '') => Object.fromEntries(Object.keys(map).filter((k) => k.startsWith(prefix)).sort()
  .map((k) => [k, Object.fromEntries(Object.keys(map[k]).sort().map((r) => [r, Array.isArray(map[k][r]) ? [...new Set(map[k][r])].sort().join(' ') : map[k][r]]))]));

for (const op of OPERATIONS) {
  test(`${op.id}: every refusal that answers 'nothing' had no contact with the host or the SDK, or is a pinned statement`, async () => {
    for (const [i, input] of INPUTS[op.id].entries()) {
      for (const hooksGiven of [false, true]) {
        for (const diagnostics of ['safe', 'full']) {
          const modes = { hooksGiven, diagnostics, at: `#${i}` };
          const given = await drive(op, input, { name: 'as given' }, modes);
          const refusals = [...inputRefusals(op, input), ...callPointRefusals(given.calls)];
          if (hooksGiven && diagnostics === 'safe') tally.pairs += refusals.length + 1;
          for (const refusal of refusals) await drive(op, input, refusal, modes);
        }
      }
    }
    assert.deepEqual(pinned(statedSeen, `${op.id} `), pinned(STATED, `${op.id} `),
      `${op.id}: the runs that answer 'nothing' after contact with the host are not the pinned ones (fixtures/no-contact-stated.json)`);
  });
}

test('the catalogue was driven: every \'nothing\' is either contact-free or a pinned statement, and every pinned statement still occurs', (t) => {
  const triples = Object.keys(statedSeen);
  t.diagnostic(`(operation, refusal) pairs: ${tally.pairs}; runs: ${tally.runs} (+${tally.rejected} rejected under full diagnostics); `
    + `nothing: ${tally.nothing} (no contact: ${tally.noContact}, of which hooks only: ${tally.hooksOnly}; stated: ${tally.stated} over ${triples.length} (operation, ground, code) triples — ${triples.filter((p) => p.includes(' statement ')).sort().join(', ')} by statement), `
    + `unknown: ${tally.unknown}, partial: ${tally.partial}, ok: ${tally.ok}`);
  if (process.env.NO_CONTACT_STATED_WRITE) fs.writeFileSync(process.env.NO_CONTACT_STATED_WRITE, `${JSON.stringify(pinned(statedSeen), null, 2)}\n`);
  assert.ok(tally.noContact > 0, 'the pure refusals of the caller\'s input still answer nothing');
  assert.ok(tally.unknown > 0);
  assert.deepEqual(pinned(statedSeen), pinned(STATED), 'the runs that answer \'nothing\' after contact are not the pinned ones (fixtures/no-contact-stated.json)');
});
