'use strict';
// What verify-model-app.js says about a verification: its usage line, the flags it takes, and the lines and result JSON it prints for a
// finished run. Pure — the command writes the lines to stderr (one write each, in this order) and hands the result to emitResult; nothing
// here reads a stream, the clock or the file system.

const VERIFY_USAGE = 'Usage: node verify-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--language-code|--languageCode <lcid>] [--workspace <dir>] [--inspect-components]';

// Every flag the command knows, and those that must carry a value (lib/dataverse-auth.js validateFlags): an unrecognised flag is dropped by
// parseArgs AND swallows the token after it, so `--workspce x` would silently verify against the default workspace and report drift the
// caller cannot explain.
const VERIFY_FLAGS = Object.freeze({
  known: Object.freeze(['env', 'spec', 'workspace', 'language-code', 'languageCode', 'inspect-components']),
  needValue: Object.freeze(['env', 'spec', 'workspace', 'language-code', 'languageCode']),
});

// The command's lines for a finished run (`report` and `components` are app.verify's answer; `warnings` the envelope's), and its result.
// Returns { ok, lines, result }: `lines` are written to stderr one by one, `result` is the JSON emitResult prints with `ok`.
function renderVerification({ report: r, components, warnings }) {
  const lines = [];
  // `detail` on a failing check: without it a READ that failed (throttling, auth expiry, a 5xx) is indistinguishable from an artifact that is
  // genuinely absent. A passing check's `note` qualifies what it proves (a same-named declared view present only as a distinct row: #845).
  for (const c of r.checks) lines.push(`  ${c.present ? '✓' : '✗'} ${c.kind}: ${c.name}${!c.present && c.detail ? ` — ${c.detail}` : ''}${c.present && c.note ? ` — ${c.note}` : ''}\n`);
  // `--inspect-components` adds its own requested checks: one that did not pass fails the run like a missing artifact. Without the flag
  // `components` is undefined and every line and field below is what it was.
  const ok = r.ok && (!components || components.ok);
  if (components) {
    lines.push(`\n${components.ok ? '✓' : '✗'} component inspection (--inspect-components)${components.summary ? `: ${components.summary.pass} passed, ${components.summary.fail} failed, ${components.summary.unverified} unverified` : ''}${components.note ? ` — ${components.note}` : ''}\n`);
    for (const p of components.problems) lines.push(`  ✗ ${p}\n`);
  }
  const componentFailure = components && !components.ok ? `, ${components.problems.length} component check${components.problems.length === 1 ? '' : 's'} not passed` : '';
  lines.push(`\n${ok ? '✓ verify PASS' : `✗ verify FAIL — ${r.missing.length} missing${componentFailure}`} (${r.checks.length - r.missing.length}/${r.checks.length} present)\n`);
  // What verify could not DECIDE is neither a pass nor a failure: listed beside the verdict, with its reason, so a green run never reads as
  // "everything the spec declares is deployed" while a label was not compared. It changes neither `ok` nor the exit status.
  const unverified = r.unverified || [];
  if (unverified.length) {
    lines.push(`⊘ ${unverified.length} check${unverified.length === 1 ? '' : 's'} could not be verified — ${unverified.length === 1 ? 'it is' : 'they are'} neither passed nor failed:\n`);
    for (const u of unverified) lines.push(`  ⊘ ${u}\n`);
  }
  // `errors` (alias of missing) lets emitResult's failure note report an accurate count; the inspection's lines join it.
  const missing = r.missing.map((m) => `${m.kind}:${m.name}${m.detail ? ` (${m.detail})` : ''}`);
  // `warnings` repeats the `WARNING:` lines printed on stderr for a caller that reads only this JSON. Like `unverified` it is left out when
  // there is none, and it changes neither `ok` nor the exit status. `components` is there only with --inspect-components.
  const componentProblems = components ? components.problems : [];
  const result = { ok, present: r.checks.length - r.missing.length, total: r.checks.length, missing, errors: components ? [...missing, ...componentProblems] : missing, ...(unverified.length ? { unverified } : {}), ...(components ? { components: { ok: components.ok, summary: components.summary, problems: componentProblems, ...(components.note ? { note: components.note } : {}) } } : {}), ...(warnings.length ? { warnings } : {}) };
  return { ok, lines, result };
}

module.exports = { VERIFY_USAGE, VERIFY_FLAGS, renderVerification };
