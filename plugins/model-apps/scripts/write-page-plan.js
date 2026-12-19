#!/usr/bin/env node
'use strict';
// write-page-plan: project an App Spec into the `genpage-plan.md` the page-builder worker reads.
//
// /app-builder Phase 1.5 dispatches the SAME worker /genpage uses, and that worker's input contract
// is a plan document - not an App Spec. This CLI is the adapter seam: it writes a schema-faithful
// plan into the working directory so the worker's documented contract is satisfied unchanged.
//
// Usage:
//   node write-page-plan.js --spec @<working-dir>/app-spec.json --working-dir <dir>
//     [--env <orgUrl>] [--app <label>] [--languages "English (1033) only"]
//
// The default output is `app-builder-page-plan.md`, NOT `genpage-plan.md`. Both skills derive their
// working directory from a slug off the user's request, so the two can land on the same folder - and
// `genpage-plan.md` is the filename standalone `/genpage` treats as its authoritative state. Writing
// there would let a later `/genpage` run silently consume an app-builder plan, whose dialect differs
// (`Mode: app-builder` + stable keys vs. no Mode + filename stems), producing wrong PAGEREF tokens.
// The worker is handed the plan PATH explicitly in its dispatch, so the name is free to differ. It is not
// configurable: an `--out` could name any file - the input `app-spec.json`, the page manifest, /genpage's
// own `genpage-plan.md` - and the plan would overwrite it, so the working directory alone decides the path.
//
// Output: { "ok": true, "planPath": "...", "pages": [{ "key", "file", "dataMode" }, ...] }
// The `pages[]` echo is what Phase 1.5 iterates to dispatch one worker per page, so the CLI is the
// single source of truth for BOTH the plan content and the per-page dispatch parameters.

// The projection, every refusal and the `pages[]` echo are engine/features/pages/page-plan-write.js; this entry parses the flags, reads the
// spec, resolves the paths against this process, composes the writer's Node ports (scripts/host/page-plan-write-node.js) once the flags
// are checked, says each refusal where the writer decides it, and prints the result.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg, emitResult } = require('./host/dataverse-auth.js');
// Taken now, when this script is loaded, as the command always took them: the spec migration and the page-file rule are the ones the
// libraries exported at start-up, whatever replaces them later.
const { migrateAppSpec } = require('./host/app-spec.js');
const { pageFileProblems } = require('./host/page-file-targets.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');

const NODE = Object.freeze({ fs, path, pageFileProblems });

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE =
    'Usage: node scripts/write-page-plan.js --spec @<app-folder>/app-spec.json --working-dir <dir> '
    + '[--env <orgUrl>] [--app <label>] [--languages <text>]';
  // Every flag here carries a value, so all of them go in needValue; a bare one would otherwise
  // reach path.resolve/readFile as a boolean.
  const flagError = validateFlags(argv, {
    known: ['spec', 'working-dir', 'env', 'app', 'languages'],
    needValue: ['spec', 'working-dir', 'env', 'app', 'languages'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const specArg = flags.spec || positional[0];
  const workingDir = flags['working-dir'];
  if (!specArg || !workingDir) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const spec = migrateAppSpec(readJsonArg('@' + specPath));
  const absWorkingDir = path.resolve(workingDir);

  // A refusal is printed (and the process ends) at the point the writer decides it - inside the check that decided it, so a failing
  // print there is met by that check, as it always was.
  const report = { refuse: (message) => emitResult(false, new Error(message)) };
  const result = require('./host/page-plan-write-node.js').pagePlanWriteHost(NODE).writePagePlan({
    spec,
    workingDir: absWorkingDir,
    // __dirname is `<plugin>/scripts`, so the plugin root is one level UP. The worker resolves `${PLUGIN_ROOT}/references/...` and
    // `${PLUGIN_ROOT}/samples/...` from this value, so pointing it at scripts/ would make every reference/sample read miss.
    pluginRoot: path.resolve(__dirname, '..'),
    samplesDir: path.resolve(__dirname, '..', 'samples'),
    envUrl: flags.env,
    appLabel: flags.app,
    languages: flags.languages,
  }, report);
  if (!result.ok) return;
  emitResult(true, result);
}

if (require.main === module) main();

module.exports = { main };
