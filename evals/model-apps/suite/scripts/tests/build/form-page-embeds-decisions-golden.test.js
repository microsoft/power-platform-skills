'use strict'; // @test area=build layer=recorded kind=golden
// The decisions of the form page embeds step, pinned as recorded from the code before it moved into the engine: what the spec gate says,
// what the plan does with a form as read, every request the step sends to the form backend and the create port in order, what it
// reports and the halt it ends on, and how a deployed form is checked. The step changes forms in a user's environment, so the record is
// never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/form-page-embeds-decisions.golden.json');
const { formPageEmbedsTranscript } = require('../../../engine/tests/helpers/form-page-embeds-cases.js');

test('form page embeds: validate, plan, apply, step, phase rule and FormXML check answer exactly as recorded', async () => {
  const transcript = await formPageEmbedsTranscript(require('../../../../../../plugins/model-apps/engine/features/app/form-page-embeds.js'));
  for (const part of Object.keys(GOLDEN)) assert.deepStrictEqual(transcript[part], GOLDEN[part], part);
  assert.deepStrictEqual(Object.keys(transcript), Object.keys(GOLDEN));
});
