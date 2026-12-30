#!/usr/bin/env node
// Print an ASCII preview of the WHOLE App Spec - data-model summary, sitemap tree, views/charts, per-form wireframes, page-intents,
// and the design contract - so the user can review the entire app design at once during authoring (design gate #2 / plan mode).
// Read-only; the same spec the builder uses, migrated on load so pages render by key. See engine/features/app/preview.js.
// Usage:
//   node scripts/preview-app.js --spec @<app-folder>/app-spec.json
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg } = require('./host/dataverse-auth.js');
const { makeWritesBlocking, redactShapes } = require('./host/output-redaction.js');
// The preview is the engine's `spec.render` (view `app`); this script parses the command line and prints the text. That view draws
// no sample row, so the spec is handed without them rather than copied for the engine unread (engine/support/spec-without-sample-rows.js).
const { createNodeEngine, rethrowOrExitOnInvalidSpec } = require('./host/engine-node-core.js');
const { withoutSampleRows } = require('../engine/support/spec-without-sample-rows.js');

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/preview-app.js --spec @<app-folder>/app-spec.json';
  const flagError = validateFlags(argv, { known: ['spec'], needValue: ['spec'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const specArg = flags.spec || positional[0];
  if (!specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const spec = readJsonArg('@' + specPath);
  return createNodeEngine({ env: process.env })
    .run({ op: 'spec.render', input: { view: 'app', spec: withoutSampleRows(spec) } })
    .then((envelope) => {
      if (!envelope.ok) rethrowOrExitOnInvalidSpec(envelope);
      process.stdout.write(redactShapes(envelope.result.text)); // no program is started and no token obtained here, so no guard is on the stream
    });
}

if (require.main === module) main();
module.exports = { main };
