'use strict';
// Closing a run (finish, abandon, the cancellation of an admission): one guarded set that writes the run's terminal
// state and outcome and rewrites every coordinator it holds — released, or kept with the obligations that still need
// it. Split from run-rows.js so the protocol's closing rules sit in one place; the journal passes in the pieces of its
// state that closing reads and the one callback (`closed`) that ends this holder's lease.

const I = require('./intent.js');
const { sentinelCreate } = require('./run-coordinators.js');
const { CODES, runError } = require('./run-plan.js');

function createCloser({ rows, runId, requireLease, status, plan, intentFor, readCoord, guardRequest, barrier, readRun, lostAuthority, lease, closed }) {
  /**
   * Close the run. Each outstanding permit and each suspect publish is an obligation that keeps the coordinators of its
   * scopes (a permit that holds only the solution keeps every one); the rest are released. The outcome is `completed`
   * (every entry done or accepted), `cancelled` (entries left unsent, listed) or `incomplete` (an obligation remains).
   * The closing guard is bound to the lease version captured BEFORE the scan; if it moved, the scan is repeated.
   * What is owed is the run row's ledger at that version (every permit and every publish attempt's suspicion is
   * counted on it in the set that created it), joined with anything a listing shows: a listing that misses a row (a
   * stale or partial read) cannot release an obligation, because the guard fails if the ledger moved under it.
   */
  return async function closeRun(state, extra, { admission = false } = {}) {
    for (let round = 0; round < 20; round += 1) {
      const at = requireLease();
      const ledger = plan().open;
      const st = admission ? [] : await status();
      const scopes = plan().scopes;
      const open = new Map();
      const keep = (scope, id) => { const ids = open.get(scope) || []; if (!ids.includes(id)) open.set(scope, [...ids, id]); };
      const owe = (item) => {
        const own = intentFor(item.entry).scopes;
        const only = item.kind === 'permit' && own.every((x) => x.startsWith('solution:'));
        (only ? scopes : own).forEach((scope) => keep(scope, item.id));
      };
      ledger.forEach(owe);
      for (const s of st) {
        // A permit the listing shows outstanding but the ledger does not count: fail safe, it is owed all the same.
        for (const p of s.permits.filter((x) => x.state === 'outstanding')) owe({ id: `${runId}:${s.key}:${p.attempt}`, kind: 'permit', entry: s.key, attempt: p.attempt });
        if (s.state === 'suspect' && !ledger.some((x) => x.entry === s.key && x.kind === 'suspect')) owe({ id: `publish-suspect:${runId}:${s.key}#unrecorded`, kind: 'suspect', entry: s.key, attempt: 0 });
      }
      const unsent = st.filter((s) => s.state === 'unsent' || s.state === 'unresolved').map((s) => s.key);
      const outcome = admission ? 'cancelled' : open.size ? 'incomplete' : unsent.length ? 'cancelled' : 'completed';
      const coordRequests = [];
      for (const scope of scopes) {
        const c = await readCoord(scope);
        if (!c || c.group !== runId) continue;
        const obligations = open.get(scope) || [];
        coordRequests.push(rows.updateRequest('coord', c.id, c.etag, obligations.length
          ? { body: { ...c.body, obligations } }
          : { group: '', body: { ...c.body, holder: null, obligations: [] } }));
      }
      // Releasing the environment holder reopens the environment: the sentinel comes back in the same set.
      const reopen = scopes.includes(I.ENVIRONMENT_SCOPE) && !open.has(I.ENVIRONMENT_SCOPE) && (await readCoord(I.ENVIRONMENT_SCOPE) || {}).group === runId;
      if (reopen) coordRequests.push(sentinelCreate(rows));
      const next = { ...plan(), state, outcome, ...extra };
      // A closing set that loses its answer is settled by the barrier: it either moves the run row past the set's guard
      // (the set did not commit and never will; scan again under the new version) or finds the run closed at this
      // generation — which only this set can have done, since an abandon by anyone else takes the run over first.
      let answer;
      try { answer = await rows.changeSet([guardRequest(next, at), ...coordRequests]); } catch { answer = null; }
      if (!answer || answer.unreadable || (!answer.ok && !answer.failed)) {
        try {
          await barrier();
          continue;
        } catch (e) {
          if (e.code !== CODES.FENCE_LOST_AUTHORITY || e.generation !== at.gen || e.state !== state) throw e;
          const { body } = await readRun();
          closed(body, state);
          return { outcome: body.outcome, status: st, kept: [...open.keys()], unsent, recovered: true };
        }
      }
      if (answer.ok) {
        closed(next, state);
        return { outcome, status: st, kept: [...open.keys()], unsent };
      }
      const guardFailed = answer.failed && String(answer.failed.contentId) === '1';
      const now = lease();
      if (guardFailed && now && now.etag !== at.etag) continue;
      if (guardFailed) throw lostAuthority(answer.failed);
      throw runError(CODES.RUN_WRITE_REFUSED, `closing the run was refused: ${answer.status}`, { answer });
    }
    throw runError(CODES.RUN_BARRIER_FAILED, 'the run kept moving while it was closed: twenty scans in a row were overtaken');
  };
}

module.exports = { createCloser };
