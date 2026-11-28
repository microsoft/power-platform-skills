'use strict';
// The per-solution run record, versioned to carry the mutation journal: the hosted service already keeps one record
// per solution in the maker's environment — a JSON value in a text column with a size limit, read and written with the
// row's ETag — to say which run holds the solution. Version 3 of that record keeps the run members the service has
// today and adds the journal, so the record that says WHO holds the solution also says WHAT the run may have done.
// Releasing the run ends ownership; it never drops evidence.
//
// One record, one value: a write replaces the whole value, conditional on the ETag the writer read (If-Match). The
// rules that follow, each proved in engine/tests/run-record-*.test.js against a fake of the store:
//   - a reader that meets a member or a version it does not know FAILS CLOSED and writes nothing. A writer that
//     re-serialised only the members it knows would drop the newer writer's evidence, so a v3 reader refuses a record
//     with an unknown member exactly as today's v2 reader refuses `v: 3`. That refusal is the fence older writers
//     already respect; a writer that ignores the version (the older fleet) cannot be fenced by content and must be
//     drained before version 3 is written;
//   - the table has no uniqueness key on the solution, so two "create if absent" writers can leave two rows. A reader
//     that finds more than one row for the solution holds (RUN_RECORD_AMBIGUOUS, naming the count): it never picks one;
//   - every write is made by the run that holds the record AND by the current process of that run: the record's run id,
//     its state (`running`), the hash of the run's secret, and its execution generation (`gen`, a counter, and
//     `fence`, the token of the process that took that generation — both members today's service record already has)
//     must be the ones this handle was given, or nothing is written (RUN_FENCED). Admission and every resume start a
//     new generation, so a process of the run that was resumed elsewhere can no longer write, renew, finish, read its
//     journal or send;
//   - an entry is settled only when engine/journal/entry-state.js recognises it as finished. An entry it does not
//     understand (codec version, operation, value schema, phase, member) is treated as open: it keeps the solution
//     held, it is listed, it is never released by evidence and never dropped;
//   - an entry that is not settled is an obligation of the next run: `finish` carries every such entry (and every
//     inherited one still unsettled) into `obligations`. The next run sees them at admission, may send nothing else
//     while one is neither settled nor explicitly carried (`carry`), and may not finish `succeeded` before;
//   - the record's size is a budget computed at admission from what the run will do (its planned creates at their
//     largest, the content kept from earlier runs, the worst finish and release), refused before anything is sent when
//     it does not fit, and enforced on every write after.
//
// Shape (ASCII-only JSON — every character outside ASCII is written as \uXXXX, so its length in characters is its size
// in bytes, whatever the column counts):
//   { v: 3, runId, state: 'running' | 'held' | 'ended', instance, ttlSeconds, executionCutoff?, kind?, outcome?,
//     fence, gen,                       // the execution generation: gen counts admissions and resumes; fence names the process
//     holder: { host, proof },          // proof = sha256 of the run's secret; the secret never leaves the run's host
//     planId,                           // sha256 of the admitted plan; a resume with another plan is refused (RUN_PLAN_CHANGED)
//     reservedChars, seq,               // reservedChars: the admitted budget; seq: the write counter (an entry's revision)
//     journal: { [scope]: { r, s, v } },// r revision, s the entry codec's schemaVersion, v the value
//     obligations: [scope],             // entries a later run must settle (or carry) before it sends anything else
//     carry: [scope],                   // inherited obligations this run explicitly passes on unsettled
//     release?: { by, at, settled, obligations },
//     identity?, startedAt?, updatedAt?, completedAt?, eventCount?, recentEvents?, response? }
// The last line is the service's own members: kept from the earlier record as they are, and counted in the budget.
//
// No clock and no randomness here (engine rules): time comes from the store's own clock (`now`, the time of the answer
// that carried the row, and `modifiedOn`, the row's last write), the secret and the fence token from the host.

const {
  JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED, JOURNAL_RELEASE_REFUSED, journalError,
} = require('../ports/journal.js');
const { createJournal } = require('./journal.js');
const { historyProblem, dropProblem, reconcileEntry } = require('./entry-history.js');
const { dispatchConflict } = require('./dispatch-gate.js');
const { sha256Hex } = require('../support/sha256.js');
const { resendWhenAbsentFor } = require('../contract/resend-policy.js');
const {
  CREATE_ONE_PREFIX, JSON_CODEC_VERSION, MAX_BY_CHARS, classifyEntry, mayDelete: entryMayDelete,
  releaseProblem, abandonProblem, abandonedValue, isEncodedText,
} = require('./entry-state.js');
const {
  MAX_FENCE_CHARS, MAX_OUTCOME_CHARS, asciiJson, entryChars, classOf, assertPlan, allowedOf, peakOf, compact,
} = require('./run-budget.js');

const RECORD_VERSION = 3;
const RUN_BUSY = 'RUN_BUSY';
const RUN_HELD = 'RUN_HELD';
const RUN_FENCED = 'RUN_FENCED';
const RUN_RECORD_INCOMPATIBLE = 'RUN_RECORD_INCOMPATIBLE';
const RUN_RELEASE_REFUSED = 'RUN_RELEASE_REFUSED';
const RUN_RECORD_AMBIGUOUS = 'RUN_RECORD_AMBIGUOUS';
const RUN_OBLIGATIONS_UNSETTLED = 'RUN_OBLIGATIONS_UNSETTLED';
const RUN_BUDGET_EXCEEDED = 'RUN_BUDGET_EXCEEDED';
const RUN_RECORD_STATE_UNKNOWN = 'RUN_RECORD_STATE_UNKNOWN';
const RUN_ABANDON_REFUSED = 'RUN_ABANDON_REFUSED';
const RUN_DISPATCH_CONFLICT = 'RUN_DISPATCH_CONFLICT';
const RUN_PLAN_CHANGED = 'RUN_PLAN_CHANGED';

// The service's own members of today's record, kept as they are (never re-shaped by this engine).
const SERVICE_MEMBERS = ['identity', 'startedAt', 'updatedAt', 'completedAt', 'eventCount', 'recentEvents', 'response'];
const MEMBERS = new Set(['v', 'runId', 'state', 'instance', 'ttlSeconds', 'executionCutoff', 'kind', 'outcome', 'progress',
  'fence', 'gen', 'holder', 'planId', 'reservedChars', 'seq', 'journal', 'obligations', 'carry', 'release', ...SERVICE_MEMBERS]);
const STATES = new Set(['running', 'held', 'ended']);
const ENTRY_MEMBERS = new Set(['r', 's', 'v']);
// Today's record versions (a number 2, or the string "2+extension" an extension build writes). Readable here so a v3
// writer can take over a FINISHED v2 record; the v2 shape carries no journal, so nothing of it is lost.
const LEGACY_VERSIONS = new Set([2, '2+extension']);
const LEGACY_STATES = new Set(['running', 'ended']);

const fail = (code, message, extra) => journalError(code, message, extra);
// Every count the record holds is a safe integer from 0 up, so its longest form is the one the budget reserves
// (engine/journal/run-budget.js); a stored number outside that is not a record this engine wrote.
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const unique = (list) => [...new Set(list)];
// The identity of the plan a run was admitted with: a digest of its creates (key, kind, entity, id) and its other
// operations' entries (scope, maxChars), each list sorted, so the order a host lists them in does not matter. The
// admission's peak was computed from exactly this plan, so a process that continues the run may not bring another.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const planIdOf = (plan) => sha256Hex(`run-plan\u0000${JSON.stringify({
  creates: plan.creates.map((c) => [c.key, c.kind, c.entity, c.id === undefined ? null : c.id]).sort((a, b) => byText(JSON.stringify(a), JSON.stringify(b))),
  entries: (plan.entries || []).map((e) => [e.scope, e.maxChars]).sort((a, b) => byText(JSON.stringify(a), JSON.stringify(b))),
})}`);


/**
 * Read a stored record. Answers { kind: 'v3', record } or { kind: 'legacy', record }; throws RUN_RECORD_INCOMPATIBLE for
 * one no version can read, JOURNAL_VERSION_UNKNOWN for a version (or a v3 member) a newer writer made. Nothing is ever
 * dropped or defaulted: a record either reads whole or is refused.
 */
function decodeRecord(text) {
  let record;
  try { record = JSON.parse(text); } catch (e) { throw fail(RUN_RECORD_INCOMPATIBLE, 'the run record is not JSON; it is left as it is'); }
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw fail(RUN_RECORD_INCOMPATIBLE, 'the run record is not an object; it is left as it is');
  if (LEGACY_VERSIONS.has(record.v)) {
    if (typeof record.runId !== 'string' || typeof record.state !== 'string') {
      throw fail(RUN_RECORD_INCOMPATIBLE, 'the v2 run record has an invalid member; it is left as it is');
    }
    // Only today's `running` and `ended` are known here. The service's own finished record says `succeeded` (and
    // carries no `outcome`); its full vocabulary is not known to this engine, so any other state is a record it cannot
    // take over — never guessed to mean "finished".
    if (!LEGACY_STATES.has(record.state)) {
      throw fail(RUN_RECORD_STATE_UNKNOWN, `the v2 run record is in state ${JSON.stringify(record.state)}, which this engine does not know; it cannot take the record over, and it is left as it is`, { state: record.state });
    }
    if (record.state === 'ended' && !record.outcome) throw fail(RUN_RECORD_INCOMPATIBLE, 'the v2 run record has an invalid member; it is left as it is');
    return { kind: 'legacy', record };
  }
  if (record.v !== RECORD_VERSION) throw fail(JOURNAL_VERSION_UNKNOWN, `the run record has version ${JSON.stringify(record.v)}, which this engine does not know; it is left as it is`);
  const unknown = Object.keys(record).filter((k) => !MEMBERS.has(k));
  if (unknown.length) throw fail(JOURNAL_VERSION_UNKNOWN, `the v3 run record has members this engine does not know (${unknown.join(', ')}); a newer writer made it, and it is left as it is`);
  const journal = record.journal;
  if (typeof record.runId !== 'string' || !STATES.has(record.state) || !record.holder || typeof record.holder.proof !== 'string'
    || !isCount(record.seq) || !isCount(record.gen) || typeof record.fence !== 'string' || !isCount(record.reservedChars)
    || !journal || typeof journal !== 'object' || !Array.isArray(record.obligations) || !Array.isArray(record.carry)
    || (record.planId !== undefined && !/^[0-9a-f]{64}$/.test(record.planId))) {
    throw fail(RUN_RECORD_INCOMPATIBLE, 'the v3 run record has an invalid member; it is left as it is');
  }
  for (const [scope, entry] of Object.entries(journal)) {
    if (!entry || Object.keys(entry).some((k) => !ENTRY_MEMBERS.has(k)) || !isCount(entry.r)) {
      throw fail(JOURNAL_VERSION_UNKNOWN, `the journal entry ${scope} of the run record has a shape this engine does not know; it is left as it is`);
    }
  }
  return { kind: 'v3', record };
}

const proofOf = (runId, secret) => sha256Hex(`run-record-proof\u0000${runId}\u0000${secret}`);
const clone = (value) => JSON.parse(JSON.stringify(value));

/** What a host that finds the solution held is told: whose hold it is and how it is released. */
function heldError(code, record, row, now) {
  const holder = record.holder || {};
  const live = code === RUN_BUSY;
  const open = record.state === 'held' ? record.obligations : [];
  return fail(code, `${live ? 'the solution is in use by' : 'the solution is held by'} run ${record.runId}`
    + `${holder.host ? ` of ${holder.host}` : ''}${record.instance ? ` (instance ${record.instance})` : ''}, last recorded at ${row.modifiedOn}`
    + (live ? '; it ends when that run finishes or stops renewing the record'
      : '; it is released by that run resuming from the workspace or worker that started it, or by an evidenced release once '
        + `the record has not been renewed for ${record.ttlSeconds} seconds and every unresolved write is settled by what the environment holds`),
  { held: { runId: record.runId, host: holder.host || null, instance: record.instance || null, state: record.state, lastRecordedAt: row.modifiedOn, now, open } });
}

/**
 * @param {{
 *   store: {
 *     read(): Promise<{ row: { etag: string, text: string, modifiedOn: number } | null, rows?: object[], now: number }>,
 *     create(text: string): Promise<{ etag: string }>,          // rejects { code: 'ROW_EXISTS' }
 *     update(text: string, etag: string): Promise<{ etag: string }>, // rejects { code: 'ROW_PRECONDITION' } (412)
 *   },                                                           // any write may reject { code: 'ROW_TOO_LONG' } or { uncertain }
 *   maxChars: number,          // the column's limit
 *   register?: object,         // the create register (engine/contract/create-kinds.json) a test may replace
 *   maxAttempts?: number,
 * }} options
 */
function openRunRecord({ store, maxChars, register, maxAttempts = 32 }) {
  if (!store || !['read', 'create', 'update'].every((f) => typeof store[f] === 'function')) throw new TypeError('a run record needs store.read, create and update');
  if (!(maxChars > 0)) throw new TypeError('a run record needs the column limit (maxChars)');
  const rowBounds = (value) => Boolean(value && resendWhenAbsentFor(value.kind, register));
  // Every classification reads the same register create-one sends by: an entry of a kind it does not hold is unknown.
  const classify = (scope, entry) => classOf(scope, entry, register);
  const isSettled = (record, scope) => Boolean(record.journal[scope]) && classify(scope, record.journal[scope]) === 'settled';
  const isOpen = (record, scope) => ['open', 'unknown'].includes(classify(scope, record.journal[scope]));

  const tooBig = (size, what) => fail(JOURNAL_CAPACITY, `${what} would be ${size} characters, more than the ${maxChars} the run record's column holds; nothing was written`, { size, limit: maxChars });
  // Every write of a v3 record after admission is within the budget admission computed. A write over it is a bug in
  // that estimate, never a runtime condition: it is refused, typed, and nothing is written.
  const encodeWithin = (record, what) => {
    const text = asciiJson(record);
    if (text.length > maxChars) throw tooBig(text.length, what);
    if (text.length > record.reservedChars) {
      throw fail(RUN_BUDGET_EXCEEDED, `${what} would be ${text.length} characters, more than the ${record.reservedChars} this run reserved at admission: the admission estimate is wrong; nothing was written`, { size: text.length, reserved: record.reservedChars });
    }
    return text;
  };
  const writeErr = (what) => (e) => {
    if (e && e.code === 'ROW_TOO_LONG') throw tooBig(e.size || -1, what);
    throw e;
  };

  async function inspect() {
    const { row, rows, now } = await store.read();
    // No uniqueness key on the table: two rows for one solution are two writers' records, and either may hold
    // evidence. Choosing one would drop the other's, so every reader holds.
    if (Array.isArray(rows) && rows.length > 1) {
      throw fail(RUN_RECORD_AMBIGUOUS, `the solution has ${rows.length} rows in the run table, where one is expected; nothing is read or written until a person resolves them`, { rowCount: rows.length });
    }
    if (!row) return { status: 'absent', now };
    const { kind, record } = decodeRecord(row.text);
    const ageMs = now - row.modifiedOn;
    const live = record.state === 'running' && ageMs < record.ttlSeconds * 1000;
    return { status: kind, record, row, now, live };
  }

  function freshRecord(run, prev, prevKind, plan) {
    const carried = prevKind === 'v3' ? prev : null;
    const gen = (prev && Number.isInteger(prev.gen) ? prev.gen : 0) + 1;
    const service = {};
    for (const k of SERVICE_MEMBERS) if (prev && prev[k] !== undefined) service[k] = prev[k];
    return {
      v: RECORD_VERSION, runId: run.runId, state: 'running', instance: run.instance, ttlSeconds: run.ttlSeconds,
      ...(run.executionCutoff !== undefined ? { executionCutoff: run.executionCutoff } : {}), ...(run.kind ? { kind: run.kind } : {}),
      fence: run.fence || `${run.runId}:${gen}`, gen,
      holder: { host: run.host, proof: proofOf(run.runId, run.secret) },
      planId: planIdOf(plan),
      reservedChars: 0,
      seq: carried ? carried.seq + 1 : 1,
      journal: carried ? compact(carried.journal, register) : {},
      obligations: carried ? carried.obligations.slice() : [],
      carry: [],
      ...service,
    };
  }

  /**
   * Admit a run: compute the record's peak size from the run's plan BEFORE anything is dispatched, refuse when it does
   * not fit, and take the solution when it is free. Answers { handle, obligations, carried }; throws RUN_BUSY /
   * RUN_HELD (typed, naming the holder), JOURNAL_CAPACITY (naming the size, the limit and the largest part),
   * RUN_RECORD_AMBIGUOUS, or the store's failure — in every case nothing was sent.
   */
  async function admit(run) {
    if (run && run.reserveChars !== undefined) throw new TypeError('admit computes the run\'s reservation from its plan; it does not take reserveChars');
    if (!run || !run.runId || !run.secret || !run.host || !(run.ttlSeconds > 0)) throw new TypeError('admit needs runId, secret, host, ttlSeconds and plan');
    if (run.fence !== undefined && !isEncodedText(run.fence, MAX_FENCE_CHARS)) throw new TypeError(`a fence is a token of at most ${MAX_FENCE_CHARS} characters as the record writes it (one outside ASCII counts as six)`);
    const plan = assertPlan(run.plan);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const seen = await inspect();
      if (seen.status === 'legacy') {
        if (seen.record.state === 'running') throw heldError(seen.live ? RUN_BUSY : RUN_HELD, seen.record, seen.row, seen.now);
      } else if (seen.status === 'v3') {
        if (seen.record.state !== 'ended') throw heldError(seen.live ? RUN_BUSY : RUN_HELD, seen.record, seen.row, seen.now);
      }
      const next = freshRecord(run, seen.record, seen.status, plan);
      const { peak, largest } = peakOf(next, plan, register);
      if (peak > maxChars) {
        throw fail(JOURNAL_CAPACITY, `the run record at its peak would be ${peak} characters, more than the ${maxChars} its column holds; the largest part is ${largest.what} (${largest.chars} characters); nothing was sent`, { size: peak, limit: maxChars, largest });
      }
      next.reservedChars = peak;
      const text = encodeWithin(next, 'the admitted run record');
      const raced = await (seen.status === 'absent' ? store.create(text) : store.update(text, seen.row.etag))
        .then(() => false, (e) => { if (e && (e.code === 'ROW_EXISTS' || e.code === 'ROW_PRECONDITION')) return true; return writeErr('the admitted run record')(e); });
      if (!raced) {
        return { handle: runHandle(run.runId, next.holder.proof, next.gen, next.fence, allowedOf(plan)), obligations: next.obligations.slice(), carried: Object.keys(next.journal).length, reservedChars: peak };
      }
    }
    throw fail(JOURNAL_WRITE_FAILED, 'the run record kept changing while this run was admitted; nothing was sent', { uncertain: false });
  }

  /** Every request of the record's understood entries that may still be in flight. */
  const outstandingOf = (record) => Object.entries(record.journal).flatMap(([scope, e]) => (classify(scope, e) === 'open'
    ? e.v.dispatches.filter((d) => d.status === 'outstanding').map((d) => ({ scope, n: d.n, op: d.op, at: d.at })) : []));

  /**
   * The run that holds the record continues it after its process ended: from the same workspace (the CLI) it proves
   * itself with the secret it kept there. The secret proves continuity of the run, not authority to send: what the run
   * may send next is still decided by its approval, the journal and what the environment holds — every open entry is
   * settled by a read before anything new is sent, and a request recorded as outstanding stays outstanding (resuming
   * changes no entry; it is told which requests may still be in flight). Each resume starts a new execution generation
   * (`gen` + 1, a new `fence`): any earlier process of the run, still alive or not, can no longer write or send.
 * A plan, when given, must be the one the run was admitted with (planId); another is refused with RUN_PLAN_CHANGED.
   */
  async function resume({ runId, secret, fence, plan }) {
    if (plan !== undefined) assertPlan(plan);
    if (fence !== undefined && !isEncodedText(fence, MAX_FENCE_CHARS)) throw new TypeError(`a fence is a token of at most ${MAX_FENCE_CHARS} characters as the record writes it (one outside ASCII counts as six)`);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const seen = await inspect();
      if (seen.status !== 'v3') throw fail(RUN_FENCED, `the run record does not hold run ${runId} any more (${seen.status === 'absent' ? 'there is no record' : 'it is a v2 record'})`);
      const r = seen.record;
      if (r.runId !== runId || r.holder.proof !== proofOf(runId, secret)) {
        if (r.state === 'ended') throw fail(RUN_FENCED, `run ${runId} no longer holds the record; run ${r.runId} ${r.release ? 'was released by evidence' : 'took it after it ended'}`);
        throw heldError(seen.live ? RUN_BUSY : RUN_HELD, r, seen.row, seen.now);
      }
      if (r.state === 'ended') return { status: 'ended', record: r };
      // A plan other than the admitted one is refused rather than re-budgeted: the admission reserved the peak of the
      // plan the person approved, and a process that continues the run may not widen what it may send. A different
      // plan is a new run, admitted after this one finishes. Without a plan, only the entries already recorded may be
      // written (runHandle), which widens nothing.
      if (plan !== undefined && r.planId !== planIdOf(plan)) {
        throw fail(RUN_PLAN_CHANGED, `run ${runId} was not resumed: the plan given is not the plan it was admitted with; finish the run and admit the new plan as a new run (nothing was written)`);
      }
      const next = clone(r);
      next.state = 'running';
      next.seq += 1;
      next.gen += 1;
      next.fence = fence || `${runId}:${next.gen}`;
      const text = encodeWithin(next, 'the resumed run record');
      const raced = await store.update(text, seen.row.etag).then(() => false, (e) => { if (e && e.code === 'ROW_PRECONDITION') return true; return writeErr('the resumed run record')(e); });
      if (!raced) {
        return {
          status: 'resumed',
          handle: runHandle(runId, r.holder.proof, next.gen, next.fence, plan ? allowedOf(plan) : null),
          open: Object.keys(r.journal).filter((s) => isOpen(r, s)),
          obligations: r.obligations.slice(),
          outstanding: outstandingOf(r),
        };
      }
    }
    throw fail(JOURNAL_WRITE_FAILED, 'the run record kept changing while the run resumed', { uncertain: false });
  }

  /**
   * Release a hold WITHOUT the holder's secret — the path a different workspace, another host or an administrator
   * takes. It needs two reads of the record (`first`, `second`, from inspect()) that show the same version of it, the
   * second at least `ttlSeconds` after its last write and `minGapMs` after the first by the store's own clock (nothing
   * renews it), and evidence for every open entry: `settle(scope, value)` answers
   *   { value }            the entry's new value, which may only discharge requests (engine/journal/entry-state.js,
   *                        releaseProblem): a create to row-bounded (a kind whose duplicate refusal is proven, the row
   *                        read), any request to attested by the releaser (`by`). Matching content never discharges a
   *                        publish: only its own answer or a person does, so a release of a publish is an attestation;
   *   { obligation: true } leave it for a later run — only for an entry whose every outstanding request is a create of
   *                        a kind whose duplicate refusal is proven (a later run may re-send it safely);
   *   { unknown: reason }  not proven: nothing is released.
   * An entry this engine does not understand is never released. The release is a conditional write on the exact
   * version read; nothing is deleted.
   */
  async function releaseByEvidence({ first, second, settle, by, minGapMs = 120000 }) {
    const refuse = (why, extra = {}) => fail(RUN_RELEASE_REFUSED, `the hold was not released: ${why}`, extra);
    if (!isEncodedText(by, MAX_BY_CHARS)) throw refuse(`a release names who made it, in at most ${MAX_BY_CHARS} characters as the record writes them (one outside ASCII counts as six)`);
    if (!first || !second || first.status !== 'v3' || second.status !== 'v3') throw refuse('both reads must be of a v3 run record');
    const r = second.record;
    if (first.row.etag !== second.row.etag) throw refuse('the record changed between the two reads; it is renewed or was resolved — read again');
    if (r.state === 'ended') throw refuse('the record is not held');
    if (second.now - second.row.modifiedOn < r.ttlSeconds * 1000) throw refuse(`the record was written ${second.now - second.row.modifiedOn} ms ago, less than its ${r.ttlSeconds} s lifetime`);
    if (second.now - first.now < minGapMs) throw refuse(`the two reads are ${second.now - first.now} ms apart, less than ${minGapMs}`);
    const next = clone(r);
    next.seq += 1;
    const settled = [];
    const obligations = [];
    const unknown = [];
    for (const [scope, entry] of Object.entries(r.journal)) {
      const c = classifyEntry(scope, entry.s, entry.v, register);
      if (c.state === 'unknown') { unknown.push({ scope, reason: `the entry is not one this engine understands (${c.reason})` }); continue; }
      if (c.state !== 'open') continue;
      const verdict = await settle(scope, entry.v);
      if (verdict && verdict.unknown === undefined && 'value' in verdict) {
        const problem = releaseProblem(scope, entry.v, verdict.value, { by, rowBounds: rowBounds(entry.v), register });
        if (problem) unknown.push({ scope, reason: problem });
        else if (classifyEntry(scope, JSON_CODEC_VERSION, verdict.value, register).state === 'open') unknown.push({ scope, reason: 'the released value still has a request that may arrive' });
        else { next.journal[scope] = { r: next.seq, s: entry.s, v: verdict.value }; settled.push(scope); }
      } else if (verdict && verdict.obligation === true) {
        const open = entry.v.dispatches.filter((d) => d.status === 'outstanding');
        if (open.every((d) => d.op === 'create') && rowBounds(entry.v)) obligations.push(scope);
        else unknown.push({ scope, reason: 'only a create of a kind whose duplicate refusal is proven may be left for a later run; a publish that may still arrive needs a person' });
      } else unknown.push({ scope, reason: (verdict && verdict.unknown) || 'no evidence' });
    }
    if (unknown.length) {
      throw refuse(`${unknown.length} write(s) are not proven by what the environment holds: ${unknown.map((u) => `${u.scope}: ${u.reason}`).join('; ')}`, { unknown });
    }
    next.state = 'ended';
    next.outcome = 'released-by-evidence';
    next.obligations = unique([...r.obligations, ...Object.keys(next.journal)].filter((s) => next.journal[s] && !isSettled(next, s)));
    next.carry = [];
    next.release = { by, at: second.now, settled, obligations };
    const text = encodeWithin(next, 'the released run record');
    await store.update(text, second.row.etag).catch((e) => {
      if (e && e.code === 'ROW_PRECONDITION') throw refuse('the record changed since it was read; read again');
      return writeErr('the released run record')(e);
    });
    return { released: true, settled, obligations };
  }

  // Every write of a run re-reads the record, checks it is still this run's and this process's (fence), applies
  // `change` to a copy and writes it conditionally on the ETag it read. A 412 (a renewal of this same run, or a
  // concurrent journal write of it) is retried on the fresh record: `change` re-checks the entry revision it depends
  // on, so compare-and-set holds.
  // `allowed` is what the admission budgeted (allowedOf); null after a resume without a plan, when only the create-one
  // entries already in the journal may be written (each bounded by entry-state.js).
  function runHandle(runId, proof, gen, fence, allowed) {
    const holds = (seen, what) => {
      if (seen.status !== 'v3' || seen.record.runId !== runId || seen.record.holder.proof !== proof || seen.record.state !== 'running') {
        throw fail(RUN_FENCED, `run ${runId} does not hold the run record any more; the ${what} was not done`);
      }
      if (seen.record.gen !== gen || seen.record.fence !== fence) {
        throw fail(RUN_FENCED, `a newer process of run ${runId} (generation ${seen.record.gen}) holds the run record; this process (generation ${gen}) may not ${what}`);
      }
      return seen.record;
    };

    async function mutate(what, change) {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const seen = await inspect();
        const next = clone(holds(seen, what));
        next.seq += 1;
        const result = change(next);
        if (result && result.skip) return result.value;
        const text = encodeWithin(next, `the run record after the ${what}`);
        const raced = await store.update(text, seen.row.etag).then(() => false, (e) => { if (e && e.code === 'ROW_PRECONDITION') return true; return writeErr(`the run record after the ${what}`)(e); });
        if (!raced) return result ? result.value : undefined;
      }
      throw fail(JOURNAL_WRITE_FAILED, `the run record kept changing; the ${what} was not written`, { uncertain: false });
    }

    const parse = (scope, text) => {
      const p = JSON.parse(text);
      if (!p || p.scope !== scope || !('schemaVersion' in p)) throw new TypeError('the run record embeds records of the JSON codec (engine/journal/json-codec.js)');
      return { s: p.schemaVersion, v: p.value };
    };
    // A write the admission did not budget for is refused before anything is written: a create-one entry must be of
    // the planned kind, entity and id length and be a value this engine understands (it never writes one it could not
    // read back as settled, open or owed, and never overwrites one it does not understand); another operation's entry
    // must be planned and within its declared size.
    const admitted = (scope, entry, existing) => {
      const notAdmitted = (why) => fail(JOURNAL_CAPACITY, `the journal entry ${scope} is not what this run was admitted for (${why}); nothing was written`);
      if (scope.startsWith(CREATE_ONE_PREFIX)) {
        const c = classifyEntry(scope, entry.s, entry.v, register);
        if (c.state === 'unknown') throw notAdmitted(c.reason);
        if (existing && classify(scope, existing) === 'unknown') throw notAdmitted('the stored entry is one this engine does not understand; it is never overwritten');
        const plan = allowed ? allowed.get(scope) : (existing ? { kind: existing.v.kind, entity: existing.v.entity, idChars: existing.v.id.length } : null);
        if (!plan || plan.maxChars !== undefined) throw notAdmitted('it is not in the plan');
        if (entry.v.kind !== plan.kind || entry.v.entity !== plan.entity || entry.v.id.length > plan.idChars) throw notAdmitted('its kind, entity or id differs from the plan');
        return;
      }
      const plan = allowed && allowed.get(scope);
      if (!plan || plan.maxChars === undefined) throw notAdmitted('it is not in the plan');
      if (asciiJson(entry.v).length > plan.maxChars) throw notAdmitted(`its value is longer than the ${plan.maxChars} characters planned`);
    };
    // Inherited obligations this run has neither settled nor carried.
    const unsettledInherited = (record) => record.obligations.filter((s) => !record.carry.includes(s) && record.journal[s] && !isSettled(record, s));

    // Losing the record (a newer process of the run, or another run) refuses the NEXT send only: a request already on
    // the wire cannot be recalled, which is why create-one records each request as outstanding before it is sent.
    async function mayDispatch(scope) {
      const record = holds(await inspect(), `send for ${scope}`);
      const owed = unsettledInherited(record);
      if (owed.length && !owed.includes(scope)) {
        throw fail(RUN_OBLIGATIONS_UNSETTLED, `run ${runId} inherited ${owed.join(', ')} unsettled; it settles or carries them before it sends anything else (${scope} was not sent)`, { obligations: owed });
      }
      // Every entry, inherited or this run's, carried or not (engine/journal/dispatch-gate.js).
      const conflict = dispatchConflict(record, scope, classify, rowBounds);
      if (conflict) throw fail(RUN_DISPATCH_CONFLICT, `${scope} was not sent: ${conflict}`);
    }

    return {
      runId,
      async renew() { await mutate('renewal', () => null); },
      mayDispatch,
      /** Pass an inherited obligation on, unsettled, to the next run. It stays listed; it no longer gates this run. */
      async carry(scope) {
        await mutate(`carry of ${scope}`, (next) => {
          if (!next.obligations.includes(scope)) throw new TypeError(`${scope} is not an obligation this run inherited`);
          if (next.carry.includes(scope)) return { skip: true };
          next.carry.push(scope);
          return null;
        });
      },
      /**
       * Whether a teardown or a redeclare may delete the row of `scope` (engine/journal/entry-state.js, mayDelete):
       * never while a create this record sent may still arrive and make the row again. No entry: nothing this record
       * sent can arrive.
       */
      async mayDelete(scope) {
        const record = holds(await inspect(), `delete the row of ${scope}`);
        const entry = record.journal[scope];
        return entry ? entryMayDelete(scope, entry.s, entry.v, register) : { ok: true };
      },
      /**
       * Give up a create every request of which the server refused (engine/journal/entry-state.js, abandonProblem): the
       * entry ends `abandoned` — not created, every request refused — kept with only its count of refusals, and is no
       * longer an obligation. Refused (RUN_ABANDON_REFUSED, nothing written) while any request it sent was not refused.
       */
      async abandon(scope) {
        await mutate(`abandon of ${scope}`, (next) => {
          const entry = next.journal[scope];
          const why = entry ? abandonProblem(scope, entry.s, entry.v, register) : 'the journal has no entry for it';
          if (why) throw fail(RUN_ABANDON_REFUSED, `the journal entry ${scope} was not abandoned: ${why}; nothing was written`);
          next.journal[scope] = { r: next.seq, s: entry.s, v: abandonedValue(entry.v) };
          return null;
        });
      },
      /**
       * Finish the run. Every entry stays. An open entry, or one this engine does not understand, keeps the solution
       * held (state `held`); every entry that is not settled — and every inherited obligation still unsettled — is the
       * next run's obligation. A run may not finish `succeeded` while an inherited obligation is neither settled nor
       * carried (RUN_OBLIGATIONS_UNSETTLED, nothing written).
       */
      async finish({ outcome }) {
        if (!isEncodedText(outcome, MAX_OUTCOME_CHARS)) throw new TypeError(`an outcome is a word of at most ${MAX_OUTCOME_CHARS} characters as the record writes it (one outside ASCII counts as six)`);
        return mutate('finish', (next) => {
          const owed = unsettledInherited(next);
          if (outcome === 'succeeded' && owed.length) {
            throw fail(RUN_OBLIGATIONS_UNSETTLED, `run ${runId} may not finish succeeded: it inherited ${owed.join(', ')} and neither settled nor carried them`, { obligations: owed });
          }
          const scopes = Object.keys(next.journal);
          const open = scopes.filter((s) => isOpen(next, s));
          next.obligations = unique([...next.obligations, ...scopes].filter((s) => next.journal[s] && !isSettled(next, s)));
          next.carry = [];
          next.state = open.length ? 'held' : 'ended';
          next.outcome = open.length ? 'unknown' : outcome;
          return { value: { state: next.state, open, obligations: next.obligations.slice() } };
        });
      },
      /** The journal port over this run's entries (engine/ports/journal.js), `codec` a JSON codec. */
      journal(codec) {
        return createJournal({
          codec,
          durable: true,
          cells: {
            async load(scope) {
              const record = holds(await inspect(), `read the journal entry ${scope}`);
              const e = record.journal[scope];
              return e ? { revision: String(e.r), text: `${JSON.stringify({ schemaVersion: e.s, scope, value: e.v })}\n` } : null;
            },
            insert(scope, text) {
              const entry = parse(scope, text);
              return mutate(`begin of ${scope}`, (next) => {
                if (next.journal[scope]) return { skip: true, value: null };
                admitted(scope, entry, null);
                next.journal[scope] = { r: next.seq, ...entry };
                return { value: String(next.seq) };
              });
            },
            swap(scope, expected, text) {
              const entry = text === null ? null : parse(scope, text);
              return mutate(`write of ${scope}`, (next) => {
                const cur = next.journal[scope];
                if (!cur || String(cur.r) !== expected) return { skip: true, value: false };
                // Releasing an entry must never drop evidence (entry-history.js, dropProblem), and a write of a
                // create-one entry may only extend its history: every request kept in place, each status unchanged or
                // discharged (historyProblem). Any other scope's entry is never dropped: this engine cannot read it.
                const kept = (why) => fail(JOURNAL_RELEASE_REFUSED, `the journal entry ${scope} is kept as it is: ${why}; nothing was written`);
                if (entry === null) { const why = dropProblem(scope, cur, register); if (why) throw kept(why); }
                if (entry !== null) admitted(scope, entry, cur);
                if (entry !== null && scope.startsWith(CREATE_ONE_PREFIX)) { const why = historyProblem(cur.v, entry.v); if (why) throw kept(why); }
                if (entry === null) { delete next.journal[scope]; next.obligations = next.obligations.filter((s) => s !== scope); next.carry = next.carry.filter((s) => s !== scope); return { value: null }; }
                next.journal[scope] = { r: next.seq, ...entry };
                return { value: String(next.seq) };
              });
            },
            mayDispatch,
          },
        });
      },
    };
  }

  return { inspect, admit, resume, releaseByEvidence };
}

module.exports = {
  RECORD_VERSION, RUN_BUSY, RUN_HELD, RUN_FENCED, RUN_RECORD_INCOMPATIBLE, RUN_RELEASE_REFUSED, RUN_RECORD_AMBIGUOUS,
  RUN_OBLIGATIONS_UNSETTLED, RUN_BUDGET_EXCEEDED, RUN_RECORD_STATE_UNKNOWN, RUN_ABANDON_REFUSED, RUN_DISPATCH_CONFLICT, RUN_PLAN_CHANGED, MAX_FENCE_CHARS, MAX_OUTCOME_CHARS,
  openRunRecord, decodeRecord, asciiJson, entryChars, reconcileEntry, peakOf,
};
