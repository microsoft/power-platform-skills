#!/usr/bin/env node
// Print an ASCII wireframe of the App Spec's form(s) — tabs, sections, fields (with widget
// hints), the Notes/timeline block, and sub-grids — so the user can review a form visually
// during authoring before approving the plan. Read-only; takes the same spec the builder uses.
//
// Usage:
//   node scripts/preview-form.js --spec @<app-folder>/app-spec.json [--entity new_workorder]
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg } = require('./host/dataverse-auth.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');
// The wireframe is the engine's `spec.render` (view `form`); this script parses the command line and prints the text.
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');

function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/preview-form.js --spec @<app-folder>/app-spec.json [--entity <schemaName>]';
  const flagError = validateFlags(argv, { known: ['spec', 'entity'], needValue: ['spec', 'entity'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const specArg = flags.spec || positional[0];
  if (!specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const spec = readJsonArg('@' + specPath);
  // spec.render validates before rendering (structural profile) because the wireframe renderer intentionally assumes the App
  // Spec contract (for example forms[].entity); a clear validation error is better than a TypeError.
  const input = { view: 'form', spec, ...(flags.entity !== undefined ? { entity: flags.entity } : {}) };
  return createNodeEngine({ env: process.env })
    .run({ op: 'spec.render', input })
    .then((envelope) => {
      if (!envelope.ok && envelope.error.code === 'SPEC_INVALID') {
        makeWritesBlocking(process.stdout, process.stderr);
        process.stderr.write(`Invalid App Spec:\n${envelope.error.details.errors.map((e) => `  - ${e}`).join('\n')}\n`);
        process.exit(1);
      }
      if (!envelope.ok) rethrow(envelope);
      process.stdout.write(envelope.result.text + '\n');
    });
}

if (require.main === module) {
  main();
}
module.exports = { main };
