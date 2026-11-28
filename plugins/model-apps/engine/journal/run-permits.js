'use strict';
// The permit class of a run journal: the writes that cannot be fenced. A permit is written, outstanding, before its
// write is sent; any answer is an observation; only terminal evidence, a registered proof or a person's acceptance of
// the named risk ends it. The closure state (rows, lease, caches) is the run journal's, passed in as accessors.

const { RUN_VERSION, CODES, runError, decodeEntry, decodePermit, etagOfPart } = require('./run-plan.js');
const { kindOf } = require('./request-kinds.js');
const I = require('./intent.js');
const { sentinelCreate } = require('./run-coordinators.js');

function createPermits({ rows, runId, proofs, permitRows, entryRows, guarded, requireLease, intentFor, entryFor, completionRequest, acceptCompletion, noteAttempt, readRun, refreshEntry, readCoord, permitItem, suspicionOf, ledgerWith, plan, lease }) {
// ---- the permit class ----
// The permits THIS process recorded, and those whose write it then put on the wire. A permit may be withdrawn as
// `proven-no-effect` only by the process that recorded it, under the generation it recorded it in, before its write
// was handed to the network: then nobody can have sent it. Any other process knows neither, so it never withdraws.
const recorded = new Set();
const sent = new Set();
const keyOf = (entryKey, attempt) => `${entryKey}#${attempt}`;
/** The permit row as it is now (a complete read), cached; null when there is none. */
async function readPermit(entryKey, attempt) {
  const row = await rows.readByTuple('permit', ['permit', runId, entryKey, attempt]);
  if (!row) return null;
  const cached = { id: row.id, etag: row.etag, body: decodePermit(runId, row) };
  permitRows.set(`${entryKey}#${attempt}`, cached);
  return cached;
}
/** Before a permit-class write: a permit, outstanding, holding the entry's scopes. */
async function recordPermit(entry, attempt) {
  const body = { v: RUN_VERSION, schema: 'permit', entry: entry.key, attempt, generation: requireLease().gen, scopes: entry.scopes, state: 'outstanding', observations: [] };
  // The permit row and its item on the run row's ledger in one set: the run row alone counts what is owed.
  const parts = await guarded([rows.createRequest('permit', { tuple: ['permit', runId, entry.key, attempt], group: runId, body })], ledgerWith([permitItem(entry.key, attempt)]), {
    probe: async () => Boolean(await readPermit(entry.key, attempt)),
  });
  if (parts) permitRows.set(`${entry.key}#${attempt}`, { id: parts[0].body[rows.table('permit').id], etag: etagOfPart(parts[0]), body });
  noteAttempt(entry.key, attempt);
  recorded.add(keyOf(entry.key, attempt));
}
/** The transport calls this immediately before it hands a permit-class write to the network. */
function permitSent(entryKey, attempt) { sent.add(keyOf(entryKey, attempt)); }

/** A guarded update of an outstanding permit to `state`; settled by reading the permit when its answer is lost. */
async function writePermitState(p, k, body) {
  const parts = await guarded([rows.updateRequest('permit', p.id, p.etag, { body })], ledgerWith([], [permitItem(p.body.entry, p.body.attempt)]), {
    probe: async () => { const now = await readPermit(p.body.entry, p.body.attempt); return Boolean(now) && now.body.state === body.state; },
  });
  if (parts) permitRows.set(k, { id: p.id, etag: etagOfPart(parts[0]) || p.etag, body });
}

/** Withdraw a permit whose write this process recorded and never sent, under the same generation. */
async function withdrawPermit({ entryKey, attempt }) {
  const at = requireLease();
  const k = keyOf(entryKey, attempt);
  const p = permitRows.get(k);
  if (!p) throw runError(CODES.RUN_NOT_FOUND, `no permit ${entryKey} #${attempt}`);
  if (p.body.state !== 'outstanding') throw runError(CODES.RUN_OBLIGATION_SETTLED, `the permit ${entryKey} #${attempt} is already ${p.body.state}`, { state: p.body.state });
  if (!recorded.has(k) || sent.has(k) || p.body.generation !== at.gen) {
    throw runError(CODES.RUN_NOT_PROVEN, `the permit ${entryKey} #${attempt} was ${sent.has(k) ? 'sent' : 'not recorded by this holder under its generation'}: nobody can show its write never went out; it stays outstanding until settled or its risk accepted`, { entryKey, attempt });
  }
  await writePermitState(p, k, { ...p.body, state: 'proven-no-effect', withdrawn: { generation: at.gen } });
  return 'proven-no-effect';
}
/**
 * An answer to a permit-class write is an observation. Only an answer the register names as this kind's own terminal
 * evidence (a synchronous write answered as done) discharges it — and then the entry completes in the same set; any
 * other answer (a 500, a 202) is recorded and the permit stays outstanding.
 */
async function observePermit(entry, attempt, status, requestDigest) {
  const p = permitRows.get(`${entry.key}#${attempt}`);
  const terminalNow = (kindOf(entry.kind).terminalOn || []).includes(status);
  const body = { ...p.body, observations: [...p.body.observations, { status }], state: terminalNow ? 'terminal-success' : 'outstanding' };
  const requests = [rows.updateRequest('permit', p.id, p.etag, { body })];
  let done = null;
  if (terminalNow) {
    done = completionRequest(entry, attempt, requestDigest, null);
    requests.push(done.request);
  }
  const parts = await guarded(requests, terminalNow ? ledgerWith([], [permitItem(entry.key, attempt)]) : undefined, {
    probe: async () => {
      const now = await readPermit(entry.key, attempt);
      if (!now || now.body.observations.length < body.observations.length) return false;
      if (done) await refreshEntry(entry.key);
      return true;
    },
  });
  if (parts) {
    permitRows.set(`${entry.key}#${attempt}`, { id: p.id, etag: etagOfPart(parts[0]) || p.etag, body });
    if (done) acceptCompletion(entry.key, parts[1], done.body);
  }
  return body.state;
}
/**
 * Settle a permit by request-specific evidence from a registered proof source. A proof answers `terminal-success`
 * (the write ran to its end: the permit and the entry's completion go in ONE guarded set, so a settled permit never
 * leaves its entry sendable) or `{ state: 'proven-no-effect', ended: true, evidence }` (the request ended and cannot
 * run later — a cancelled or failed job, by its own status). A read that shows no effect is not that evidence, however
 * long after the write it was made: a request held in the network arrives whenever it arrives, so no elapsed time
 * proves absence, and such an answer leaves the permit outstanding.
 */
async function settlePermit({ entryKey, attempt }) {
  const p = permitRows.get(`${entryKey}#${attempt}`);
  if (!p) throw runError(CODES.RUN_NOT_FOUND, `no permit ${entryKey} #${attempt}`);
  const intent = intentFor(entryKey);
  const proof = proofs[intent.kind];
  if (typeof proof !== 'function') throw runError(CODES.RUN_NO_PROOF_SOURCE, `no source of request-specific evidence is registered for a ${intent.kind}; the permit stays outstanding until settled or its risk accepted`, { entryKey, attempt });
  if (p.body.state !== 'outstanding') throw runError(CODES.RUN_OBLIGATION_SETTLED, `the permit ${entryKey} #${attempt} is already ${p.body.state}`, { state: p.body.state });
  const out = await proof({ permit: p.body, entry: intent });
  const { state, ended, evidence } = typeof out === 'string' ? { state: out } : (out || {});
  if (state !== 'terminal-success' && state !== 'proven-no-effect') return p.body.state;
  const k = keyOf(entryKey, attempt);
  if (state === 'proven-no-effect') {
    if (ended !== true) throw runError(CODES.RUN_NOT_PROVEN, `a read of no effect proves nothing for a ${intent.kind}: the request may still arrive; only evidence that it ended and cannot run later settles it`, { entryKey, attempt });
    await writePermitState(p, k, { ...p.body, state, proof: { ended: true, evidence: typeof evidence === 'string' ? evidence : null } });
    return state;
  }
  const entry = entryFor(entryKey);
  const body = { ...p.body, state, proof: { terminal: true, evidence: typeof evidence === 'string' ? evidence : null } };
  const done = completionRequest(entry, attempt, I.approvedRequestDigestOf(rows.apiUrl, entry.request), null);
  const parts = await guarded([rows.updateRequest('permit', p.id, p.etag, { body }), done.request], ledgerWith([], [permitItem(entryKey, attempt)]), {
    probe: async () => {
      const now = await readPermit(entryKey, attempt);
      if (!now || now.body.state !== state) return false;
      await refreshEntry(entryKey);
      return true;
    },
  });
  if (parts) {
    permitRows.set(k, { id: p.id, etag: etagOfPart(parts[0]) || p.etag, body });
    acceptCompletion(entryKey, parts[1], done.body);
  }
  return state;
}

/**
 * Discharge an obligation by a person's scoped acceptance of the named risk: an outstanding permit (`attempt`) or a
 * suspect publish (no attempt). No read, no wait and no expiry discharges one. Releases each coordinator the
 * obligation alone kept. Of a RUNNING run, only its holder accepts, behind its guard. Of a CLOSED run, the acceptance
 * set begins with a conditional update of the run row at the version read, so a run that moved in between (a
 * takeover, another acceptance) fails it whole. An obligation already settled or accepted is not accepted again.
 */
async function acceptObligation({ entryKey, attempt, actor, reason }) {
  if (!actor || !reason) throw runError(CODES.RUN_ACCEPTANCE_INCOMPLETE, 'an acceptance names the person and the risk accepted');
  const { run: runRow, body: run } = await readRun();
  if (run.state === 'admitting') throw runError(CODES.RUN_NOT_SEALED, `run ${runId} is admitting: nothing was sent, so there is nothing to accept`);
  const running = run.state === 'running';
  if (running) requireLease();
  const settled = (what) => runError(CODES.RUN_OBLIGATION_SETTLED, `${what}; there is nothing to accept`, { entryKey, attempt });
  const requests = [];
  let items;
  let probe;
  if (attempt !== undefined) {
    const p = await rows.readByTuple('permit', ['permit', runId, entryKey, attempt]);
    if (!p) throw runError(CODES.RUN_NOT_FOUND, `no permit ${entryKey} #${attempt}`);
    const body = decodePermit(runId, p);
    if (body.state !== 'outstanding') throw settled(`the permit ${entryKey} #${attempt} is already ${body.state}`);
    requests.push(rows.updateRequest('permit', p.id, p.etag, { body: { ...body, state: 'accepted-risk', accepted: { actor, reason } } }));
    items = [permitItem(entryKey, attempt)];
    probe = async () => { const now = await readPermit(entryKey, attempt); return Boolean(now) && now.body.state === 'accepted-risk'; };
  } else {
    const e = await rows.readByTuple('entry', ['entry', runId, entryKey]);
    if (!e) throw runError(CODES.RUN_NOT_FOUND, `no entry ${entryKey}`);
    const body = decodeEntry(runId, e);
    // Suspicion is what the run row's ledger says, every attempt of this entry's publish together; the entry's own
    // phase may already be back at `begun` (a later attempt refused before its publish) while an earlier one is owed.
    items = suspicionOf(entryKey, run);
    if (!items.length) {
      if (body.phase === 'publishing' && body.accepted) throw settled(`the suspect publish ${entryKey} was already accepted`);
      throw runError(CODES.RUN_NOT_FOUND, `entry ${entryKey} is not a suspect publish`);
    }
    requests.push(rows.updateRequest('entry', e.id, e.etag, { body: { ...body, accepted: { actor, reason } } }));
    probe = async () => !suspicionOf(entryKey, (await readRun()).body).length;
  }
  const ids = new Set(items.map((x) => x.id));
  for (const scope of run.scopes) {
    const c = await readCoord(scope);
    if (!c || !(c.body.obligations || []).some((x) => ids.has(x))) continue;
    const rest = c.body.obligations.filter((x) => !ids.has(x));
    requests.push(rows.updateRequest('coord', c.id, c.etag, rest.length ? { body: { ...c.body, obligations: rest } } : { group: '', body: { ...c.body, holder: null, obligations: [] } }));
    // The acceptance that releases the environment's holder reopens the environment in the same set: no moment
    // exists when the holder is free and the sentinel absent (every ordinary admission would then hold).
    if (!rest.length && scope === I.ENVIRONMENT_SCOPE) requests.push(sentinelCreate(rows));
  }
  if (running) {
    const parts = await guarded(requests, ledgerWith([], items), { probe });
    if (parts && attempt !== undefined) {
      const k = `${entryKey}#${attempt}`;
      const p = permitRows.get(k);
      if (p) permitRows.set(k, { ...p, etag: etagOfPart(parts[0]) || p.etag, body: { ...p.body, state: 'accepted-risk', accepted: { actor, reason } } });
    } else if (parts) {
      const r = entryRows.get(entryKey);
      if (r) entryRows.set(entryKey, { ...r, etag: etagOfPart(parts[0]) || r.etag, body: { ...r.body, accepted: { actor, reason } } });
    }
    return;
  }
  let answer;
  try {
    answer = await rows.changeSet([rows.updateRequest('run', runRow.id, runRow.etag, { group: runRow.group, body: ledgerWith([], items, run) }), ...requests]);
  } catch (e) {
    answer = null;
  }
  if (answer && answer.ok) return;
  if (answer && answer.failed && !answer.unreadable) {
    const at = String(answer.failed.contentId) === '1' ? 'the run row moved since it was read' : `part ${answer.failed.contentId} was refused`;
    throw runError(CODES.RUN_WRITE_REFUSED, `the acceptance was refused (${at}); read the run again`, { answer, contentId: String(answer.failed.contentId) });
  }
  // A lost answer: a conditional write of the closed run row waits out any set still holding it; then read.
  const now = await readRun();
  const barrier = await rows.update('run', now.run.id, now.run.etag, { group: now.run.group });
  if (!barrier.ok || !(await probe())) throw runError(CODES.RUN_BARRIER_UNKNOWN, 'the acceptance lost its answer and is not found; accept again', { resumable: true });
}

  return { recordPermit, permitSent, withdrawPermit, observePermit, settlePermit, acceptObligation };
}

module.exports = { createPermits };
