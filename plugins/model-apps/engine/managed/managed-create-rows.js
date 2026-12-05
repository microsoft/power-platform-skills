'use strict';
// The row rules of a protected create set (managed-create-context.js): the default approval token of a row, the
// expected proof and the store's prepare plan of a group, the halt a context stops with, the recovery table of an
// attempt an earlier run left pending, the judgement of an observation, and the reading of a saved answer. Each decides
// from what it is handed only; the observation they judge, and the lifecycle that calls them, are said in
// managed-create-context.js.

const { sha256Hex } = require('../support/sha256.js');
const { canonicalJson, normalizeGuid } = require('../contract/declared-reconcile.js');
const { ROW_PROOF_SCHEMA, ROOT_KIND, attemptProvenUnsent } = require('./binding-facts.js');

const CODES = Object.freeze({
  intentChanged: 'managed-pending-intent-changed',
  unverified: 'create-identity-unverified',
  conflict: 'create-identity-conflict',
  completion: 'create-completion-required',
  ownership: 'create-ownership-required',
});

const sha = (value) => sha256Hex(canonicalJson(value));
const rowKey = (kind, key) => `${kind}\u0000${key}`;
const idKey = (id) => normalizeGuid(id) || String(id).toLowerCase();

/**
 * The approval token of one row, by default:
 *   root   adopt:<family>:<rootKey>
 *   child  adopt:<childKind>:<encodeURIComponent(rootKey)>/<encodeURIComponent(slot)>
 * where a child's binding key is the JSON tuple [rootKey, slot] (e.g. '["contoso_api","request:p"]'). Both parts are
 * percent-encoded, so a '/' or ':' in a key or slot can never make two rows share a token. A child key that is not such
 * a tuple has no default token: the driver must pass its own `approvalTokenOf`.
 */
function defaultApprovalToken(family, rootKey, row) {
  if (row.parentId === null) return `adopt:${family}:${rootKey}`;
  let tuple;
  try { tuple = JSON.parse(row.key); } catch { tuple = null; }
  if (!Array.isArray(tuple) || tuple.length !== 2 || tuple[0] !== rootKey || typeof tuple[1] !== 'string' || !tuple[1]) {
    throw new TypeError(`the ${row.kind} key ${row.key} is not a [rootKey, slot] tuple; the driver must name its approval token`);
  }
  return `adopt:${row.kind}:${encodeURIComponent(rootKey)}/${encodeURIComponent(tuple[1])}`;
}

/**
 * The expected proof an attempt is marked sending with, derived only from its row protocol (and the base observation of
 * an edit), so a run that resumes a prepared attempt computes exactly the same proof again:
 *   sentProjectionSha256  the planned rows (kind, key, id, parent, mode, expected semantic hash), sorted;
 *   preservationSha256    the rows the protocol preserves (none for configuration);
 *   children              every non-root row, with its parent as namespace and a hash of its (kind, key, id, parent).
 */
function expectedOf(root, rowProtocol, baseObservation = null) {
  const planned = rowProtocol.rows
    .map((r) => ({ kind: r.kind, key: r.key, id: r.id, parentId: r.parentId, mode: r.mode, expectedSha256: r.expectedSha256 }))
    .sort((a, b) => (rowKey(a.kind, a.key) < rowKey(b.kind, b.key) ? -1 : 1));
  return {
    proofVersion: 1, proofSchema: ROW_PROOF_SCHEMA, rootId: root.id, baseProofSha256: null,
    sentProjectionSha256: sha(planned), preservationSha256: sha({ preserved: rowProtocol.preserved }), baseObservation,
    children: rowProtocol.rows.filter((r) => r.parentId !== null).map((r) => ({
      kind: r.kind, key: r.key, namespaceParentId: r.parentId, id: r.id,
      associationSha256: sha({ kind: r.kind, key: r.key, id: r.id, parentId: r.parentId }),
    })),
  };
}

/**
 * A driver's plan of one group -> { prepare, expected }: `prepare` is what managed-bindings.js prepareAttemptSet takes,
 * `expected` the proof markAttemptSetSending takes. plan = {
 *   family, key, baseGeneration?, revision?, declarationSha256, completionBytes?,
 *   rows: [{ kind, key, id, parentId, mode: 'create' | 'update', expectedSha256, sensitiveInput? }],  root first or not;
 *         the root is the row of the family's root kind with no parent;
 *   members?: [{ kind, id, componentType }], ruleState?: 'published' | 'unpublished' | null,
 *   effects?: [{ kind: 'membership' | 'rule-state', id }],
 *   baseObservation?: { rowVersion, savedSha256 } | null    (an edit of a bound root records what it read)
 * }
 */
function buildRowPlan(plan) {
  if (!plan || !Array.isArray(plan.rows) || plan.rows.length === 0) throw new TypeError('a create-set plan names its rows');
  const rows = plan.rows.map((r) => ({
    kind: r.kind, key: r.key, id: normalizeGuid(r.id), parentId: r.parentId === null || r.parentId === undefined ? null : normalizeGuid(r.parentId),
    mode: r.mode, expectedSha256: r.expectedSha256, sensitiveInput: r.sensitiveInput === true, sentFields: null, sentSha256: null, dispatched: false,
  }));
  const rootRow = rows.find((r) => r.parentId === null && r.kind === ROOT_KIND[plan.family]);
  if (!rootRow) throw new TypeError(`the plan of the managed ${plan.family} "${plan.key}" has no root row`);
  const root = { kind: rootRow.kind, key: rootRow.key, id: rootRow.id };
  const rowProtocol = {
    version: 1, rows, preserved: [],
    completion: { ruleState: plan.ruleState === undefined ? null : plan.ruleState, members: (plan.members || []).map((m) => ({ kind: m.kind, id: normalizeGuid(m.id), componentType: m.componentType })) },
    effects: (plan.effects || []).map((e) => ({ kind: e.kind, id: normalizeGuid(e.id), dispatched: false })),
    cohort: null,
  };
  const prepare = {
    family: plan.family, key: plan.key, baseGeneration: plan.baseGeneration === undefined ? null : plan.baseGeneration, root,
    declarationSha256: plan.declarationSha256, rowProtocol,
    ...(plan.revision !== undefined ? { revision: plan.revision } : {}), ...(plan.completionBytes !== undefined ? { completionBytes: plan.completionBytes } : {}),
  };
  return { prepare, expected: expectedOf(root, rowProtocol, plan.baseObservation === undefined ? null : plan.baseObservation) };
}

function halt(code, message, rows = [], extra = {}) {
  return { action: 'halt', code, message, rows, ...extra };
}

/**
 * Decide one pending attempt, read-only, by this recovery table; the first row that applies wins:
 *   1. the declaration it was prepared for differs from today's        -> halt managed-pending-intent-changed
 *   2. prepared, or sending and provably nothing it sent was applied   -> resume ('first' / 'continue'), same ids
 *   3. any row, member or rule state could not be read                 -> halt create-identity-unverified
 *   4. a row the group already binds is absent                         -> halt `notFoundCode`
 *   5. a present row differs from the original expectation or parent,
 *      or an answer of this process named another id                   -> halt create-identity-conflict
 *   6. a planned row absent, a member missing, the rule state not the
 *      original plan's, or a private input not proved                  -> halt create-completion-required
 *   7. a row with no ownership (no acknowledgement, receipt, existing
 *      binding or exact approval)                                       -> halt create-ownership-required, with tokens
 *   8. otherwise                                                        -> commit, with each row's origin
 * opts = { declarationSha256, approvals: Set, boundRecords, facts, notFoundCode, approvalTokenOf, effects }.
 * `facts` are this process's in-memory answers for the attempt (runWithManagedCreateSet); an earlier process's are gone,
 * and only the persisted acknowledgement and receipts stand for them.
 */
function classifyRecovery(attempt, observation, opts) {
  const { declarationSha256, approvals = new Set(), boundRecords = [], facts = [], notFoundCode, approvalTokenOf = defaultApprovalToken, effects = [] } = opts || {};
  if (typeof notFoundCode !== 'string' || !notFoundCode) throw new TypeError('classifyRecovery needs the driver\'s notFoundCode');
  const name = `the managed ${attempt.family} "${attempt.key}"`;
  if (declarationSha256 !== attempt.declarationSha256) {
    return halt(CODES.intentChanged, `${name} has a pending attempt prepared for another declaration; restore the original declaration and run again`);
  }
  if (attempt.phase === 'prepared') return { action: 'resume', claim: 'first' };
  if (attemptProvenUnsent(attempt, effects)) return { action: 'resume', claim: 'continue' };
  return judgeRows(attempt, observation, { approvals, boundRecords, facts, notFoundCode, approvalTokenOf });
}

/**
 * Rows 3-8 of the recovery table (classifyRecovery), for an attempt rows 1-2 did not settle — or, `readOnly: true`, for
 * a plan of existing rows a read-only acceptance (acceptReadOnly) never sent: then no answer or receipt counts, so every
 * row is either already bound (its origin kept) or adopted under its own exact approval.
 */
function judgeRows(attempt, observation, { approvals = new Set(), boundRecords = [], facts = [], notFoundCode, approvalTokenOf = defaultApprovalToken, readOnly = false } = {}) {
  const name = `the managed ${attempt.family} "${attempt.key}"`;
  const p = attempt.rowProtocol;
  const obsRows = new Map(((observation && observation.rows) || []).map((r) => [rowKey(r.kind, r.key), r]));
  const bound = new Map(boundRecords.map((r) => [rowKey(r.kind, r.key), r]));
  const rows = p.rows.map((r) => ({ row: r, seen: obsRows.get(rowKey(r.kind, r.key)) || { state: 'unknown' }, rec: bound.get(rowKey(r.kind, r.key)) || null }));
  const ids = (list) => list.map(({ row }) => ({ kind: row.kind, key: row.key, id: row.id }));
  const members = new Map(((observation && observation.members) || []).map((m) => [normalizeGuid(m.id), m.state]));
  const ruleState = observation ? observation.ruleState : undefined;

  // 3. Unknown reads first: a failed read never proves absence or a difference.
  const unknownRows = rows.filter(({ seen }) => seen.state !== 'present' && seen.state !== 'absent');
  const unknownMembers = p.completion.members.filter((m) => { const s = members.get(m.id); return s !== 'present' && s !== 'absent'; });
  const unknownRule = p.completion.ruleState !== null && ruleState !== 'published' && ruleState !== 'unpublished';
  if (unknownRows.length || unknownMembers.length || unknownRule) {
    return halt(CODES.unverified, `${name} could not be read completely; nothing is created or bound`, ids(unknownRows));
  }
  // 4. A bound row gone: no replacement, no namesake.
  const lost = rows.filter(({ seen, rec }) => rec && seen.state === 'absent');
  if (lost.length) return halt(notFoundCode, `${name} binds a row that no longer exists; it is not replaced`, ids(lost));
  // 5. Wrong content, wrong parent, or an answer that named another id.
  const conflictFacts = new Set(facts.filter((f) => f.type === 'row' && f.outcome === 'conflict').map((f) => rowKey(f.kind, f.key)));
  const differs = rows.filter(({ row, seen }) => conflictFacts.has(rowKey(row.kind, row.key)) || (seen.state === 'present'
    && (normalizeGuid(seen.id) !== row.id || (seen.parentId ? normalizeGuid(seen.parentId) : null) !== row.parentId || seen.projectionSha256 !== row.expectedSha256)));
  if (differs.length) return halt(CODES.conflict, `${name} has a row that is not the one its attempt prepared; it is neither overwritten nor adopted`, ids(differs));
  // 6. Anything not complete after a possible write: never replayed automatically.
  const absent = rows.filter(({ seen }) => seen.state === 'absent');
  const missingMembers = p.completion.members.filter((m) => members.get(m.id) !== 'present');
  const wrongRule = p.completion.ruleState !== null && ruleState !== p.completion.ruleState;
  const ackFact = (row) => facts.some((f) => f.type === 'row' && f.kind === row.kind && f.key === row.key && f.outcome === 'acknowledged');
  // A private input is proved only by this process's own acknowledged send plus a matching fresh read, or, across
  // processes, by the maker's exact approval of a value that is readable and matches today (approval below). A masked,
  // unreadable or different value is never certified, approval or not.
  const privateOpen = rows.filter(({ row, seen }) => row.sensitiveInput && seen.privateState !== 'match');
  if (absent.length || missingMembers.length || wrongRule || privateOpen.length) {
    return halt(CODES.completion, `${name} is not complete (missing rows, solution membership, rule state or a private input); complete it under the same ids, then run again`,
      ids([...absent, ...privateOpen]), { phase: missingMembers.length ? 'membership-pending' : wrongRule ? 'state-pending' : 'saved' });
  }
  // 7. Ownership, row by row: a parent's acknowledgement or approval never stands in for a child.
  const createEdit = attempt.expected && attempt.expected.baseObservation === null;
  const receipt = attempt.acknowledgedChildCreates || [];
  const decided = [];
  const missing = [];
  const rootKey = attempt.root.key;
  for (const { row, rec } of rows) {
    const token = approvalTokenOf(attempt.family, rootKey, row);
    const approved = approvals.has(token);
    const isRoot = row.parentId === null;
    const freshAck = !readOnly && row.mode === 'create' && ackFact(row) && (!isRoot || createEdit);
    const persistedAck = !readOnly && (isRoot ? attempt.acknowledgedRoot === true : receipt.some((c) => c.kind === row.kind && c.key === row.key && normalizeGuid(c.id) === row.id));
    // A private input this process saw saved (a create or an edit) is proved by that answer plus the matching fresh read.
    // Across processes the answer is gone: only the maker's exact approval accepts today's readable, matching value as
    // the new baseline (never a claim to have confirmed the old send).
    const privateNeedsApproval = row.sensitiveInput && !ackFact(row);
    if (rec) {
      if (privateNeedsApproval && !approved) { missing.push({ row, token }); continue; }
      decided.push({ row, origin: rec.origin, bound: true, receipt: false });
    } else if ((freshAck || persistedAck) && (!privateNeedsApproval || approved)) {
      decided.push({ row, origin: 'created', bound: false, receipt: freshAck && !persistedAck });
    } else if (approved) {
      decided.push({ row, origin: 'adopted', bound: false, receipt: false });
    } else {
      missing.push({ row, token });
    }
  }
  if (missing.length) {
    return halt(CODES.ownership, `${name} matches its attempt exactly, but ${missing.length} row(s) were never acknowledged as created by it; approve each exact token to manage them`,
      ids(missing), { approvals: missing.map((m) => m.token) });
  }
  return { action: 'commit', rows: decided };
}

/**
 * The `acceptResult` of a run (createManagedCreateContext run) for the SDK's pushArtifact: the result proves a checked
 * save only when it says `saved: true` for exactly the artifact the run pushed — the expected `type` and `id` (a GUID in
 * any spelling; a command bar's id is its table name, compared exactly) — and carries no error. A refused
 * ({ saved: false, error }), adopted-existing, no-op, malformed or missing result proves nothing.
 *   { type, id, saved: true, shipped, publish, ... }                         a save: accepted
 *   { type, id, saved: false, adoptedExisting: true, ... }                   an existing artifact taken over: not a create
 *   { type, id, saved: false, shipped: false, publish, error: { code } }     a refusal (ALREADY_EXISTS, VERSION_CONFLICT, ...)
 */
function acceptSaved({ type, id } = {}) {
  if (typeof type !== 'string' || !type || typeof id !== 'string' || !id) throw new TypeError('acceptSaved needs the artifact type and id the run pushes');
  const want = normalizeGuid(id) || id;
  return (result) => !!result && typeof result === 'object' && !Array.isArray(result)
    && result.saved === true && result.adoptedExisting !== true && (result.error === undefined || result.error === null)
    && result.type === type && typeof result.id === 'string' && (normalizeGuid(result.id) || result.id) === want;
}

module.exports = { CODES, sha, rowKey, idKey, defaultApprovalToken, expectedOf, buildRowPlan, halt, classifyRecovery, judgeRows, acceptSaved };
