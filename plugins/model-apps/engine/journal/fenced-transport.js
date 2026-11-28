'use strict';
// The fenced transport: wraps an HTTP client so that every write the caller (the SDK, through `withTransport`) sends
// becomes ONE change set and hands the caller the inner answer as the unwrapped client would have — status, headers,
// body, and a refusal's error body. Reads pass through.
//
//   guard       a conditional update of the run row at the version this holder last saw (run-rows.js). A sender that
//               lost its authority fails here, and the service runs nothing after a failed request of a set.
//   completion  a conditional update of the entry's own row, `begun` → `done`, with the request digest and the attempt:
//               a second completion of one entry fails, from any process, transport or attempt.
//   write       the caller's request, exactly as the caller wrote it.
//   receipt     a create of a row keyed (run, entry, attempt): the attempt's trace.
//
// Every write must be an admitted entry: method, path, the id / unique name it targets, the content digest and the
// effect-bearing headers (the target's If-Match included) it was approved with. A write with no entry is refused and
// nothing is sent. Whether an entry is done is the journal's: its row, not this sender's memory.
//
// Only this layer re-sends: after a lost or unframed answer (barrier, then the entry row decides), after a SQL deadlock
// whose LAST SQL number is 1205, and after a 429 the barrier showed had committed nothing. The inner client must not
// re-send a `$batch`. Writes are serialized: each guard needs the version the previous write produced.

const { normalizeGuid } = require('../contract/canonical.js');
const { buildChangeSetBatch, renderRequestPart, parseBatch, changeSetLayout, partHeaders, boundaryOf, sniffBoundary, header } = require('./batch-wire.js');
const { readBatchAnswer, batchIdsFrom } = require('./dataverse-rows.js');
const { RUN_CODES } = require('./run-rows.js');
const { fits } = require('./request-kinds.js');
const I = require('./intent.js');

const { pathOf, barePath, digestOf } = I;

const FENCE_CODES = Object.freeze({
  FENCE_NO_ENTRY: 'FENCE_NO_ENTRY',
  FENCE_ENTRY_DONE: RUN_CODES.FENCE_ENTRY_DONE,
  FENCE_ENTRY_CONFLICT: 'FENCE_ENTRY_CONFLICT',
  FENCE_CONTENT_MISMATCH: 'FENCE_CONTENT_MISMATCH',
  FENCE_HEADERS_MISMATCH: 'FENCE_HEADERS_MISMATCH',
  FENCE_ENTRY_AMBIGUOUS: 'FENCE_ENTRY_AMBIGUOUS',
  FENCE_STAGE_UNRESOLVED: RUN_CODES.FENCE_STAGE_UNRESOLVED,
  FENCE_PERMIT_OUTSTANDING: RUN_CODES.FENCE_PERMIT_OUTSTANDING,
  FENCE_LOST_AUTHORITY: RUN_CODES.FENCE_LOST_AUTHORITY,
  FENCE_RECEIPT_CONFLICT: 'FENCE_RECEIPT_CONFLICT',
  FENCE_COMMITTED_ANSWER_RECOVERED: 'FENCE_COMMITTED_ANSWER_RECOVERED',
  FENCE_OUTCOME_UNKNOWN: 'FENCE_OUTCOME_UNKNOWN',
  FENCE_GAVE_UP: 'FENCE_GAVE_UP',
  FENCE_PUBLISH_SUSPECT: 'FENCE_PUBLISH_SUSPECT',
  FENCE_PUBLISH_NOT_STARTED: 'FENCE_PUBLISH_NOT_STARTED',
  FENCE_BATCH_NOT_FENCEABLE: 'FENCE_BATCH_NOT_FENCEABLE',
  FENCE_BATCH_NOT_DECLARED: 'FENCE_BATCH_NOT_DECLARED',
  FENCE_GROUP_REQUIRED: 'FENCE_GROUP_REQUIRED',
  FENCE_GROUP_INCONSISTENT: 'FENCE_GROUP_INCONSISTENT',
});
// Kinds whose writes land in a draft layer that a publish copies to the published one.
const DRAFT_LAYER = /^(form|view|app|sitemap|webresource)\./;
const fenceError = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const sameHeaders = (a, b) => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
};

/** The last `Sql Number: <n>` of an error text. A deadlock re-send needs 1205 LAST: an earlier 1205 wrapped by
 * another error is not a clean victim. Example text (measured): "... Sql ErrorCode: -2146232060 Sql Number: 1205". */
function lastSqlNumber(body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body || '');
  const all = [...text.matchAll(/Sql Number:\s*(\d+)/gi)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

/** Retry-After of a 429 in ms (seconds per RFC 9110 §10.2.3), else `fallback`. */
function retryAfterMs(headers, fallback) {
  const s = Number(header(headers || {}, 'Retry-After'));
  return Number.isFinite(s) && s >= 0 ? s * 1000 : fallback;
}

/**
 * @param {{ inner: object, journal: ReturnType<import('./run-rows.js').createRunJournal>, apiUrl: string,
 *   batchIds: () => string, wait?: (ms: number) => Promise<void>, maxLostResends?: number, maxDeadlockResends?: number,
 *   maxThrottleResends?: number, trail?: (event: object) => void }} o
 */
function createFencedTransport({ inner, journal, apiUrl, batchIds = batchIdsFrom(`${apiUrl}\n${journal.runId}`), wait = async () => {}, maxLostResends = 3, maxDeadlockResends = 2, maxThrottleResends = 3, trail = () => {} }) {
  const api = String(apiUrl).replace(/\/+$/, '');
  let chain = Promise.resolve();
  const serialize = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  /**
   * The admitted entry this request is, or a refusal with nothing sent. The whole approved fingerprint — method,
   * identity (path and target-bearing query), id or unique name, content digest, effect-bearing headers — is matched
   * BEFORE an entry is chosen; then the journal says whether it is done. `taken`: entries already chosen by earlier
   * parts of the same batch.
   */
  function match(req, taken = new Set()) {
    const { method } = req;
    const path = pathOf(api, req.url);
    const obj = I.bodyObject(req.body);
    const actual = I.payloadDigest(req.body);
    const all = journal.entries();
    const candidates = all.filter((e) => !e.unresolved && same(e.request.method, method) && pathOf(api, e.request.path) === path);
    const targeted = candidates.filter((e) => {
      const r = e.request;
      if (r.idField && r.id !== undefined && !(obj && obj[r.idField] !== undefined && normalizeGuid(obj[r.idField]) === normalizeGuid(r.id))) return false;
      if (r.nameField && r.name !== undefined && !(obj && obj[r.nameField] !== undefined && same(obj[r.nameField], r.name))) return false;
      return true;
    });
    if (!targeted.length) {
      const waiting = all.filter((e) => e.unresolved && same(e.request.method, method) && fits(e.kind, method, barePath(path), e.request));
      if (waiting.length) throw fenceError(FENCE_CODES.FENCE_STAGE_UNRESOLVED, `${method} ${path} may be ${waiting.map((e) => e.key).join(', ')}, whose stage is not resolved yet; it was not sent`, { entryKeys: waiting.map((e) => e.key) });
      throw fenceError(FENCE_CODES.FENCE_NO_ENTRY, `${method} ${path} has no admitted entry${candidates.length ? ' for this target' : ''}; it was not sent`, { method, path });
    }
    const content = targeted.filter((e) => (e.request.bodyDigest === undefined ? actual === null : e.request.bodyDigest === actual));
    if (!content.length) {
      throw fenceError(FENCE_CODES.FENCE_CONTENT_MISMATCH, `${method} ${path} carries other content than ${targeted.map((e) => e.key).join(', ')} was approved for; it was not sent`, { entryKeys: targeted.map((e) => e.key) });
    }
    const sent = I.effectHeadersOf(req.headers);
    const fit = content.filter((e) => sameHeaders(I.approvedHeadersOf(e.request), sent));
    if (!fit.length) {
      throw fenceError(FENCE_CODES.FENCE_HEADERS_MISMATCH, `${method} ${path} carries effect-bearing headers (${JSON.stringify(sent)}) other than ${content.map((e) => e.key).join(', ')} was approved with (${JSON.stringify(I.approvedHeadersOf(content[0].request))}); it was not sent`, { entryKeys: content.map((e) => e.key), sent });
    }
    const notDone = fit.filter((e) => journal.phaseOf(e.key) !== 'done');
    const open = notDone.filter((e) => !taken.has(e.key));
    if (!open.length && notDone.length) throw fenceError(FENCE_CODES.FENCE_NO_ENTRY, `${method} ${path} appears more often in this batch than it was admitted; it was not sent`, { method, path });
    if (!open.length) throw fenceError(FENCE_CODES.FENCE_ENTRY_DONE, `${method} ${path} is ${fit[0].key}, which is already done; a second send would duplicate it`, { entryKey: fit[0].key });
    if (open.length > 1) throw fenceError(FENCE_CODES.FENCE_ENTRY_AMBIGUOUS, `${method} ${path} fits ${open.map((e) => e.key).join(', ')} alike; nothing could say which one committed, so it was not sent`, { entryKeys: open.map((e) => e.key) });
    return open[0];
  }

  const targetOf = (entry, body) => {
    const obj = I.bodyObject(body);
    const r = entry.request;
    return { path: barePath(pathOf(api, r.path)), id: r.id || (r.idField && obj && obj[r.idField]) || null, name: r.name || null };
  };
  const requestDigest = (req) => I.requestDigestOf(api, req.method, req.url, req.headers, req.body);

  /** After a lost or unframed answer: the barrier (any earlier set is out of its transaction), then each entry's row. */
  async function settle(keys) {
    try {
      await journal.barrier();
    } catch (e) {
      if (e.code === RUN_CODES.RUN_BARRIER_UNKNOWN) throw fenceError(FENCE_CODES.FENCE_OUTCOME_UNKNOWN, `${keys.join(', ')}: the answer was lost and the barrier's own outcome is unknown; call barrier() and resume`, { entryKeys: keys, resumable: true, cause: e });
      throw e;
    }
    return journal.settledEntries(keys);
  }

  /**
   * The typed result of a lost answer whose entries the journal shows done: the effect committed once; what the caller
   * gets is where it is, never a synthesized answer. A create by a unique name is looked up for its id; a read that
   * finds anything but one row leaves the id null (the create committed; which row is for a person to read). A kind
   * with a draft layer (form, view, app, site map, web resource) answers the version of its DRAFT, read unpublished: a
   * plain read answers the published layer, whose version is not the one the write produced, and a later write bound
   * to it would be refused or, worse, bound to the wrong layer.
   */
  async function committedRecovered(pairs, bodies) {
    const recovered = [];
    for (const [i, { entry, done }] of pairs.entries()) {
      const target = targetOf(entry, bodies[i]);
      let { id } = target;
      const r = entry.request;
      if (!id && entry.op === 'create' && r.nameField && r.name && r.idField) {
        const found = await inner.get(`${api}${target.path}?$select=${r.idField}&$filter=${r.nameField} eq '${String(r.name).replace(/'/g, "''")}'`);
        const rowsFound = found.status === 200 && found.body && Array.isArray(found.body.value) && !found.body['@odata.nextLink'] ? found.body.value : null;
        id = rowsFound && rowsFound.length === 1 ? rowsFound[0][r.idField] || null : null;
      }
      const byPath = /\(([0-9a-f-]{36})\)$/i.exec(target.path);
      const location = id ? `${api}${target.path}(${normalizeGuid(id)})` : byPath ? `${api}${target.path}` : null;
      let etag = null;
      if (DRAFT_LAYER.test(entry.kind) && entry.op !== 'delete' && location) {
        const draft = await reread(() => inner.get(`${location}/Microsoft.Dynamics.CRM.RetrieveUnpublished()`));
        etag = (draft && draft.status === 200 && draft.body && draft.body['@odata.etag']) || null;
      }
      recovered.push({ entryKey: entry.key, id: id ? normalizeGuid(id) : byPath ? normalizeGuid(byPath[1]) : null, location, etag, attempt: done.attempt, group: done.group || null });
    }
    return fenceError(FENCE_CODES.FENCE_COMMITTED_ANSWER_RECOVERED, `${pairs.map((p) => p.entry.key).join(', ')}: the answer was lost; the journal shows the effect committed once — the answer is recovered, not resent`, { committed: true, entryKeys: pairs.map((p) => p.entry.key), recovered });
  }

  const sendSet = async (set, ids, headers) => {
    const id = batchIds();
    try {
      const built = buildChangeSetBatch({ batchId: id, changeSetId: id, requests: set });
      const res = await inner.postRaw(`${api}/$batch`, built.body, { headers: { 'Content-Type': built.contentType, Accept: 'application/json', ...(headers || {}) } });
      const answer = readBatchAnswer(res, ids);
      return { res, answer, lostWhy: unreadableWhy(answer) };
    } catch (e) {
      return { res: null, answer: null, lostWhy: String(e && e.message) };
    }
  };
  const innerAnswer = (p, raw) => ({ status: p.status, headers: p.headers, body: raw ? p.text : p.body === undefined ? '' : p.body });

  /** One fenced write: guard, completion, the write, receipt. */
  async function sendFenced(entry, req, raw) {
    if (entry.group) throw fenceError(FENCE_CODES.FENCE_GROUP_REQUIRED, `${entry.key} belongs to change-set group ${entry.group}; it is sent only with every member of that group, in one $batch`, { entryKey: entry.key, group: entry.group });
    const target = targetOf(entry, req.body);
    const digest = requestDigest(req);
    let attempt = journal.nextAttempt(entry.key);
    let lost = 0;
    let deadlocks = 0;
    let throttles = 0;
    for (;;) {
      journal.checkSendable(entry);
      const completion = journal.completionRequest(entry, attempt, digest, null);
      const set = [journal.guardRequest(), completion.request, req, journal.receiptRequest(entry, attempt, target)];
      trail({ event: 'send', entry: entry.key, attempt, method: req.method, path: target.path });
      const { answer, lostWhy } = await sendSet(set, ['1', '2', '3', '4']);
      journal.noteAttempt(entry.key, attempt);
      if (lostWhy) {
        trail({ event: 'lost', entry: entry.key, attempt, error: lostWhy });
        const [now] = await settle([entry.key]);
        trail({ event: 'settled', entry: entry.key, attempt, phase: now.phase });
        if (now.phase === 'done') throw await committedRecovered([{ entry, done: now.done }], [req.body]);
        attempt = journal.nextAttempt(entry.key);
        if (answer && answer.refused && answer.status === 429 && throttles < maxThrottleResends) {
          throttles += 1;
          await wait(retryAfterMs(answer.headers, 5000 * throttles));
          continue;
        }
        // Nothing committed, and the service refused the whole set: its answer to this request comes back as it came.
        if (answer && answer.refused && answer.status < 500) return { status: answer.status, headers: answer.headers || {}, body: answer.body };
        lost += 1;
        if (lost > maxLostResends) throw fenceError(FENCE_CODES.FENCE_GAVE_UP, `${entry.key}: ${lost} answers in a row were lost; nothing committed, stopped`, { entryKey: entry.key });
        continue;
      }
      if (answer.ok) {
        journal.acceptGuard(answer.parts[0]);
        journal.acceptCompletion(entry.key, answer.parts[1], completion.body);
        return innerAnswer(answer.parts[2], raw);
      }
      const f = answer.failed;
      const cid = String(f.contentId);
      if (cid === '1') throw fenceError(FENCE_CODES.FENCE_LOST_AUTHORITY, `${entry.key}: the run row moved on; another process holds the run, and nothing in this set was written`, { entryKey: entry.key, failed: f });
      if (cid === '2') {
        const now = await journal.refreshEntry(entry.key);
        if (now.phase === 'done') throw fenceError(FENCE_CODES.FENCE_ENTRY_DONE, `${entry.key} was completed by another sender; this set was rolled back`, { entryKey: entry.key, done: now.done });
        throw fenceError(FENCE_CODES.FENCE_ENTRY_CONFLICT, `${entry.key}: its entry row moved on (${f.status}); the set was rolled back`, { entryKey: entry.key, failed: f });
      }
      if (cid === '4') throw fenceError(FENCE_CODES.FENCE_RECEIPT_CONFLICT, `${entry.key} attempt ${attempt} already has a receipt; the set was rolled back`, { entryKey: entry.key, failed: f });
      // A deadlock victim is answered 500 or 400 (both measured); what decides is that 1205 is its LAST SQL number.
      if (f.status >= 400 && lastSqlNumber(f.body) === 1205 && deadlocks < maxDeadlockResends) {
        deadlocks += 1;
        attempt = journal.nextAttempt(entry.key);
        trail({ event: 'deadlock-resend', entry: entry.key, attempt });
        await wait(1000 * deadlocks);
        continue;
      }
      // The write itself was refused and the whole set rolled back: the caller sees the refusal as it came.
      return { status: f.status, headers: f.headers, body: raw ? f.text : f.body };
    }
  }

  /**
   * A publish: its entry is first marked `publishing` by its own guarded write, then the set is guard, completion,
   * receipt, publish — the publish last, so nothing in the set can fail after it ran. A publish that ran inside a set
   * that then failed tears the published layer (measured), and an entry found `publishing` without being done is
   * suspect whoever finds it: ANY set that did not answer success (and is not found done) is "published layer
   * suspect", and the next step is a plain re-publish of the same scope under the current holder.
   */
  async function sendPublish(entry, req, raw) {
    const target = targetOf(entry, req.body);
    const digest = requestDigest(req);
    journal.checkSendable(entry);
    const attempt = journal.nextAttempt(entry.key);
    await journal.beginPublish(entry, attempt);
    const suspect = (cause, extra = {}) => {
      trail({ event: 'publish-suspect', entry: entry.key, attempt, cause });
      return fenceError(FENCE_CODES.FENCE_PUBLISH_SUSPECT, `${entry.key}: the publish set did not answer success (${cause}); the published layer of ${entry.scopes.join(', ')} is suspect and the next step is a re-publish of it`, { entryKey: entry.key, attempt, cause, next: 'republish', scope: entry.scopes, publishSuspect: true, ...extra });
    };
    const completion = journal.completionRequest(entry, attempt, digest, null);
    // The guard of a publish set also clears the entry's suspicion on the run row's ledger, this attempt's and every
    // earlier one's: a publish that succeeds leaves the published layer whole, whatever earlier attempts did to it.
    const guard = journal.publishGuard(entry);
    const set = [guard.request, completion.request, journal.receiptRequest(entry, attempt, target), req];
    trail({ event: 'send', entry: entry.key, attempt, method: req.method, path: target.path });
    const { answer, lostWhy } = await sendSet(set, ['1', '2', '3', '4']);
    journal.noteAttempt(entry.key, attempt);
    if (lostWhy) {
      trail({ event: 'lost', entry: entry.key, attempt, error: lostWhy });
      let now;
      try {
        [now] = await settle([entry.key]);
      } catch (e) {
        throw Object.assign(e, { publishSuspect: true, next: 'republish', entryKey: entry.key });
      }
      if (now.phase === 'done') throw await committedRecovered([{ entry, done: now.done }], [req.body]);
      throw suspect('lost-answer', { why: lostWhy });
    }
    if (answer.ok) {
      journal.acceptGuard(answer.parts[0], undefined, guard.body);
      journal.acceptCompletion(entry.key, answer.parts[1], completion.body);
      return innerAnswer(answer.parts[3], raw);
    }
    const cid = String(answer.failed.contentId);
    // A complete, well-formed refusal at a part before the publish (the guard, the completion or the receipt) proves the
    // publish never started in this set: the change set stops at its first failing part.
    if (cid === '1') throw fenceError(FENCE_CODES.FENCE_LOST_AUTHORITY, `${entry.key}: the run row moved on; the publish never ran in this set, and whoever holds the run now decides what the publishing mark means`, { failed: answer.failed, publishStarted: false, entryKey: entry.key });
    if (cid === '2' || cid === '3') {
      const cause = cid === '2' ? 'entry-conflict' : 'receipt-conflict';
      await journal.endPublishing(entry, attempt);
      throw fenceError(FENCE_CODES.FENCE_PUBLISH_NOT_STARTED, `${entry.key}: the publish set was refused at its ${cause === 'entry-conflict' ? 'completion' : 'receipt'}, before the publish; it never started and the entry is back to begun`, { entryKey: entry.key, attempt, cause, failed: answer.failed, publishStarted: false });
    }
    throw suspect('publish-refused', { failed: answer.failed });
  }

  /**
   * A write that cannot ride in a set: an outstanding permit before it; its answer is an observation afterwards. Only
   * the kind's own terminal evidence discharges the permit (and completes the entry in the same set); anything else —
   * a 500, a 202, no answer — leaves it outstanding, and it blocks every conflicting entry, this one's retry included.
   */
  async function sendWithPermit(entry, req, send) {
    journal.checkSendable(entry);
    const attempt = journal.nextAttempt(entry.key);
    const digest = requestDigest(req);
    await journal.recordPermit(entry, attempt);
    const obligation = { entryKey: entry.key, attempt };
    let res;
    try {
      journal.permitSent(entry.key, attempt);
      res = await send();
    } catch (e) {
      // No answer (a cut connection, a timeout) is an observation of nothing: the write may have run, may run later or
      // may never run, so the permit stays outstanding and the caller is told so in a coded answer. The network error is
      // kept as its cause, never thrown as if it were the outcome.
      if (e && typeof e.code === 'string' && /^(RUN|FENCE|ROWS)_/.test(e.code)) throw Object.assign(e, { obligation });
      throw fenceError(FENCE_CODES.FENCE_PERMIT_OUTSTANDING, `${entry.key}: the write behind permit attempt ${attempt} got no answer; its effect is unknown and the permit stays outstanding until evidence or a named acceptance settles it`, { obligation, cause: e, entryKey: entry.key });
    }
    try {
      await journal.observePermit(entry, attempt, res.status, digest);
    } catch (e) {
      throw Object.assign(e, { obligation, response: res });
    }
    return res;
  }

  /** `raw`: the caller is postRaw — its body goes out exactly as given and the answer's body comes back as the text it
   * arrived as, not parsed. The request is snapshotted before anything waits: a caller that changes its object (or
   * bytes) afterwards changes nothing that is matched or sent. */
  function write(method, url, body, options = {}, raw = false) {
    const req = { method, url: String(url), headers: { ...((options && options.headers) || {}) }, body: I.snapshotBody(body) };
    return serialize(async () => {
      const entry = match(req);
      if (entry.class === 'permit') {
        const opts = { ...options, headers: req.headers };
        const send = () => (raw ? inner.postRaw(req.url, req.body, opts) : method === 'POST' ? inner.post(req.url, req.body, opts) : method === 'PATCH' ? inner.patch(req.url, req.body, opts) : method === 'PUT' ? inner.put(req.url, req.body, opts) : inner.delete(req.url, opts));
        return sendWithPermit(entry, req, send);
      }
      return entry.class === 'publish' ? sendPublish(entry, req, raw) : sendFenced(entry, req, raw);
    });
  }

  /**
   * A `$batch` the SDK built itself: one change set of writes that are, all together, exactly one change-set group the
   * plan declared (or one undeclared write). The guard and the completions go in before its first part and the
   * receipts after its last, every SDK byte as written; the answer goes back without them. The group id rides on every
   * completion and receipt, and a lost answer is accepted as committed only when every member is done in this group.
   */
  function batch(url, text, options = {}) {
    const textNow = typeof text === 'string' ? text : I.isBytes(text) ? I.snapshotBody(text) : String(text);
    const headersNow = { ...((options && options.headers) || {}) };
    const boundary = boundaryOf(header(headersNow, 'Content-Type'));
    let parsed;
    let layout;
    try {
      parsed = parseBatch(String(textNow), boundary);
      layout = changeSetLayout(String(textNow), boundary);
    } catch (e) {
      return Promise.reject(fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, `a $batch that cannot be read cannot be fenced (${e.message}); it was not sent`));
    }
    const opts = { ...options, headers: headersNow };
    if (parsed.length && parsed.every((p) => !p.changeSet && p.method === 'GET')) return reread(() => inner.postRaw(url, textNow, opts));
    return serialize(async () => {
      const parts = parsed;
      if (!layout || !parts.length || parts.some((p) => p.changeSet !== 1 || p.method === 'GET')) {
        throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, 'a $batch with reads or more than one change set cannot be fenced; it was not sent');
      }
      if (parts.some((p) => p.contentId === undefined) || new Set(parts.map((p) => p.contentId)).size !== parts.length) {
        throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, 'a $batch whose parts do not each carry their own Content-ID cannot be fenced; it was not sent');
      }
      const reqs = parts.map((p) => ({ method: p.method, url: p.url, headers: p.headers || {}, body: p.body }));
      const taken = new Set();
      const entries = reqs.map((r) => { const e = match(r, taken); taken.add(e.key); return e; });
      if (entries.some((e) => e.class !== 'transactional')) throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, 'a $batch holds a write that is not transactional; it was not sent');
      const groups = [...new Set(entries.map((e) => e.group))];
      let groupId = null;
      if (entries.length > 1 || groups[0]) {
        const g = groups.length === 1 ? groups[0] : null;
        const members = g ? journal.entries().filter((e) => e.group === g).map((e) => e.key).sort() : [];
        if (!g || members.join('\n') !== entries.map((e) => e.key).sort().join('\n')) {
          throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_DECLARED, `a $batch of ${entries.map((e) => e.key).join(', ')} is not exactly one change-set group the plan declared${g ? ` (group ${g} is ${members.join(', ')})` : ''}; it was not sent`, { entryKeys: entries.map((e) => e.key), group: g });
        }
        groupId = `${journal.runId}:${g}`;
      }
      entries.forEach((e) => journal.checkSendable(e));
      const digests = reqs.map(requestDigest);
      const ids = parts.map((p) => Number(p.contentId)).filter(Number.isFinite);
      const base = Math.max(0, ...ids);
      const guardId = String(base + 1);
      const doneIds = entries.map((e, i) => String(base + 2 + i));
      const receiptIds = entries.map((e, i) => String(base + 2 + entries.length + i));
      const text0 = String(textNow);
      const firstAt = layout.spans[0].at;
      const cs = layout.boundary;
      let attempt = Math.max(...entries.map((e) => journal.nextAttempt(e.key)));
      let lost = 0;
      let throttles = 0;
      let deadlocks = 0;
      for (;;) {
        entries.forEach((e) => journal.checkSendable(e));
        const completions = entries.map((e, i) => journal.completionRequest(e, attempt, digests[i], groupId));
        const receipts = entries.map((e, i) => journal.receiptRequest(e, attempt, targetOf(e, parts[i].body), groupId));
        let body;
        try {
          body = text0.slice(0, firstAt)
            + renderRequestPart(journal.guardRequest(), cs, guardId, [boundary])
            + completions.map((c, i) => renderRequestPart(c.request, cs, doneIds[i], [boundary])).join('')
            + text0.slice(firstAt, layout.closeAt)
            + receipts.map((r, i) => renderRequestPart(r, cs, receiptIds[i], [boundary])).join('')
            + text0.slice(layout.closeAt);
        } catch (e) {
          throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, `the guard, a completion or a receipt would cut the SDK's envelope (${e.message}); it was not sent`);
        }
        trail({ event: 'send-batch', entries: entries.map((e) => e.key), attempt, group: groupId });
        const sentIds = [guardId, ...doneIds, ...parts.map((p) => p.contentId), ...receiptIds];
        let res = null;
        let answer = null;
        let lostWhy = null;
        try {
          res = await inner.postRaw(`${api}/$batch`, body, opts);
          answer = readBatchAnswer(res, sentIds);
          lostWhy = unreadableWhy(answer);
        } catch (e) {
          lostWhy = String(e && e.message);
        }
        entries.forEach((x) => journal.noteAttempt(x.key, attempt));
        if (lostWhy) {
          trail({ event: 'lost', entries: entries.map((x) => x.key), attempt, error: lostWhy });
          const now = await settle(entries.map((x) => x.key));
          const doneHere = now.filter((b) => b.phase === 'done' && (b.done.group || null) === groupId);
          if (doneHere.length === entries.length) throw await committedRecovered(entries.map((entry, i) => ({ entry, done: now[i].done })), parts.map((p) => p.body));
          if (now.some((b) => b.phase === 'done')) {
            throw fenceError(FENCE_CODES.FENCE_GROUP_INCONSISTENT, `the SDK batch's answer was lost and its entries are not all done in group ${groupId}; nothing is regrouped or resent`, { entryKeys: entries.map((x) => x.key), group: groupId, phases: now.map((b) => b.phase) });
          }
          attempt = Math.max(...entries.map((e) => journal.nextAttempt(e.key)));
          if (answer && answer.refused && answer.status === 429 && throttles < maxThrottleResends) {
            throttles += 1;
            await wait(retryAfterMs(answer.headers, 5000 * throttles));
            continue;
          }
          if (answer && answer.refused && answer.status < 500) return res;
          lost += 1;
          if (lost > maxLostResends) throw fenceError(FENCE_CODES.FENCE_GAVE_UP, `the SDK batch: ${lost} answers in a row were lost; nothing committed, stopped`, { entryKeys: entries.map((x) => x.key) });
          continue;
        }
        if (answer.ok) {
          journal.acceptGuard(answer.parts[0]);
          entries.forEach((e, i) => journal.acceptCompletion(e.key, answer.parts[1 + i], completions[i].body));
          return { ...res, body: dropParts(res.body, new Set([guardId, ...doneIds, ...receiptIds]), header(res.headers, 'content-type')) };
        }
        const fid = answer.failed ? String(answer.failed.contentId) : null;
        if (fid === guardId) throw fenceError(FENCE_CODES.FENCE_LOST_AUTHORITY, 'the run row moved on; nothing in the SDK batch was written', { failed: answer.failed });
        const di = doneIds.indexOf(fid);
        if (di !== -1) {
          const b = await journal.refreshEntry(entries[di].key);
          throw fenceError(b.phase === 'done' ? FENCE_CODES.FENCE_ENTRY_DONE : FENCE_CODES.FENCE_ENTRY_CONFLICT, `${entries[di].key}: its entry row moved on; the SDK batch was rolled back`, { entryKey: entries[di].key, failed: answer.failed });
        }
        if (receiptIds.includes(fid)) throw fenceError(FENCE_CODES.FENCE_RECEIPT_CONFLICT, 'an SDK batch receipt already exists; the set was rolled back');
        // One of the SDK's own parts was a deadlock victim: the whole set rolled back, so it is sent again (the SDK's
        // own re-send is off behind this transport, so this is the only owner of it).
        const f = answer.failed;
        if (f && f.status >= 400 && lastSqlNumber(f.body) === 1205 && deadlocks < maxDeadlockResends) {
          deadlocks += 1;
          attempt = Math.max(...entries.map((e) => journal.nextAttempt(e.key)));
          trail({ event: 'deadlock-resend', entries: entries.map((x) => x.key), attempt });
          await wait(1000 * deadlocks);
          continue;
        }
        return res;
      }
    });
  }

  /**
   * A read, sent again after a 429 (once its Retry-After has passed) and after a deadlock whose last SQL number is
   * 1205. A read changes nothing, so a re-send needs no barrier; the SDK's own re-sends are off behind this transport,
   * so this is the one owner of them.
   */
  async function reread(send) {
    let throttles = 0;
    let deadlocks = 0;
    for (;;) {
      const res = await send();
      if (res && res.status === 429 && throttles < maxThrottleResends) {
        throttles += 1;
        await wait(retryAfterMs(res.headers, 5000 * throttles));
        continue;
      }
      if (res && res.status >= 400 && lastSqlNumber(res.body) === 1205 && deadlocks < maxDeadlockResends) {
        deadlocks += 1;
        await wait(1000 * deadlocks);
        continue;
      }
      return res;
    }
  }

  return {
    get: (url, options) => reread(() => inner.get(url, options)),
    post: (url, body, options) => write('POST', url, body, options),
    patch: (url, body, options) => write('PATCH', url, body, options),
    put: (url, body, options) => write('PUT', url, body, options),
    delete: (url, options) => write('DELETE', url, undefined, options),
    postRaw: (url, body, options) => (/\/\$batch$/i.test(String(url).split('?')[0]) ? batch(url, body, options) : write('POST', url, body, options, true)),
    patchRaw: (url, bytes, options) => {
      const req = { method: 'PATCH', url: String(url), headers: { ...((options && options.headers) || {}) }, body: I.snapshotBody(bytes) };
      return serialize(async () => {
        const entry = match(req);
        if (entry.class !== 'permit') throw fenceError(FENCE_CODES.FENCE_BATCH_NOT_FENCEABLE, 'a file upload cannot ride in a change set; its entry must be of the permit class');
        return sendWithPermit(entry, req, () => inner.patchRaw(req.url, req.body, { ...options, headers: req.headers }));
      });
    },
  };
}

/**
 * Why an answer must be settled as a lost one, or null when it can be read: an unreadable answer (an empty or cut 2xx,
 * a part of an id never sent) and any answer that is not a change set's (a gateway 5xx may come after the set ran, and
 * a 429 without a change-set answer is not proof that nothing ran) — each is settled by the barrier and the entry row.
 */
function unreadableWhy(answer) {
  if (answer.unreadable) return `answered ${answer.status} without a complete change set answer`;
  if (answer.refused) return `answered ${answer.status} without a change set answer`;
  return null;
}

/**
 * A batch answer's text without the parts of the given Content-IDs (the guard, completions and receipts), every other
 * byte as it came. A part is cut from its delimiter's first dash to the next delimiter's: the line end before a
 * delimiter belongs to that delimiter (RFC 2046 §5.1.1), so what stays is still well formed and the kept bodies are
 * untouched. The boundary comes from the answer's Content-Type (quoted or not), else from its first line.
 */
function dropParts(text, contentIds, contentType) {
  if (typeof text !== 'string') return text;
  let layout = null;
  try { layout = changeSetLayout(text, boundaryOf(contentType) || sniffBoundary(text)); } catch { layout = null; }
  if (!layout) return text;
  const { spans, closeAt } = layout;
  let out = '';
  let from = 0;
  spans.forEach((s, i) => {
    const cid = partHeaders(text, s)['content-id'];
    if (cid === undefined || !contentIds.has(String(cid))) return;
    out += text.slice(from, s.at);
    from = i + 1 < spans.length ? spans[i + 1].at : closeAt;
  });
  return out + text.slice(from);
}

module.exports = { createFencedTransport, lastSqlNumber, pathOf, digestOf, dropParts, FENCE_CODES };
