'use strict';
// Where a data fix's revert stands, read from its journal (data/fix-runner.js sends the revert; data/fix-batch-log.js reads a send's batch
// journal). Split from the runner so each file stays readable; the runner is its only caller.
const { DataFixRunnerError, foldRows, operationOf } = require('./fix-outcomes.js');
const { batchLogName } = require('./fix-batch-log.js');

function createRevertState({ files, readJson, batchLog }) {
  // Where a revert stands, from its journal. The forward results' revert plans start pending, each named by where it is recorded (its
  // `source`: the result file and the member, as a batch journal's header names it). Each revert send's batch journal names the plan it
  // sent; a result for it (not a refusal) settles that plan - its rows' outcomes are folded in - and the result's own `remaining` (the rows
  // the SDK stopped before: a 403, a throttle limit) becomes pending in its place. A refusal before the first write settles nothing, so
  // its plan stays pending. An unknown row is never pending again: only `remaining`, which holds notAttempted rows alone, is. A plan is
  // never told by its id alone: the SDK gives a `remaining` its plan's own id when it cannot draw a fresh one, so two pending plans can
  // share an id. Only a send written before there was a batch journal is matched by its id, and only when one pending plan has it. (The
  // runner reads a folder that holds no batch journal at all as it always did: data/fix-outcomes.js unjournaledRevertState.)
  async function revertState(dir, journal, reverts) {
    const keyOf = ({ file, member }) => `${file}#${member}`;
    const pending = new Map(reverts.map((e) => [keyOf(e.source), e]));
    const results = [];
    let sent = false;
    let lastSeq = 0;
    let send = null;
    for (const entry of journal.entries.filter((e) => e.phase === 'revert')) {
      const body = readJson(files.join(dir, entry.name), 'DATA_FIX_JOURNAL_UNREADABLE');
      lastSeq = entry.seq;
      if (entry.event === 'send') {
        sent = true;
        send = { entry, body };
        continue;
      }
      if (body.refusedBeforeWrite) continue;
      const result = readJson(files.join(dir, body.result), 'DATA_FIX_RESULT_UNREADABLE');
      if (send) pending.delete(await sentPlanKey(dir, journal, send, pending, keyOf));
      results.push(result);
      if (result.remaining && result.remaining.rows.length) {
        const notAttempted = new Set((result.outcomes || []).filter((o) => o.status === 'notAttempted').map((o) => String(o.id).toLowerCase()));
        if (!result.remaining.rows.every((row) => notAttempted.has(String(row.id).toLowerCase()))) {
          throw new DataFixRunnerError('DATA_FIX_REMAINING_INVALID', 'A recorded revert result\'s remaining rows include a row that was attempted; nothing was sent.');
        }
        const source = { file: body.result, member: 'remaining' };
        pending.set(keyOf(source), { source, plan: result.remaining });
      }
    }
    const operation = operationOf('revert', foldRows(reverts.flatMap((e) => e.plan.rows), results));
    return { pending: [...pending.values()], sent, lastSeq, operation };
  }

  // The pending plan a revert send carried (revertState).
  async function sentPlanKey(dir, journal, { entry, body }, pending, keyOf) {
    const unreadable = () => new DataFixRunnerError('DATA_FIX_JOURNAL_UNREADABLE', `The revert recorded as ${entry.name} cannot be told apart from another plan; nothing was sent. Plan again.`);
    // Whether the send has a batch journal is told from the folder's listing (data/fix-runner.js journalOf), not by probing for the file.
    if (journal.batches.has(batchLogName(entry.seq, entry.phase))) {
      const source = await batchLog.revertSourceOf(dir, entry, body);
      if (!source || !pending.has(keyOf(source))) throw unreadable();
      return keyOf(source);
    }
    const wanted = String(body.planId).toLowerCase();
    const matches = [...pending].filter(([, e]) => String(e.plan.planId).toLowerCase() === wanted);
    if (matches.length > 1) throw unreadable();
    return matches.length ? matches[0][0] : null;
  }

  return revertState;
}

module.exports = { createRevertState };
