#!/usr/bin/env node
'use strict';

/**
 * CLI for the pick-gated AI Fluent controls installer.
 *
 * Usage:
 *   node install-ai-controls.js <PROJECT_ROOT> [--native-controls-root <path>] [--skip-npm-install]
 *
 * Requires the native-controls monorepo root via --native-controls-root or the
 * POWERPAGES_NATIVE_CONTROLS_ROOT env var. Prints a JSON summary on stdout.
 *
 * Exit codes: 0 ok · 1 runtime error · 2 bad arguments.
 */

const { installAiControls } = require('../lib/install-ai-controls');

function parseArgs(argv) {
  const out = { projectRoot: null, nativeControlsRoot: undefined, skipNpmInstall: false };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--native-controls-root') {
      out.nativeControlsRoot = argv[i + 1];
      i += 1;
    } else if (a === '--skip-npm-install') {
      out.skipNpmInstall = true;
    } else {
      rest.push(a);
    }
  }
  out.projectRoot = rest[0];
  return out;
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.projectRoot) {
    process.stderr.write(
      'Usage: install-ai-controls.js <PROJECT_ROOT> [--native-controls-root <path>] [--skip-npm-install]\n'
    );
    return 2;
  }
  const result = installAiControls(args);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 0;
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}

module.exports = { main, parseArgs };
