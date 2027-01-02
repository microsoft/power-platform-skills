'use strict';
// What verify-model-app.js says about a verification: its usage line, the flags it takes, and the lines and result JSON it prints for a
// finished run. Pure - the command hands in how a line is written (`emit`), and each line is formatted only when that writer asks for it,
// one line at a time, so the command selects its stream for a line before the line is made, as when it wrote them inline; nothing here
// reads a stream, the clock or the file system.

const VERIFY_USAGE = 'Usage: node verify-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>] [--inspect-components]';

// Every flag the command knows, and those that must carry a value (host/dataverse-auth.js validateFlags): an unrecognised flag is dropped by
// parseArgs AND swallows the token after it, so `--workspce x` would silently verify against the default workspace and report drift the
// caller cannot explain. Frozen: the command hands the validator fresh copies it may change, as it handed it an object literal.
const VERIFY_FLAGS = Object.freeze({
  known: Object.freeze(['env', 'spec', 'workspace', 'language-code', 'languageCode', 'inspect-components']),
  needValue: Object.freeze(['env', 'spec', 'workspace', 'language-code', 'languageCode']),
});

// The command's lines for a finished run (`report` and `components` are app.verify's answer; `warnings` the envelope's), and its result.
// `emit(line)` is called once per line, in order, with a function that formats that line: the writer selects its stream, then calls it, then
// writes - and only then is the next line's turn, so a line reads the answer as it is when it is written. Returns { ok, result }: `result`
// is the JSON emitResult prints with `ok`, made after the last line.
function renderVerification({ report: r, components, warnings }, emit) {
  const { verifyCounts } = require('../contract/verify-counts.js'); // here: a usage answer loads nothing it does not need
  // `detail` on a failing check: without it a READ that failed (throttling, auth expiry, a 5xx) is indistinguishable from an artifact that is
  // genuinely absent. A passing check's `note` qualifies what it proves (a same-named declared view present only as a distinct row: #845).
  // A `warning` is on a check that passes: something is not as the spec has it, and that alone fails nothing.
  for (const c of r.checks) emit(() => `  ${c.warning ? '\u26a0' : c.present ? '\u2713' : '\u2717'} ${c.kind}: ${c.name}${!c.present && c.detail ? ` \u2014 ${c.detail}` : ''}${c.present && c.note ? ` \u2014 ${c.note}` : ''}${c.warning ? ` \u2014 ${c.warning}` : ''}\n`);
  // `--inspect-components` adds its own requested checks: one that did not pass fails the run like a missing artifact. Without the flag
  // `components` is undefined and every line and field below is what it was.
  const ok = r.ok && (!components || components.ok);
  if (components) {
    emit(() => `\n${components.ok ? '\u2713' : '\u2717'} component inspection (--inspect-components)${components.summary ? `: ${components.summary.pass} passed, ${components.summary.fail} failed, ${components.summary.unverified} unverified` : ''}${components.note ? ` \u2014 ${components.note}` : ''}\n`);
    for (const p of components.problems) emit(() => `  \u2717 ${p}\n`);
  }
  const componentFailure = components && !components.ok ? `, ${components.problems.length} component check${components.problems.length === 1 ? '' : 's'} not passed` : '';
  emit(() => `\n${ok ? '\u2713 verify PASS' : `\u2717 verify FAIL \u2014 ${r.missing.length} missing${componentFailure}`} (${verifyCounts(r).text})\n`);
  // What verify could not DECIDE is neither a pass nor a failure: listed beside the verdict, with its reason, so a green run never reads as
  // "everything the spec declares is deployed" while a label was not compared. It changes neither `ok` nor the exit status.
  const unverified = r.unverified || [];
  if (unverified.length) {
    emit(() => `\u2298 ${unverified.length} check${unverified.length === 1 ? '' : 's'} could not be verified \u2014 ${unverified.length === 1 ? 'it is' : 'they are'} neither passed nor failed:\n`);
    for (const u of unverified) emit(() => `  \u2298 ${u}\n`);
  }
  // Nor is what the environment cannot host, as the last build of this workspace found: listed, as the build's own verify lists it, and not counted.
  const notHere = r.environmentSkipped || [];
  if (notHere.length) {
    emit(() => `\u2298 ${notHere.length} not available here \u2014 the last build in this workspace found that this environment cannot host business rules (run the build again if that has changed):\n`);
    for (const rule of notHere) emit(() => `  \u2298 ${rule}\n`);
  }
  // `errors` (alias of missing) lets emitResult's failure note report an accurate count; the inspection's lines join it.
  const missing = r.missing.map((m) => `${m.kind}:${m.name}${m.detail ? ` (${m.detail})` : ''}`);
  // `warnings` repeats the `WARNING:` lines printed on stderr, and after them each check's warning, for a caller that reads only this JSON. Like `unverified` it is left out when
  // there is none, and it changes neither `ok` nor the exit status. `components` is there only with --inspect-components.
  const componentProblems = components ? components.problems : [];
  const said = [...warnings, ...r.checks.filter((c) => c.warning).map((c) => `${c.kind}:${c.name} (${c.warning})`)];
  const { present, total } = verifyCounts(r);
  const result = { ok, present, total, missing, errors: components ? [...missing, ...componentProblems] : missing, ...(unverified.length ? { unverified } : {}), ...(notHere.length ? { environmentSkipped: notHere } : {}), ...(components ? { components: { ok: components.ok, summary: components.summary, problems: componentProblems, ...(components.note ? { note: components.note } : {}) } } : {}), ...(said.length ? { warnings: said } : {}) };
  return { ok, result };
}

module.exports = { VERIFY_USAGE, VERIFY_FLAGS, renderVerification };
