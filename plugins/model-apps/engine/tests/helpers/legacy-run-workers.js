'use strict';
// Ports, for tests, of the two generations of hosted writers that use the per-solution run record TODAY, before any of
// them knows the journal (engine/journal/run-record.js is the writer that does). Their rules are the service's own,
// as its documentation states them; where it is silent the port takes the assumption that is WORST for evidence, and
// says so:
//
//   current ('g1') — reads only record version 2 (or its extension variant). A record that is not JSON, of another
//     version, with an invalid member, or ended without an outcome is "incompatible": refused, nothing written. A
//     running record that is still renewed is busy; one that expired still saying `running` is HELD (refused, nothing
//     written — only an administrator releases it). A finished (ended) record is taken by a new run.
//   older ('g0') — the fleet before holds existed: a running record that expired is TAKEN OVER, and a record it cannot
//     read is taken over once it is ten minutes old. It ignores members it does not know.
//
// Assumptions (not stated by the service, worst case for evidence): both write the WHOLE value from their own typed
// object, so members they do not know are dropped on every write; `g0` does not look at the version number.
// A writer here never deletes the row; the administrator's release (a conditional delete) is `adminDelete`.

const TTL_SECONDS = 600;
const UNREADABLE_TAKEOVER_MS = 10 * 60 * 1000;

function parse(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

function readableBy(generation, record) {
  if (!record || typeof record !== 'object' || typeof record.runId !== 'string' || !['running', 'ended'].includes(record.state)) return false;
  if (record.state === 'ended' && !record.outcome) return false;
  if (generation === 'g1') {
    if (record.v !== 2 && record.v !== '2+extension') return false;
    if ('executionCutoff' in record && typeof record.executionCutoff !== 'number') return false;
  }
  return true;
}

/**
 * @param {{ table: ReturnType<import('./fake-run-table.js').createFakeRunTable>, solution: string, generation: 'g1' | 'g0', instance: string }} options
 */
function createLegacyWorker({ table, solution, generation, instance }) {
  let held = null; // { etag, record } of the run this worker claimed

  const fresh = (runId, kind) => ({
    v: 2, runId, state: 'running', instance, ttlSeconds: TTL_SECONDS, kind,
    ...(generation === 'g1' ? { executionCutoff: table.now() + 30 * 60 * 1000 } : {}),
    progress: { done: 0 },
  });

  async function write(record) {
    // Whole-value replace from this worker's own object, on the ETag it last saw.
    const text = JSON.stringify(record);
    const { etag } = await table.update(solution, text, held.etag);
    held = { etag, record };
  }

  return {
    generation,
    get claimed() { return held; },
    /** Start a run of `kind`. Answers { status } — 'claimed', 'SOLUTION_BUSY', 'RUN_HELD' or 'COORDINATION_UNAVAILABLE'. */
    async start({ runId, kind = 'build' }) {
      const { row, now } = await table.read(solution);
      const mine = fresh(runId, kind);
      if (!row) {
        const { etag } = await table.create(solution, JSON.stringify(mine));
        held = { etag, record: mine };
        return { status: 'claimed' };
      }
      const record = parse(row.text);
      const age = now - row.modifiedOn;
      if (!readableBy(generation, record)) {
        if (generation === 'g1') return { status: 'COORDINATION_UNAVAILABLE', reason: 'incompatible' };
        if (age < UNREADABLE_TAKEOVER_MS) return { status: 'SOLUTION_BUSY' };
      } else if (record.state === 'running') {
        const live = age < (record.ttlSeconds || TTL_SECONDS) * 1000;
        if (live) return { status: 'SOLUTION_BUSY' };
        if (generation === 'g1') return { status: 'RUN_HELD', held: { runId: record.runId, lastRecordedAt: row.modifiedOn } };
      }
      // A finished record (both), an expired running one (g0) or an old unreadable one (g0): take it over.
      held = { etag: row.etag, record: null };
      try { await write(mine); } catch (e) { held = null; if (e.code === 'ROW_PRECONDITION') return { status: 'SOLUTION_BUSY' }; throw e; }
      return { status: 'claimed', tookOver: record && record.state === 'running' ? record.runId : null };
    },
    async renew() { await write({ ...held.record }); },
    async progress(done) { await write({ ...held.record, progress: { done } }); },
    async finish(outcome = 'succeeded') { await write({ ...held.record, state: 'ended', outcome }); held = null; },
    /** The process stops (or its last write's answer is lost): nothing more is written, the record expires. */
    crash() { held = null; },
  };
}

/** Today's administrator release of a held run: a conditional delete of the row on the exact ETag read. */
async function adminDelete(table, solution) {
  const { row } = await table.read(solution);
  if (row) await table.remove(solution, row.etag);
}

module.exports = { createLegacyWorker, adminDelete, TTL_SECONDS, UNREADABLE_TAKEOVER_MS };
