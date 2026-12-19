'use strict';
// A data fix's batch journal (`batches-NNN-<phase>.jsonl` beside the send entry; data/fix-runner.js, item 4 of its header, says where it
// sits in a repair): what writes it while the SDK sends a plan, and what settles a send its process did not live to record a result for
// from it - by reading only, never by sending again. Its format, and the one reader of it, are data/fix-batch-reader.js; what a settled
// send proves, and what may be sent or reverted after it, is decided in one place: data/fix-batch-settle.js reconcileSend.
const { pad } = require('./fix-outcomes.js');
const { BATCH_LOG_KIND, BATCH_LOG_VERSION, PLAN_SOURCE, writesOf, batchDigest, createCursor, headerSource } = require('./fix-batch-reader.js');
const { createReconciler } = require('./fix-batch-settle.js');

const batchLogName = (seq, phase) => `batches-${pad(seq)}-${phase}.jsonl`;

// The batch journal over the data fix's ports (data/fix-runner.js createDataFixRunner hands it its own `files` and `operations`, and its
// clock as `isoNow`, and its readers and writer of the operation folder), so every file is read and written as the runner's are. A send
// reads the clock once, for its send entry, and its batch journal's header carries that same time: a send's journal reads no clock.
function createBatchLog({ files, operations, isoNow, readJson, writePrivateJson, journalOf }) {
  const { reconcileSend } = createReconciler({ files, operations, writePrivateJson, isoNow });

  // The SDK's per-batch seam for one send (ApplyDataFixOptions.beforeBatch / afterBatch, scripts/vendor/cds-maker-sdk.d.ts, SDK commit
  // c46595334094): the SDK awaits beforeBatch before it dispatches a batch, and calls afterBatch with the batch's answer. Each callback
  // AWAITS its append - whether the port's append returns once the record is on the disk or answers a promise that settles then - so a
  // batch's intent is on the disk before any of its rows can be sent, and before a caller's own callback runs. A throw (an append that
  // failed, a batch that is not the one the plan sends next) from beforeBatch on the first batch is the SDK's refusal before writing
  // (DATA_FIX_HOST_CALLBACK_FAILED, recorded as such by sendJournaled); on a later batch it stops the run there, that batch unsent. A throw
  // from afterBatch stops the run after that batch, with a result. The file is made by the first append, which writes its header.
  //
  // `send` is the send entry's { seq, phase, planId, rows, at } and the plan's `source`; `writes` (fix-batch-reader.js writesOf) is what
  // each of the plan's rows writes, held in place of the plan, which the SDK alone holds while it sends. release() lets go of it.
  function batchJournal(dir, send, writes) {
    const file = files.join(dir, batchLogName(send.seq, send.phase));
    const header = { kind: BATCH_LOG_KIND, version: BATCH_LOG_VERSION, seq: send.seq, phase: send.phase, planId: send.planId, rows: send.rows, source: send.source, at: send.at };
    let held = writes;
    let cursor = createCursor(writes.ids.length, (position) => writes.ids[position]);
    let made = false;
    let open = null;
    const append = async (record) => {
      if (!made) {
        await operations.appendPrivate(file, `${JSON.stringify(header)}\n`);
        made = true;
      }
      await operations.appendPrivate(file, `${JSON.stringify(record)}\n`);
    };
    // Each record begins with its event and index, in that order: a record is told from its first bytes (the kill tests stop a
    // run on either side of a given batch's record by reading them).
    return {
      beforeBatch: async ({ index, ids, bytes }) => {
        const list = [...ids];
        const positions = held && cursor.take(list);
        if (!positions) throw new Error('The batch is not the one the plan sends next; it was not sent.');
        open = { index, ids: list, positions };
        await append({ event: 'intent', index, ids: list, bytes, digest: batchDigest(held, index, bytes, positions) });
      },
      afterBatch: async ({ index, ids, outcome, httpStatus, sent, rows }) => {
        await append({ event: 'outcome', index, outcome, ...(httpStatus !== undefined ? { httpStatus } : {}), ...(sent === false ? { sent: false } : {}), ids: [...ids], rows });
        // The SDK sends a throttled batch's rows again, first, once its wait is over (fix-batch-reader.js createCursor).
        if (cursor && open) cursor.retry(open.positions.filter((_, i) => rows[i] && rows[i].status === 'notAttempted'));
        open = null;
      },
      // The caller's own beforeBatch refused the batch whose intent is on the disk: the SDK does not send it, and stops the run there. The
      // journal says so (the closed table's A: refused, not sent, every row not attempted) before the refusal goes on, so the batch is
      // not left open - which would make its rows unknown, never to be sent again, when they were never sent.
      refuse: async () => {
        if (!open) return;
        const { index, ids } = open;
        await append({ event: 'outcome', index, outcome: 'refused', sent: false, ids, rows: ids.map((id) => ({ id, status: 'notAttempted' })) });
        open = null;
      },
      release: () => {
        held = null;
        cursor = null;
      },
    };
  }

  // The plan a batch journal's header says its send carried, or null: the recorded plan for an apply; for a resume, the `remaining` of the
  // latest forward result before the send; for a revert, a forward result's `revert` or a revert result's `remaining` - each named by its
  // result file, which must be one of this operation's results from before the send. Never a plan found by its id alone: the SDK gives a
  // `remaining` the plan's own id when it cannot draw a fresh one, so an id can name two plans.
  function sourcePlan(dir, journal, record, send, source) {
    if (send.phase === 'apply') return source.file === PLAN_SOURCE.file && source.member === PLAN_SOURCE.member ? record.plan : null;
    const before = journal.results.filter((r) => r.seq < send.seq);
    const named = before.find((r) => r.name === source.file);
    if (!named) return null;
    if (send.phase === 'resume') {
      const forward = before.filter((r) => r.phase !== 'revert');
      if (forward[forward.length - 1] !== named) return null;
    } else if ((source.member === 'revert') !== (named.phase !== 'revert')) {
      return null;
    }
    const result = readJson(files.join(dir, named.name), 'DATA_FIX_RESULT_UNREADABLE');
    return (result && result[source.member]) || null;
  }

  // Settles a send its process did not live to record a result for, by reading only - nothing is sent: what its batch journal proves,
  // and what a result written whole before the stop may claim, is reconcileSend's to decide. Answers the journal as it then is. A send
  // with no batch journal is refused (DATA_FIX_OUTCOME_UNKNOWN) by the caller, before this.
  function settleInterrupted(dir, journal, send, record) {
    const body = readJson(files.join(dir, send.name), 'DATA_FIX_JOURNAL_UNREADABLE');
    reconcileSend(dir, journal, send, body, (source) => sourcePlan(dir, journal, record, send, source));
    return journalOf(dir);
  }

  // The source a revert send's batch journal names in its header (its first line), or null when it has none this build reads. The
  // port's readLines hands over every line before it returns; one that answers a promise names no source.
  function revertSourceOf(dir, entry, body) {
    let source = null;
    let first = true;
    let answer;
    try {
      answer = operations.readLines(files.join(dir, batchLogName(entry.seq, entry.phase)), (line) => {
        if (first) source = headerSource(line, { seq: entry.seq, phase: entry.phase, planId: body.planId, rows: body.rows, at: body.at });
        first = false;
        return false;
      });
    } catch {
      return null;
    }
    if (answer !== null && (typeof answer === 'object' || typeof answer === 'function')) {
      try {
        if (typeof answer.then === 'function') {
          answer.then(undefined, () => {});
          return null;
        }
      } catch {
        return null;
      }
    }
    return source;
  }

  return { batchJournal, settleInterrupted, revertSourceOf };
}

module.exports = { createBatchLog, batchLogName, writesOf, PLAN_SOURCE };
