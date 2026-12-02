'use strict'; // @test area=build layer=unit kind=behaviour
// The final-outcome veto's decision table (engine/tests/helpers/final-outcome-veto-vectors.js): which SDK it wraps, which answers it
// reads as final, what it notes and blocks, which reads it makes for the scope and in what order, and in how many promise turns the
// caller sees the answer. The golden was recorded from the code before it moved into the engine; the module decides whether a write is
// ever sent again and whether a table may be published, so any differing byte is a change of behaviour, not a refresh.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readGoldenText } = require('./helpers/golden-text.js');
const { finalOutcomeVetoVectors } = require('../../engine/tests/helpers/final-outcome-veto-vectors.js');

const GOLDEN = path.join(__dirname, 'golden', 'final-outcome-veto-decisions.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;
const nodeVectors = () => finalOutcomeVetoVectors({
  vetoFinalPushes: require('../../engine/managed/final-outcome-veto.js').vetoFinalPushes,
  markGuardedDeletes: require('../../engine/compat/push-result.js').markGuardedDeletes,
  finalOutcomesOf: require('../../engine/support/push-facts.js').finalOutcomesOf,
});

test('under Node the veto decides every row as the golden recorded', async () => {
  assert.equal(text(await nodeVectors()), readGoldenText(GOLDEN));
});

test('the library path binds the engine\'s veto: the same function', () => {
  assert.equal(require('../lib/final-outcome-veto.js').vetoFinalPushes, require('../../engine/managed/final-outcome-veto.js').vetoFinalPushes);
});

test('in a hosted realm the veto decides every row as under Node, and reaches for nothing the hosting worker lacks', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { veto: 'managed/final-outcome-veto.js', compat: 'compat/push-result.js', facts: 'support/push-facts.js' },
    helpers: { provisionVectors: 'entity-provision-vectors.js', vectors: 'final-outcome-veto-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.finalOutcomeVetoVectors);
  const inRealm = await run({
    vetoFinalPushes: copy.toHost(hosted.engine.veto.vetoFinalPushes),
    markGuardedDeletes: copy.toHost(hosted.engine.compat.markGuardedDeletes),
    finalOutcomesOf: copy.toHost(hosted.engine.facts.finalOutcomesOf),
  });
  assert.equal(text(inRealm), readGoldenText(GOLDEN));
  assert.deepEqual(hosted.trespass(), [], 'the veto reached for nothing the hosting worker lacks');
});