'use strict';
// The run journal on rows: one run's lease, its coordinators, its entries, the receipts that its fenced writes leave,
// and the permits of the writes that cannot be fenced. The protocol is the design's; the store is dataverse-rows.js.
//
// The lease is the run row. Its version (ETag) IS the authority: a write may change the environment only inside a
// change set whose first request is a conditional update of the run row at the version this holder last saw (the
// guard). A recovery first performs a BARRIER: a conditional update of the run row. The service makes an update of a
// row wait while another transaction holds it, so once the barrier succeeded no earlier set is still inside its
// transaction and every earlier guard is stale. Only an explicit takeover (resume, abandon) advances the generation,
// and every takeover's own conditional write re-checks that the run is still running and that every coordinator it
// holds still names it: a run that finished, or whose scopes another run now holds, is never given a lease again.
// A barrier that times out or loses its own answer settles nothing: the journal is then UNSETTLED, sends nothing,
// and the barrier is resumed by calling it again.
//
// An entry COMPLETES by a conditional write of its own row inside the effect's change set (`begun` → `done`, at the
// version this holder last saw, with the request digest and the attempt): the effect and its completion commit
// together or not at all, and a second completion of one entry fails its condition — so an entry commits at most once
// from any process, transport or attempt. Done-state is the journal's, never a sender's memory.
//
// Admission is sealed: the run row is created `admitting` with the plan's manifest hash and entry count (not the
// entries), its coordinators are taken in the same set, its entry rows follow in idempotent chunks (each with its own
// receipt), and a guarded seal makes it `running` — only then may anything be sent. A resume of an admitting run
// completes the missing chunks or cancels the admission.
//
// The lease stamp `g<generation>.s<sequence>` is the run row's group column; a guard or a recovery barrier writes
// `s+1`, a takeover `g+1`. What it holds is for reading only: the compare-and-set is the ETag.

const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { ROW_CODES, errorCodeOf } = require('./dataverse-rows.js');

const I = require('./intent.js');
const { createPermits } = require('./run-permits.js');
const { createStageResolver } = require('./run-stages.js');
const { takeCoordinators, checkCoord, readAllCoords } = require('./run-coordinators.js');
const { verifyOwners } = require('./run-owners.js');
const { createCloser } = require('./run-close.js');
const { createSendRules } = require('./run-send.js');

const {
  RUN_VERSION, OPS, CLASSES, PHASES, OUTCOMES, PERMIT_STATES, MAX_SET, MAX_BODY_CHARS, CODES, runError, unknown, has, isStr, decodeBody, decodeRun, decodeEntry, decodeReceipt, decodePermit, scopesConflict, planOf, parseStamp, etagOfPart, checkBudget, checkAmbiguous,
} = require('./run-plan.js');

/**
 * @param {{ rows: ReturnType<import('./dataverse-rows.js').createDataverseRows>, runId: string,
 *           wait?: (ms: number) => Promise<void>, visibilityMs?: number, takeoverTimeoutMs?: number,
 *           maxBodyChars?: number, proofs?: Record<string, Function> }} o
 *   `wait` is the host's timer (the engine has none); it is used only for the one re-read after a short wait that a
 *   completion's visibility needs (measured: a committed set was fully visible within about one second — an
 *   observation, not a guarantee). `takeoverTimeoutMs` is how long the host lets a barrier wait; a kind whose longest
 *   measured set, with a margin, reaches it is refused admission to a fenced class. `proofs`: per permit kind, a
 *   request-specific source of terminal evidence (none is registered today).
 */
function createRunJournal({ rows, runId, wait = async () => {}, visibilityMs = 1500, takeoverTimeoutMs = 300000, maxBodyChars = MAX_BODY_CHARS, proofs = {} }) {
  if (!isStr(runId)) throw new TypeError('a run journal needs a run id');
  let lease = null; // { id, etag, gen, seq }
  let plan = null; // the run body
  let terminal = null; // the state this holder closed the run in: it sends nothing after
  let unsettled = false; // a barrier whose outcome is unknown: nothing is sent until one succeeds
  let concrete = null; // the frozen concrete entries, rebuilt when slots resolve
  const entryRows = new Map(); // key -> { id, etag, body }
  const permitRows = new Map(); // `${key}#${attempt}` -> { id, etag, body }
  const attempts = new Map();
  // Slots this process has read under its own lease. A value stored on the run row by an earlier holder is not sent
  // with until it is read again here and found the same: the target may have changed while nobody held the run.
  const verified = new Set();

  const runTuple = ['run', runId];
  const admissionGroup = `${runId}#admission`;
  const permitObligation = (entryKey, attempt) => `${runId}:${entryKey}:${attempt}`;
  const suspectObligation = (entryKey, attempt) => `publish-suspect:${runId}:${entryKey}#${attempt}`;
  // The obligation ledger on the run row (`open`): one item per outstanding permit and per publish attempt whose
  // publish may have run. It changes only in the same change set as the permit or the publishing mark it accounts for,
  // so the run row at the version a closing set is guarded on says exactly which obligations exist — a listing of
  // permits or entries, however completely paged, may be stale, and closing never trusts one alone.
  const permitItem = (entry, attempt) => ({ id: permitObligation(entry, attempt), kind: 'permit', entry, attempt });
  const suspectItem = (entry, attempt) => ({ id: suspectObligation(entry, attempt), kind: 'suspect', entry, attempt });
  function ledgerWith(add = [], remove = [], base = plan) {
    const gone = new Set(remove.map((x) => x.id));
    const kept = base.open.filter((x) => !gone.has(x.id) && !add.some((y) => y.id === x.id));
    return { ...base, open: [...kept, ...add].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
  }
  const suspicionOf = (entryKey, base = plan) => base.open.filter((x) => x.kind === 'suspect' && x.entry === entryKey);

  function requireLease({ settled = true } = {}) {
    // A run this holder finished or abandoned has released its coordinators: another run may hold its scopes now.
    if (terminal) throw runError(CODES.RUN_NOT_RUNNING, `run ${runId} is ${terminal}; this holder sends nothing more`);
    if (!lease) throw runError(CODES.FENCE_LOST_AUTHORITY, 'this process holds no lease of the run: admit or resume it first');
    if (settled && unsettled) throw runError(CODES.RUN_BARRIER_UNKNOWN, `run ${runId}: a barrier's outcome is unknown; nothing is sent until barrier() succeeds`, { resumable: true });
    return lease;
  }

  /** The guard: a conditional update of the run row at the version `at` (default: the one last seen). First in every set. */
  function guardRequest(extraBody, at = requireLease()) {
    return rows.updateRequest('run', at.id, at.etag, { group: `g${at.gen}.s${at.seq + 1}`, ...(extraBody ? { body: extraBody } : {}) });
  }
  function acceptGuard(part, at = lease, body = null) {
    const etag = etagOfPart(part);
    if (!etag) throw runError(CODES.RUN_RECORD_UNKNOWN, 'the guard answered without the run row version');
    lease = { ...at, etag, seq: at.seq + 1 };
    if (body) plan = body;
  }
  const lostAuthority = (failed) => runError(CODES.FENCE_LOST_AUTHORITY, `the run row moved on (${failed.status} ${failed.body && failed.body.error ? failed.body.error.code : ''}): another process took the run over, and nothing in this set was written`, { failed });

  /**
   * Send a control write `requests` behind the guard; answers the parts after the guard, or throws FENCE_LOST_AUTHORITY
   * (the guard failed) or RUN_WRITE_REFUSED (a framed refusal of a later part: nothing was written). An answer that is
   * not a complete, framed answer — a cut connection, an unreadable 2xx, an unframed status (429 included) — settles
   * nothing: a barrier (which also gives this holder the run row's current version) and then `probe()`, a complete read
   * of what the write would have left. Found: answers null (the caller's cache was refreshed by the probe). Not found:
   * the set did not commit, and it is sent again at the new version.
   */
  async function guarded(requests, extraBody, { settled = true, probe } = {}) {
    if (typeof probe !== 'function') throw new TypeError('a control write names the read that settles a lost answer');
    for (let round = 0; round < 3; round += 1) {
      const at = requireLease({ settled });
      let answer = null;
      try { answer = await rows.changeSet([guardRequest(extraBody, at), ...requests]); } catch { answer = null; }
      if (answer && answer.ok) { acceptGuard(answer.parts[0], at, extraBody || null); return answer.parts.slice(1); }
      if (answer && answer.failed && !answer.unreadable) {
        if (String(answer.failed.contentId) === '1') throw lostAuthority(answer.failed);
        throw runError(CODES.RUN_WRITE_REFUSED, `a journal write was refused: ${answer.status}`, { answer, contentId: String(answer.failed.contentId) });
      }
      await barrier();
      if (await probe()) return null;
    }
    throw runError(CODES.RUN_BARRIER_FAILED, 'a control write lost its answer three times in a row; the journal holds');
  }

  const readCoord = async (scope) => checkCoord(await rows.readByTuple('coord', ['coord', scope]));
  const heldBy = (scope, c) => runError(CODES.RUN_SCOPE_HELD, `${scope} is held by run ${c.group}${(c.body.obligations || []).length ? ` with an open obligation (${c.body.obligations.join(', ')})` : ''}; this run is not admitted`, { scope, holder: c.group, obligations: c.body.obligations || [] });

  // ---- the concrete entries ----
  let intents = [];
  function rebuild() {
    const values = Object.fromEntries(Object.entries(plan.resolved || {}).map(([k, v]) => [k, v.value]));
    concrete = Object.freeze([...intents].sort((a, b) => a.at - b.at).map((x) => {
      const base = { key: x.key, kind: x.kind, op: x.op, class: x.class, stage: x.stage, scopes: x.scopes, deps: x.deps, group: x.group, at: x.at };
      if (!x.slots) return I.frozenCopy({ ...base, request: x.request });
      if (x.slots.some((s) => !has(values, s) || !verified.has(s))) return I.frozenCopy({ ...base, request: x.request, unresolved: true });
      const request = I.fillSlots(x.request, values);
      if (x.template.body !== null) request.bodyDigest = I.payloadDigest(I.fillSlots(x.template.body, values));
      return I.frozenCopy({ ...base, request });
    }));
  }
  const entries = () => concrete || Object.freeze([]);
  const intentFor = (key) => intents.find((x) => x.key === key);
  const phaseOf = (key) => { const r = entryRows.get(key); return r ? r.body.phase : null; };
  // Past every attempt this process saw AND every attempt the run row's ledger still owes. A refusal before a publish
  // returns its entry to `begun` and leaves no receipt, so a resuming process can learn of an earlier suspect attempt
  // only from the ledger; reusing its number would make the next refusal clear that earlier suspicion.
  const nextAttempt = (key) => Math.max(attempts.get(key) || 1, ...((plan && plan.open) || []).filter((x) => x.entry === key && Number.isInteger(x.attempt)).map((x) => x.attempt + 1));
  const noteAttempt = (key, attempt) => attempts.set(key, Math.max(nextAttempt(key), attempt + 1));
  function cacheEntry(row) {
    const body = decodeEntry(runId, row);
    entryRows.set(body.intent.key, { id: row.id, etag: row.etag, body });
    if (body.done) noteAttempt(body.intent.key, body.done.attempt);
    if (body.publishing) noteAttempt(body.intent.key, body.publishing.attempt);
    return body;
  }
  function cachePermit(row) {
    const body = decodePermit(runId, row);
    permitRows.set(`${body.entry}#${body.attempt}`, { id: row.id, etag: row.etag, body });
    noteAttempt(body.entry, body.attempt);
    return body;
  }

  // ---- admission ----
  const chunkSize = MAX_SET - 2; // each chunk: the guard, its entries, its receipt
  const chunksOf = (list) => {
    const sorted = [...list].sort((a, b) => (a.key < b.key ? -1 : 1));
    const out = [];
    for (let i = 0; i < sorted.length; i += chunkSize) out.push(sorted.slice(i, i + chunkSize));
    return out;
  };
  const chunkReceipt = (i) => rows.createRequest('receipt', { tuple: ['receipt', runId, '#admission', i + 1], group: admissionGroup, body: { v: RUN_VERSION, schema: 'receipt', entry: '#admission', attempt: i + 1 } });

  /** Write every chunk not yet written (each is atomic, and its receipt says it is there), then seal. */
  async function writeChunksAndSeal(p) {
    const chunks = chunksOf(p.intents);
    const present = new Set((await rows.listByGroup('receipt', admissionGroup)).map((r) => decodeReceipt(runId, r).attempt));
    for (let i = 0; i < chunks.length; i += 1) {
      if (present.has(i + 1)) continue;
      try {
        await guarded([...chunks[i].map((x) => rows.createRequest('entry', { tuple: ['entry', runId, x.key], group: runId, body: { v: RUN_VERSION, schema: 'entry', intent: x, phase: 'begun' } })), chunkReceipt(i)], undefined, {
          probe: async () => Boolean(await rows.readByTuple('receipt', ['receipt', runId, '#admission', i + 1])),
        });
      } catch (e) {
        // A chunk that committed with its answer lost fails its entry keys on a re-send: its receipt says so.
        if (e.code !== CODES.RUN_WRITE_REFUSED) throw e;
        const again = new Set((await rows.listByGroup('receipt', admissionGroup)).map((r) => decodeReceipt(runId, r).attempt));
        if (!again.has(i + 1)) throw e;
      }
    }
    const list = await rows.listByGroup('entry', runId);
    entryRows.clear();
    list.forEach(cacheEntry);
    checkManifest();
    const drained = plan.scopes.includes(I.ENVIRONMENT_SCOPE) ? await drainEnvironment() : undefined;
    await guarded([], { ...plan, state: 'running', ...(drained ? { drained } : {}) }, { probe: async () => (await readRun()).body.state === 'running' });
  }
  /**
   * The prerequisite of sealing a publish of everything: a complete read of every coordinator, made AFTER this run's
   * admission set took the environment holder and deleted the sentinel, shows no other run holding anything (an
   * ordinary admission whose set reaches the service later fails its sentinel part). It is made immediately before
   * every seal attempt — the admission's and any resume's — so an admission whose answer was lost while an ordinary run
   * slipped in is never sealed by its resume. Otherwise the admission is cancelled (its own lost answer recovered by
   * the closing set's barrier) and the holder is named. The seal records that it was made.
   */
  async function drainEnvironment() {
    const others = (await readAllCoords(rows)).filter((c) => c.group && c.group !== runId);
    if (!others.length) return { coordinators: 'none held by another run' };
    await closeRun('finished', {}, { admission: true });
    throw runError(CODES.RUN_SCOPE_HELD, `a publish of everything waits for every other run: ${others[0].body && others[0].body.scope} is held by run ${others[0].group}`, { scope: others[0].body && others[0].body.scope, holder: others[0].group });
  }
  function checkManifest() {
    const got = [...entryRows.values()].map((r) => r.body.intent);
    const m = sha256Hex(canonicalJson([...got].sort((a, b) => (a.key < b.key ? -1 : 1))));
    if (got.length !== plan.count || m !== plan.manifest) throw runError(CODES.RUN_MANIFEST_MISMATCH, `run ${runId} holds ${got.length} entry rows that are not the ${plan.count} it was admitted with; the run holds`, { count: got.length, expected: plan.count });
    intents = got;
    rebuild();
  }

  /**
   * Admit the run. One set creates the run row `admitting` (manifest hash and entry count, not the entries), writes the
   * environment sentinel or holder (run-coordinators.js: an ordinary admission requires the sentinel to exist, a run
   * that publishes everything deletes it and takes the holder) and takes every coordinator in canonical order. A
   * coordinator held by another run refuses the whole admission and names the holder. Then the chunks, then the seal.
   */
  async function admit({ digest, solution, entries: list, stages, slots }) {
    if (!isStr(digest)) throw new TypeError('admit needs the approval digest');
    const p = planOf({ solution, entries: list, stages, slots });
    checkAmbiguous(p.intents);
    const chunks = chunksOf(p.intents).length;
    const runBody = { v: RUN_VERSION, schema: 'run', runId, digest, solution: p.solution, manifest: p.manifest, count: p.intents.length, chunks, stages: p.stages, slots: p.slots, resolved: {}, scopes: p.scopes, open: [], state: 'admitting', takeoverMs: takeoverTimeoutMs };
    checkBudget(p, runBody, { maxBodyChars, takeoverTimeoutMs });
    const given = new Map((stages ? stages.flatMap((s) => s.entries) : list).map((e) => [e.key, e.body]));
    await verifyOwners(p.intents, rows.get, (key) => given.get(key));
    const answer = await takeCoordinators({ rows, runId, runRequest: rows.createRequest('run', { tuple: runTuple, group: 'g1.s0', body: runBody }), scopes: p.scopes, readCoord, heldBy });
    const runPart = answer.parts[0];
    lease = { id: runPart.body[rows.table('run').id], etag: etagOfPart(runPart), gen: 1, seq: 0 };
    plan = runBody;
    terminal = null;
    attempts.clear();
    permitRows.clear();
    await writeChunksAndSeal(p);
    return { lease: { ...lease } };
  }

  async function readRun() {
    const run = await rows.readByTuple('run', runTuple);
    if (!run) throw runError(CODES.RUN_NOT_FOUND, `run ${runId} has no run row`);
    return { run, body: decodeRun(run.body) };
  }

  /**
   * The takeover (resume, abandon): one change set that advances the generation AND rewrites every coordinator the run
   * holds, each at the version just read. It commits only if, at that moment, the run is still the state read (running,
   * or admitting for an admission's resume) and every coordinator still names it — a run that finished, or whose
   * scopes another run took, is never given a lease. Its update waits while an earlier set holds the run row; after it
   * every earlier guard is stale. A takeover whose answer is lost or unreadable is unknown and is resumed.
   *
   * A REPAIR takeover reopens a run that closed `incomplete` for its obligations only: it takes over just the
   * coordinators that still name the run (those its obligations kept) and none it released — another run may hold
   * those now — and the run row, running again, records `repair` and that reduced set of scopes.
   */
  async function takeover(states, { repair = false } = {}) {
    for (let i = 0; i < 20; i += 1) {
      const { run, body } = await readRun();
      const closedIncomplete = ['finished', 'abandoned'].includes(body.state) && body.outcome === 'incomplete';
      if (repair ? !closedIncomplete : !states.includes(body.state)) { lease = null; throw runError(CODES.RUN_NOT_RUNNING, `run ${runId} is ${body.state}${body.outcome ? ` (${body.outcome})` : ''}; it is not taken over`, { state: body.state }); }
      const stamp = parseStamp(run.group);
      const coords = [];
      for (const scope of body.scopes) {
        const c = await readCoord(scope);
        if (repair && (!c || c.group !== runId)) continue;
        if (!c || c.group !== runId) { lease = null; throw runError(CODES.RUN_SCOPE_LOST, `${scope} no longer names run ${runId}${c && c.group ? ` (run ${c.group} holds it)` : ''}; the run is not taken over`, { scope, holder: c ? c.group : null }); }
        coords.push(c);
      }
      let next = null;
      if (repair) {
        if (!coords.length) { lease = null; throw runError(CODES.RUN_NOT_RUNNING, `run ${runId} holds no coordinator any more: none of its obligations is left to repair`, { state: body.state }); }
        const { outcome, ...rest } = body;
        next = { ...rest, state: 'running', repair: { from: body.state, outcome }, scopes: coords.map((c) => c.body.scope) };
      }
      const gen = stamp.gen + 1;
      let answer;
      try {
        answer = await rows.changeSet([
          rows.updateRequest('run', run.id, run.etag, { group: `g${gen}.s${stamp.seq}`, ...(next ? { body: next } : {}) }),
          ...coords.map((c) => rows.updateRequest('coord', c.id, c.etag, { body: { ...c.body, generation: gen } })),
        ], { timeoutMs: takeoverTimeoutMs });
      } catch (e) {
        unsettled = true;
        throw runError(CODES.RUN_BARRIER_UNKNOWN, `the takeover of run ${runId} did not answer (${e.message}); its outcome is unknown — resume again`, { resumable: true, cause: e });
      }
      if (answer.ok) {
        lease = { id: run.id, etag: etagOfPart(answer.parts[0]), gen, seq: stamp.seq };
        plan = next || body;
        terminal = null;
        unsettled = false;
        return { ...lease };
      }
      if (answer.failed && answer.failed.status === 412) continue;
      unsettled = true;
      throw runError(CODES.RUN_BARRIER_UNKNOWN, `the takeover of run ${runId} answered ${answer.status} without a readable answer; its outcome is unknown — resume again`, { resumable: true, answer });
    }
    throw runError(CODES.RUN_BARRIER_FAILED, 'the run row kept moving: twenty takeovers in a row lost the race');
  }

  /**
   * The recovery barrier, after a lost answer: a conditional update of the run row that keeps this holder's
   * generation. It never takes authority back — when another process took the run over or the run ended, it refuses
   * and the lease is dropped. A barrier that times out, loses its answer or is answered with anything but success or a
   * stale version leaves the journal UNSETTLED (nothing is sent) and is resumed by calling it again.
   */
  async function barrier() {
    const held = requireLease({ settled: false });
    for (let i = 0; i < 20; i += 1) {
      let now;
      try {
        now = await rows.readOne('run', held.id);
      } catch (e) {
        unsettled = true;
        throw runError(CODES.RUN_BARRIER_UNKNOWN, `the barrier could not read run ${runId} (${e.message}); call barrier() again`, { resumable: true, cause: e });
      }
      if (!now) throw runError(CODES.RUN_NOT_FOUND, `run ${runId} has no run row`);
      const stamp = parseStamp(now.group);
      const body = decodeRun(now.body);
      // An admission's own control writes (chunks, the seal) recover while the run is still admitting.
      const live = body.state === 'running' || (body.state === 'admitting' && plan && plan.state === 'admitting');
      if (stamp.gen !== held.gen || !live) {
        lease = null;
        throw runError(CODES.FENCE_LOST_AUTHORITY, `run ${runId} was ${body.state !== 'running' ? body.state : 'taken over'} while an answer was lost; this holder sends nothing more`, { generation: stamp.gen, state: body.state });
      }
      let r;
      try {
        r = await rows.update('run', held.id, now.etag, { group: `g${stamp.gen}.s${stamp.seq + 1}` }, { timeoutMs: takeoverTimeoutMs });
      } catch (e) {
        unsettled = true;
        throw runError(CODES.RUN_BARRIER_UNKNOWN, `the barrier of run ${runId} did not answer (${e.message}); its outcome is unknown — call barrier() again`, { resumable: true, cause: e });
      }
      if (r.ok && r.row && r.row.etag) {
        lease = { id: held.id, etag: r.row.etag, gen: stamp.gen, seq: stamp.seq + 1 };
        // The body read at the version this update then moved is the run row as it stands: a lost control write that
        // committed (a permit, a publishing mark) is in it, so the holder's ledger follows.
        plan = body;
        unsettled = false;
        return { ...lease };
      }
      if (r.status === 412 && r.code === ROW_CODES.STALE_VERSION) continue;
      unsettled = true;
      throw runError(CODES.RUN_BARRIER_UNKNOWN, `the barrier of run ${runId} answered ${r.status} ${r.code || ''}; its outcome is unknown — call barrier() again`, { resumable: true, answer: r });
    }
    throw runError(CODES.RUN_BARRIER_FAILED, 'the run row kept moving: twenty barriers in a row lost the race');
  }

  // ---- entries ----
  async function refreshEntry(key) {
    const row = await rows.readByTuple('entry', ['entry', runId, key]);
    if (!row) throw runError(CODES.RUN_MANIFEST_MISMATCH, `entry ${key} of run ${runId} has no row`, { entryKey: key });
    return cacheEntry(row);
  }
  /** Each entry's row after a barrier, re-read once after a short wait when any is not done (visibility). */
  async function settledEntries(keys) {
    requireLease();
    const out = new Map();
    for (const k of keys) out.set(k, await refreshEntry(k));
    if ([...out.values()].some((b) => b.phase !== 'done')) {
      await wait(visibilityMs);
      for (const k of keys) if (out.get(k).phase !== 'done') out.set(k, await refreshEntry(k));
    }
    return keys.map((k) => out.get(k));
  }

  /**
   * The completion of an entry, to ride in its effect's set: a conditional update of the entry row at the version this
   * holder last saw, `begun` (or `publishing`) → `done`, with the request digest, the attempt and, for an SDK change
   * set, its group id. A second completion of the entry fails its condition and the whole set with it.
   */
  function completionRequest(entry, attempt, requestDigest, group = null) {
    const at = requireLease();
    const row = entryRows.get(entry.key);
    if (!row) throw runError(CODES.RUN_MANIFEST_MISMATCH, `entry ${entry.key} has no row in this run`, { entryKey: entry.key });
    const body = { ...row.body, phase: 'done', done: { requestDigest, attempt, group, generation: at.gen } };
    return { request: rows.updateRequest('entry', row.id, row.etag, { body }), body };
  }
  function acceptCompletion(key, part, body) {
    const row = entryRows.get(key);
    entryRows.set(key, { id: row.id, etag: etagOfPart(part) || row.etag, body });
    noteAttempt(key, body.done.attempt);
  }

  const { beginPublish, endPublishing, publishGuard, checkSendable } = createSendRules({
    rows, entryRows, permitRows, plan: () => plan, requireLease, guarded, guardRequest, refreshEntry, phaseOf, ledgerWith, suspectItem, suspicionOf,
  });

  const receiptRequest = (entry, attempt, target, group = null) => rows.createRequest('receipt', {
    tuple: ['receipt', runId, entry.key, attempt], group: runId, body: { v: RUN_VERSION, schema: 'receipt', entry: entry.key, attempt, target, group },
  });

  const { recordPermit, permitSent, withdrawPermit, observePermit, settlePermit, acceptObligation } = createPermits({
    rows, runId, proofs, permitRows, entryRows, guarded, requireLease, intentFor, entryFor: (key) => entries().find((e) => e.key === key), completionRequest, acceptCompletion, noteAttempt, readRun, refreshEntry, readCoord, permitItem, suspicionOf, ledgerWith, plan: () => plan, lease: () => lease,
  });

  /**
   * Each entry's state, read once per run: `done`, `suspect` (a publish found in flight), `obligation` (an outstanding
   * permit), `accepted`, `unresolved` or `unsent`. Entry rows must be exactly the admitted manifest.
   */
  async function status() {
    requireLease();
    const read = async () => {
      entryRows.clear();
      permitRows.clear();
      (await rows.listByGroup('entry', runId)).forEach(cacheEntry);
      (await rows.listByGroup('permit', runId)).forEach(cachePermit);
      return (await rows.listByGroup('receipt', runId)).map((r) => decodeReceipt(runId, r));
    };
    let receipts = await read();
    checkManifest();
    if ([...entryRows.values()].some((r) => r.body.phase !== 'done' && r.body.intent.class !== 'permit')) {
      // One wait and one re-read for the whole run: a committed set was visible within about a second (measured).
      await wait(visibilityMs);
      receipts = await read();
      checkManifest();
    }
    receipts.forEach((r) => noteAttempt(r.entry, r.attempt));
    return entries().map((e) => {
      const row = entryRows.get(e.key).body;
      const mine = [...permitRows.values()].map((p) => p.body).filter((p) => p.entry === e.key);
      // The ledger is authoritative for obligations; a listing can only add to it (fail safe), never remove from it.
      const owed = plan.open.filter((x) => x.entry === e.key);
      const state = owed.some((x) => x.kind === 'suspect') ? 'suspect'
        : row.phase === 'done' ? 'done'
          : row.phase === 'publishing' ? (row.accepted ? 'accepted' : 'suspect')
            : owed.some((x) => x.kind === 'permit') || mine.some((p) => p.state === 'outstanding') ? 'obligation'
              : mine.some((p) => p.state === 'accepted-risk') ? 'accepted'
                : e.unresolved ? 'unresolved' : 'unsent';
      return { key: e.key, state, phase: row.phase, done: row.done || null, receipts: receipts.filter((r) => r.entry === e.key), permits: mine, open: owed };
    });
  }

  /**
   * Resume (the same holder after a crash, or another process taking the run over): compare, take over, read. An
   * admitting run needs its plan again: its missing chunks are written and it is sealed (or see cancelAdmission).
   */
  async function resume({ digest, entries: list, stages, slots }) {
    const { body } = await readRun();
    if (body.digest !== digest) throw runError(CODES.RUN_PLAN_CHANGED, `run ${runId} was approved for other content; a changed plan is a new plan and needs a new approval`, { approved: body.digest, offered: digest });
    lease = null;
    terminal = null;
    if (body.state === 'admitting') {
      if (!list && !stages) throw runError(CODES.RUN_NOT_SEALED, `run ${runId} was not fully admitted; resume it with its plan to complete the admission, or cancel it`);
      const p = planOf({ solution: body.solution, entries: list, stages, slots });
      if (p.manifest !== body.manifest) throw runError(CODES.RUN_PLAN_CHANGED, `run ${runId} was admitted for another plan`, { approved: body.manifest, offered: p.manifest });
      await takeover(['admitting']);
      await writeChunksAndSeal(p);
    } else if (body.state !== 'running' && body.outcome === 'incomplete') {
      // Closed with obligations: resumable for them only (a re-publish of a suspect scope, a permit's settlement).
      await takeover([], { repair: true });
    } else {
      if (body.state !== 'running') throw runError(CODES.RUN_NOT_RUNNING, `run ${runId} is ${body.state}`);
      await takeover(['running']);
    }
    return status();
  }
  /** Cancel an admission that was never sealed: nothing was sent, so every coordinator is released. */
  async function cancelAdmission({ digest }) {
    const { body } = await readRun();
    if (body.digest !== digest) throw runError(CODES.RUN_PLAN_CHANGED, `run ${runId} was approved for other content`);
    if (body.state !== 'admitting') throw runError(CODES.RUN_NOT_RUNNING, `run ${runId} is ${body.state}, not admitting`);
    await takeover(['admitting']);
    return closeRun('finished', {}, { admission: true });
  }

  const resolveStage = createStageResolver({
    rows, runId, guarded, requireLease, phaseOf, rebuild, readRun, plan: () => plan, setPlan: (next) => { plan = next; }, intents: () => intents, lease: () => lease, verified,
  });

  const closeRun = createCloser({
    rows, runId, requireLease, status, plan: () => plan, intentFor, readCoord, guardRequest, barrier, readRun, lostAuthority,
    lease: () => lease,
    closed: (next, state) => { plan = next; lease = null; terminal = state; },
  });

  /** Finish: one set that closes the run and releases its coordinators. Obligations keep theirs. */
  const finish = () => closeRun('finished', {});

  /** Abandon by someone other than the holder: takeover, read, record actor and reason, close. Obligations are kept. */
  async function abandon({ actor, reason }) {
    if (!actor || !reason) throw new TypeError('an abandon names its actor and its reason');
    lease = null;
    terminal = null;
    await takeover(['running']);
    return closeRun('abandoned', { abandoned: { actor, reason } });
  }

  return {
    runId,
    admit, resume, cancelAdmission, barrier, status, finish, abandon, resolveStage,
    guardRequest, acceptGuard, receiptRequest, completionRequest, acceptCompletion, beginPublish, endPublishing, publishGuard,
    checkSendable, settledEntries, refreshEntry, nextAttempt, noteAttempt,
    recordPermit, permitSent, withdrawPermit, observePermit, settlePermit, acceptObligation,
    entries,
    phaseOf,
    lease: () => (lease ? { ...lease } : null),
    unsettled: () => unsettled,
  };
}

/**
 * After a publish committed, its read-back may lag. Re-read a bounded number of times, then report a conflict —
 * never publish again: the publish ran, and a second one would hide what moved.
 */
async function settlePublish({ readBack, attempts = 3, waitMs = 2000, wait = async () => {} }) {
  for (let i = 0; i < attempts; i += 1) {
    if (await readBack()) return { settled: true, reads: i + 1 };
    if (i + 1 < attempts) await wait(waitMs);
  }
  throw runError(CODES.PUBLISH_READBACK_CONFLICT, `the publish committed but its content did not show after ${attempts} reads; reported as a conflict, not published again`);
}

module.exports = { createRunJournal, settlePublish, planOf, scopesConflict, RUN_CODES: CODES, RUN_VERSION, OPS, CLASSES, PHASES, PERMIT_STATES, OUTCOMES, MAX_SET };
