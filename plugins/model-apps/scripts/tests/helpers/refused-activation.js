'use strict';
// A business rule's or process flow's attempt as the invocation that sent its activation leaves it when that conditional
// PATCH is answered 412 (workflow-drive.js activateOwnCreate): its create confirmed and acknowledged, `state-pending`, its
// `state` effect noted definitely unsent with no dispatch token, still carrying the ETag it was held to. Every write carries
// that first invocation's key (`K0`), as the lifecycle's keyed facet writes them. `stop` ends the setup early: 'create' (never
// confirmed), 'dispatching' (no answer noted) or 'unconfirmed' (an answer that does not prove a refusal).
const H = (c) => c.repeat(64);
const VERSION = 'W/"1234"';
const ROW = '44444444-4444-4444-8444-444444444444';
const FAMILIES = Object.freeze({
  rule: Object.freeze({ key: 'account/hide', kind: 'business-rule', schema: 'business-rule/declared-1', shape: 'rule-create' }),
  bpf: Object.freeze({ key: 'account/flow', kind: 'bpf', schema: 'bpf/declared-1', shape: 'bpf-create' }),
});
const expectedOf = (family, rootId = ROW) => ({ proofVersion: 1, proofSchema: FAMILIES[family].schema, rootId, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });

function refusedActivation(store, { family = 'rule', rootId = ROW, stop } = {}) {
  const { key, kind, shape } = FAMILIES[family];
  const K0 = Object.freeze({});
  const root = { kind, key, id: rootId };
  const token = store.prepareAttempt({ family, key, baseGeneration: null, root, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expectedOf(family, rootId), { observed: true, claim: 'first' }, K0);
  // The first claim's window is epoch 1; a keyed mark carries that claim, as the lifecycle's ingress does.
  const claim = Object.freeze({ token, epoch: 1 });
  const base = { attemptToken: token, baseGeneration: null, family, key, rowId: rootId };
  const create = store.recordWorkflowEffect({ ...base, effect: 'create', request: { method: 'POST', shape }, desiredSha256: H('d') }, K0);
  store.markEffectDispatching(create.token, 'dispatch-create', K0, claim);
  if (stop !== 'create') store.confirmEffect(create.token, { observedSha256: H('d') }, K0);
  store.noteSaved(token, { proof: null, acknowledgedRoot: true, phase: 'state-pending' }, K0);
  const state = store.recordWorkflowEffect({ ...base, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION }, K0);
  store.markEffectDispatching(state.token, 'dispatch-state', K0, claim);
  if (stop !== 'dispatching') store.noteEffectOutcome(state.token, stop === 'unconfirmed' ? 'unconfirmed' : 'definite-no-start', { dispatchToken: 'dispatch-state' }, K0);
  return { store, token, K0, family, key, root, state, expected: expectedOf(family, rootId) };
}

module.exports = { refusedActivation, expectedOf, FAMILIES, VERSION, ROW, H };
