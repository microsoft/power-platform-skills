'use strict';
// What one journal entry says about the environment, decided in ONE place for every reader (the run record, create-one,
// the workspace/record reconciliation), so no reader can treat an entry it does not understand as finished.
//
// The rule: only an entry this engine fully understands, and whose state is explicitly recognised as finished, is
// settled. Anything else holds. An entry is `unknown` (and holds) when its codec version, its operation (the scope's
// prefix), its value's schema version, its phase, or any member of its value is one this engine does not know, or when
// its members contradict each other (a phase its dispatches cannot be in).
//
// A create-one value (engine/operations/create-one.js), schema version 2:
//   { schemaVersion: 2, kind, id, expectedSha256, entity, phase, refusedEarlier?, answeredEarlier?, dispatches: [{ n, op, at, status, by?, refused? }] }
// `dispatches` lists every request this entry may have put on the wire, in order: `n` its number (1, 2, ...), `op`
// 'create' | 'publish', `at` the host's time when it was recorded (just before the send), and `status`:
//   outstanding  the request may still be in flight: nothing specific to THIS request has been seen.
//   answered     the server answered this request (a success, or a 4xx refusal other than 408): it is no longer in flight.
//                A 5xx, a 408, a timeout or a dropped connection is NOT an answer from the server: a gateway or a client
//                gave up, and the request may still be queued behind it.
//   row-bounded  (create only) a read showed the row at the id with the intended content, and the platform is proven to
//                refuse a second create under that id for this kind. The request may still arrive, but while the row
//                exists it can only be refused: it cannot make a second row. It CAN make the row again after a delete, so
//                a row-bounded dispatch forbids deleting (or redeclaring) the row; see mayDelete.
//   attested     a person released it (`by` names them), accepting that the request may still arrive.
// An answered request the server REFUSED (a 4xx other than 408) also carries `refused`, the status. A refusal is known
// to have changed nothing, so it carries no evidence: before the entry sends another request of the same operation, its
// refused requests of that operation are folded out of the list into `refusedEarlier` (how many were folded), and the
// numbers of the requests that remain never change. So the last request's number is always refusedEarlier + the list's
// length, and refusals never use up the bound on the list (below): only requests whose outcome is not known do.
// A published entry every request of which the server answered is kept, between runs, as a binding only
// (compactValue): its intent (kind, id, entity, the hash of its content) and phase `published`, with an empty list and
// `answeredEarlier`, the number of its last request — every request up to it was answered, so none may still arrive
// and the detail tells no reader anything. The binding is how create-one recognises the row as its own when a later
// plan names the key again.
// What discharges what, per case:
//   - a create's own success or 4xx answer discharges THAT create dispatch (answered), and nothing else;
//   - a read of the row with the intended content discharges every earlier OUTSTANDING create dispatch to row-bounded,
//     and only for a kind whose duplicate-id refusal is proven (the register's resendWhenAbsent); for any other kind it
//     discharges nothing and the entry stays open;
//   - a publish's own success or 4xx answer discharges THAT publish dispatch (answered);
//   - NOTHING read from the environment discharges an outstanding publish: the published layer showing the intended
//     content cannot tell this request's effect from another writer's publish, and a delayed publish that lands later
//     publishes whatever draft is saved then. Only a person's attestation does (attested);
//   - absence never discharges anything.
//
// Classes of an entry:
//   settled     begun (nothing was sent), published with no dispatch outstanding, or abandoned (every request it sent
//               was refused, and a run gave it up: nothing it sent made anything; see abandonProblem);
//   open        some dispatch is outstanding: a request may still change the environment. The solution is held;
//   obligation  nothing is in flight, but work this entry promised is not done (a row created and not yet published, a
//               create or publish refused by an answer). A later run inherits it;
//   unknown     not understood (above), including an entry of a kind the create register does not hold (create-one could
//               not have sent it; engine/contract/resend-policy.js, kindProblem). Treated as open everywhere: held, never
//               released, never compacted, never overwritten.
//
// No Node, no clock, no module state (engine rules): this file only reads values. `register` is the create register a
// test may replace (engine/contract/create-kinds.json by default).

const { kindProblem } = require('../contract/resend-policy.js');

const CREATE_ONE_PREFIX = 'create-one:';
const CREATE_ONE_SCHEMA = 2;
// The JSON codec's envelope version (engine/journal/json-codec.js) the run record stores as an entry's `s`.
const JSON_CODEC_VERSION = 1;
const PHASES = ['begun', 'sending', 'created', 'publish-dispatched', 'published', 'abandoned'];
const STATUSES = ['outstanding', 'answered', 'row-bounded', 'attested'];
const VALUE_MEMBERS = ['schemaVersion', 'kind', 'id', 'expectedSha256', 'entity', 'phase', 'refusedEarlier', 'answeredEarlier', 'dispatches'];
// A bound on the requests of one entry whose outcome is not known (every request but one the server refused), so the
// record's peak size is known at admission (engine/journal/run-record.js) and a create whose answers keep being lost
// stops at a hold instead of growing the record. Refused requests are folded into a count, so they never reach it.
const MAX_CREATE_DISPATCHES = 3;
const MAX_PUBLISH_DISPATCHES = 2;
// A person's name in an attestation is bounded for the same reason, by the characters it takes in the record
// (encodedChars): a name outside ASCII is accepted while its escaped form fits.
const MAX_BY_CHARS = 128;
const MAX_TEXT_CHARS = 256;
// Every number an entry holds (a request's number and time, the count of refused requests) is at most this, so the
// budget knows its longest form.
const MAX_NUMBER = 9007199254740991;

const isText = (v, max = MAX_TEXT_CHARS) => typeof v === 'string' && v.length > 0 && v.length <= max;
/** JSON with every non-ASCII character escaped, so length in characters equals UTF-8 bytes (and UTF-16 units). */
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
// The characters a text takes in the record, which is written as ASCII JSON: a code unit outside ASCII is escaped to six
// (\u00e9), a quote or backslash to two. A bounded text a later write may set (a fence, an outcome, an attester) is
// bounded by this, not by its code units, so the budget's ASCII placeholder of the same length is its true worst case.
const encodedChars = (v) => asciiJson(v).length - 2;
const isEncodedText = (v, max) => typeof v === 'string' && v.length > 0 && encodedChars(v) <= max;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isCount = (v, min) => Number.isSafeInteger(v) && v >= min && v <= MAX_NUMBER;
// A status the server refuses a request with: a 4xx other than 408 (engine/operations/create-one.js, answeredByServer).
const isRefusal = (v) => Number.isInteger(v) && v >= 400 && v < 500 && v !== 408;

/** Why a dispatch list is not one this engine understands, or null. */
function dispatchProblem(d, i, after) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return `dispatch ${i + 1} is not an object`;
  const extra = Object.keys(d).filter((k) => !['n', 'op', 'at', 'status', 'by', 'refused'].includes(k));
  if (extra.length) return `dispatch ${i + 1} has members this engine does not know (${extra.join(', ')})`;
  if (!isCount(d.n, after + 1)) return `dispatch ${i + 1} is numbered ${JSON.stringify(d.n)}, not after ${after}`;
  if (d.op !== 'create' && d.op !== 'publish') return `dispatch ${i + 1} is an operation this engine does not know (${JSON.stringify(d.op)})`;
  if (!isCount(d.at, 0)) return `dispatch ${i + 1} has no time`;
  if (!STATUSES.includes(d.status)) return `dispatch ${i + 1} has a status this engine does not know (${JSON.stringify(d.status)})`;
  if (d.status === 'row-bounded' && d.op !== 'create') return `dispatch ${i + 1} is a publish bounded by a row, which nothing can be`;
  if ((d.status === 'attested') !== own(d, 'by')) return `dispatch ${i + 1}: only an attested dispatch names who attested it`;
  if (d.status === 'attested' && !isEncodedText(d.by, MAX_BY_CHARS)) return `dispatch ${i + 1} is attested by no one`;
  if (own(d, 'refused') && (d.status !== 'answered' || !isRefusal(d.refused))) return `dispatch ${i + 1}: only an answered request carries the status it was refused with`;
  return null;
}

/** Why `value` is not a create-one value this engine understands, or null when it is. */
function createOneProblem(value, register) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'the value is not an object';
  if (value.schemaVersion !== CREATE_ONE_SCHEMA) return `the value has schema version ${JSON.stringify(value.schemaVersion)}, which this engine does not know`;
  const extra = Object.keys(value).filter((k) => !VALUE_MEMBERS.includes(k));
  if (extra.length) return `the value has members this engine does not know (${extra.join(', ')})`;
  if (!isText(value.kind) || !isText(value.id) || !isText(value.entity)) return 'the value lacks its kind, id or entity';
  const kind = kindProblem(value.kind, register);
  if (kind) return `the value is of a kind create-one never sends (${kind})`;
  if (typeof value.expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.expectedSha256)) return 'the value lacks the hash of its content';
  if (!PHASES.includes(value.phase)) return `the value is in a phase this engine does not know (${JSON.stringify(value.phase)})`;
  if (!Array.isArray(value.dispatches)) return 'the value has no dispatch list';
  if (own(value, 'refusedEarlier') && !isCount(value.refusedEarlier, 1)) return 'the value counts its refused requests wrongly';
  if (own(value, 'answeredEarlier') && (!isCount(value.answeredEarlier, 2) || value.phase !== 'published' || value.dispatches.length || own(value, 'refusedEarlier'))) {
    return 'only a published binding with no request listed counts its answered requests (at least a create and a publish)';
  }
  const folded = (value.refusedEarlier || 0) + (value.answeredEarlier || 0);
  for (let i = 0; i < value.dispatches.length; i += 1) {
    const p = dispatchProblem(value.dispatches[i], i, i ? value.dispatches[i - 1].n : 0);
    if (p) return p;
  }
  const last = value.dispatches.length ? value.dispatches[value.dispatches.length - 1].n : folded;
  if (last !== folded + value.dispatches.length) return `its requests are numbered up to ${last}, where ${folded} folded and ${value.dispatches.length} recorded make ${folded + value.dispatches.length}`;
  const creates = value.dispatches.filter((d) => d.op === 'create');
  const publishes = value.dispatches.filter((d) => d.op === 'publish');
  if (value.dispatches.findIndex((d) => d.op === 'publish') >= 0 && value.dispatches.slice(value.dispatches.findIndex((d) => d.op === 'publish')).some((d) => d.op === 'create')) {
    return 'a create is recorded after a publish';
  }
  if (creates.length > MAX_CREATE_DISPATCHES || publishes.length > MAX_PUBLISH_DISPATCHES) return 'more dispatches than this engine ever records';
  const createOpen = creates.some((d) => d.status === 'outstanding');
  const consistent = {
    begun: value.dispatches.length === 0,
    sending: creates.length > 0 && publishes.length === 0,
    created: creates.length > 0 && !createOpen && publishes.length === 0,
    'publish-dispatched': creates.length > 0 && !createOpen && publishes.length > 0,
    published: (creates.length > 0 && publishes.length > 0 && value.dispatches.every((d) => d.status !== 'outstanding')) || own(value, 'answeredEarlier'),
    abandoned: value.dispatches.length === 0 && folded > 0,
  }[value.phase];
  if (!consistent) return `the phase ${value.phase} contradicts its dispatches`;
  return null;
}

/**
 * The class of a journal entry: { state: 'settled' | 'open' | 'obligation' | 'unknown', reason }.
 * `codecVersion` is the envelope version the entry was stored with (the run record's `s`); pass JSON_CODEC_VERSION for
 * a value already decoded by the JSON codec.
 */
function classifyEntry(scope, codecVersion, value, register) {
  if (codecVersion !== JSON_CODEC_VERSION) return { state: 'unknown', reason: `the entry is stored with codec version ${JSON.stringify(codecVersion)}, which this engine does not know` };
  if (typeof scope !== 'string' || !scope.startsWith(CREATE_ONE_PREFIX)) return { state: 'unknown', reason: `the entry ${scope} is of an operation this engine does not know` };
  const problem = createOneProblem(value, register);
  if (problem) return { state: 'unknown', reason: problem };
  if (value.dispatches.some((d) => d.status === 'outstanding')) return { state: 'open', reason: 'a request it sent may still be in flight' };
  if (value.phase === 'abandoned') return { state: 'settled', reason: 'not created: every request it sent was refused, and it was abandoned' };
  if (value.phase === 'begun' || value.phase === 'published') return { state: 'settled', reason: value.phase === 'begun' ? 'nothing was sent' : 'published' };
  return { state: 'obligation', reason: value.phase === 'created' ? 'created and not yet published' : `${value.phase}, refused by an answer, and owed` };
}

/**
 * Whether the row of an entry may be deleted (a teardown) or its id given to a new declaration (a redeclare). Never
 * while a create this entry sent may still arrive: an outstanding or row-bounded create that lands after the delete
 * makes the row again. Retiring the id (a new declaration under a new id) does not help: the late request carries the
 * old id and makes the old row again, beside the new one. So the only sound answer is to refuse until every create
 * dispatch is answered or attested.
 */
function mayDelete(scope, codecVersion, value, register) {
  const c = classifyEntry(scope, codecVersion, value, register);
  if (c.state === 'unknown') return { ok: false, reason: c.reason };
  const live = value.dispatches.filter((d) => d.op === 'create' && (d.status === 'outstanding' || d.status === 'row-bounded'));
  if (live.length) {
    return { ok: false, reason: `create request(s) ${live.map((d) => `#${d.n} sent at ${d.at}`).join(', ')} may still arrive and would make the row again after a delete` };
  }
  return { ok: true };
}

/**
 * Why the entry may not be abandoned, or null. Only an understood entry that made nothing may be: at `sending`, with
 * every request it sent answered by the server with a refusal. A request that may still arrive (outstanding), one
 * bounded by a row (row-bounded), one a person accepted may arrive (attested), or a create that succeeded is evidence
 * a later reader needs, and is never given up.
 */
function abandonProblem(scope, codecVersion, value, register) {
  const c = classifyEntry(scope, codecVersion, value, register);
  if (c.state === 'unknown') return `it is not one this engine understands (${c.reason})`;
  if (value.phase !== 'sending') return `it is ${value.phase}, not a create every request of which was refused`;
  const live = value.dispatches.filter((d) => !d.refused);
  if (live.length) return `request(s) ${live.map((d) => `#${d.n} (${d.status})`).join(', ')} were not refused`;
  return null;
}

/** An entry abandonProblem allows, abandoned: its refusals folded into the count, nothing else left. */
const abandonedValue = (value) => ({ ...value, phase: 'abandoned', refusedEarlier: (value.refusedEarlier || 0) + value.dispatches.length, dispatches: [] });

/**
 * The binding a published entry is kept as once every request it sent was answered (a value classified settled with
 * no request that is not `answered`); null for any other value. A binding is its own binding.
 */
function compactValue(value) {
  if (value.phase !== 'published' || value.dispatches.some((d) => d.status !== 'answered')) return null;
  const last = value.dispatches.length ? value.dispatches[value.dispatches.length - 1].n : value.answeredEarlier;
  const { schemaVersion, kind, id, expectedSha256, entity } = value;
  return { schemaVersion, kind, id, expectedSha256, entity, phase: 'published', answeredEarlier: last, dispatches: [] };
}

/** The dispatches of a value that may still be in flight. */
const outstanding = (value) => (value && Array.isArray(value.dispatches) ? value.dispatches.filter((d) => d && d.status === 'outstanding') : []);

/**
 * Why `after` is not a release a person or the environment's evidence may make of `before`, or null. A release may
 * only discharge dispatches — outstanding to row-bounded (a create of a kind whose duplicate refusal is proven, with
 * the row read) or to attested (by the releaser) — and move the phase on as those discharges allow. It never drops,
 * renumbers or re-times a dispatch, and never discharges a publish by a read.
 */
function releaseProblem(scope, before, after, { by, rowBounds, register }) {
  const c = classifyEntry(scope, JSON_CODEC_VERSION, after, register);
  if (c.state === 'unknown') return `the released value is not one this engine understands: ${c.reason}`;
  for (const k of ['schemaVersion', 'kind', 'id', 'expectedSha256', 'entity']) if (before[k] !== after[k]) return `the release changes the entry's ${k}`;
  if (after.dispatches.length !== before.dispatches.length) return 'the release adds or drops a dispatch';
  for (let i = 0; i < before.dispatches.length; i += 1) {
    const b = before.dispatches[i];
    const a = after.dispatches[i];
    if (a.op !== b.op || a.at !== b.at) return `the release rewrites dispatch #${b.n}`;
    if (a.status === b.status && a.by === b.by) continue;
    if (b.status !== 'outstanding') return `the release changes dispatch #${b.n}, which was already ${b.status}`;
    if (a.status === 'attested' && a.by === by) continue;
    if (a.status === 'row-bounded' && rowBounds) continue;
    if (a.status === 'row-bounded') return `dispatch #${b.n} cannot be bounded by the row: this kind's refusal of a second create under the id is not proven`;
    return `dispatch #${b.n} cannot be discharged by a release as ${a.status}${a.status === 'answered' ? ' (only the request\'s own answer does that)' : ''}`;
  }
  return null;
}

/** A value of the largest size an entry with this intent can reach, for the run record's budget. */
function worstCreateOneValue({ kind, id, entity }) {
  const dispatch = (n, op) => ({ n: MAX_NUMBER, op, at: MAX_NUMBER, status: 'attested', by: 'x'.repeat(MAX_BY_CHARS) });
  const dispatches = [];
  for (let n = 1; n <= MAX_CREATE_DISPATCHES; n += 1) dispatches.push(dispatch(n, 'create'));
  for (let n = 1; n <= MAX_PUBLISH_DISPATCHES; n += 1) dispatches.push(dispatch(MAX_CREATE_DISPATCHES + n, 'publish'));
  return { schemaVersion: CREATE_ONE_SCHEMA, kind, id, expectedSha256: '0'.repeat(64), entity, phase: 'publish-dispatched', refusedEarlier: MAX_NUMBER, dispatches };
}

module.exports = {
  CREATE_ONE_PREFIX, CREATE_ONE_SCHEMA, JSON_CODEC_VERSION, PHASES, MAX_CREATE_DISPATCHES, MAX_PUBLISH_DISPATCHES, MAX_BY_CHARS, MAX_TEXT_CHARS,
  MAX_NUMBER, classifyEntry, createOneProblem, mayDelete, abandonProblem, abandonedValue, compactValue, outstanding, releaseProblem, worstCreateOneValue, asciiJson, encodedChars, isEncodedText,
};
