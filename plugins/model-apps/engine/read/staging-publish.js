'use strict';
// The engine's side of a staging session (engine/ports/staging.js) for a read that publishes into the maker's folder: what it
// stages is counted against the port's declared bounds before each write is handed over, the commit is dispatched exactly once
// and only after every write handed over has settled, and its answer is judged against the steps that were really due
// (stagingDue) - an answer naming a step that had nothing to do, or skipping one, says nothing reliable, so it is taken as no
// answer at all.
//
// What a publication is known to have done (`publication()`), in the contract's own terms and nothing more:
//   { state: 'none', dispatched }            nothing was published: the commit was never dispatched (cancelled first, a write
//                                            failed, a bound was passed, or never asked), or the host refused it at 'checks';
//   { state: 'partial', confirmed, unknown } the steps up to `confirmed` are visible, `unknown` failed with an effect not known,
//                                            and no later step was tried;
//   { state: 'published', baseline }         the spec and any due tree are visible; the baseline is best-effort;
//   { state: 'unknown' }                     the commit was dispatched and no valid answer came - it threw, answered something
//                                            the contract does not define, or has not answered (yet): ANY of it may be visible.
// Once dispatched, nothing changes that state but the commit's own answer, and only while publish() is still waiting for it: a
// cancellation that comes during the wait ends the wait with 'unknown' (a late answer then changes nothing, so what was reported
// stays what is reported), and a cancellation after the answer changes nothing at all. The session is aborted once the commit
// settled, which discards only what was staged and never published: a step that became visible is never rolled back, and the
// commit is never retried - running the same read again is the maker's choice.
//
// Every write and read handed to the session is tracked until it settles, and the session is aborted only once all of them have
// (abort(), a write past the bounds): a host is never told to discard a session a call of which is still in flight, and once the
// publication has ended nothing new is handed over (write and read refuse). The wait is as long as the host's slowest call: this
// module has no clock, and a call the host never settles is the host's defect, bounded by the run's own deadline.
//
// failureOutcome() is what a failure of the operation may say about the maker's folder: 'nothing' only when nothing was
// published, 'unknown' otherwise. A read is `mutates: false`, and the generic "it changed nothing" is wrong for a read whose
// publication was dispatched. publicationFacts() is what an answer carries of it beside that outcome: a new plain object of the
// contract's members only (state, and the confirmed prefix and unknown step, or the baseline), null when nothing was published.
const { stagingKeyOf, stagingDue, stagingOverLimit, takeStagingSession, takeStagingCommit } = require('../ports/staging.js');

const overLimit = (bound) => Object.assign(new Error(`the read staged more than the folder's host accepts (${bound})`), { code: 'STAGING_OVER_LIMIT', bound });
const NONE_UNDISPATCHED = Object.freeze({ state: 'none', dispatched: false });

function publicationOf(answer) {
  if (answer.kind === 'refused') return Object.freeze({ state: 'none', dispatched: true });
  if (answer.kind === 'uncertain') return Object.freeze({ state: 'partial', confirmed: answer.confirmed, unknown: answer.unknown });
  return Object.freeze({ state: 'published', baseline: answer.baseline });
}

/**
 * Open a staging session for a download and wrap it. `staging` is a taken port (takeStaging); a session that is not one is
 * refused as the host's defect (TypeError), with nothing staged.
 * @param {Readonly<{ open: Function, limits: { maxEntries: number, maxTotalBytes: number } }>} staging
 */
async function openStagingPublish(staging, { beforeHandoff } = {}) {
  const opened = await staging.open({ purpose: 'download' });
  const { problems, port: session } = takeStagingSession(opened);
  if (session === null) {
    const error = new TypeError('staging: open() answered something that is not a session');
    error.problems = problems;
    throw error;
  }
  return stagingPublish(session, staging.limits, { beforeHandoff });
}

/**
 * @param {Readonly<{ write: Function, read: Function, commit: Function, abort: Function }>} session a taken session
 * @param {{ maxEntries: number, maxTotalBytes: number }} limits the taken port's bounds
 * @param {{ beforeHandoff?: () => void }} [options] beforeHandoff: asked in the turn of each write's and read's port call, just
 *   before the call; it throws to stop the hand-off (a cancellation), and the call is then never made
 */
function stagingPublish(session, limits, { beforeHandoff = () => {} } = {}) {
  const sizes = new Map(); // key -> bytes reserved, in the order first staged
  let total = 0;
  let state = 'open'; // 'open' | 'publishing' | 'done' (published or aborted)
  let publication = NONE_UNDISPATCHED;
  let aborted = null;
  const writing = new Set(); // the writes handed over and not yet settled: publish() waits for every one
  const reading = new Set(); // the reads handed over and not yet settled: an abort waits for them as for the writes
  let writeFailed = false;
  const abortOnce = () => {
    if (!aborted) aborted = Promise.allSettled([...writing, ...reading]).then(() => session.abort());
    return aborted;
  };
  const tracked = (set, call) => {
    // The hand-off is a promise turn after the caller's own checks, so it is asked again IN that turn, right before the port call:
    // a cancellation that landed in between stops it, and the port is never called.
    const handed = Promise.resolve().then(() => { beforeHandoff(); return call(); });
    set.add(handed);
    const untrack = () => set.delete(handed);
    handed.then(untrack, untrack);
    return handed;
  };
  const live = (op) => {
    if (state !== 'open') throw new TypeError(`staging: ${op} after the session was published or aborted`);
  };

  return Object.freeze({
    async write(key, bytes) {
      live('write');
      if (stagingKeyOf(key) === null) throw new TypeError('staging: a key names the spec, a page file or the fragments file');
      if (!(bytes instanceof Uint8Array)) throw new TypeError('staging: write(key, bytes) takes a Uint8Array');
      // Reserved before the write is handed over, so writes started together are each counted once, before either is awaited.
      const before = sizes.has(key) ? sizes.get(key) : 0;
      const counts = { entries: sizes.size + (sizes.has(key) ? 0 : 1), bytes: total - before + bytes.length };
      const over = stagingOverLimit(limits, counts);
      if (over !== null) {
        state = 'done';
        await abortOnce();
        throw overLimit(over);
      }
      sizes.set(key, bytes.length);
      total = counts.bytes;
      try {
        await tracked(writing, () => session.write(key, bytes));
      } catch (e) {
        writeFailed = true;
        throw e;
      }
    },
    async read(key) {
      live('read');
      const bytes = await tracked(reading, () => session.read(key));
      if (bytes !== null && !(bytes instanceof Uint8Array)) throw new TypeError('staging: read() answered neither bytes nor null');
      return bytes;
    },
    /**
     * Commit once. Answers the publication (above).
     * @param {{ cancel?: Readonly<{ isCancelled(): boolean, subscribe(fn: () => void): () => void }>, faulted?: () => (Error|null) }} [options]
     *   faulted: the invocation's session fault (gates/session-fault.js), asked once every write and read has settled and again in the
     *   turn of the commit itself; a fault there aborts the session with the commit never called, and publish throws the fault
     */
    async publish({ cancel = null, faulted = () => null } = {}) {
      live('publish');
      if (!sizes.has('app-spec.json')) throw new TypeError('staging: publish() with no spec staged');
      state = 'publishing';
      // Every write and read handed over has settled before the commit is dispatched; a write that failed leaves nothing to publish.
      await Promise.allSettled([...writing, ...reading]);
      let fault = faulted();
      if (writeFailed || fault || (cancel && cancel.isCancelled() === true)) {
        state = 'done';
        await abortOnce();
        if (fault) throw fault;
        return publication;
      }
      const due = stagingDue(sizes.keys());
      // Dispatched a promise turn later, so the cancellation and the fault are asked again in that turn, right before the commit is
      // called: one that landed in between leaves the commit undispatched and the publication 'none'. Only a dispatched commit is
      // 'unknown'.
      const answered = Promise.resolve().then(() => {
        if (cancel && cancel.isCancelled() === true) return publication;
        fault = faulted();
        if (fault) return publication;
        const unknown = Object.freeze({ state: 'unknown' });
        publication = unknown;
        let call;
        try {
          call = session.commit();
        } catch {
          return unknown;
        }
        return Promise.resolve(call).then(
          (answer) => {
            const taken = takeStagingCommit(answer, due).value;
            return taken === null ? unknown : publicationOf(taken);
          },
          () => unknown,
        );
      });
      // Whatever it answers, and however late, the session is aborted once the commit settled: never while it is in flight.
      answered.then(abortOnce, abortOnce).catch(() => {});
      let unsubscribe = null;
      const cancelled = new Promise((resolve) => {
        if (cancel) unsubscribe = cancel.subscribe(() => resolve(null));
      });
      try {
        const settled = await Promise.race([answered, cancelled]);
        if (settled !== null) {
          publication = settled;
          await abortOnce().catch(() => {});
        }
      } finally {
        state = 'done';
        if (typeof unsubscribe === 'function') unsubscribe();
      }
      if (fault) throw fault;
      return publication;
    },
    /** Discard what was staged and never published. Idempotent; after a dispatched commit, waits for nothing and rewinds nothing. */
    async abort() {
      if (state === 'publishing' || (state === 'done' && publication !== NONE_UNDISPATCHED)) return;
      state = 'done';
      await abortOnce();
    },
    publication: () => publication,
  });
}

/** What a failure of the read may say about the maker's folder: 'nothing' only when nothing was published. */
function failureOutcome(publication) {
  return !publication || publication.state === 'none' ? 'nothing' : 'unknown';
}

/** The publication's facts for an answer (see the header), or null when nothing was published. */
function publicationFacts(publication) {
  if (!publication || publication.state === 'none') return null;
  const facts = { state: publication.state };
  for (const key of ['confirmed', 'unknown', 'baseline']) {
    if (typeof publication[key] === 'string') facts[key] = publication[key];
  }
  return facts;
}

module.exports = { openStagingPublish, stagingPublish, failureOutcome, publicationFacts };
