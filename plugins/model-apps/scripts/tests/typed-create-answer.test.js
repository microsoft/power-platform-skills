'use strict';
// A LOST CREATE ON AN SDK THAT ANSWERS TYPED OUTCOMES (lib/typed-create-answer.js, read by lib/push-outcome.js).
//
// Such an SDK answers a create whose outcome is unknown by value, and the push-result adapter (engine/compat/push-result.js) throws
// that as its own PUSH_OUTCOME_UNKNOWN, the SDK's error beneath it. The build's rules for a lost create read that error as they read
// the vendored bundle's thrown one: a view stopped so is kept for a rerun at the same id, and a form's stop names the spec field that
// binds to the row. An adoption at an id this build minted for an ordinary create is told as that create's own lost answer.
const test = require('node:test');
const assert = require('node:assert/strict');

require('../vendor/cds-maker-sdk.v2.node.cjs');
const V2 = require('../vendor/cds-maker-sdk.v2.core.cjs');
const { createPushResultAdapter } = require('../../engine/compat/push-result.js');
const { ConnectionError } = require('../lib/maker-sdk.js');
const { retryPolicyFor, RETRY } = require('../lib/retry-policy.js');
const { unansweredCreateHalt, lostViewAnswer, viewRerunHalt, reportPartialPush, viewCreatesIn } = require('../lib/push-outcome.js');

const A = createPushResultAdapter(V2, { typed: true });
const ENV = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const VIEW = `${ENV}/savedqueries?$select=savedqueryid`;
const FORM = `${ENV}/systemforms?$select=formid`;
const FORM_REMEDY = 'If it is your form, set `forms[].formId` to this ID and run the build again.';
const lostCreate = (type, id, words, url) => Object.assign(new V2.SdkError('ARTIFACT_CREATE_OUTCOME_UNKNOWN', `The ${type} create returned no usable answer. The ${type} may exist at ${id}; no second create was sent. ${words}`),
  { cause: new ConnectionError(url, 0, 'socket hang up', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })) });
// What the adapter throws for a typed `unknown` answer of a create nothing was recorded for.
function typedStop(type, id, error) {
  try {
    A.single({ type, id, outcome: 'unknown', error, knownEffects: [], primary: 'unknown', local: { kind: 'notAttempted' }, publish: { kind: 'notRequested' } });
  } catch (thrown) {
    assert.strictEqual(thrown.code, 'PUSH_OUTCOME_UNKNOWN');
    return thrown;
  }
  assert.fail('the adapter answered an unknown outcome without throwing');
}
const occurrences = (text, part) => text.split(part).length - 1;

test('a typed view create whose answer was lost is the view rule\'s lost answer, kept for a rerun at the same id', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c01';
  const sdk = lostCreate('view', id, 'A read of that ID did not prove it is the view this create sent: the row holds another view. Keep the draft and compare that ID before trying again.', VIEW);
  const stop = typedStop('view', id, sdk);
  const answer = lostViewAnswer(stop);
  assert.ok(answer, 'the adapter\'s stop is read through to the SDK\'s error');
  assert.strictEqual(answer.reason, 'the row holds another view');
  assert.strictEqual(answer.answered, sdk);
  const halt = viewRerunHalt('Open Projects', id, answer, stop);
  assert.match(halt.message, /It will use the same ID/);
  assert.strictEqual(halt.cause, stop, 'the adapter\'s stop, whose facts say never send it again, stays the cause');
  // A view built in-process (no workspace) has no record: it stops without promising the same id, never as the adapter's bare stop.
  const unrecorded = viewCreatesIn({}, () => assert.fail('no record is loaded')).lost({}, stop, { type: 'view', id, name: 'Open Projects' });
  assert.match(unrecorded.message, new RegExp(`could not record view ID ${id}`));
});

test('a typed create answered 502 or 429 at its own POST stops in the create rule\'s words, never as the adapter\'s', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c02';
  const stop502 = typedStop('view', id, new ConnectionError(VIEW, 502, 'Bad Gateway', 'Bad Gateway'));
  assert.strictEqual(lostViewAnswer(stop502).words, 'returned HTTP 502');
  const form502 = unansweredCreateHalt(stop502, { type: 'form', id, name: 'Main' });
  assert.strictEqual(form502, null, 'a view\'s answer is never read as a form\'s');
  const stopForm = typedStop('form', id, new ConnectionError(FORM, 504, 'Gateway Timeout', 'Gateway Timeout'));
  const halt = unansweredCreateHalt(stopForm, { type: 'form', id, name: 'Main' });
  assert.ok(halt.message.startsWith(`The form create for 'Main' was answered HTTP 504, so it may have been applied. The form may exist at ${id}`), halt.message);
  assert.strictEqual(occurrences(halt.message, FORM_REMEDY), 1);
  assert.strictEqual(halt.cause, stopForm);
  assert.strictEqual(retryPolicyFor(halt), RETRY.NEVER);
  const stop429 = typedStop('view', id, new ConnectionError(VIEW, 429, 'Too Many Requests', 'Too Many Requests'));
  const limited = viewRerunHalt('Open Projects', id, lostViewAnswer(stop429), stop429);
  assert.match(limited.message, /^The create of view 'Open Projects' returned HTTP 429 \(Too Many Requests\)\. That answer does not confirm/);
});

test('a form create the SDK marked lost names the spec field once, whichever SDK worded it', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c03';
  const what = { type: 'form', id, name: 'Main' };
  const newer = lostCreate('form', id, 'Keep the draft. Inspect that ID before retrying: if it holds this form, bind to it rather than creating it again; if it holds nothing, push the draft again.', FORM);
  for (const error of [newer, typedStop('form', id, newer)]) {
    const halt = unansweredCreateHalt(error, what);
    assert.ok(halt.message.startsWith(newer.message), halt.message);
    assert.strictEqual(occurrences(halt.message, FORM_REMEDY), 1);
    assert.strictEqual(halt.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN');
    assert.strictEqual(halt.cause, error);
  }
  // The vendored bundle's own words already end in the advice: its stop is kept exactly as it came.
  const vendored = lostCreate('form', id, `Keep the draft. Check that ID before rerunning. ${FORM_REMEDY}`, FORM);
  assert.strictEqual(unansweredCreateHalt(vendored, what), null);
  // A view's marked loss is the view rule's (lostViewAnswer), never this one.
  assert.strictEqual(unansweredCreateHalt(lostCreate('view', id, 'Keep the draft.', VIEW), { type: 'view', id, name: 'Open Projects' }), null);
});

test('an adopted row is told as the ordinary create\'s lost answer only at an id this build pushed as one', () => {
  const minted = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c04';
  const declared = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c05';
  let sent = 0;
  viewCreatesIn({}, () => null).push({}, () => { sent += 1; }, { type: 'view', id: minted.toUpperCase(), name: 'Open Projects' });
  assert.strictEqual(sent, 1);
  const said = (id) => {
    const warns = [];
    reportPartialPush(A.single({ type: 'view', id, outcome: 'adopted', local: { kind: 'recorded' }, publish: { kind: 'notRequested' } }), `view ${id}`, (w) => warns.push(w));
    return warns.join('\n');
  };
  assert.match(said(minted), /answer was lost.*so it was adopted/);
  assert.match(said(declared), /adopted as it stands/);
});
