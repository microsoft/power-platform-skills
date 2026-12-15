'use strict';
// The teardown's printed lines, as text: the per-step log a run's progress events make, and the closing summary of an apply. Pure —
// each line goes to the `log` the caller hands in; the command line's is stderr (scripts/teardown-model-app.js).

// Turn engine progress events into a phase-grouped, status-marked teardown log — the same shape
// build-model-app.js uses: ▶ <phase>, then per step [n/total] with ✓ (deleted) / ⊘ (not found, kept on
// purpose, or not attempted — the label says which) / ✗ (failed). A dry-run lists the same plan with a ▢
// marker. `opts.counts` accumulates totals, with skips also tallied by kind for the summary.
function cliEmit(log, opts = {}) {
  const counts = opts.counts;
  let phase = null;
  return (e) => {
    if (e.phase !== phase) { phase = e.phase; log(`\n▶ ${phase}`); }
    if (e.status === 'start') return;
    if (!opts.apply) { log(`  [${e.n}/${e.total}] ▢ ${e.label}`); return; }
    if (counts) {
      counts[e.status] = (counts[e.status] || 0) + 1;
      if (e.status === 'skip') counts[e.skip || 'not-found'] = (counts[e.skip || 'not-found'] || 0) + 1;
    }
    const glyph = e.status === 'ok' ? '✓' : e.status === 'skip' ? '⊘' : '✗';
    const tail = (e.status === 'error' || e.status === 'skip') && e.detail ? ` — ${e.detail}` : ''; // a kept guarded step's detail says why
    log(`  [${e.n}/${e.total}] ${glyph} ${e.label}${tail}`);
  };
}

// The lines that close an apply that ran (not one refused before it began): the count, then the kept publisher.
function summaryLines(spec, r, counts) {
  // A skip is one of three different facts, and the summary used to call all of them "not found" —
  // after an app-delete abort that read "0 deleted, 8 not found, 1 failed" for eight steps nobody
  // queried. `kept` (left in place on purpose: existing:true, system tables, …), `not attempted`, and the rows a conditional delete kept
  // (`protected`, `unresolved`) are shown only when non-zero, so an ordinary run reads exactly as it always did.
  const notFound = counts['not-found'] || 0;
  const extra = [['kept', 'kept'], ['not-attempted', 'not attempted'], ['protected', 'protected'], ['unresolved', 'unresolved']].filter(([k]) => counts[k]).map(([k, word]) => `, ${counts[k]} ${word}`).join('');
  const lines = [`\n${r.ok ? '✓' : '✗'} teardown ${r.ok ? 'complete' : 'finished with errors'} — ${counts.ok} deleted, ${notFound} not found, ${counts.error} failed${extra} (${counts.ok + counts.skip + counts.error} steps)`];
  // A publisher is never deleted, and no step plans one: the build reuses any publisher with the spec's prefix
  // (scripts/host/entity-provision.js provisionSolution), and other solutions may share the one it made, so nothing here can
  // tell that this app alone uses it. Said once, after the count, so the row a maker finds left behind is expected.
  // The structural profile requires solution.publisherPrefix; the guard only keeps a log line from ever throwing.
  const publisherPrefix = spec.solution && spec.solution.publisherPrefix;
  if (publisherPrefix) lines.push(`▸ the publisher with prefix '${publisherPrefix}' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it`);
  return lines;
}

// The refusal of an apply that was not authorized (--allow-destructive): the log line, and the result's errors.
function destructiveRefusal(destructive) {
  const preview = destructive.slice(0, 8).map((o) => `  • ${o.label}`);
  const more = destructive.length > preview.length ? `\n  … and ${destructive.length - preview.length} more` : '';
  return {
    line: `\n✗ refusing to delete ${destructive.length} artifact(s) without --allow-destructive:\n${preview.join('\n')}${more}\nRe-run with --allow-destructive to authorize teardown.`,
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
    log(`\n✗ ${error.message} Nothing was deleted.`);
    return { ok: false, errors: [error.message], code: error.code, retry: error.retry, ...(error.unitId ? { unitId: error.unitId } : {}), ...(error.nextStep ? { nextStep: error.nextStep } : {}) };
  }
}

module.exports = { cliEmit, summaryLines, destructiveRefusal, configurationRefusal };
