'use strict';
// What the build command says on its stderr as a build runs and ends: the phase-grouped step lines (cliEmit), the dry run's closing
// summary (printDryRunSummary), a --preview-push's findings (printPushPreview) and what a run plans or leaves of its command states.
// Words only: each takes the `log` (or `say`) it writes through, so the command line (scripts/build-model-app.js) and the engine's
// plan (engine/build/plan-run.js) print the same lines.
const { appUniqueName } = require('../contract/app-unique-name.js');

// Turn engine progress events into a phase-grouped, status-marked build log:
//   \u25b6 <phase>
//     [n/total] \u2713 <label>        (created)
//     [n/total] \u2298 <label>        (skipped - already exists)
//     [n/total] \u2717 <label> - err  (failed)
//     [n/total] \u2298 <label> (withheld)  (held back: not done, and the run ends incomplete)
// In a dry-run (opts.apply false) the same grouping lists the plan with a \u25a2 marker. `opts.counts`
// (optional) accumulates ok/skip/error totals so the caller can print a closing summary.
function cliEmit(log, opts = {}) {
  const counts = opts.counts;
  let phase = null;
  return (e) => {
    if (e.phase !== phase) { phase = e.phase; log(`\n\u25b6 ${phase}`); }
    if (e.status === 'start') return; // header only; the terminal event prints the status line
    if (!opts.apply) {
      // #559: the dry run now resolves each item against the live environment, so say which way it
      // will go. A glyph alone cannot carry three states, and an unresolved one must not look like
      // either decision - so name it.
      if (e.status === 'warn') { log(`  \u26a0 ${e.label}`); return; }
      const mark = e.state === 'create' ? '+ create' : e.state === 'reuse' ? '= reuse ' : e.state === 'unknown' ? '? unknown' : '\u25a2';
      const why = e.state === 'unknown' && e.stateWhy ? ` \u2014 ${e.stateWhy}` : '';
      log(`  [${e.n}/${e.total}] ${mark} ${e.label}${why}`);
      return;
    }
    if (counts) {
      // A step taken up again later in its phase keeps its number and names the outcome it replaces (`replaces`: a status reason its table's
      // lag deferred, then retried - makeRunner, entity-provision.js), so the summary counts each step once, by the outcome it ended with.
      if (e.replaces && counts[e.replaces] > 0) counts[e.replaces] -= 1;
      counts[e.status] = (counts[e.status] || 0) + 1;
    }
    const glyph = e.status === 'ok' ? '\u2713' : e.status === 'skip' || e.status === 'withheld' ? '\u2298' : '\u2717';
    const tail = e.status === 'error' ? ` \u2014 ${e.detail || ''}` : '';
    log(`  [${e.n}/${e.total}] ${glyph} ${e.label}${tail}`);
  };
}

const UNLESS_FINISHED = ' An earlier run in this workspace created it and stopped before its first publish was confirmed. The apply needs no flag only while the app holds exactly what that run made (its name, texts, icon, navigation and components, saved and published, with the role access and settings that run gave it) and this spec keeps every entry of its navigation.';

// #559: a dry run's whole purpose is to say what an apply would DO, so summarise the decision
// rather than only listing the spec back. `unknown` is counted separately and never folded into
// either real decision - an unresolved probe is missing information, not a verdict. Within it, an item
// the environment ANSWERED and the answer is "this would stop the build" (`wouldHalt`: a view filter
// label that names no option) is a verdict too, so it is not counted as unreadable.
// `changedOnlyPlan()`: whether this is the plan of a --changed-only run (the closing line then names what --changed-only may still find),
// asked only when that line refuses (a caller's `deps.changedOnlyPlan` is read there and nowhere else).
// `unconfirmed`: the app that exists is one whose create this workspace holds as not confirmed, which an apply finishes unasked unless somebody changed it since (features/app/unfinished-app.js).
function printDryRunSummary(r, spec, opts, changedOnlyPlan, log, unconfirmed = false) {
  if (!(r && r.dryRun && Array.isArray(r.planItems))) return;
  const n = (s) => r.planItems.filter((p) => p.state === s).length;
  const unprobed = r.planItems.filter((p) => !p.state && !p.op).length;
  const wouldHalt = r.planItems.filter((p) => p.state === 'unknown' && p.wouldHalt).length;
  // An exact Main-form list's removal (`op`, sdk-build.js) is not an artifact the live plan probes: it is counted on its own, never as "not probed".
  const removals = r.planItems.filter((p) => p.op && p.destructive).length;
  const removing = removals ? `${removals} would take Main forms out of the app (--allow-destructive)` : '';
  const unreadable = n('unknown') - wouldHalt;
  const parts = [`${n('create')} to create`, `${n('reuse')} already present`];
  if (unreadable) parts.push(`${unreadable} could not be read`);
  if (wouldHalt) parts.push(`${wouldHalt} would stop the build`);
  if (unprobed) parts.push(`${unprobed} not probed`);
  if (removing) parts.push(removing);
  // A dry run does not invite an apply that would stop: a step marked to stop the build (the spec-only summary counts those too: with no live probe the navigation check can still refuse a spec), or the collision gate above, which refuses an unattended apply of an app that exists without --allow-destructive - a flag an unattended caller must not add on its own, so the remedy is named here, before the apply.
  const refusal = opts.nonInteractive === true && opts.allowDestructive !== true && r.appExists === true ? `An unattended apply (--non-interactive) ${unconfirmed ? 'may' : 'will'} refuse${changedOnlyPlan() ? ' unless --changed-only finds that only page content changed (that fast apply does not run this check)' : ''}: app '${appUniqueName(spec)}' already exists, and updating it needs --allow-destructive.${unconfirmed ? UNLESS_FINISHED : ''} Pass that flag only when the maker has approved updating this app, or run the apply interactively.` : '';
  const closing = wouldHalt ? `Fix the steps marked ? above, then re-run with --apply to execute.${refusal ? ` ${refusal}` : ''}` : refusal || 'Re-run with --apply to execute.';
  log(r.livePlan
    ? `\n\u25a2 dry run \u2014 ${parts.join(', ')} (${r.planItems.length} steps). ${closing}`
    : `\n\u25a2 dry run \u2014 ${r.planItems.length} steps, spec-only (no live probe; --no-live-plan)${wouldHalt ? `, ${wouldHalt} would stop the build` : ''}${removing ? `, ${removing}` : ''}. ${closing}`);
  if (r.pushPreview) printPushPreview(r.pushPreview, log);
  if (r.commandStatePlan) printCommandStatePlan(r.commandStatePlan, log);
}

// What `--preview-push` found (host/push-preview.js runPushPreview's result), printed under the dry-run summary.
// Codes, keys, counts and the helper's own fixed words only: a refusal or a warning carries no SDK message in the
// result (it can quote a record value), and a failure's `error` is already reduced to its code, HTTP status and
// fixed words (readonly-operations.js findingOf). Every item the preview did not answer is printed, by its reason,
// and a preview that did not answer them all says so - it must never read as covering the plan when it does not.
// commandStates, as a dry run plans them (sdk-build.js planCommandStatesForDryRun): each row's stored and declared flags, and every exact
// --authorize token an apply would need - a row token for each change, and a table token for each table the apply publishes.
function printCommandStatePlan(plan, log) {
  if (plan.status !== 'planned') {
    log(`\n\u25a2 command states \u2014 ${plan.status}: ${plan.reason}`);
    return;
  }
  const changes = plan.rows.filter((row) => row.approval);
  log(`\n\u25a2 command states \u2014 ${plan.rows.length} row(s), ${changes.length} to change, ${plan.tables.length} table(s) to publish (an apply needs --publish)`);
  for (const row of plan.rows) {
    log(`  ${row.approval ? '~' : '='} ${row.description}${row.approval ? `\n      --authorize ${row.approval}${row.approved ? ' (given)' : ''}` : ' (no change)'}`);
  }
  for (const table of plan.tables) {
    log(`  publish table ${table.entity}: publishes ALL saved customizations on it (anyone's), not only these buttons\n      --authorize ${table.token}${table.approved ? ' (given)' : ''}`);
  }
}

// The business rules an apply left out (result.skipped.rulesLeftOut, business-rule-values.js), each with why and what to do: the app is complete but for them.
function printRulesLeftOut(skipped, log) {
  const left = (skipped && skipped.rulesLeftOut) || [];
  if (!left.length) return;
  log(`\n\u26a0 ${left.length === 1 ? '1 business rule was' : `${left.length} business rules were`} left out${left.some((x) => x.off) ? ' or switched off' : ''}:`);
  for (const { rule, why } of left) log(`  \u2298 ${rule.replace('|', ': ')} \u2014 ${why}`);
}

// commandStates after an apply: each row's outcome and its history, worded from the row's facts (engine/features/commands/command-state-run.js ROW_MESSAGES), and each
// declared table's publication, in fixed words.
function printCommandStateResult(states, log) {
  const { ROW_MESSAGES } = require('../features/commands/command-state-run.js');
  for (const row of states.rows || []) {
    log(`  ${ROW_MESSAGES.resultLine(row)}`);
  }
  for (const table of states.publication || []) {
    log(`  command-state table ${table.entity}: publication ${table.outcome}${table.reason ? ` (${table.reason})` : ''}`);
  }
}

// What a halt leaves of the command states (sdk-build.js runSdkBuildAttempt: not enumerable, so never in a serialized error or the journal):
// moved onto the halt this run reports when that is another error, then said - which rows were written, and which tables are saved and not
// published. The halt's own code, message and retry policy are left as they are. An approval halt's exact --authorize tokens are not in its
// message, which the build journal stores; they ride on it as `approvalDisplay` (engine/features/commands/command-state-run.js withApprovalDisplay) and are said
// here, to the console only.
function reportCommandStatesOfHalt(err, halted, say) {
  if (!err || typeof err !== 'object') return;
  const display = err.approvalDisplay || (halted && typeof halted === 'object' ? halted.approvalDisplay : undefined);
  if (display) say(display);
  const states = err.commandStates;
  const publication = err.commandStatePublicationError;
  if (!states && !publication) return;
  if (halted && typeof halted === 'object' && halted !== err) {
    try {
      if (states) Object.defineProperty(halted, 'commandStates', { value: states, enumerable: false, configurable: true, writable: true });
      if (publication) Object.defineProperty(halted, 'commandStatePublicationError', { value: publication, enumerable: false, configurable: true, writable: true });
    } catch { /* a frozen halt carries nothing; the lines below still say it */ }
  }
  if (states) printCommandStateResult(states, say);
  if (publication) say(`${publication.code}: ${publication.message}`);
}

const PREVIEW_REASON_WORDS = Object.freeze({
  noTypedTarget: 'the build has no typed change for it to preview',
  livePlanUnknown: 'its live state could not be read',
  notInBatch: 'the batch preview did not answer it (no local edit), so it was not previewed',
});
function printPushPreview(p, log) {
  const codes = (list) => (list || []).map((f) => (f && f.code) || '?').join(', ');
  const s = p.summary;
  log(s
    ? `\n\u25a2 push preview \u2014 ${s.ready || 0} ready, ${s.refused || 0} refused, ${s.unknown || 0} unknown, ${s.requiresSchema || 0} schema step(s), ${s.notPrepared || 0} not prepared, ${s.notEvaluated || 0} not evaluated`
    : '\n\u25a2 push preview');
  for (const pv of p.previews || []) {
    if (pv.outcome === 'ready') continue;
    const found = [codes(pv.refusals) && `refused: ${codes(pv.refusals)}`, codes(pv.warnings) && `warnings: ${codes(pv.warnings)}`].filter(Boolean).join('; ');
    log(`  ? ${pv.key} \u2014 ${pv.outcome}${found ? ` (${found})` : ''}`);
  }
  for (const np of p.notPrepared || []) {
    log(`  ? ${np.key} \u2014 not prepared: ${np.code || 'PREVIEW_FAILED'}${np.statusCode ? ` (HTTP ${np.statusCode})` : ''}${np.message ? ` \u2014 ${np.message}` : ''}`);
  }
  for (const ne of p.notEvaluated || []) {
    log(`  ? ${ne.key} \u2014 not evaluated: ${ne.reason}${PREVIEW_REASON_WORDS[ne.reason] ? ` (${PREVIEW_REASON_WORDS[ne.reason]})` : ''}`);
  }
  if (p.error) log(`  \u2717 push preview failed: ${p.error.code || 'PREVIEW_FAILED'}${p.error.statusCode ? ` (HTTP ${p.error.statusCode})` : ''}${p.error.message ? ` \u2014 ${p.error.message}` : ''}`);
  if (p.writeAttempts > 0) log(`  \u2717 ${p.writeAttempts} write request(s) were attempted and refused before sending: this preview is not trustworthy`);
  if (p.allEvaluated !== true) log('  the preview did not evaluate every planned change; see the items above');
  if (p.disclaimer) log(`  ${p.disclaimer}`);
}

module.exports = { cliEmit, printDryRunSummary, printPushPreview, printCommandStatePlan, printCommandStateResult, printRulesLeftOut, reportCommandStatesOfHalt, PREVIEW_REASON_WORDS };
