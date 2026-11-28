'use strict';
// The mutation gate's data and its loader. Each mutant breaks ONE rule of the run journal (engine/journal) by an edit
// found by an anchored source pattern — the exact text it replaces, which must occur exactly once in its file, so a
// mutant whose code moved fails the gate instead of silently testing nothing. Each names how it must be killed:
//   explorer    the schedule explorer (journal-schedules.test.js) reports one of these invariants;
//   tests       a hand-written test of this title (in this file) fails — only for a rule the explorer cannot model
//               (bytes, malformed rows), a liveness rule, or one that another guard masks from every schedule (the
//               comment beside it says which);
//   equivalent  no schedule can tell it apart, and why: another guard makes the broken rule unreachable. The gate
//               still runs it, and fails if anything kills it (the reason would then be wrong).
//
// Required with MA_MUTANT=<id> in the environment (`node --require <this file>`), it applies that mutant in memory as
// the module loader compiles its file: the working tree is never edited.

const fs = require('node:fs');
const path = require('node:path');

const JOURNAL = path.resolve(__dirname, '..', '..', 'journal');

const SEQUENCES = 'journal-sequences.test.js';
const DISPATCH = 'fenced-dispatch.test.js';
const CONTRACT = 'journal-contract.test.js';

const MUTANTS = [
  {
    id: 'M01', title: 'an entry is completed without its own version check (If-Match *)', file: 'run-rows.js',
    edits: [{ find: "return { request: rows.updateRequest('entry', row.id, row.etag, { body }), body };", replace: "return { request: rows.updateRequest('entry', row.id, '*', { body }), body };" }],
  },
  {
    id: 'M02', title: 'an effect is sent without its receipt', file: 'fenced-transport.js',
    edits: [{
      find: "const set = [journal.guardRequest(), completion.request, req, journal.receiptRequest(entry, attempt, target)];\n      trail({ event: 'send', entry: entry.key, attempt, method: req.method, path: target.path });\n      const { answer, lostWhy } = await sendSet(set, ['1', '2', '3', '4']);",
      replace: "const set = [journal.guardRequest(), completion.request, req];\n      trail({ event: 'send', entry: entry.key, attempt, method: req.method, path: target.path });\n      const { answer, lostWhy } = await sendSet(set, ['1', '2', '3']);",
    }],
  },
  {
    id: 'M03', title: "an effect set's guard is not conditional", file: 'fenced-transport.js',
    edits: [{ find: 'const set = [journal.guardRequest(), completion.request, req, journal.receiptRequest(entry, attempt, target)];', replace: "const set = [{ ...journal.guardRequest(), headers: { Prefer: 'return=representation' } }, completion.request, req, journal.receiptRequest(entry, attempt, target)];" }],
  },
  {
    id: 'M04', title: 'a publish is sent without its publishing mark', file: 'fenced-transport.js',
    edits: [{ find: '    await journal.beginPublish(entry, attempt);\n', replace: '    // the publishing mark is skipped\n' }],
  },
  {
    id: 'M05', title: 'a publish set refused after its publish is reported as a clean failure', file: 'fenced-transport.js',
    edits: [{ find: "throw suspect('publish-refused', { failed: answer.failed });", replace: 'await journal.endPublishing(entry, attempt); return innerAnswer(answer.failed, raw);' }],
  },
  {
    id: 'M06', title: 'a refusal before the publish erases the earlier suspicion of the entry', file: 'run-send.js',
    edits: [{ find: 'ledgerWith([], [suspectItem(entry.key, attempt)])', replace: 'ledgerWith([], suspicionOf(entry.key))' }],
  },
  {
    id: 'M07', title: "a permit's success evidence settles it without completing its entry", file: 'run-permits.js',
    edits: [{ find: "evidence: typeof evidence === 'string' ? evidence : null } };\n  const done = completionRequest(", replace: "evidence: typeof evidence === 'string' ? evidence : null } };\n  await writePermitState(p, k, body);\n  return state;\n  const done = completionRequest(" }],
  },
  {
    id: 'M08', title: "closing a run ignores the run row's obligation ledger", file: 'run-close.js',
    edits: [{ find: 'const ledger = plan().open;', replace: 'const ledger = [];' }],
  },
  {
    id: 'M09', title: 'a takeover does not check that the run is still running', file: 'run-rows.js',
    edits: [{ find: 'if (repair ? !closedIncomplete : !states.includes(body.state)) {', replace: 'if (repair ? !closedIncomplete : false) {' }],
  },
  {
    id: 'M10', title: 'a publish of everything is sealed without reading that no other run holds anything', file: 'run-rows.js',
    edits: [{ find: 'const drained = plan.scopes.includes(I.ENVIRONMENT_SCOPE) ? await drainEnvironment() : undefined;', replace: 'const drained = undefined;' }],
  },
  {
    id: 'M11', title: 'an entry is sent before the earlier stages are done', file: 'run-send.js',
    edits: [{ find: 'if (mine < 0 || earlier.length) throw runError(CODES.RUN_STAGE_WAITING,', replace: 'if (mine < 0) throw runError(CODES.RUN_STAGE_WAITING,' }],
  },
  {
    id: 'M12', title: 'the acceptance that frees the environment does not recreate the sentinel', file: 'run-permits.js',
    edits: [{ find: 'if (!rest.length && scope === I.ENVIRONMENT_SCOPE) requests.push(sentinelCreate(rows));', replace: 'if (false && !rest.length && scope === I.ENVIRONMENT_SCOPE) requests.push(sentinelCreate(rows));' }],
  },
  {
    id: 'M13', title: 'the snapshot of request bytes shares storage with the caller (Buffer.slice)', file: 'intent.js',
    edits: [{ find: 'isBytes(body) ? new Uint8Array(body) :', replace: 'isBytes(body) ? body.slice() :' }],
  },
  {
    id: 'M14', title: "a coordinator's holder column is not checked against its body", file: 'run-coordinators.js',
    edits: [{ find: "  if ((c.group || null) !== b.holder) throw unknown('coord', 'holder', { column: c.group === undefined ? null : c.group, body: b.holder });\n", replace: '' }],
  },
  // ---- the gate's own: rules judged least covered ----
  {
    id: 'X01', title: 'an outstanding permit blocks no other send', file: 'run-send.js',
    edits: [{ find: "      if (p.body.state !== 'outstanding') continue;\n      if (p.body.entry === entry.key ||", replace: "      continue;\n      if (p.body.entry === entry.key ||" }],
  },
  {
    id: 'X02', title: 'a publish is sent before the drafts it publishes are done', file: 'run-send.js',
    edits: [{ find: 'if (waiting.length) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} publishes drafts', replace: 'if (false) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} publishes drafts' }],
  },
  {
    id: 'X03', title: 'a draft the plan puts after a publish is sent before it', file: 'run-send.js',
    edits: [{ find: 'if (waiting.length) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} comes after the publish', replace: 'if (false) throw runError(CODES.FENCE_PUBLISH_WAITING, `${entry.key} comes after the publish' }],
  },
  {
    id: 'X04', title: 'a takeover does not check that each coordinator still names the run', file: 'run-rows.js',
    edits: [{ find: 'if (!c || c.group !== runId) { lease = null; throw runError(CODES.RUN_SCOPE_LOST,', replace: 'if (!c) { lease = null; throw runError(CODES.RUN_SCOPE_LOST,' }],
  },
  {
    id: 'X05', title: 'a slot value that changed since it was read is used', file: 'run-stages.js',
    edits: [{ find: 'if (values[s.name].value !== v) throw runError(CODES.RUN_SLOT_CHANGED,', replace: 'if (false) throw runError(CODES.RUN_SLOT_CHANGED,' }],
  },
  {
    id: 'X06', title: 'an entry is sent in the scope of a publish in flight or suspect', file: 'run-send.js',
    edits: [{ find: 'for (const k of hotPublishes()) {', replace: 'for (const k of []) {' }],
  },
  {
    id: 'X07', title: 'a permit already settled can be accepted', file: 'run-permits.js',
    edits: [{ find: "if (body.state !== 'outstanding') throw settled(", replace: 'if (false) throw settled(' }],
  },
  {
    id: 'X08', title: 'closing a run releases the scopes of its suspect publishes', file: 'run-close.js',
    edits: [{ find: '      ledger.forEach(owe);\n', replace: "      ledger.filter((x) => x.kind !== 'suspect').forEach(owe);\n" }],
  },
  {
    id: 'X09', title: 'a lost answer is settled without a barrier', file: 'fenced-transport.js',
    edits: [{ find: '      await journal.barrier();\n    } catch (e) {\n      if (e.code === RUN_CODES.RUN_BARRIER_UNKNOWN)', replace: '      // no barrier\n    } catch (e) {\n      if (e.code === RUN_CODES.RUN_BARRIER_UNKNOWN)' }],
  },
  {
    id: 'X10', title: 'a run reopened to repair its obligations sends anything', file: 'run-send.js',
    edits: [{ find: "if (plan().repair && !(entry.class === 'publish' && suspicionOf(entry.key).length)) {", replace: "if (false && plan().repair && !(entry.class === 'publish' && suspicionOf(entry.key).length)) {" }],
  },
  {
    id: 'X11', title: 'a resuming process numbers its publish attempt without the suspicions on the run row', file: 'run-rows.js',
    edits: [{ find: 'const nextAttempt = (key) => Math.max(attempts.get(key) || 1, ...((plan && plan.open) || [])', replace: 'const nextAttempt = (key) => Math.max(attempts.get(key) || 1, ...([])' }],
  },
];

// How each mutant must be killed (see the header). Kept apart from the edits so the table reads as the gate's claim.
const KILLS = {
  M01: {
    equivalent: 'Every entry update (completion, publishing mark and its end, acceptance) rides in a set whose first part is the '
      + "conditional update of the run row on the holder's version, and every write that changes an entry row changes that "
      + 'version in the same set. An entry that changed since its holder read it therefore fails the guard first; its own '
      + 'If-Match adds no constraint the guard does not already impose (kept as a second guard).',
  },
  M02: { explorer: ['receipt'] },
  M03: { explorer: ['authority'] },
  M04: { explorer: ['obligation'] },
  M05: { explorer: ['obligation'] },
  M06: { explorer: ['obligation'] },
  M07: { explorer: ['receipt', 'once'] },
  M08: { explorer: ['obligation'] },
  M09: {
    equivalent: 'resume() reads the run and takes it over only when it is running, and the takeover commits on the version of '
      + 'its own read, so a close must land between that read and the takeover read to matter. A close releases every scope '
      + 'no obligation keeps, and the check that each coordinator still names the run refuses then; when obligations kept '
      + 'every scope, the lease is installed on a plan that is not running and the send check (state running) refuses every '
      + 'entry, while settling evidence or accepting risk is allowed on a closed run anyway. Kept as a second guard.',
  },
  M10: { explorer: ['exclusive'] },
  M11: { explorer: ['order'] },
  M12: { explorer: ['janitor'] },
  // Bytes: the explorer sends parsed bodies and cannot change a caller's buffer while a write is paused.
  M13: { tests: [{ file: DISPATCH, title: 'raw upload bytes changed by the caller while the permit is being written are not what goes out' }] },
  // A malformed row: the protocol never writes a coordinator whose holder column disagrees with its body.
  M14: { tests: [{ file: SEQUENCES, title: 'a coordinator whose holder column is empty while its body names a run holds: it is never taken as free' }] },
  X01: { explorer: ['once'] },
  X02: { explorer: ['order'] },
  X03: { explorer: ['order'] },
  // Masked for the explorer by the takeover's state check: a running run's coordinators move only when the run closes.
  // The hand test moves a coordinator by hand, a state the protocol does not produce.
  X04: { tests: [{ file: SEQUENCES, title: 'whose coordinator moved to another run after it was read fails its set and is refused' }] },
  X05: { explorer: ['slot'] },
  // Masked for the explorer by plan order: every entry sharing a scope with a publish is ordered before it (the publish
  // waits) or after it (the entry waits), with the same scope test, so the in-flight check refuses nothing new.
  X06: { tests: [{ file: SEQUENCES, title: 'in flight or suspect holds back every later draft of its scope' }] },
  X07: { explorer: ['evidence'] },
  X08: { explorer: ['obligation'] },
  // Liveness, not safety: without the barrier the older set and the retry share one guard version, so one of them is
  // refused and nothing applies twice; the holder then refuses itself as stale. The explorer checks safety and that a
  // run can be closed; the hand tests check the holder keeps its authority and one effect.
  X09: { tests: [{ file: DISPATCH, title: 'two recoverers of one entry: the older one refuses after another process resumed the run, one effect' }] },
  X10: { explorer: ['authority'] },
  X11: { explorer: ['obligation'] },
};

const lf = (s) => s.replace(/\r\n/g, '\n');
const count = (text, find) => text.split(find).length - 1;

/** The source of `m`'s file with `m` applied; throws when an anchor does not occur exactly once. */
function applyMutant(source, m) {
  let text = lf(source);
  for (const e of m.edits) {
    const n = count(text, e.find);
    if (n !== 1) throw new Error(`mutant ${m.id}: its anchor occurs ${n} times in engine/journal/${m.file} (it must occur once): ${e.find.slice(0, 80)}`);
    text = text.replace(e.find, () => e.replace);
  }
  return text;
}

/** Every mutant's anchors against today's source: [] when each occurs exactly once. */
function anchorProblems() {
  const out = [];
  for (const m of MUTANTS) {
    try { applyMutant(fs.readFileSync(path.join(JOURNAL, m.file), 'utf8'), m); } catch (e) { out.push(e.message); }
  }
  return out;
}

if (process.env.MA_MUTANT) {
  const m = MUTANTS.find((x) => x.id === process.env.MA_MUTANT);
  if (!m) throw new Error(`no mutant ${process.env.MA_MUTANT}`);
  const target = path.join(JOURNAL, m.file).toLowerCase();
  const Module = require('node:module');
  const compile = Module.prototype._compile;
  Module.prototype._compile = function compileMutated(content, filename) {
    return compile.call(this, path.resolve(filename).toLowerCase() === target ? applyMutant(content, m) : content, filename);
  };
}

module.exports = { MUTANTS, KILLS, applyMutant, anchorProblems, JOURNAL, SEQUENCES, DISPATCH, CONTRACT };
