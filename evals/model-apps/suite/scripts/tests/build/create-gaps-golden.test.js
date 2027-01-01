'use strict'; // @test area=build layer=recorded kind=golden
// The create decisions the first two goldens left out (create-decisions-golden.test.js, push-outcome-golden.test.js), pinned as
// recorded from the code at the fold's base (commit 81967fb6f, before any of these modules moved or split): the id of a create whose
// name is given as Node bytes (a Buffer, including a view into a larger pool), the identity mode an app spec selects, the pass-through
// port's probes and its rethrow of a failed execute, the build's reading of a transport error the port stamped (never dispatched, or
// its answer begun), and a push read with `ownCreate: false` or reported as unpublished. The inputs and the answers are made by
// helpers/create-gap-answers.js, which recorded this file over that commit's modules. A changed answer here can make a build send a
// create twice or under another id, so the record is never regenerated to make this pass: a difference is a behaviour change to explain.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const GOLDEN = require('../fixtures/create-gaps-golden.json');
const { answersUnder } = require('../helpers/create-gap-answers.js');

test('the create decisions the first goldens left out are answered by today\'s modules exactly as recorded before the fold', async () => {
  const answers = await answersUnder(path.join(PLUGIN_ROOT));
  for (const key of Object.keys(GOLDEN)) assert.deepStrictEqual(answers[key], GOLDEN[key], key);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
  // Control: the record holds the decisions it names, not an empty shape.
  assert.ok(GOLDEN.identity.bufferNames.length >= 6 && GOLDEN.stamped.length > 1000 && GOLDEN.pushes.length > 50 && GOLDEN.rethrow.every(([same]) => same));
});
