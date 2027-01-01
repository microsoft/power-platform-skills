'use strict';
// What a teardown delete means, for a step whose deletes are CONDITIONAL - a handler marked `guarded: true` (host/sdk-teardown.js
// KIND_HANDLERS): it reads a row, then deletes it only if the row is still what it read (an If-Match on the version the read returned)
// and still this tooling's own. Every answer such a delete gets is one of five classes, each said in its own words:
//
//   deleted      the delete's answer is a receipt for THIS row (an exact correlated 204, a removed id)
//   absent       the row is gone, and the authoritative read of that exact row (the handler's confirmAbsent) answered exactly true -
//                never a bare "not found" from a delete, a projection, a child, a related row, a batch part or a resolver, and never a
//                read that throws, answers false or cannot be made. An answer with no receipt plus proven absence is ABSENT, not
//                deleted: proof that a row is gone is no proof this request removed it, so it never settles what only an acknowledged
//                deletion settles (a page's pending create).
//   foreign      kept on purpose: the row is not this tooling's (managed, no marker, made by another identity, used by another app),
//                said so by a positively identified refusal - never read out of a 5xx's or a transport failure's text. Not a survivor:
//                nothing waits for it, and a later delete of its table may still remove it with the table, as today.
//   protected    an OWNED row kept because it changed: edited after the read (HTTP 412), last modified by another identity, or no
//                longer in the command bar that was read
//   unresolved   an OWNED row whose fate could not be established: no concrete version to condition the delete on (none, `*`), an
//                answer that proves nothing (a 401/403, a 5xx, a transport failure, a "not found" no read confirmed, an answer that is
//                no receipt for this row), ownership or a listing that could not be read whole. Everything this module cannot read
//                lands here: the classification is total, and fails closed.
//
// THE STOP RULE. A protected or unresolved owned row is a SURVIVOR, and the teardown ENDS at the step that met it: no later item of
// that step and no later step runs - no other delete, no parent, table, choice or solution delete, no evidence clean-up (the page
// manifest, the pending-create records, the tombstone's settling). The run is incomplete (nonzero exit), names the kept row and its
// cause, keeps the tombstone and the page evidence, and refuses --clear-workspace. Nothing about a survivor is persisted: a re-run
// reads live state again - a row already gone is absent only on a confirming read, a row still changed is refused again, and the run
// stops there again. The rule holds by construction, not at each call site: the runner performs every send, read, publish and
// evidence write through one run guard (engine/teardown/run-guard.js), which records the survivor first and then refuses everything,
// and whose plan check makes every guarded child come before every table that would remove it with it, and - once any kind is
// guarded - the evidence clean-up come after the last step, so it runs only in a run that met no survivor. Any failure of a guarded
// step is a stop too (stepFailedError): rows it has not attempted are owned rows whose fate is unknown.
//
// AT MOST ONCE. An id is sent at most one delete per run, by guarded and unguarded handlers alike (the guard's map): a second
// resolution of it (a duplicate in a listing, a row two steps find) is a no-op that reuses the first verdict (`handledIds`, "already
// handled"). Since a survivor ends the run, the only repeat there can be is of a row already settled.
//
// Only a guarded handler's deletes are read here. A handler is guarded only on an SDK whose remote deletes are themselves guarded
// (engine/transport/push-result.js guardedDeletesOf; host/sdk-teardown.js teardownHandlers): there, views, charts, forms, dashboards,
// generative pages, command bars and roles are. On today's bundle none is, so every result is deleteStep's own reading, unchanged.
// Nothing in this module opens a store or touches the workspace.
//
// The SDK's signals this reads (SDK commit ac96a6ebc8eb): a conditional delete answered 412 throws its VersionConflictError
// (`code: 'VERSION_CONFLICT'`, also thrown when a command bar row was added or changed since it was read); a delete with no
// version to send refuses with `ARTIFACT_DELETE_NO_ETAG`; a command bar delete its transport cannot send as one guarded change set
// refuses with `ARTIFACT_DELETE_UNVERIFIABLE`, one whose copy names another table with `COMMAND_TABLE_MISMATCH`, and one whose row
// left the bar with `COMMAND_ROW_NOT_IN_BAR`. A security role delete first reads the role's marker, creator and modifier, and
// refuses in words - an InvalidArgumentError (code INVALID_ARGUMENT, no HTTP status: the SDK's own refusal before any request) for
// the first three, a ConnectionError for the last two:
//   "Role '<id>' was not created by the SDK (it lacks the SDK marker or is managed); refusing to delete it."
//   "Role '<id>' carries the SDK marker but was created by another identity; refusing to delete it. Run as ..."
//   "Role '<id>' carries the SDK marker but was last modified by another identity; refusing to delete it. Check ..."
//   "the read answered no version token, so the delete could not be made conditional, so whether role '<id>' is the SDK's own is unknown; ..."
//   "<why>, so whether role '<id>' is the SDK's own is unknown; nothing was deleted"
// Those words are read only for a handler that says its refusals are worded so (`trustWords`). A word that would make a row foreign
// or protected counts only on the SDK's own refusal (INVALID_ARGUMENT with no status); a 403 or a 500 whose text happens to quote
// "lacks the SDK marker" is a 403 or an unreadable answer. INVALID_ARGUMENT alone means nothing here.
const { concreteVersion } = require('../contract/row-version.js');
const { hasMoreOf } = require('../support/query-completeness.js');

const CAUSES = Object.freeze({
  'changed-since-read': { outcome: 'protected', words: 'it changed after this teardown read it (a concurrent edit), so its conditional delete was refused' },
  'membership-changed': { outcome: 'protected', words: 'a row of its command bar is no longer in the bar this teardown read' },
  'modified-by-other': { outcome: 'protected', words: 'this tooling\'s identity created it, and another identity modified it since' },
  'version-unknown': { outcome: 'unresolved', words: 'no concrete version of it could be read (none, or a wildcard), so its delete could not be made conditional' },
  'unverifiable': { outcome: 'unresolved', words: 'its rows can be deleted only together in one guarded change set, which this connection cannot send' },
  'table-mismatch': { outcome: 'unresolved', words: 'its copy names another table than the one this teardown read' },
  'ownership-unreadable': { outcome: 'unresolved', words: 'whether this tooling created it, and nobody changed it since, could not be read' },
  'association-unreadable': { outcome: 'unresolved', words: 'whether another app still uses it could not be read' },
  'access-denied': { outcome: 'unresolved', words: 'the signed-in identity may not read or delete it (HTTP 401/403)' },
  'absence-unproven': { outcome: 'unresolved', words: 'an answer said "not found", and no read of the row itself proved it gone' },
  'receipt-unproven': { outcome: 'unresolved', words: 'its delete answered, but nothing proved this row is the one that went' },
  'resolve-unproven': { outcome: 'unresolved', words: 'the read that finds it failed or answered no complete listing, so whether it is still there is unknown' },
  'check-failed': { outcome: 'unresolved', words: 'a check its delete depends on could not be made' },
  'step-failed': { outcome: 'unresolved', words: 'its step failed before every row of it was settled, so whether its rows are still there is unknown' },
  'order-unsafe': { outcome: 'unresolved', words: 'a table planned before it would remove its rows with the table before its conditional delete could check them' },
  'ambiguous': { outcome: 'unresolved', words: 'the answer to its delete is neither a deletion nor a refusal this teardown can read' },
  'write-unrecorded': { outcome: 'unresolved', words: 'a write to it may stand that the workspace did not record (its answer was lost, or it was saved and not recorded), so it must be fetched again and reviewed' },
  'publish-unproven': { outcome: 'unresolved', words: 'its table\'s publish was sent and its answer did not show what happened, and the view did not read published as saved, so it was not published again' },
  'managed-or-foreign': { outcome: 'foreign', words: 'it is managed, or does not carry this tooling\'s marker' },
  'managed': { outcome: 'foreign', words: 'it is managed' },
  'no-marker': { outcome: 'foreign', words: 'it does not carry this tooling\'s marker' },
  'created-by-other': { outcome: 'foreign', words: 'another identity created it' },
  'shared': { outcome: 'foreign', words: 'another app still uses it' },
});

const CODE_CAUSES = Object.freeze({
  VERSION_CONFLICT: 'changed-since-read',
  COMMAND_ROW_NOT_IN_BAR: 'membership-changed',
  ARTIFACT_DELETE_NO_ETAG: 'version-unknown',
  ARTIFACT_DELETE_UNVERIFIABLE: 'unverifiable',
  COMMAND_TABLE_MISMATCH: 'table-mismatch',
});

// In order: a missing version token is worded as unreadable ownership too, and "last modified by" must win over "created by".
const WORD_CAUSES = Object.freeze([
  [/was not created by the SDK|lacks the SDK marker/i, 'managed-or-foreign'],
  [/no version token/i, 'version-unknown'],
  [/last modified by another identity/i, 'modified-by-other'],
  [/created by another identity/i, 'created-by-other'],
  [/is the SDK's own is unknown/i, 'ownership-unreadable'],
]);

function causeOf(err, status, notFound, trustWords) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (Object.prototype.hasOwnProperty.call(CODE_CAUSES, code)) return CODE_CAUSES[code];
  if (status === 412) return 'changed-since-read';
  if (status === 401 || status === 403) return 'access-denied';
  if (notFound || status === 404) return 'absence-unproven';
  if (trustWords) {
    // Only the SDK's own refusal (no status: it was never sent) may make a row foreign or protected; any other answer's words can
    // only name why it is unresolved.
    const sdkRefusal = code === 'INVALID_ARGUMENT' && status === 0;
    const message = String((err && err.message) || '');
    for (const [pattern, cause] of WORD_CAUSES) {
      if (pattern.test(message) && (sdkRefusal || CAUSES[cause].outcome === 'unresolved')) return cause;
    }
  }
  return 'ambiguous';
}

// The class of a guarded delete's error: always one of the classes above. `status` is the HTTP status the error carries (0 for none),
// `notFound` whether it reads as "not found" - both judged by the caller, which owns those readings. A "not found" is ABSENT only when
// `confirmAbsent` (the handler's read of the authoritative layer, for this exact row) answers true; a read that throws or answers
// anything else proves nothing. Never throws: an error it cannot read is `ambiguous`, and a failing proof is unresolved.
async function classifyRefusedDelete(err, { status = 0, notFound = false, confirmAbsent = null, trustWords = false } = {}) {
  let cause;
  try {
    cause = causeOf(err, Number.isInteger(status) ? status : 0, notFound === true, trustWords === true);
  } catch {
    cause = 'ambiguous';
  }
  if (cause === 'absence-unproven' && (await proves(confirmAbsent))) return { outcome: 'absent', cause: null };
  return { outcome: CAUSES[cause].outcome, cause };
}

// True only when `check` is a function that resolves exactly `true`; anything else, a throw included, is no proof.
async function proves(check) {
  if (typeof check !== 'function') return false;
  try {
    return (await check()) === true;
  } catch {
    return false;
  }
}

const isSurvivor = (s) => !!s && (s.reason === 'protected' || s.reason === 'unresolved');
const idKey = (id) => (typeof id === 'string' && id.trim() ? id.trim().toLowerCase() : null);
// An error's text for the operator, read without trusting the error: a getter that throws is no text.
const textOf = (err) => { try { return String((err && err.message) || err); } catch { return 'an unreadable error'; } };

// One guarded step's deletes, item by item, every answer classed, ending at the first survivor. `hooks` (host/sdk-teardown.js deleteStep
// builds them from the handler):
//   del(item)            sends the conditional delete
//   receipt(answer, item) 'deleted' only when the delete's answer proves it FOR THIS ROW; anything else is no receipt - the SDK's role
//                        delete, for one, answers void after a re-send's 404 too
//   confirmAbsent(item)  the authoritative read of this exact row: true only when it is proven gone
//   statusOf(err), notFoundOf(err), trustWords   the caller's readings of an error (classifyRefusedDelete)
//   ownReading(err)      for a 4xx answer no class reads: 'referenced' when the handler reads it so today, 'stock-view' for the platform's code that a view
//                        came with its table - never 'undeletable' (a system row is a positive finding no guarded answer's words make)
//   sharedUse(err, item) for a 400 no class or ownReading reads: true (or a promise of exactly true) only when the handler proves
//                        another app still uses this row - the row is then foreign, cause 'shared', and the step goes on
//   handled, keyOf(id)   the run's Map of ids already sent a delete, and the run's key of an id (engine/teardown/run-guard.js): such
//                        an id is not sent one again
//   stop(entries)        called with the survivor's entry the moment one is met - before anything else the step does
//   afterDelete(item, 'deleted'|'absent')  the evidence this verdict settles, awaited before the next item is sent, so a later
//                        survivor in the step finds it already settled; its failure is the step's (the run stops: stepFailedError)
//   passOn(err)          true for a refusal the RUN settles itself (a table's last active Main form, which the table's delete removes):
//                        thrown on as it is, unclassed and no survivor, ending the step as today's step ends on it
// A delete with no receipt is ABSENT once confirmAbsent proves the row gone, else unresolved. An error marked `failClosed` (a check
// the delete depends on could not be made) is unresolved too. Neither the error nor the items are ever written to.
// Returns { deletedIds, absentIds, skipped, skippedIds, handledIds, notAttemptedIds, answeredAbsentIds? }: `skipped` entries { id, reason, cause?, detail? },
// `handledIds` the ids already handled earlier in the run, `notAttemptedIds` the items after a survivor, which the step never sent, and
// `answeredAbsentIds` (only when there are any) the absent ids whose delete ANSWERED - sent and not refused, then proven gone - which
// the step reports as gone after its delete, not as a row it found nothing of.
async function guardedDeleteStep(items, hooks) {
  const out = { deletedIds: [], absentIds: [], skipped: [], skippedIds: [], handledIds: [], notAttemptedIds: [] };
  const handled = hooks.handled instanceof Map ? hooks.handled : new Map();
  const read = (fn, ...args) => { try { return typeof fn === 'function' ? fn(...args) : undefined; } catch { return undefined; } };
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const key = idKey(item && item.id);
    const runKey = key === null ? null : typeof hooks.keyOf === 'function' ? read(hooks.keyOf, item.id) || key : key;
    let verdict;
    if (key === null) {
      verdict = { list: 'skipped', entry: { id: item && item.id !== undefined ? item.id : null, reason: 'unresolved', cause: 'resolve-unproven' } };
    } else if (handled.has(runKey)) {
      out.handledIds.push(item.id);
      continue;
    } else {
      handled.set(runKey, 'sent'); // before the send: a duplicate later in this list is never sent a second delete, whatever this one answers
      verdict = await attempt(item, hooks, read);
      handled.set(runKey, verdict.list === 'skipped' ? verdict.entry.reason : verdict.list);
    }
    if (verdict.list === 'skipped' && isSurvivor(verdict.entry)) {
      if (typeof hooks.stop === 'function') hooks.stop([verdict.entry]);
      out.skipped.push(verdict.entry);
      out.notAttemptedIds = list.slice(i + 1).map((x) => (x && x.id !== undefined ? x.id : null));
      break;
    }
    if (verdict.list === 'skipped') { out.skipped.push(verdict.entry); continue; }
    (verdict.list === 'deleted' ? out.deletedIds : out.absentIds).push(item.id);
    if (verdict.answered) (out.answeredAbsentIds = out.answeredAbsentIds || []).push(item.id);
    if (typeof hooks.afterDelete === 'function') await hooks.afterDelete(item, verdict.list);
  }
  out.skippedIds = out.skipped.map((s) => s.id);
  return out;
}

async function attempt(item, hooks, read) {
  const confirmAbsent = typeof hooks.confirmAbsent === 'function' ? () => hooks.confirmAbsent(item) : null;
  let answer;
  try {
    answer = await hooks.del(item);
  } catch (err) {
    if (read(hooks.passOn, err) === true) throw err;
    let failClosed = false;
    try { failClosed = !!err && err.failClosed === true; } catch { failClosed = false; }
    if (failClosed) return { list: 'skipped', entry: { id: item.id, reason: 'unresolved', cause: 'check-failed', detail: textOf(err) } };
    const status = Number(read(hooks.statusOf, err)) || 0;
    const verdict = await classifyRefusedDelete(err, { status, notFound: read(hooks.notFoundOf, err) === true, confirmAbsent, trustWords: hooks.trustWords === true });
    // A 4xx answer none of the classes reads may still be one the handler reads as today (a page another component references): its
    // own reason, never a survivor's. A 5xx or a transport failure is never read so - its text proves nothing - and no answer's words
    // make a row "undeletable" here: "failed to verify whether system-managed" is no finding that it is.
    const own = verdict.cause === 'ambiguous' && status >= 400 && status < 500 ? read(hooks.ownReading, err) : null;
    if (own === 'referenced' || own === 'stock-view') return { list: 'skipped', entry: { id: item.id, reason: own } };
    // A 400 the handler proves is another app's use of the row (the guarded dashboard's keptShared: the service's in-use code, and a
    // dependency read naming apps only) is KEPT-SHARED - foreign, as a role another app uses: not a survivor, so the step goes on. The hook
    // answers false at once for every other error, so only that refusal ever waits on a read; a read that fails or proves less is no proof.
    const shared = verdict.cause === 'ambiguous' && status === 400 ? read(hooks.sharedUse, err, item) : null;
    if (shared && (await proves(() => shared))) return { list: 'skipped', entry: { id: item.id, reason: CAUSES.shared.outcome, cause: 'shared' } };
    if (verdict.outcome === 'absent') return { list: 'absent' };
    return { list: 'skipped', entry: { id: item.id, reason: verdict.outcome, cause: verdict.cause, ...(verdict.outcome === 'foreign' ? {} : { detail: textOf(err) }) } };
  }
  if (read(hooks.receipt, answer, item) === 'deleted') return { list: 'deleted' };
  if (await proves(confirmAbsent)) return { list: 'absent', answered: true };
  return { list: 'skipped', entry: { id: item.id, reason: 'unresolved', cause: 'receipt-unproven' } };
}

// The rows a guarded step's find answered, or null when the answer is not a complete, well-formed listing to its leaves: an Array of
// rows, or { items: [rows], kept?: [kept rows], candidates?: [rows], skipReason?: string } (the shape KIND_HANDLERS resolvers answer),
// each row an object with a non-empty string id, each kept row one with a non-empty string reason too. `{}`, null, a missing or
// non-array `items`, `complete: false`, a `readError`, and one malformed member anywhere (`kept: [{}]`, `[null]`) is no listing - and
// an answer that is no listing is never read as "nothing there" (resolveUnprovenError).
const isRow = (row) => !!row && typeof row === 'object' && idKey(row.id) !== null;
const isKeptRow = (row) => isRow(row) && typeof row.reason === 'string' && row.reason.trim() !== '';
const allOf = (value, check) => value === undefined || (Array.isArray(value) && value.every(check));
function guardedListing(resolved) {
  if (Array.isArray(resolved)) return resolved.every(isRow) ? resolved : null;
  if (!resolved || typeof resolved !== 'object' || !Array.isArray(resolved.items) || resolved.complete === false || resolved.readError) return null;
  if (!allOf(resolved.kept, isKeptRow) || !allOf(resolved.candidates, isRow)) return null;
  if (resolved.skipReason !== undefined && (typeof resolved.skipReason !== 'string' || !resolved.skipReason.trim())) return null;
  return resolved.items.every(isRow) ? resolved.items : null;
}

// Whether a security role may be deleted, from what an exact-id read of it said (the SDK's role delete reads the same before it sends
// the delete; this is the rule both follow). `evidence`:
//   { caller, createdBy, modifiedBy }   identity ids (null when unreadable); compared case-insensitively
//   { marker, managed, usedByOtherApp } booleans, null (or missing) when unreadable
//   { version }                          the ETag the read returned (engine/contract/row-version.js: `*`, a number or none is not one)
// A role proven not this tooling's - managed, without the marker, created by another identity, or still used by another app - is
// FOREIGN by design: kept, explained, and it blocks nothing. An owned role (marker, unmanaged, created by the caller) last modified by
// another identity is PROTECTED. Anything unread is UNRESOLVED - never a deletion candidate. Only a role the caller created and last
// modified, unused, with a concrete version, may be deleted - and a 412 on that delete is protected (changed after the read), never a
// re-read and a retry. The name + business-unit match and the "no other app uses it" read (host/sdk-teardown.js
// KIND_HANDLERS.role.resolve) stay the way a role is found: this decides what may happen to one that was found.
function roleDeleteVerdict(evidence) {
  const e = evidence && typeof evidence === 'object' ? evidence : {};
  const id = (v) => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null);
  const verdict = (cause) => ({ outcome: CAUSES[cause].outcome, cause });
  const caller = id(e.caller);
  const createdBy = id(e.createdBy);
  if (e.managed === true) return verdict('managed');
  if (e.marker === false) return verdict('no-marker');
  if (caller && createdBy && createdBy !== caller) return verdict('created-by-other');
  if (e.usedByOtherApp === true) return verdict('shared');
  if (e.managed !== false || e.marker !== true || !caller || !createdBy || !id(e.modifiedBy)) return verdict('ownership-unreadable');
  if (e.usedByOtherApp !== false) return verdict('association-unreadable');
  if (id(e.modifiedBy) !== caller) return verdict('modified-by-other');
  const version = concreteVersion(e.version);
  if (!version) return verdict('version-unknown');
  return { outcome: 'delete', cause: null, version };
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One evidence rule for a role step on both teardown routes (host/sdk-teardown.js KIND_HANDLERS.role: the guarded listing below, and the
// unguarded resolve today's bundle takes), so the two cannot disagree on what licenses a delete. The bundled SDK answers a page that
// names an `@odata.nextLink` as an array with a non-enumerable `hasMore: true` (support/query-completeness.js) - an empty one too, so
// by its length alone an empty association page with a next link read as "no app uses this role", when only that next page can say.
// An answer with no report (a hand-made SDK) is judged by its rows alone, as query-completeness.js documents.
//   roleInventoryProblem(rows)  why the role inventory (read to its end: paginate, no top) is not every matching role, else null. A
//                               scan that is not complete stops the whole run (readRoleInventory, below): nothing further is deleted, and a
//                               role it did not reach is neither judged nor known absent.
//   roleUseOf(apps)             'used' - an app is named, which is enough to keep the role whatever else the answer says; 'unused' -
//                               none, on a complete answer; 'unknown' - none on an answer that says more exist, or not a list of rows
//                               each naming an app by its GUID (`[{}]`, `[null]`), which proves nothing.
function roleInventoryProblem(rows) {
  if (!Array.isArray(rows)) return 'the role query answered no list of roles';
  return hasMoreOf(rows) === true ? 'the role query said more roles exist than it answered, so the roles it did not reach are unknown' : null;
}
// A role inventory that was not read whole is no evidence for any role, on either route: not "no role there" (which the unguarded route
// once made of it, deleting the next persona's role on), and not this step alone - the next persona's role may be the one the unread
// part names. So the error stops the whole run (host/sdk-teardown.js runTeardownSteps reads `stopsTeardown`): nothing further is deleted.
// A teardown is not transactional, so a role an earlier step deleted stays deleted; the promise is about what comes after.
function inventoryUnread(message) {
  const e = new Error(message);
  e.failClosed = true;
  e.stopsTeardown = true;
  return e;
}
// Reads a role inventory (`read` answers the SDK's paged query) and answers its rows only when they are every matching role: a read that
// throws - on any page, the SDK's pager throws for the whole query - and an answer that is not a list, or says more roles exist, all end
// in the same whole-run stop. Both role routes take their inventory through it (host/sdk-teardown.js KIND_HANDLERS.role.resolve).
async function readRoleInventory(read) {
  let rows;
  try { rows = await read(); } catch (err) { throw inventoryUnread(`the role query failed (${textOf(err)}), so which roles exist is unknown`); }
  const problem = roleInventoryProblem(rows);
  if (problem) throw inventoryUnread(problem);
  return rows;
}
function roleUseOf(apps) {
  if (!Array.isArray(apps) || !apps.every((a) => !!a && typeof a === 'object' && typeof a.appmoduleid === 'string' && GUID_RE.test(a.appmoduleid))) return 'unknown';
  if (apps.length) return 'used';
  return hasMoreOf(apps) === true ? 'unknown' : 'unused';
}

// The role inventory of a complete scan, settled by id - the one selection both role routes make (the guarded listing below, and the
// unguarded resolve in host/sdk-teardown.js KIND_HANDLERS.role). Every row is read whole FIRST - an object with a GUID `roleid`, a boolean
// `ismanaged` and a `description` that is a string or null (a role with no description answers null: read, and no marker) - and one
// that is not throws before any role is judged: a malformed row stops both routes alike. The rows are then grouped by id (a GUID, so
// case-insensitive), because a paged scan can answer one role twice, and what each answer says of it - managed, unmarked or owned
// (unmanaged and marked) - must agree: a role answered owned on one page and managed or unmarked on another is `conflicting`, kept and
// never also a candidate (a page edited between reads is no licence to delete). Answers { owned, foreign, conflicting }: `owned` the ids
// to read associations for, once each; `foreign` [{ id, cause: 'managed' | 'no-marker' }]; `conflicting` [{ id, reason }] for the ids
// whose answers disagree, the reason naming what each read said, in the order read (never an ownership no read showed). Each id as the
// first row spelled it.
function settleRoleRows(rows, marker) {
  for (const r of rows) {
    if (!r || typeof r !== 'object' || typeof r.roleid !== 'string' || !GUID_RE.test(r.roleid) || typeof r.ismanaged !== 'boolean'
      || (typeof r.description !== 'string' && r.description !== null)) {
      // Not a "not found", nor only this step: an inventory with an unreadable row was not read whole (inventoryUnread, above).
      throw inventoryUnread('a role the query answered could not be read whole (its id, managed state or description is missing)');
    }
  }
  const byId = new Map();
  for (const r of rows) {
    const key = r.roleid.toLowerCase();
    const reading = r.ismanaged ? 'managed' : r.description !== marker ? 'no-marker' : 'owned';
    const seen = byId.get(key);
    if (seen) seen.readings.add(reading); else byId.set(key, { id: r.roleid, readings: new Set([reading]) });
  }
  const owned = [], foreign = [], conflicting = [];
  for (const { id, readings } of byId.values()) {
    const [only] = readings;
    if (readings.size > 1) conflicting.push({ id, reason: roleEvidenceConflict([...readings]) });
    else if (only === 'owned') owned.push(id);
    else foreign.push({ id, cause: only });
  }
  return { owned, foreign, conflicting };
}
// Why a role whose answers disagree is kept - the unguarded route's kept line (host/sdk-teardown.js KIND_HANDLERS.role), the guarded one's
// error - from what the reads said, in order: "managed, then unmanaged without this tooling's marker". A later reading drops the words
// an earlier one already said (unmanaged, the marker) so the list reads as a sentence.
const READING_WORDS = { owned: 'unmanaged with this tooling\'s marker', 'no-marker': 'unmanaged without this tooling\'s marker', managed: 'managed' };
function roleEvidenceConflict(readings) {
  const words = readings.map((r, i) => (i && r === 'no-marker' && readings[i - 1] === 'owned' ? 'unmanaged without it' : READING_WORDS[r]));
  return `the role query answered it with different evidence on different reads (${words.join(', then ')}), so whether it is this tooling's is unknown`;
}

// A guarded role step's listing (host/sdk-teardown.js KIND_HANDLERS.role.resolve), from the answer of its (name, business unit) query:
// { items, kept }. The rows are settled by id first (settleRoleRows): a malformed row throws, and a role whose answers disagree makes the
// step unresolved (it throws, so nothing further is deleted and the run stops on it) - never kept AND listed. A managed role, one without the
// marker, and one another app still uses are FOREIGN by design: kept, each with its reason, blocking nothing. `appsUsing(id)` reads the
// app modules associated with a role, once per settled owned role; an answer that proves no use either way (roleUseOf 'unknown') throws
// too, as does an inventory that is not complete (roleInventoryProblem). Only an unmanaged, marked, unused role is a candidate - whose
// delete then reads creator, modifier and version (roleDeleteVerdict).
async function guardedRoleListing({ rows, name, marker, appsUsing }) {
  const problem = roleInventoryProblem(rows);
  if (problem) throw inventoryUnread(problem);
  const { owned, foreign, conflicting } = settleRoleRows(rows, marker);
  if (conflicting.length) throw new Error(`role ${conflicting[0].id}: ${conflicting[0].reason}`);
  const items = [];
  const kept = foreign.map(({ id, cause }) => ({ id, name, reason: `not this tooling's: ${CAUSES[cause].words}` }));
  for (const id of owned) {
    const use = roleUseOf(await appsUsing(id));
    if (use === 'unknown') throw new Error(`whether another app still uses role ${id} could not be read`);
    if (use === 'used') kept.push({ id, name, reason: `not this tooling's: ${CAUSES.shared.words}` });
    else items.push({ id, name });
  }
  return { items, kept };
}

const OUTCOME_ORDER = ['foreign', 'protected', 'unresolved'];

// The step's report of its refused rows, one part per cause, foreign first: "1 kept - protected: ...", "1 not deleted - not this
// tooling's: ..." (a foreign row is not promised to survive: its table's delete may still remove it). A row another app still uses is this
// tooling's own, so it is not said as "not this tooling's": "1 kept - another app still uses it".
function refusalParts(skipped) {
  const counts = new Map();
  for (const s of skipped || []) {
    if (!s || !Object.prototype.hasOwnProperty.call(CAUSES, s.cause) || CAUSES[s.cause].outcome !== s.reason) continue;
    counts.set(s.cause, (counts.get(s.cause) || 0) + 1);
  }
  const words = (cause, n) => {
    if (cause === 'shared') return `${n} kept \u2014 another app still uses ${n > 1 ? 'them' : 'it'}`;
    return CAUSES[cause].outcome === 'foreign' ? `${n} not deleted \u2014 not this tooling's: ${CAUSES[cause].words}` : `${n} kept \u2014 ${CAUSES[cause].outcome}: ${CAUSES[cause].words}`;
  };
  return [...counts]
    .sort((a, b) => OUTCOME_ORDER.indexOf(CAUSES[a[0]].outcome) - OUTCOME_ORDER.indexOf(CAUSES[b[0]].outcome))
    .map(([cause, n]) => words(cause, n));
}

const rowName = (s) => (s.id === null || s.id === undefined ? 'a row it could not identify' : `row ${s.id}`);

// The error a step that met a survivor ends the run on, or null when it met none. By the time the step (host/sdk-teardown.js
// runTeardownSteps) throws it, the survivor is already in the run guard (`hooks.stop` above, before any bookkeeping) and the guard
// has latched, so no later effect runs; the runner reports every later step not attempted (the stop rule above). `keptRows` is the summary's class - 'unresolved' when any kept row is, else 'protected' - `survivorRows` the kept rows,
// each { step, id, outcome, cause }, and `label` the step's line. `parts` (the step's other report parts) defaults to the refused rows
// alone.
function keptRowsError(step, deleted, skipped, parts = refusalParts(skipped)) {
  const survivors = (skipped || []).filter(isSurvivor);
  if (!survivors.length) return null;
  const why = survivors.map((s) => `${rowName(s)} \u2014 ${s.reason}: ${(CAUSES[s.cause] || CAUSES.ambiguous).words}${s.detail ? ` (answer: ${s.detail})` : ''}`).join('; ');
  const err = new Error(`kept a row this teardown owns (${why}); the teardown stops here \u2014 nothing after this step runs (no parent, table, choice or solution delete, no evidence clean-up), and a re-run reads ${survivors.length > 1 ? 'these rows' : 'the row'} again`);
  err.keptRows = survivors.some((s) => s.reason === 'unresolved') ? 'unresolved' : 'protected';
  err.survivorRows = survivors.map((s) => ({ step: step.label, id: s.id === undefined ? null : s.id, outcome: s.reason, cause: s.cause }));
  err.label = `${step.label} (${[`${deleted} deleted`, ...parts].join(', ')})`;
  return err;
}

// A guarded step whose find failed, or answered no complete listing: its rows' fate is unknown, so it is a survivor too - the run stops
// at it, as at a kept row.
function resolveUnprovenError(step, cause) {
  const err = new Error(`kept what this step would delete: the read that finds its rows ${cause ? `failed (${textOf(cause)})` : 'answered no complete listing'}, so whether any is still there is unknown; the teardown stops here \u2014 nothing after this step runs, and a re-run reads them again`);
  err.keptRows = 'unresolved';
  err.survivorRows = [{ step: step.label, id: null, outcome: 'unresolved', cause: 'resolve-unproven' }];
  err.label = `${step.label} (kept \u2014 unresolved: ${CAUSES['resolve-unproven'].words})`;
  return err;
}

// A guarded step that failed - a send, read or evidence write that threw, not a verdict - before every row of it was settled: its rows'
// fate is unknown, so it is a survivor too and the run stops at it (the guard records it before anything else runs).
function stepFailedError(step, cause) {
  const err = new Error(`kept what this step had not settled: it failed (${textOf(cause)}), so whether its rows are still there is unknown; the teardown stops here \u2014 nothing after this step runs, and a re-run reads them again`);
  err.keptRows = 'unresolved';
  err.survivorRows = [{ step: step.label, id: null, outcome: 'unresolved', cause: 'step-failed' }];
  err.label = `${step.label} (kept \u2014 unresolved: ${CAUSES['step-failed'].words})`;
  return err;
}

// The line of each step after the one a survivor stopped the run at: never queried, so the environment says nothing about it.
function stoppedLabel(label, stoppedAt) {
  return `${label} (not attempted \u2014 the teardown stopped at ${stoppedAt}, which kept a row this teardown owns as protected or unresolved)`;
}

// Why --clear-workspace is refused after a run a survivor stopped: the tombstone and the page evidence are what a re-run needs.
function survivorClearRefusal(survivors) {
  const steps = [...new Set((survivors || []).map((r) => (r && typeof r === 'object' ? r.step : String(r))))];
  return `the teardown stopped at ${steps.join('; ')}, which kept a row it owns as protected or unresolved; the workspace (its tombstone and page evidence) is kept for a re-run, which reads that row again`;
}

module.exports = {
  CAUSES, classifyRefusedDelete, guardedDeleteStep, guardedListing, roleDeleteVerdict, guardedRoleListing, settleRoleRows, readRoleInventory, roleInventoryProblem, roleUseOf, refusalParts, keptRowsError,
  resolveUnprovenError, stepFailedError, stoppedLabel, survivorClearRefusal, isSurvivor,
};
