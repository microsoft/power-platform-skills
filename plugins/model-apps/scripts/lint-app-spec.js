#!/usr/bin/env node
'use strict';
// lint-app-spec: validate and lint an App Spec WITHOUT touching an environment.
//
// WHY this exists (#560): `validateAppSpec` (the hard schema/deploy gate) and `lintAppSpec` (the
// authoring guardrails) were library exports with no entry point, and `build-model-app.js` has no
// lint-only flag. A headless author - a CI job, or an agent authoring a spec outside the interactive
// skill flow - had to reach in with `node -e "require('./lib/spec-lint.js')..."`, which is both
// undiscoverable and easy to get wrong (it is the MIGRATED spec that must be validated, not the
// file as written; see below).
//
// This runs the gates a build runs on load, plus the authoring guardrails:
//   1. migrateAppSpec  - upgrade a legacy spec to schemaVersion 2 (mints page keys, rewrites
//                        name-refs). Skipping it lints a shape the build never sees.
//   2. validateAppSpec - the hard gate. Its errors are what `--apply` refuses on.
//   3. lintAppSpec     - advisory guardrails: errors AND warnings. NOTE: `build-model-app.js` does
//                        NOT run this; it migrates and validates only. The `lint:` findings here
//                        are therefore ADDITIONAL to what the builder reports, which is the point -
//                        the skill's plan gate is where they are meant to be caught.
//
// Exit codes: 0 when there are no errors from either step (warnings alone do not fail, so a CI job
// can gate on correctness without being blocked by advice), 1 otherwise. `--strict` also fails on
// warnings, for a pipeline that wants them treated as errors - which includes the warning for an unknown key on a view or one of its
// filters (a misspelled `filters` would otherwise be built without its filter, #799).
//
// `--profile` selects validateAppSpec's strictness and DEFAULTS TO `plan`, not `deploy`. The deploy
// profile requires every generative page to be IMPLEMENTED (`source.kind: 'tsx'` with a codeFile),
// which a spec legitimately lacks until generate-pages runs - and that is exactly when the
// authoring flow invokes this. `plan` relaxes only that; it does NOT relax any other rule (a
// persona job still requires `privileges[]` under every profile). Pass `--profile deploy` to gate
// a final, deployable spec.
//
// Usage:
//   node lint-app-spec.js --spec @<app-folder>/app-spec.json
//                         [--profile design|plan|deploy|structural] [--strict] [--json]

const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg, emitResult } = require('./host/dataverse-auth.js');
const { VALIDATION_PROFILES, facts } = require('./host/app-spec.js');
const { lazyFunctions } = require('../engine/support/lazy-functions.js'); const { lintReport } = lazyFunctions(() => require('../engine/features/app/lint-report.js'));
const { appSourceFileErrors } = lazyFunctions(() => require('./host/content-hash.js'));
// The engine's operation is the one entry point; this script parses the command line, runs `spec.lint` and prints the report - as text the tool composes (composedJson, composedText: a spec's value quoted in a message loses a credential's shape, a member named as a credential its value).
const { createNodeEngine, heldRequest, rethrow } = require('./host/engine-node-core.js'); const { composedJson, composedText } = require('./host/output-redaction.js');

const USAGE = 'Usage: node lint-app-spec.js --spec @<path-to-app-spec.json> [--profile design|plan|deploy|structural] [--strict] [--json]';

// Pure core: spec in, report out. Exported so tests can assert the contract without spawning a process or writing fixture files
// to disk. The report itself is the engine's (engine/features/app/lint-report.js, the `spec.lint` operation); this binds it to
// what Node knows - this plugin's version and Node's URL parser (host/app-spec.js facts) and the app folder on disk
// (host/content-hash.js) - synchronously, as callers of this function have always had it.
//
// `profile` defaults to `plan`, not `deploy`; see the report module for why, and for why an empty value is refused.
function lintSpec(rawSpec, opts) {
  return lintReport(rawSpec, opts, { facts, appSourceFileErrors });
}
async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));

  // Every usage error below must still be readable by the DOCUMENTED caller, which invokes this
  // with `--json` and parses stdout (authoring-flow.md, app-builder/SKILL.md). emitResult writes a
  // bare Error to stderr only, leaving stdout empty - and `JSON.parse('')` throws, so an agent
  // following the documented flow gets a crash instead of the usage message. Emit the same shape
  // the success path does when --json was asked for.
  const wantsJson = flags.json === true || flags.json === 'true';
  const usageError = (message) => {
    if (wantsJson) {
      process.stdout.write(composedJson({ ok: false, profile: null, errors: [`usage: ${message}`], warnings: [] }) + '\n');
      process.stderr.write(composedText(message) + '\n');
      process.exitCode = 1;
      return undefined;
    }
    return emitResult(false, new Error(message));
  };

  // `--help` is not "unknown" - it is a request this tool simply answers with its usage. Rejecting
  // it reads as though the tool is broken, and the sibling CLIs in this directory (capture-fixture,
  // generate-page-manifest) both honour it.
  if (flags.help === true || flags.h === true) {
    process.stdout.write(USAGE + '\n');
    process.exitCode = 0;
    return;
  }

  // Unknown flags are a USAGE ERROR, not something to ignore. parseArgs accepts any `--name`, so a
  // typo (`--profle deploy`) would otherwise be dropped and the command would run the DEFAULT plan
  // profile while exiting 0 - a CI job reporting success for a gate it never applied.
  //
  // This check, and the value-less-flag check that used to sit below it, now come from the shared
  // validateFlags so every CLI in this directory enforces the same contract; the bespoke copy that
  // lived here only ever protected this one command.
  const flagError = validateFlags(process.argv.slice(2), {
    known: ['spec', 'profile', 'strict', 'json', 'help', 'h'],
    needValue: ['spec', 'profile'],
    // Keep the specific guidance the bespoke checks carried: a bare `--profile` is a caller who
    // asked for a gate and did not say which, and naming the four valid profiles is the difference
    // between a one-line fix and a trip to the docs.
    hints: { spec: 'a path to the App Spec JSON', profile: `one of: ${VALIDATION_PROFILES.join(', ')}` },
  });
  if (flagError) {
    return usageError(`${flagError}\n${USAGE}`);
  }
  // A positional argument is equally suspect: `--spec` is the only way to name the file. But the
  // overwhelmingly likely cause on Windows is an UNQUOTED path containing spaces - the documented
  // flow passes an absolute path, and `C:\Users\x\OneDrive - Contoso\app-spec.json` splits into a
  // truncated `--spec` plus stray tokens. Naming what `--spec` actually parsed to points straight
  // at the cause; a bare "the spec is named with --spec" points away from it, because the caller
  // did exactly that.
  if (positional.length > 0) {
    const parsed = typeof flags.spec === 'string' ? ` --spec was parsed as '${flags.spec}'` : '';
    const hint = parsed
      ? `${parsed} \u2014 if the path contains spaces, quote it: --spec "@C:\\path with spaces\\app-spec.json"`
      : ' \u2014 the spec is named with --spec';
    return usageError(`unexpected argument(s): ${positional.join(', ')}${hint}\n${USAGE}`);
  }

  // validateFlags has already rejected a bare `--spec` / `--profile` and the `--flag=` empty form,
  // so anything still present here is a non-empty string.
  const isOn = (v) => v === true || v === 'true';
  const specArg = flags.spec;
  if (specArg === undefined) return usageError(USAGE);

  // Parsed into a request held in a holder the host opens at the call (host/engine-node-core.js heldRequest): no frame here holds a copy beside the engine's.
  let request;
  try {
    request = heldRequest({ op: 'spec.lint', input: { spec: readJsonArg(specArg.startsWith('@') ? specArg : '@' + specArg),
      profile: flags.profile, appDir: path.dirname(path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg)) } });
  } catch (err) {
    // A spec that is not readable/parseable is the single most common "why did nothing happen"
    // failure, so name the file and the parser's own message rather than a generic gate error.
    // Routed through usageError for the same reason as the flag checks: the documented caller reads
    // stdout as JSON, and an empty stdout throws in JSON.parse instead of reporting this message.
    return usageError(`could not read spec ${specArg}: ${err.message}`);
  }

  const envelope = await createNodeEngine({ env: process.env }).run(request);
  if (!envelope.ok) rethrow(envelope);
  const report = envelope.result;
  const strict = isOn(flags.strict);
  const failed = !report.ok || (strict && report.warnings.length > 0);

  if (isOn(flags.json)) {
    // Deliberately NOT emitResult: its structured-failure branch reports
    // "Operation completed with N error(s)" off `payload.errors`, which for a warnings-only
    // `--strict` failure prints "0 error(s)" next to a non-zero exit - and the payload's own `ok`
    // must describe the COMMAND's outcome, not just whether errors were found.
    process.stdout.write(composedJson({ ...report, ok: !failed }) + '\n');
    if (failed) {
      process.stderr.write(
        report.errors.length > 0
          ? `app spec has ${report.errors.length} error(s); see stdout JSON\n`
          : `app spec has ${report.warnings.length} warning(s) and --strict was set; see stdout JSON\n`
      );
    }
    // Set the code and RETURN rather than process.exit(). Node writes to a pipe asynchronously on Linux
    // and macOS (and to a TTY on Windows), and process.exit() tears the process down without draining
    // it - so a `--json | jq` consumer there could lose the tail of a large report. MEASURED: a 5 MB
    // write over a PIPE survives process.exit() intact on Windows, where a pipe on stdout is
    // synchronous - which is why a Windows run never showed it. The non-JSON usage-error paths exit
    // through emitResult, which makes its writes blocking before it exits (host/output-redaction.js
    // makeWritesBlocking), so they are whole too.
    // https://nodejs.org/api/process.html#a-note-on-process-io
    process.exitCode = failed ? 1 : 0;
    return;
  }

  for (const e of report.errors) process.stderr.write(`ERROR  ${composedText(e)}\n`);
  for (const w of report.warnings) process.stderr.write(`WARN   ${composedText(w)}\n`);
  process.stdout.write(
    `${failed ? 'FAIL' : 'OK'} [profile: ${report.profile}] \u2014 ${report.errors.length} error(s), ${report.warnings.length} warning(s)` +
      `${strict && report.errors.length === 0 && report.warnings.length > 0 ? ' (failed by --strict)' : ''}\n`
  );
  // Same reason as the --json branch: the report goes out before the process is allowed to end.
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  main();
}

module.exports = { lintSpec };
