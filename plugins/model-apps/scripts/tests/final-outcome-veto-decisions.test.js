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
