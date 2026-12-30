'use strict';
// The `authority` port: the host's trusted record of what a human approved. The invocation names the specific approved record;
// the engine recomputes the intent digest from the frozen effects and asks the authority to spend that record once.
//
// claim({ op, target, principal, intentDigest, grantVersion }) ->
//   { kind: 'claimed', claim }      the record was authenticated (issuer, approver, operation, expiry, use id), its stored digest,
//                                   principal and target matched, and it was spent - atomically, under the durable record that
//                                   already serializes writes to the resource, before the first mutation. `claim` is an OPAQUE
//                                   owner/generation token naming the fenced sender (see below).
//   { kind: 'plan-changed' }        a mismatch: the record is NOT consumed (the maker may re-plan and approve again);
//   { kind: 'refused', reason }     CLAIM_REFUSALS: the record expired, was already spent, does not exist ('not-found': the
//                                   invocation names a record the authority does not have - distinct from a mismatch), does
//                                   not authorize this principal, or its target is 'held' by another claim whose outcome is not
//                                   yet established (one hold per target, whichever record or worker asks);
//   { kind: 'unknown' }             the answer was lost: the target is held, never available for replay or takeover, until the
//                                   host reconciles the outcome - a retry by this record or a claim by another does not succeed.
// The sender of the mutations is bound to the claim: it is the one dispatcher the hold fences, and no other sender may act for
// the target until the claim settles with an established outcome ('done', 'nothing-sent' or 'partial'). A claim settles once;
// a settle whose reply is lost, or that reports 'unknown', leaves the target held until reconciled.
// settle(claim, outcome) -> { kind: 'settled' } | { kind: 'unknown' }; `outcome` is SETTLE_OUTCOMES - 'done', 'nothing-sent' (no
// request left the host), 'partial' or 'unknown'. A lost reply, a cancellation or a failed settle leaves the target held/unknown.
// A rejection from either method is read as 'unknown', never as a refusal: a rejected claim may have spent the record, so it
// holds the target like a lost one, and a rejected settle is terminal for its claim like a lost one.
// "One hold per target" means one per resource the host really serializes writes on - for this plugin's targets the solution -
// not one per combination of the target's descriptive fields: two approvals for different apps in one solution share a hold.
// A hold belongs to the claim that took it (its owner and generation); a settle by any other token, including one from before
// a reconciliation, settles nothing. A settlement that ended unknown is terminal for its claim: settling again does not free
// the resource, whatever the far side applied - only the host's reconciliation does.

const {
  PORT_PROBLEMS, problem, portObject, takeMethod, ownData, nonEmptyText, isSha256Hex, plainDataCopy, taking, takingPort,
} = require('./shape.js');

/**
 * @typedef {{ op: string, target: object, principal: object, intentDigest: string, grantVersion: string | null }} ClaimRequest
 * @typedef {{ kind: 'claimed', claim: unknown } | { kind: 'plan-changed' } | { kind: 'refused', reason: 'expired' | 'spent' |
 *   'not-found' | 'not-authorized' | 'held' } | { kind: 'unknown' }} ClaimAnswer
 * @typedef {'done' | 'nothing-sent' | 'partial' | 'unknown'} SettleOutcome
 * @typedef {{ kind: 'settled' } | { kind: 'unknown' }} SettleAnswer
 * @typedef {{ claim(request: ClaimRequest): Promise<ClaimAnswer>, settle(claim: unknown, outcome: SettleOutcome): Promise<SettleAnswer> }} AuthorityPort
 *
 * This implementation's limits: `target` and `principal` are JSON-like plain data, at most eight levels deep.
 */

const CLAIM_KINDS = Object.freeze(['claimed', 'plan-changed', 'refused', 'unknown']);
const CLAIM_REFUSALS = Object.freeze(['expired', 'spent', 'not-found', 'not-authorized', 'held']);
const SETTLE_KINDS = Object.freeze(['settled', 'unknown']);
const SETTLE_OUTCOMES = Object.freeze(['done', 'nothing-sent', 'partial', 'unknown']);

/**
 * Take an `authority` port: `claim` and `settle`, each read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<AuthorityPort> | null }>}
 */
function takeAuthority(port) {
  return takingPort('authority', (problems) => {
    if (!portObject(port, 'authority', problems)) return null;
    const claim = takeMethod(port, 'claim', 'authority', problems);
    const settle = takeMethod(port, 'settle', 'authority', problems);
    return Object.freeze({ claim, settle });
  });
}

/** Check an `authority` port's shape. */
const checkAuthority = (port) => takeAuthority(port).problems;

/**
 * Take a claim request the engine is about to make. `target` and `principal` are the engine's own descriptions: plain objects of
 * JSON-like data, deep-copied and frozen; `grantVersion` is null when no grant applies.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<ClaimRequest> | null }>}
 */
function takeClaimRequest(value) {
  return taking('claim', (problems) => {
    const fields = ownData(value, 'claim', problems, { allowed: ['op', 'target', 'principal', 'intentDigest', 'grantVersion'], required: ['op', 'target', 'principal', 'intentDigest', 'grantVersion'] });
    if (!fields) return null;
    if ('op' in fields && !nonEmptyText(fields.op)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.op'));
    const copies = {};
    for (const key of ['target', 'principal']) {
      if (!(key in fields)) continue;
      const item = fields[key];
      const copy = item !== null && typeof item === 'object' ? plainDataCopy(item) : undefined;
      if (copy === undefined || Array.isArray(copy)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `claim.${key}`));
      copies[key] = copy;
    }
    if ('intentDigest' in fields && !isSha256Hex(fields.intentDigest)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.intentDigest'));
    if ('grantVersion' in fields && fields.grantVersion !== null && !nonEmptyText(fields.grantVersion)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.grantVersion'));
    return Object.freeze({ op: fields.op, target: copies.target, principal: copies.principal, intentDigest: fields.intentDigest, grantVersion: fields.grantVersion });
  });
}

/** Check a claim request. */
const checkClaimRequest = (value) => takeClaimRequest(value).problems;

/**
 * Take what `claim()` resolved with. The `claim` token is opaque and kept by reference: the engine only hands it back to settle.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<ClaimAnswer> | null }>}
 */
function takeClaimAnswer(value) {
  return taking('claim', (problems) => {
    const fields = ownData(value, 'claim', problems, { allowed: ['kind', 'claim', 'reason'], required: ['kind'] });
    if (!fields || !('kind' in fields)) return null;
    if (!CLAIM_KINDS.includes(fields.kind)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.kind')); return null; }
    if (fields.kind === 'claimed') {
      // Opaque, but present: a token the host can recognise, so neither undefined nor null.
      if (!('claim' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'claim.claim'));
      else if (fields.claim === null || fields.claim === undefined) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.claim'));
    } else if ('claim' in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, 'claim.claim'));
    if (fields.kind === 'refused') {
      if (!('reason' in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, 'claim.reason'));
      else if (!CLAIM_REFUSALS.includes(fields.reason)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'claim.reason'));
    } else if ('reason' in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, 'claim.reason'));
    if (fields.kind === 'claimed') return Object.freeze({ kind: 'claimed', claim: fields.claim });
    if (fields.kind === 'refused') return Object.freeze({ kind: 'refused', reason: fields.reason });
    return Object.freeze({ kind: fields.kind });
  });
}

/** Check what `claim()` resolved with. */
const checkClaimAnswer = (value) => takeClaimAnswer(value).problems;

/**
 * Take a settle outcome the engine is about to report.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: SettleOutcome | null }>}
 */
function takeSettleOutcome(value) {
  return taking('settle', (problems) => {
    if (!SETTLE_OUTCOMES.includes(value)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'settle.outcome'));
    return value;
  });
}

/** Check a settle outcome. */
const checkSettleOutcome = (value) => takeSettleOutcome(value).problems;

/**
 * Take what `settle()` resolved with.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SettleAnswer> | null }>}
 */
function takeSettleAnswer(value) {
  return taking('settle', (problems) => {
    const fields = ownData(value, 'settle', problems, { allowed: ['kind'], required: ['kind'] });
    if (fields && 'kind' in fields && !SETTLE_KINDS.includes(fields.kind)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'settle.kind'));
    return fields ? Object.freeze({ kind: fields.kind }) : null;
  });
}

/** Check what `settle()` resolved with. */
const checkSettleAnswer = (value) => takeSettleAnswer(value).problems;

module.exports = {
  CLAIM_KINDS, CLAIM_REFUSALS, SETTLE_KINDS, SETTLE_OUTCOMES,
  checkAuthority, takeAuthority, checkClaimRequest, takeClaimRequest, checkClaimAnswer, takeClaimAnswer, checkSettleOutcome,
  takeSettleOutcome, checkSettleAnswer, takeSettleAnswer,
};
