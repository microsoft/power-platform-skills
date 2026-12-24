#!/usr/bin/env node
'use strict';
// promote-intent-pages: validate every generated page, then flip `source: intent -> tsx` in ONE
// atomic spec write.
//
// WHY this is a script and not a prose step: /app-builder Phase 1.5 dispatches N headless workers
// and any subset of them can fail. If the orchestrator flips each page's `source` as that page
// comes back, a partial failure leaves `app-spec.json` half-promoted - some pages claim a `.tsx`
// that was never written, or a page that WAS written is still `intent`. Phase 2 then validates
// under the `deploy` profile and fails, but the spec on disk is already corrupted and the user has
// no clean state to retry from. So promotion is all-or-nothing and performed here: every page is
// validated first, and the spec file is only touched if EVERY page passes.
//
// Exit codes: 0 = promoted (or nothing to do), 3 = validation failed and the spec was NOT modified.
//
// Usage:
//   node promote-intent-pages.js --spec @<working-dir>/app-spec.json --working-dir <dir>

// The validation, the promotion and the compare-before-write are engine/features/pages/intent-promotion.js; this entry parses the flags,
// reads the spec and refuses one it cannot use, composes the promotion's Node ports (scripts/host/intent-promotion-node.js) once the flags
// are checked, prints the outcome and sets the exit code.
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');
const { migrateAppSpec } = require('./host/app-spec.js');
// The page readers, as the navigation readers and then the structural gate fixed them when the promotion loaded them, in that order
// (host/host-page-views.js).
const hostPageViews = require('./host/host-page-views.js');
const navigationViews = hostPageViews.navigationViews();
// The structural gate (empty, truncated, prose, elided) is shared with genpage-worker-output.js, so a page one gate refuses the other
// refuses too. See host/page-structure.js for each check and why.
const { pageStructureProblems: structuralProblems } = require('./host/page-structure.js');

// What the promotion's host works with, taken now, when this script is loaded, as the promotion always took them: the `fs` and `path`
// modules (their methods are looked up at each call) and those page readers.
const NODE = Object.freeze({ fs, path, pageViews: hostPageViews.structureViews(), navigationViews });
const host = () => require('./host/intent-promotion-node.js').intentPromotionHost(NODE);

// The library surface keeps the base's name and arity; it reads its arguments once, here.
function validatePage(page, absWorkingDir, { typescript } = {}) {
  return host().validatePage(page, absWorkingDir, { typescript });
}

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/promote-intent-pages.js --spec @<app-folder>/app-spec.json --working-dir <dir>';
  const flagError = validateFlags(argv, {
    known: ['spec', 'working-dir'],
    needValue: ['spec', 'working-dir'],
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
  const absWorkingDir = path.resolve(workingDir);
  // Read the raw text so the rewrite preserves the author's formatting for everything we do not
  // touch - migrateAppSpec is only used to reason about the CURRENT shape, never to rewrite it.
  // A missing/garbled spec is a normal operator error, not a crash: report it as a fail-closed
  // result so the skill sees the same exit-3 contract as a validation failure.
  let raw;
  let originalText;
  try {
    originalText = fs.readFileSync(specPath, 'utf8');
    raw = JSON.parse(originalText);
  } catch (e) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`cannot read app spec at ${specPath}: ${e.message}\n`);
    process.exit(3);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`app spec at ${specPath} is not a JSON object\n`);
    process.exit(3);
  }
  if (raw.pages !== undefined && !Array.isArray(raw.pages)) {
    process.stderr.write(`app spec "pages" must be an array (got ${typeof raw.pages})\n`);
    process.exit(3);
  }
  const spec = migrateAppSpec(JSON.parse(JSON.stringify(raw)));

  const outcome = host().promoteIntentPages({
    raw,
    originalText,
    spec,
    workingDir: absWorkingDir,
    specPath,
    // The pid keeps two concurrent promotions from clobbering each other's staging file.
    tmpPath: `${specPath}.${process.pid}.promote.tmp`,
  });
  if (outcome.outcome === 'failed') {
    // Every failed page's diagnostics go out on both streams and the process exits right after, so the writes are made blocking first:
    // on Linux and macOS a pipe would otherwise take only what fits at once (host/output-redaction.js).
    makeWritesBlocking(process.stdout, process.stderr);
    process.stdout.write(outcome.stdout);
    process.stderr.write(outcome.stderr);
    process.exit(3);
  }
  if (outcome.outcome === 'changed') {
    process.stderr.write(outcome.stderr);
    process.exit(3);
  }
  if (outcome.outcome === 'write-failed') {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(outcome.stderr);
    process.exit(3);
  }
  emitResult(true, outcome.result);
}

if (require.main === module) main();

module.exports = { main, validatePage, structuralProblems };
