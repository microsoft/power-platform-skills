'use strict'; // @test area=build layer=unit kind=behaviour
// A final push outcome vetoes the run (engine/managed/final-outcome-veto.js): on an SDK that answers typed outcomes, every push the build
// makes through its provisioning SDK is read at ONE choke point, and a final answer — thrown, or a row returned by value — is
// written to the invocation's registry and its publish scope blocked on the publication barrier BEFORE the caller sees it. So a
// sibling push site's halt, a by-value partial and a batch item are all held, whichever error the limiter later reports; the
// outer retry reads the same registry (build-model-app.js), and the clean-up's publishes ask the same barrier.
const test = require('node:test');
const assert = require('node:assert/strict');
const { vetoFinalPushes } = require('../../../../../../plugins/model-apps/engine/managed/final-outcome-veto.js');
const { finalOutcomesOf, noteFinalOutcome } = require('../../../../../../plugins/model-apps/engine/support/push-facts.js');
const { markGuardedDeletes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

const FORM = '00000000-0000-4000-8000-000000000001';
const DASH = '00000000-0000-4000-8000-000000000002';
const withFacts = (value, facts) => Object.defineProperty(value, 'pushFacts', { value: Object.freeze(facts) });
const unknown = (type, id) => withFacts(Object.assign(new Error('the answer was lost'), { code: 'PUSH_OUTCOME_UNKNOWN' }), { type, id, outcome: 'unknown', resend: 'never' });

function typedSdk(answers) {
  const sdk = {
    getArtifact: async (type, id) => ({ id, entityLogicalName: type === 'dashboard' ? undefined : 'account' }),
    fetchArtifact: async () => 'read',
    pushArtifact: async (type, id) => answers.shift()(type, id),
    pushAll: async () => answers.shift()(),
  };
  markGuardedDeletes(sdk, true);
  return sdk;
}

test('a thrown final outcome at any push site is in the registry and its table blocked before the caller\u2019s catch runs', async () => {
  const barrier = createPublicationBarrier();
  const provision = vetoFinalPushes(typedSdk([(type, id) => { throw unknown(type, id); }]), barrier);
  const seen = await provision.pushArtifact('form', FORM).then(() => assert.fail('the push threw'), (error) => ({
    code: error.code, blocked: barrier.blocks('account'), noted: finalOutcomesOf(barrier).map((e) => [e.type, e.id, e.code]),
  }));
  assert.deepEqual(seen, { code: 'PUSH_OUTCOME_UNKNOWN', blocked: true, noted: [['form', FORM, 'PUSH_OUTCOME_UNKNOWN']] });
  assert.equal(barrier.allow('account', 'settle after a halt'), false, 'the halt\u2019s settle does not publish the table');
});

test('a final row returned by value (a partial the workspace did not record, a batch item) is held the same way, and the value is the SDK\u2019s own', async () => {
  const barrier = createPublicationBarrier();
  const partial = { type: 'view', id: FORM, saved: false, error: withFacts(new Error('later step failed'), { type: 'view', id: FORM, outcome: 'partial', resend: 'never' }) };
  const batch = [{ type: 'form', id: FORM, saved: true }, { type: 'dashboard', id: DASH, saved: false, error: unknown('dashboard', DASH) }];
  const provision = vetoFinalPushes(typedSdk([() => partial, () => batch]), barrier);
  assert.equal(await provision.pushArtifact('view', FORM), partial);
  assert.equal(await provision.pushAll(), batch);
  assert.deepEqual(finalOutcomesOf(barrier).map((e) => [e.type, e.scope]), [['view', { type: 'table', table: 'account' }], ['dashboard', { type: 'dashboard', id: DASH }]]);
  assert.equal(barrier.blocks('account'), true);
  assert.deepEqual(barrier.withheld().filter((w) => w.dashboard).map((w) => w.dashboard), [DASH]);
});

test('a clean push and a refusal that is not final note nothing; every other member passes through', async () => {
  const barrier = createPublicationBarrier();
  const row = { type: 'form', id: FORM, saved: true };
  const refused = withFacts(new Error('refused'), { type: 'form', id: FORM, outcome: 'refused' });
  const provision = vetoFinalPushes(typedSdk([() => row, () => { throw refused; }]), barrier);
  assert.equal(await provision.pushArtifact('form', FORM), row);
  await assert.rejects(provision.pushArtifact('form', FORM), (e) => e === refused);
  assert.equal(await provision.fetchArtifact(), 'read');
  assert.equal(provision.pushArtifact, provision.pushArtifact, 'one wrapper per member');
  assert.deepEqual([finalOutcomesOf(barrier).length, barrier.active], [0, false]);
});

test('the SDK keeps its identity (the lease knows its base by it), and a second invocation over it reports to its own barrier', async () => {
  const sdk = typedSdk([(type, id) => { throw unknown(type, id); }, (type, id) => { throw unknown(type, id); }]);
  const [first, second] = [createPublicationBarrier(), createPublicationBarrier()];
  assert.equal(vetoFinalPushes(sdk, first), sdk);
  const wrapped = sdk.pushArtifact;
  assert.equal(vetoFinalPushes(sdk, second), sdk);
  assert.equal(sdk.pushArtifact, wrapped, 'wrapped once');
  await assert.rejects(sdk.pushArtifact('form', FORM));
  assert.deepEqual([finalOutcomesOf(first).length, finalOutcomesOf(second).length], [0, 1]);
});

// A typed SDK's create that ended on Dataverse's service protection limits reaches the build as PUSH_OUTCOME_UNKNOWN (final), the
// client's own 429 ConnectionError beneath it (push-facts.js answerBeneath):
//   { code: 'PUSH_OUTCOME_UNKNOWN', pushFacts: { outcome: 'unknown', resend: 'never', error: { statusCode: 429, url: '…/savedqueries?$select=savedqueryid',
//     cause: { error: { code: '0x80072322', … } } } } }
// When the client's send history leaves no earlier send of it in doubt, no attempt created the row (answer-evidence.js
// rateLimitedCreate): it saved nothing, so a publish of its table puts nothing of it live and the scope is not blocked for it; the
// reconciler withholds the table for the pending create in its own words. It is still final for this invocation (the registry).
const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
function rateLimited(id, { earlierAmbiguous = false, code = '0x80072322' } = {}) {
  const cause = { error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
  Object.defineProperty(cause, SEND_HISTORY, { value: { earlierAmbiguous } });
  const beneath = Object.assign(new Error('Too Many Requests'), { code: 'CONNECTION_ERROR', statusCode: 429, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid', cause });
  return withFacts(Object.assign(new Error('the outcome is unknown'), { code: 'PUSH_OUTCOME_UNKNOWN' }), { type: 'view', id, outcome: 'unknown', resend: 'never', error: beneath });
}

test('a create every send of which the service protection limits refused is final but blocks no publish; one left in doubt still does', async () => {
  for (const [label, options, blocked] of [['proved refused', {}, false], ['an earlier send in doubt', { earlierAmbiguous: true }, true], ['not a service protection code', { code: '0x80071151' }, true]]) {
    const barrier = createPublicationBarrier();
    const provision = vetoFinalPushes(typedSdk([(type, id) => { throw rateLimited(id, options); }]), barrier);
    await assert.rejects(provision.pushArtifact('view', FORM), (e) => e.code === 'PUSH_OUTCOME_UNKNOWN');
    assert.deepEqual([finalOutcomesOf(barrier).map((e) => [e.type, e.id, e.code]), barrier.blocks('account')], [[['view', FORM, 'PUSH_OUTCOME_UNKNOWN']], blocked], label);
  }
});

// A deferred create is pushed unpublished, so its facts name no publish scope; when the local artifact cannot be read after the
// push, the table it was read under before the push still holds it.
test('a final create whose facts name no scope and whose local copy cannot be read afterwards still holds its table', async () => {
  const barrier = createPublicationBarrier();
  const sdk = typedSdk([(type, id) => { sent = true; throw unknown(type, id); }]);
  let sent = false;
  sdk.getArtifact = async (type, id) => { if (sent) throw new Error('the local copy is gone'); return { id, entityLogicalName: 'contact' }; };
  const provision = vetoFinalPushes(sdk, barrier);
  await assert.rejects(provision.pushArtifact('form', FORM), { code: 'PUSH_OUTCOME_UNKNOWN' });
  assert.deepEqual(finalOutcomesOf(barrier).map((e) => e.scope), [{ type: 'table', table: 'contact' }]);
  assert.equal(barrier.allow('contact', 'settle after a halt'), false);
});

test('today\u2019s bundle (no typed outcomes) gets its SDK back untouched', () => {
  const sdk = { pushArtifact: async () => ({ saved: true }) };
  assert.equal(vetoFinalPushes(sdk, createPublicationBarrier()), sdk);
});

// The wiring: the build's ONE choke point is installed where its provisioning SDK is chosen (sdk-build.js createCallInputs). Every
// push site's own check rests on it, so cutting it there must turn this red — a standalone test of vetoFinalPushes cannot.
test('the build\u2019s provisioning SDK carries the veto: a final push through it is noted and its table held, today\u2019s SDK is handed back as it came', async () => {
  const { createCallInputs, nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const barrier = createPublicationBarrier();
  const given = typedSdk([(type, id) => { throw unknown(type, id); }]);
  const { provision } = createCallInputs({}, { sdk: {}, provisionSdk: given }, undefined, barrier, nodeWriterPorts());
  assert.equal(provision, given, 'the same object: the lease knows its base by identity');
  await assert.rejects(provision.pushArtifact('form', FORM), { code: 'PUSH_OUTCOME_UNKNOWN' });
  assert.deepEqual(finalOutcomesOf(barrier).map((e) => [e.type, e.id, e.scope]), [['form', FORM, { type: 'table', table: 'account' }]]);
  assert.equal(barrier.allow('account', 'settle after a halt'), false);
  const plain = { pushArtifact: async () => ({ saved: true }) };
  assert.equal(createCallInputs({}, { sdk: plain }, undefined, createPublicationBarrier(), nodeWriterPorts()).provision.pushArtifact, plain.pushArtifact);
});

test('the registry is the invocation\u2019s: entries are frozen copies, and a root that is not an object holds none', () => {
  const barrier = createPublicationBarrier();
  noteFinalOutcome(barrier, { type: 'form', id: FORM, code: 'X', scope: null, extra: 'dropped' });
  assert.deepEqual(finalOutcomesOf(barrier), [{ type: 'form', id: FORM, code: 'X', scope: null }]);
  assert.ok(Object.isFrozen(finalOutcomesOf(barrier)[0]));
  assert.deepEqual(finalOutcomesOf(undefined), []);
  assert.deepEqual(finalOutcomesOf(createPublicationBarrier()), [], 'a new invocation starts empty');
});
