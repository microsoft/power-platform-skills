'use strict'; // @test area=build layer=unit kind=behaviour
// A LOST CREATE ON AN SDK THAT ANSWERS TYPED OUTCOMES (host/push-outcome.js).
//
// Such an SDK answers a create whose outcome is unknown by value, and the push-result adapter (engine/transport/push-result.js) throws
// that as its own PUSH_OUTCOME_UNKNOWN, the SDK's error beneath it. The build's rules for a lost create read that error as they read
// the vendored bundle's thrown one: a view stopped so is kept for a rerun at the same id, and a form's stop names the spec field that
// binds to the row. An adoption the build's own ordinary create met is told as that create's own lost answer; any other as it stands.
const test = require('node:test');
const assert = require('node:assert/strict');

require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const SDK_CORE = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const { createPushResultAdapter } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { ConnectionError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { retryPolicyFor, RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { unansweredCreateHalt, lostViewAnswer, viewRerunHalt, requireSuccessfulPush, viewCreatesIn } = require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js');

const A = createPushResultAdapter(SDK_CORE, { typed: true });
const ENV = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const VIEW = `${ENV}/savedqueries?$select=savedqueryid`;
const FORM = `${ENV}/systemforms?$select=formid`;
const FORM_REMEDY = 'If it is your form, set `forms[].formId` to this ID and run the build again.';
const lostCreate = (type, id, words, url) => Object.assign(new SDK_CORE.SdkError('ARTIFACT_CREATE_OUTCOME_UNKNOWN', `The ${type} create returned no usable answer. The ${type} may exist at ${id}; no second create was sent. ${words}`),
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

const adopted = (id) => A.single({ type: 'view', id, outcome: 'adopted', local: { kind: 'recorded' }, publish: { kind: 'notRequested' } });
const said = (id, own) => {
  const warns = [];
  requireSuccessfulPush(adopted(id), `view ${id}`, (w) => warns.push(w), own);
  return warns.join('\n');
};

test('an adopted row is told as the ordinary create\'s lost answer only where the build pushed its own create', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c04';
  assert.match(said(id, { ownCreate: true }), /answer was lost.*so it was adopted/);
  assert.match(said(id), /adopted as it stands/);
});

test('two builds in one process: the second build\'s declared row is never told as an earlier attempt\'s create', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c05';
  // The first build pushes an ordinary view at `id` (in-process, no workspace record), as host/sdk-build.js does.
  let sent = 0;
  viewCreatesIn({}, () => assert.fail('no record is loaded')).push({}, () => { sent += 1; }, { type: 'view', id, name: 'Open Projects' });
  assert.strictEqual(sent, 1);
  // The second build, in the same process, adopts a DECLARED view at that id: nothing of the first build's create speaks for it.
  assert.match(said(id.toUpperCase()), /adopted as it stands/);
  assert.doesNotMatch(said(id), /earlier attempt/);
});

test('a typed stop over the vendored bundle\'s own form words keeps the SDK\'s code and words, not the adapter\'s', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c06';
  const vendored = lostCreate('form', id, `Keep the draft. Check that ID before rerunning. ${FORM_REMEDY}`, FORM);
  const stop = typedStop('form', id, vendored);
  const halt = unansweredCreateHalt(stop, { type: 'form', id, name: 'Main' });
  assert.ok(halt, 'the adapter\'s stop is never the build\'s for a form the SDK marked lost');
  assert.deepStrictEqual([halt.code, halt.message, halt.cause, retryPolicyFor(halt)], ['ARTIFACT_CREATE_OUTCOME_UNKNOWN', vendored.message, stop, RETRY.NEVER]);
});

test('the SDK\'s error is read once, beneath the adapter\'s stop of the same artifact type: no cycle, no dashboard as a form', () => {
  const id = '6a4c7a0e-3c55-4c1b-8b8e-1f0a7a2e0c07';
  // Two wrappers whose facts name each other: read once, neither is a create rule's answer, and nothing overflows.
  const wrap = () => Object.assign(new Error('a write was sent and its answer was lost or ambiguous'), { code: 'PUSH_OUTCOME_UNKNOWN' });
  const first = wrap();
  const second = wrap();
  Object.defineProperty(first, 'pushFacts', { value: Object.freeze({ type: 'form', id, outcome: 'unknown', error: second }) });
  Object.defineProperty(second, 'pushFacts', { value: Object.freeze({ type: 'form', id, outcome: 'unknown', error: first }) });
  assert.strictEqual(unansweredCreateHalt(first, { type: 'form', id, name: 'Main' }), null);
  assert.strictEqual(lostViewAnswer(first), null);
  // A dashboard is created in the forms collection too (POST /systemforms?$select=formid): its lost create is never a form's.
  const dashboard = typedStop('dashboard', id, lostCreate('dashboard', id, 'Keep the draft.', FORM));
  assert.strictEqual(unansweredCreateHalt(dashboard, { type: 'form', id, name: 'Main' }), null);
  // A view's typed stop is read for a view only.
  assert.strictEqual(lostViewAnswer(typedStop('form', id, lostCreate('view', id, 'Keep the draft.', VIEW))), null);
});
