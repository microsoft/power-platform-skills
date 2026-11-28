'use strict';
// What may be sent, and the publishing mark: the dispatch rules of a run journal, split from run-rows.js so the
// order and obligation checks sit in one place. The journal passes in its state as accessors; `plan()` is the run
// row as this holder last saw it (its ledger included).

const I = require('./intent.js');
const { CODES, runError, scopesConflict, etagOfPart } = require('./run-plan.js');

function createSendRules({ rows, entryRows, permitRows, plan, requireLease, guarded, guardRequest, refreshEntry, phaseOf, ledgerWith, suspectItem, suspicionOf }) {
  const runId = () => plan().runId;
  /**
   * Before a publish set is sent: its entry's own conditional write → `publishing` (this attempt), behind the guard, and
   * in the same set the attempt's suspicion on the run row's ledger. An entry found `publishing` without being done is
   * suspect whoever finds it — the publish may have run in a set that then failed — so suspicion needs no record by the
   * process that saw the failure (it may have died first). Each attempt has its own item: a later attempt never takes
   * over an earlier one's mark, so an earlier suspicion is not lost when a repair is refused before its own publish.
   */
  async function beginPublish(entry, attempt) {
    const row = entryRows.get(entry.key);
    if (row.body.phase === 'publishing' && row.body.publishing.attempt === attempt) return;
    const body = { ...row.body, phase: 'publishing', publishing: { attempt, generation: requireLease().gen } };
    try {
      const parts = await guarded([rows.updateRequest('entry', row.id, row.etag, { body })], ledgerWith([suspectItem(entry.key, attempt)]), {
        probe: async () => { const now = await refreshEntry(entry.key); return now.phase === 'publishing' && now.publishing.attempt === attempt; },
      });
      if (parts) entryRows.set(entry.key, { id: row.id, etag: etagOfPart(parts[0]) || row.etag, body });
    } catch (e) {
      if (e.code === CODES.RUN_WRITE_REFUSED && e.contentId === '2') {
        const now = await refreshEntry(entry.key);
        if (now.phase === 'done') throw runError(CODES.FENCE_ENTRY_DONE, `${entry.key} is already done`, { entryKey: entry.key });
      }
      throw e;
    }
  }
  /**
   * After a framed refusal at a part before the publish (this attempt's publish provably never started), the holder
   * returns the entry from `publishing` to `begun` behind its guard and clears THIS attempt's suspicion only. An
   * earlier attempt's suspicion stays on the ledger until a re-publish succeeds or the maker accepts it.
   */
  async function endPublishing(entry, attempt) {
    // Read the row first: a refusal at the completion may mean another sender moved it (done, or already reverted).
    await refreshEntry(entry.key);
    const row = entryRows.get(entry.key);
    if (row.body.phase === 'done') throw runError(CODES.FENCE_ENTRY_DONE, `${entry.key} is already done`, { entryKey: entry.key });
    if (row.body.phase !== 'publishing' || row.body.publishing.attempt !== attempt) return;
    const { publishing, ...rest } = row.body;
    const body = { ...rest, phase: 'begun' };
    const parts = await guarded([rows.updateRequest('entry', row.id, row.etag, { body })], ledgerWith([], [suspectItem(entry.key, attempt)]), { probe: async () => (await refreshEntry(entry.key)).phase === 'begun' });
    if (parts) entryRows.set(entry.key, { id: row.id, etag: etagOfPart(parts[0]) || row.etag, body });
  }
  /** The guard of a publish set: a success clears every suspicion of its entry, the earlier attempts' included. */
  function publishGuard(entry) {
    const body = ledgerWith([], suspicionOf(entry.key));
    return { request: guardRequest(body), body };
  }
  /** Publish entries in flight or suspect: on the ledger, or marked `publishing` and not accepted. */
  const hotPublishes = () => new Set([
    ...plan().open.filter((x) => x.kind === 'suspect').map((x) => x.entry),
    ...[...entryRows].filter(([, r]) => r.body.phase === 'publishing' && !r.body.accepted).map(([k]) => k),
  ]);

  /**
   * May `entry` be sent now? Not when the journal is unsettled or not sealed; not when its stage is unresolved; not
   * when it is done; not while an outstanding permit conflicts with it (its own retry included); a publish not until
   * every draft it depends on is done; no entry of a scope while a publish of that scope is in flight or suspect; no
   * entry before every entry of the stages before its own is done; and a draft the plan puts after a publish of its
   * scope not before that publish is done. Order is enforced here, at every send, not left to the caller's order.
   */
  function checkSendable(entry) {
    requireLease();
    if (plan().state !== 'running') throw runError(CODES.RUN_NOT_SEALED, `run ${runId()} is ${plan().state}; nothing is sent before its admission is sealed`);
    if (plan().repair && !(entry.class === 'publish' && suspicionOf(entry.key).length)) {
      throw runError(CODES.RUN_REPAIR_ONLY, `run ${runId()} was reopened to repair its obligations only; ${entry.key} is not a re-publish of a suspect scope`, { entryKey: entry.key });
    }
    if (entry.unresolved) throw runError(CODES.FENCE_STAGE_UNRESOLVED, `${entry.key} is in stage ${entry.stage}, whose slots are not resolved yet`, { entryKey: entry.key, stage: entry.stage });
    const phase = phaseOf(entry.key);
    if (!phase) throw runError(CODES.RUN_MANIFEST_MISMATCH, `entry ${entry.key} has no row in this run`, { entryKey: entry.key });
    if (phase === 'done') throw runError(CODES.FENCE_ENTRY_DONE, `${entry.key} is already done; a second send would duplicate it`, { entryKey: entry.key });
    for (const p of permitRows.values()) {
      if (p.body.state !== 'outstanding') continue;
      if (p.body.entry === entry.key || scopesConflict(p.body.scopes, entry.scopes)) {
        throw runError(CODES.FENCE_PERMIT_OUTSTANDING, `${entry.key} conflicts with the outstanding permit of ${p.body.entry} #${p.body.attempt}: its effect is unknown, so nothing that could meet it is sent until it is settled or its risk accepted`, { entryKey: entry.key, permit: { entry: p.body.entry, attempt: p.body.attempt } });
      }
    }
    const settled = (k) => phaseOf(k) === 'done' || Boolean(entryRows.get(k) && entryRows.get(k).body.accepted);
    if (entry.class === 'publish') {
      const waiting = entry.deps.filter((k) => !settled(k));
      if (waiting.length) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} publishes drafts that are not done yet (${waiting.join(', ')}); it is not sent before them`, { entryKey: entry.key, waiting });
    }
    for (const k of hotPublishes()) {
      if (k === entry.key) continue;
      const pub = entryRows.get(k).body.intent;
      if (pub.scopes.includes(I.ENVIRONMENT_SCOPE) || scopesConflict(pub.scopes, entry.scopes) && pub.scopes.some((s) => !s.startsWith('solution:') && entry.scopes.includes(s))) {
        throw runError(CODES.FENCE_PUBLISH_IN_FLIGHT, `${entry.key} is in the scope of ${k}, a publish in flight or suspect; it is not sent until that publish is done`, { entryKey: entry.key, publish: k });
      }
    }
    const stages = plan().stages.map((s) => s.name);
    const mine = stages.indexOf(entry.stage);
    const earlier = [...entryRows].filter(([, r]) => stages.indexOf(r.body.intent.stage) < mine).map(([k]) => k).filter((k) => !settled(k));
    if (mine < 0 || earlier.length) throw runError(CODES.RUN_STAGE_WAITING, `${entry.key} is in stage ${entry.stage}; the entries of the stages before it (${earlier.join(', ')}) are not done`, { entryKey: entry.key, stage: entry.stage, waiting: earlier });
    if (entry.class !== 'publish') {
      const waiting = entry.deps.filter((k) => !settled(k));
      if (waiting.length) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} comes after the publish ${waiting.join(', ')} in its plan; sent first it would be what that publish carries, so it waits for it`, { entryKey: entry.key, waiting });
    }
  }


  return { beginPublish, endPublishing, publishGuard, checkSendable };
}

module.exports = { createSendRules };
