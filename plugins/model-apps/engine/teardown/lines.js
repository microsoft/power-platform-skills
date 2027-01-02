'use strict';
// The teardown's printed lines, as text: the per-step log a run's progress events make, and the closing summary of an apply. Pure -
// each line goes to the `log` the caller hands in; the command line's is stderr (scripts/teardown-model-app.js).

// Turn engine progress events into a phase-grouped, status-marked teardown log - the same shape
// build-model-app.js uses: \u25b6 <phase>, then per step [n/total] with \u2713 (deleted) / \u2298 (not found, kept on
// purpose, or not attempted - the label says which) / \u2717 (failed). A dry-run lists the same plan with a \u25a2
// marker. `opts.counts` accumulates totals, with skips also tallied by kind for the summary.
function cliEmit(log, opts = {}) {
  const counts = opts.counts;
  let phase = null;
  return (e) => {
    if (e.phase !== phase) { phase = e.phase; log(`\n\u25b6 ${phase}`); }
    if (e.status === 'start') return;
    if (!opts.apply) { log(`  [${e.n}/${e.total}] \u25a2 ${e.label}`); return; }
    if (counts) {
      counts[e.status] = (counts[e.status] || 0) + 1;
      if (e.status === 'skip') counts[e.skip || 'not-found'] = (counts[e.skip || 'not-found'] || 0) + 1;
    }
    const glyph = e.status === 'ok' ? '\u2713' : e.status === 'skip' ? '\u2298' : '\u2717';
    const tail = (e.status === 'error' || e.status === 'skip') && e.detail ? ` \u2014 ${e.detail}` : ''; // a kept guarded step's detail says why
    log(`  [${e.n}/${e.total}] ${glyph} ${e.label}${tail}`);
  };
}

// The lines that close an apply that ran (not one refused before it began): the count, then the kept publisher.
function summaryLines(spec, r, counts) {
  // A skip is one of three different facts, and the summary used to call all of them "not found" -
  // after an app-delete abort that read "0 deleted, 8 not found, 1 failed" for eight steps nobody
  // queried. `kept` (left in place on purpose: existing:true, system tables, ...), `not attempted`, and the rows a conditional delete kept
  // (`protected`, `unresolved`) are shown only when non-zero, so an ordinary run reads exactly as it always did.
  const notFound = counts['not-found'] || 0;
  const extra = [['kept', 'kept'], ['not-attempted', 'not attempted'], ['protected', 'protected'], ['unresolved', 'unresolved']].filter(([k]) => counts[k]).map(([k, word]) => `, ${counts[k]} ${word}`).join('');
  const lines = [`\n${r.ok ? '\u2713' : '\u2717'} teardown ${r.ok ? 'complete' : 'finished with errors'} \u2014 ${counts.ok} deleted, ${notFound} not found, ${counts.error} failed${extra} (${counts.ok + counts.skip + counts.error} steps)`];
  // A publisher is never deleted, and no step plans one: the build reuses any publisher with the spec's prefix
  // (scripts/host/entity-provision.js provisionSolution), and other solutions may share the one it made, so nothing here can
  // tell that this app alone uses it. Said once, after the count, so the row a maker finds left behind is expected.
  // The structural profile requires solution.publisherPrefix; the guard only keeps a log line from ever throwing.
  const publisherPrefix = spec.solution && spec.solution.publisherPrefix;
  if (publisherPrefix) lines.push(`\u25b8 the publisher with prefix '${publisherPrefix}' is kept: teardown never deletes a publisher, which other solutions may share \u2014 delete it in Power Apps (Solutions \u2192 Publishers) once nothing uses it`);
  return lines;
}

// What the maker can approve (ownership.js): the parts of which it is not known whether this app's build made them, each with what goes with it, and how to say which.
function offerLines({ lines, digest }) {
  return ['\n? It is not known whether this app\u2019s build made what follows. Look at each part: what is deleted can not be brought back.',
    ...lines.map((line) => `  ${line}`),
    `\u25b8 To delete those you choose, run the teardown with --apply --allow-destructive --delete-unproved <id>,<id> --approve ${digest}`,
    `\u25b8 To keep all of them: --apply --allow-destructive --approve ${digest}. What they use stays too; the app goes.`];
}

// What follows a preview's steps: what no read can show, once, when a table of the spec goes, and what the maker can approve. Of an apply only the second.
function previewNotes(spec, result) {
  const { ok, dryRun, plan } = result;
  const offer = Object.hasOwn(result, 'offer') ? result.offer : null; // as its own property only: the name is one that a send's identity travels under (gates/write-root.js)
  const goes = (entity) => entity.existing !== true && plan.some((line) => line.startsWith(`table ${entity.schemaName}`) && !line.includes('(kept'));
  const unseen = ok && dryRun && plan && (spec.entities || []).some(goes)
    ? ['\n\u25b8 Personal views and charts of other people can not be seen from here: one that uses a deleted table stops working.'] : [];
  return [...unseen, ...(offer ? offerLines(offer) : [])];
}

// The refusal of an apply that was not authorized (--allow-destructive): the log line, and the result's errors.
function destructiveRefusal(destructive) {
  const preview = destructive.slice(0, 8).map((o) => `  \u2022 ${o.label}`);
  const more = destructive.length > preview.length ? `\n  \u2026 and ${destructive.length - preview.length} more` : '';
  return {
    line: `\n\u2717 refusing to delete ${destructive.length} artifact(s) without --allow-destructive:\n${preview.join('\n')}${more}\nRe-run with --allow-destructive to authorize teardown.`,
    result: { ok: false, errors: [`teardown of ${destructive.length} artifact(s) requires --allow-destructive`, ...destructive.slice(0, 8).map((o) => o.label)] },
  };
}

// The refusal of a teardown whose workspace holds configuration create evidence (`check` throws it: scripts/host/configuration-create-guard.js
// assertTeardownClear on the command line), as the structured result the command line emits: the stop code, `retry` (never), and the
// unit and next step when the halt names them, its line said through `log`. Null when the workspace is clear. Any other error is not a
// verdict about the receipt and is thrown as it is.
function configurationRefusal(check, log) {
  try {
    check();
    return null;
  } catch (error) {
    if (!error || typeof error.code !== 'string' || !error.code.startsWith('configuration-create-')) throw error;
    log(`\n\u2717 ${error.message} Nothing was deleted.`);
    return { ok: false, errors: [error.message], code: error.code, retry: error.retry, ...(error.unitId ? { unitId: error.unitId } : {}), ...(error.nextStep ? { nextStep: error.nextStep } : {}) };
  }
}

module.exports = { cliEmit, previewNotes, summaryLines, destructiveRefusal, configurationRefusal };
