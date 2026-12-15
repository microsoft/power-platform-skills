'use strict'; // @test area=engine-core layer=unit kind=behaviour
const test = require('node:test');
const assert = require('node:assert/strict');
const facts = require('../../../../../plugins/model-apps/engine/support/push-facts.js');

// The adapter's own shape: frozen facts on a non-enumerable own data property.
function withFacts(target, value) {
  Object.defineProperty(target, 'pushFacts', { value: Object.freeze(value), enumerable: false });
  return target;
}

test('no facts (the vendored bundle): every reader answers "nothing known"', () => {
  for (const value of [undefined, null, 0, 'x', {}, { saved: true }, new Error('x'), { saved: false, error: new Error('x') }]) {
    assert.equal(facts.pushFactsOf(value), null);
    assert.equal(facts.neverResend(value), false);
    assert.deepEqual(facts.reconciliationRequiredOf(value), []);
    assert.deepEqual(facts.unsettledEnrichmentOf(value), []);
    assert.equal(facts.mayHaveWritten(value), false);
  }
  assert.equal(facts.createdEvidence(null), false);
  assert.equal(facts.wroteNothing(null), false);
  assert.equal(facts.notRecorded(null), false);
  assert.deepEqual(facts.committedEffects(null), []);
});

test('facts are found on a row and down an error\'s cause chain', () => {
  const sdkError = withFacts(new Error('lost'), { type: 'view', id: 'v1', outcome: 'unknown', resend: 'never' });
  const wrapped = new Error('halt', { cause: new Error('annotated', { cause: sdkError }) });
  assert.equal(facts.pushFactsOf(wrapped).outcome, 'unknown');
  assert.equal(facts.neverResend(wrapped), true);
  const row = withFacts({ type: 'view', id: 'v1', saved: true }, { type: 'view', id: 'v1', outcome: 'saved' });
  assert.equal(facts.pushFactsOf(row).outcome, 'saved');
  assert.equal(facts.neverResend(row), false);
});

test('no getter is run and no inherited or accessor pushFacts is read', () => {
  let ran = 0;
  const accessor = {};
  Object.defineProperty(accessor, 'pushFacts', { get() { ran += 1; return { outcome: 'unknown', resend: 'never' }; } });
  const inherited = Object.create({ pushFacts: { outcome: 'unknown', resend: 'never' } });
  const causeGetter = {};
  Object.defineProperty(causeGetter, 'cause', { get() { ran += 1; return withFacts({}, { outcome: 'unknown', resend: 'never' }); } });
  for (const value of [accessor, inherited, causeGetter]) {
    assert.equal(facts.pushFactsOf(value), null);
    assert.equal(facts.neverResend(value), false);
  }
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.equal(facts.pushFactsOf(revoked.proxy), null);
  assert.equal(ran, 0);
});

test('a cause cycle ends', () => {
  const a = new Error('a');
  const b = new Error('b', { cause: a });
  a.cause = b;
  assert.equal(facts.pushFactsOf(a), null);
});

test('created evidence: a completed save only — never a partial push, adopted, unchanged or unknown', () => {
  assert.equal(facts.createdEvidence({ outcome: 'saved' }), true);
  assert.equal(facts.createdEvidence({ outcome: 'partial', primary: 'committed' }), false);
  assert.equal(facts.createdEvidence({ outcome: 'partial', primary: 'compensated' }), false);
  for (const outcome of ['adopted', 'unchanged', 'unknown', 'refused', 'failed', 'notAttempted', 'unrecognised']) {
    assert.equal(facts.createdEvidence({ outcome }), false, outcome);
  }
  assert.equal(facts.wroteNothing({ outcome: 'adopted' }), true);
  assert.equal(facts.wroteNothing({ outcome: 'unchanged' }), true);
  assert.equal(facts.wroteNothing({ outcome: 'saved' }), false);
  assert.equal(facts.notRecorded({ outcome: 'saved', local: { kind: 'notRecorded' } }), true);
  assert.equal(facts.notRecorded({ outcome: 'saved', local: { kind: 'recorded' } }), false);
});

test('committed effects and the views a deferred record leaves to reconcile', () => {
  const effects = [{ phase: 'state', operation: 'action', targetId: 'r1' }];
  assert.deepEqual(facts.committedEffects({ outcome: 'partial', effects }), effects);
  assert.deepEqual(facts.committedEffects({ outcome: 'unknown', knownEffects: effects }), effects);
  const record = withFacts({ updated: ['v1', 'v2'] }, { results: [], reconciliationRequired: [{ type: 'view', id: 'v2' }, null, { id: 3 }] });
  assert.deepEqual(facts.reconciliationRequiredOf(record), [{ type: 'view', id: 'v2' }]);
});

test('mayHaveWritten: a not-saved row whose facts, on it or on its error, say something may stand on the server', () => {
  const row = (rowFacts, errorFacts) => {
    const error = errorFacts ? withFacts(new Error('x'), errorFacts) : new Error('x');
    const r = { type: 'businessRule', id: 'r1', saved: false, error };
    return rowFacts ? withFacts(r, rowFacts) : r;
  };
  assert.equal(facts.mayHaveWritten(row({ outcome: 'partial', primary: 'notCommitted' })), true, 'a partial wrote something');
  assert.equal(facts.mayHaveWritten(row(null, { outcome: 'unknown', resend: 'never' })), true, 'on the error only');
  assert.equal(facts.mayHaveWritten(row({ outcome: 'failed', effects: [{ operation: 'update' }] })), true, 'a committed effect');
  assert.equal(facts.mayHaveWritten(row({ outcome: 'refused', effects: [] })), false, 'a zero-write refusal');
  assert.equal(facts.mayHaveWritten(row({ outcome: 'notAttempted' })), false);
});

test('unsettledEnrichmentOf: the views marked reconciliation required, then each not-saved result that may have written, once each', () => {
  const lost = withFacts({ type: 'view', id: 'v3', saved: false, error: new Error('lost') }, { outcome: 'unknown', resend: 'never' });
  const refused = withFacts({ type: 'view', id: 'v4', saved: false, error: new Error('412') }, { outcome: 'refused', effects: [] });
  const again = withFacts({ type: 'view', id: 'v2', saved: false, error: new Error('x') }, { outcome: 'saved', resend: 'never', local: { kind: 'notRecorded' } });
  const saved = withFacts({ type: 'view', id: 'v1', saved: true }, { outcome: 'saved', resend: 'never' });
  const record = withFacts({ updated: ['v1', 'v2'], results: [saved, again, lost, refused] }, { results: [], reconciliationRequired: [{ type: 'view', id: 'v2' }] });
  assert.deepEqual(facts.unsettledEnrichmentOf(record), ['v2', 'v3'], 'a saved row and a zero-write refusal hold nothing back');
  // Today's record: rows without facts, a refusal among them, name nothing.
  assert.deepEqual(facts.unsettledEnrichmentOf({ updated: ['v1'], results: [{ type: 'view', id: 'v1', saved: true }, { type: 'view', id: 'v2', saved: false, error: new Error('412') }], pendingPublish: [] }), []);
});

test('answerBeneath: the transport answer beneath a typed unknown push, else the error as it came', () => {
  const answer = Object.assign(new Error('HTTP 429'), { statusCode: 429, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/savedqueries?$select=savedqueryid' });
  const adapter = withFacts(Object.assign(new Error('push view v1: unknown'), { code: 'PUSH_OUTCOME_UNKNOWN' }), { type: 'view', id: 'v1', outcome: 'unknown', error: answer, resend: 'never' });
  assert.equal(facts.answerBeneath(adapter), answer, 'a typed SDK: the client\'s own answer, which rateLimitedCreate words');
  assert.equal(facts.answerBeneath(answer), answer, 'the vendored bundle threw the answer itself');
  const plain = new Error('x');
  assert.equal(facts.answerBeneath(plain), plain, 'no facts');
  const refused = withFacts(new Error('refused'), { type: 'view', id: 'v1', outcome: 'refused', error: answer });
  assert.equal(facts.answerBeneath(refused), refused, 'only an unknown outcome is read beneath');
  assert.equal(facts.answerBeneath(undefined), undefined);
});