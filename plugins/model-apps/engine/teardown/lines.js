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

// What is said of an app's delete that failed with `err`. The app goes with its navigation in one change set, and the SDK's error for a refused one holds the raw answer:
//   HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: --batchresponse_<id>
//   ...
//   HTTP/1.1 500 Internal Server Error
//   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
// It is said in Dataverse's own code and words, and that the same command goes on from there where a run again can get past it: a deadlock, a throttle, a failure of the
// service. `gone`: the app is gone all the same. Any other failure is said as it is.
// The app and its navigation are deleted only as they were read, so a save in between is refused with 412, for the whole request (live) or for a part of it:
//   Version conflict (412) from https://contoso.crm.dynamics.com/api/data/v9.0/$batch
//   HTTP 412 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic delete of app '/appmodules(<id>)' was rolled back: the change set reported HTTP 412
// The app is the first thing a teardown deletes, so nothing is gone then. No run names a change of the app before it deletes it, so this says that the next one takes it along.
function appDeleteFailure(err, { gone = false } = {}) {
  const { batchResults, SQL_DEADLOCK_VICTIM } = require('../transport/http-client.js'); // only a failed delete asks for them
  const raw = require('../support/err-msg.js').errMsg(err);
  if (err && !err.appDeleted && /^(?:Version conflict \(412\)|HTTP 412) from /.test(raw)) {
    return gone ? 'somebody saved or deleted it at the same moment (HTTP 412)'
      : 'somebody saved the app or its navigation after this teardown had read it, so Dataverse did not delete it (HTTP 412). Nothing was deleted. Once that change may go too, run the same command again: it reads the app again, deletes it together with that change, and goes on with the rest';
  }
  const answer = err && !err.appDeleted ? /^HTTP (\d{3}) from \S+?: ([\s\S]*)$/.exec(raw) : null;
  if (!answer) return raw;
  const batch = /^\s*--/.test(answer[2]);
  const refused = (batch ? batchResults({ body: answer[2] }) || [] : [{ status: answer[1], text: answer[2] }]).find((part) => Number(part.status) >= 400) || { status: answer[1], text: '' };
  const deadlock = SQL_DEADLOCK_VICTIM.test(refused.text);
  if (!batch && !deadlock) return raw;
  let error = {};
  try { const body = JSON.parse(refused.text.slice(refused.text.indexOf('{'))); error = body.error || body.Error || {}; } catch { /* no error record in it: the status alone is said */ }
  const status = `(HTTP ${refused.status}${typeof error.code === 'string' ? `, error ${error.code}` : ''})`;
  const again = !gone && (Number(refused.status) === 429 || Number(refused.status) >= 500) ? '. Run the same command again' : '';
  if (deadlock) return `Dataverse ended the delete in a database deadlock ${status} each time it was sent${again}`;
  return `Dataverse refused the delete ${status}${typeof error.message === 'string' ? `: ${error.message.trim().replace(/\.$/, '')}` : ''}${again}`;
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

module.exports = { cliEmit, summaryLines, appDeleteFailure, destructiveRefusal, configurationRefusal };
