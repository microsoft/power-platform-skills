'use strict';
// What a push's consumers read of the facts the push-result adapter (engine/transport/push-result.js) leaves beside the legacy
// fields. The adapter is wired in only for an SDK that answers typed outcomes; on the vendored bundle no result and no error
// carries `pushFacts`, so every reader here answers "no facts" (null, false, []) and each consumer keeps exactly what it did.
//
// The facts are non-enumerable and frozen, on a result row or on a thrown error:
//   { type, id, outcome, local?, followUp?, effects?, knownEffects?, primary?, publish?, publishScope?, reason?, error?, resend? }
// e.g. a lost answer:          { type: 'view', id: '<id>', outcome: 'unknown', primary: 'unknown', knownEffects: [], resend: 'never' }
//      saved, not recorded:    { type: 'view', id: '<id>', outcome: 'saved', local: { kind: 'notRecorded', error }, resend: 'never' }
//      a later-row conflict:   { type: 'businessRule', id: '<id>', outcome: 'partial', primary: 'committed', effects: [ ... ] }
// and a deferred enrichment record carries `{ results, reconciliationRequired: [{ type, id }] }` instead.
//
// A consumer may wrap the error it was handed (a BuildHalt, a create annotation, an `Error` with a `cause`), so an error's facts
// are looked for down its `cause` chain. Everything is read through own data-property descriptors: a getter is never run, and an
// inherited or accessor `pushFacts` is no fact at all.

const MAX_DEPTH = 8;

function own(value, key) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  try {
    const d = Object.getOwnPropertyDescriptor(value, key);
    return d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : undefined;
  } catch {
    return undefined;
  }
}

function* chain(value) {
  let current = value;
  for (let depth = 0; current !== null && current !== undefined && depth < MAX_DEPTH; depth += 1) {
    yield current;
    current = own(current, 'cause');
  }
}

const factsHere = (value) => {
  const facts = own(value, 'pushFacts');
  return facts && typeof facts === 'object' && typeof own(facts, 'outcome') === 'string' ? facts : null;
};

/** The push facts of a result row, or of an error or any error beneath it; null when there are none (the vendored bundle). */
function pushFactsOf(value) {
  for (const link of chain(value)) {
    const facts = factsHere(link);
    if (facts) return facts;
  }
  return null;
}

/**
 * Whether the push behind `value` must never be sent again: a write whose answer was lost (`unknown`), a write the server holds
 * and the workspace did not record (`local.kind: 'notRecorded'`), or an answer the adapter could not read. Any link of the
 * cause chain saying so is enough; nothing here ever says the opposite.
 */
function neverResend(value) {
  for (const link of chain(value)) {
    const facts = factsHere(link);
    if (facts && own(facts, 'resend') === 'never') return true;
  }
  return false;
}

/** Whether the local workspace did not record what the server answered. */
function notRecorded(facts) {
  const local = own(facts, 'local');
  return own(local, 'kind') === 'notRecorded';
}

/**
 * Whether these facts prove a write that created the row: a completed save, and nothing else. A partial push failed part-way even
 * when its primary write committed (the row may stand without what was meant to follow), so it is unknown, never a create. An
 * adopted or unchanged answer wrote nothing (the row was already there), and an unknown one proves nothing.
 */
function createdEvidence(facts) {
  return !!facts && own(facts, 'outcome') === 'saved';
}

/** Whether these facts say the push wrote nothing new: the row was adopted as it stood, or already held the change. */
function wroteNothing(facts) {
  const outcome = own(facts, 'outcome');
  return outcome === 'adopted' || outcome === 'unchanged';
}

/**
 * Whether a gate refused this push before anything of it was sent: its own mark on the error, or on one beneath it, says its scope had handed no write on
 * (`sentBefore: 0`, engine/gates/refusal-count.js; an unknown count is null), and the facts name no write that committed and nothing the workspace failed to record.
 */
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
function refusedUnsent(value) {
  const facts = pushFactsOf(value) || pushFactsOf(own(value, 'error'));
  if (committedEffects(facts).length || notRecorded(facts)) return false;
  for (const start of [value, own(value, 'error'), own(facts, 'error')]) {
    for (const link of chain(start)) {
      const mark = own(link, GATE_REFUSAL);
      if (mark) return own(mark, 'sentBefore') === 0;
    }
  }
  return false;
}

/** The mutations the facts say committed (a partial's `effects`, or what an unknown's `knownEffects` saw), as plain records. */
function committedEffects(facts) {
  const list = own(facts, 'effects') || own(facts, 'knownEffects');
  return Array.isArray(list) ? list.filter((e) => e && typeof e === 'object') : [];
}

/** Each committed effect in words, as "<phase> <operation> <targetId>" (the parts present). */
function committedEffectWords(facts) {
  return committedEffects(facts).map((e) => [e.phase, e.operation, e.targetId].filter((part) => typeof part === 'string' && part).join(' '));
}

/**
 * Whether a push answered as not saved may nevertheless have written to the server: its facts (on the row, or on the error it
 * carries) say partial or unknown, list a committed effect, or forbid sending it again. A refusal with zero writes, and anything
 * without facts (the vendored bundle), is false.
 */
function mayHaveWritten(value) {
  for (const v of [value, own(value, 'error')]) {
    if (neverResend(v)) return true;
    const facts = pushFactsOf(v);
    if (!facts) continue;
    const outcome = own(facts, 'outcome');
    if (outcome === 'partial' || outcome === 'unknown' || committedEffects(facts).length) return true;
  }
  return false;
}

const codeText = (error) => {
  const code = own(error, 'code');
  return typeof code === 'string' && code ? code : null;
};

/**
 * What a push that may have written proved and left open, for the answer and the stop that report it; null without facts (the
 * vendored bundle) or for a push that settled (saved and recorded, adopted, unchanged, or refused with nothing written):
 *   { proved:    the committed effects, each { phase?, operation?, targetId? } (the ids the server is known to hold),
 *     unknown:   { type, id } - the artifact whose state on the server is not known,
 *     recording: the workspace's record of it - 'notRecorded', or null when the workspace said nothing against it,
 *     causes:    { remote: the code of the answer that failed (null: none), local: the code of the recording's failure (null: none) } }
 * e.g. a bar whose first new button was created and whose second POST was refused (403), the recording timing out:
 *   { proved: [{ phase: 'children', operation: 'create', targetId: '<button id>' }], unknown: { type: 'command', id: '<bar id>' },
 *     recording: 'notRecorded', causes: { remote: 'CONNECTION_ERROR', local: 'ETIMEDOUT' } }
 */
function writeReceiptOf(value) {
  const facts = pushFactsOf(value);
  if (!facts || !mayHaveWritten(value)) return null;
  const local = own(facts, 'local');
  const words = (e) => Object.fromEntries(['phase', 'operation', 'targetId'].filter((k) => typeof e[k] === 'string' && e[k]).map((k) => [k, e[k]]));
  return {
    proved: committedEffects(facts).map(words),
    unknown: { type: own(facts, 'type') || null, id: own(facts, 'id') || null },
    recording: notRecorded(facts) ? 'notRecorded' : null,
    causes: { remote: codeText(own(facts, 'error')), local: codeText(own(local, 'error')) },
  };
}

/** A receipt (writeReceiptOf) in words, for a stop: "written for certain: <ids>; not known: <type> <id>; the server's answer: <code>; ...". */
function writeReceiptWords(receipt) {
  if (!receipt) return '';
  const ids = receipt.proved.map((e) => e.targetId).filter(Boolean);
  return [
    ids.length ? `written for certain: ${ids.join(', ')}` : 'nothing written for certain',
    `not known: ${[receipt.unknown.type, receipt.unknown.id].filter(Boolean).join(' ')}`,
    receipt.causes.remote ? `the server's answer: ${receipt.causes.remote}` : '',
    receipt.recording === 'notRecorded' ? `the workspace did not record it${receipt.causes.local ? ` (${receipt.causes.local})` : ''}` : '',
  ].filter(Boolean).join('; ');
}

/** The views a deferred default-view enrichment record says were saved and are not recorded by the workspace; [] when none. */
function reconciliationRequiredOf(record) {
  const facts = own(record, 'pushFacts');
  const list = own(facts, 'reconciliationRequired');
  if (!Array.isArray(list)) return [];
  return list.filter((a) => a && typeof own(a, 'id') === 'string').map((a) => ({ type: own(a, 'type') || 'view', id: own(a, 'id') }));
}

/**
 * The ids of the views a deferred default-view enrichment record (or the receipt an enrichment's error carries) cannot vouch for:
 * each its pendingPublish marks reconciliation required, then each result that was not saved and may nevertheless have written
 * (unknown, saved and not recorded, partial). A publish of their table would put a state nobody has reviewed live, so a caller
 * withholds the whole table's. [] for a record without facts (the vendored bundle), which keeps each caller exactly as it was.
 */
function unsettledEnrichmentOf(record) {
  const ids = reconciliationRequiredOf(record).map((a) => a.id);
  const results = own(record, 'results');
  for (const row of Array.isArray(results) ? results : []) {
    const id = own(row, 'id');
    if (own(row, 'saved') !== true && mayHaveWritten(row) && typeof id === 'string' && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * The transport answer beneath a push the adapter typed unknown, else `error` itself. A typed SDK's 429 at a create reaches its
 * caller as the adapter's PUSH_OUTCOME_UNKNOWN, whose facts keep the client's own ConnectionError:
 *   { code: 'PUSH_OUTCOME_UNKNOWN', pushFacts: { outcome: 'unknown', error: { code: 'CONNECTION_ERROR', statusCode: 429, url, cause } } }
 * A reader that words that answer (answer-evidence.js rateLimitedCreate reads `statusCode` and `url`) needs the ConnectionError, as the
 * vendored bundle threw it. An error that already carries its `url`, or has no unknown facts (the vendored bundle), is answered as it came.
 */
function answerBeneath(error) {
  if (typeof own(error, 'url') === 'string') return error;
  const facts = pushFactsOf(error);
  const inner = facts && own(facts, 'outcome') === 'unknown' ? own(facts, 'error') : undefined;
  return inner !== null && typeof inner === 'object' && inner !== error ? inner : error;
}

// THE INVOCATION'S REGISTRY OF FINAL OUTCOMES. One list per write root - the invocation's publication barrier, which every attempt,
// publish and clean-up of the invocation already shares - of the pushes whose outcome is final (neverResend), each
// { type, id, code, scope } with `scope` the publish scope the writer blocked (or null). It is filled at the provisioning SDK's one choke
// point (engine/managed/final-outcome-veto.js) before the caller sees the answer, and read by the outer retry (build-model-app.js: any entry and
// the attempt is never run again). Kept ON the root, under a registered non-enumerable symbol, so a new invocation (a new root) starts
// empty and this module holds no state of its own. Today's bundle answers no final outcome, so nothing is ever written.
const FINAL_OUTCOMES = Symbol.for('power-platform-skills.model-apps.final-outcomes');
function finalOutcomesOf(root) {
  const list = own(root, FINAL_OUTCOMES);
  return Array.isArray(list) ? list.slice() : [];
}
function noteFinalOutcome(root, { type, id, code, scope }) {
  if (root === null || typeof root !== 'object') return;
  let list = own(root, FINAL_OUTCOMES);
  if (!Array.isArray(list)) {
    list = [];
    Object.defineProperty(root, FINAL_OUTCOMES, { value: list });
  }
  list.push(Object.freeze({ type, id, code, scope: scope ? Object.freeze({ ...scope }) : null }));
}

module.exports = { refusedUnsent, pushFactsOf, neverResend, notRecorded, createdEvidence, wroteNothing, committedEffects, committedEffectWords, mayHaveWritten, writeReceiptOf, writeReceiptWords, reconciliationRequiredOf, unsettledEnrichmentOf, answerBeneath, finalOutcomesOf, noteFinalOutcome };
