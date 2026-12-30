#!/usr/bin/env node
'use strict';

// Writes two files into a working dir to make it editor-friendly:
//   package.json   - installable manifest with the deps from
//                    engine/features/pages/supported-dependencies.js
//   genpage.d.ts   - ambient global declarations only: `window.Xrm` and
//                    the bare `Xrm` identifier with the navigation/utility
//                    surface used by generative pages, plus the
//                    `__genpage_*` window cache-key index signature
//                    `GeneratedComponentProps` is exported by
//                    RuntimeTypes.ts and is intentionally not re-declared
//                    here.
//
// Run by the /genpage orchestrator in Phase 0.5 (after working-dir creation).
// Keeps existing files by default, but an existing package.json must already list
// every package the requested features need - otherwise the run fails (exit 2) and
// names them, rather than report success over a manifest `npm install` cannot use.
// A package present at a different version is kept and reported as `versionDrift`.
// Pass --force to overwrite.
//
// Usage:
//   node generate-page-manifest.js <working-dir> <page-slug> [--features <list>] [--force]
//
// Arguments:
//   <working-dir>  Path to the working directory (relative or absolute)
//   <page-slug>    Used as the package "name" field (e.g., "account-card-gallery")
//
// Flags:
//   --features <list>  Comma-separated feature flags to include extra deps.
//                      Supported: charts, datepicker, timepicker
//   --force            Overwrite existing files instead of preserving them.
//
// Exit codes:
//   0 success
//   1 invalid arguments
//   2 I/O error, or an existing package.json that lacks a required package or cannot be verified

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  RUNTIME_DEPENDENCIES,
  DEV_DEPENDENCIES,
  FEATURE_RUNTIME_KEYS,
} = require('../engine/features/pages/supported-dependencies.js');
const {
  buildPackageJson,
  comparePackageDependencies,
  buildAmbientDeclarations,
} = require('../engine/features/pages/workspace-manifest.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');

const VALID_FEATURES = new Set(Object.keys(FEATURE_RUNTIME_KEYS));

// The checks and the writes are the engine's page-manifest rule (engine/features/pages/page-manifest-write.js) over the Node host,
// required at the point of use so a usage refusal and `--help` load neither.
// The modules the host works with are the ones this script took when it was loaded, as the writer always took them.
const NODE = Object.freeze({ fs, path, crypto });
const host = () => require('./host/page-manifest-node.js').pageManifestHost(NODE);

function parseArgs(argv) {
  const args = { positional: [], features: [], force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') args.force = true;
    else if (a === '--features') {
      const list = argv[++i];
      if (!list) throw new Error('--features requires a comma-separated value');
      args.features = list.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    } else if (a.startsWith('--')) {
      throw new Error(`Unknown flag: ${a}`);
    } else {
      args.positional.push(a);
    }
  }
  if (args.positional.length !== 2) {
    throw new Error('expected <working-dir> <page-slug> as positional arguments');
  }
  for (const f of args.features) {
    if (!VALID_FEATURES.has(f)) {
      throw new Error(`Unknown feature '${f}'. Valid: ${[...VALID_FEATURES].join(', ')}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: generate-page-manifest.js <working-dir> <page-slug> [options]

Options:
  --features <list>  Comma-separated feature flags (charts, datepicker, timepicker)
  --force            Overwrite existing package.json / genpage.d.ts
  --help             Show this message

Writes package.json and genpage.d.ts into <working-dir>.
`);
}

// The existing package.json checked against the one this run would write: null when there is none, `{ drift }` when it lists every
// package (some at another version), and a STALE_MANIFEST refusal otherwise.
function validateExistingPackageJson(filePath, expectedPkg) {
  return host().validateExistingPackageJson(filePath, expectedPkg);
}

// One output file written inside `approvedRoot` (the working directory's realpath): skipped when it exists and `force` is off, refused
// (UNSAFE_OUTPUT) through a link, a hard link or out of the folder, and otherwise replaced atomically.
function writeIfAllowed(filePath, content, force, approvedRoot) {
  return host().writeIfAllowed(filePath, content, force, approvedRoot);
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`error: ${composedText(err.message)}`);
    process.exit(1);
  }

  const workingDir = path.resolve(args.positional[0]);
  const slug = args.positional[1];

  // A refusal is printed, and the process ends, where the check decides it - inside the inspection's `try`, so a print that fails there
  // is answered as a failure to inspect the folder, as it always was.
  const { approvedRoot } = host().approveWorkingFolder(workingDir, {
    refuse: (line) => {
      makeWritesBlocking(process.stdout, process.stderr);
      console.error(`error: ${composedText(line)}`);
      process.exit(2);
    },
  });

  if (!/^[a-z][a-z0-9-]*$/.test(slug)) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`error: page-slug must be kebab-case (got: ${composedText(slug)})`);
    process.exit(1);
  }

  let pkgResult;
  let dtsResult;
  try {
    ({ pkgResult, dtsResult } = host().writePageManifest({ workingDir, slug, features: args.features, force: args.force, approvedRoot }));
  } catch (err) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`error: ${composedText(err.message)}`);
    process.exit(2);
  }

  const summary = {
    workingDir,
    slug,
    features: args.features,
    files: {
      'package.json': pkgResult,
      'genpage.d.ts': dtsResult,
    },
  };
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) main();

module.exports = {
  parseArgs,
  buildPackageJson,
  buildAmbientDeclarations,
  comparePackageDependencies,
  validateExistingPackageJson,
  // Exported for the output-confinement tests: `--force` must overwrite the file this tool owns,
  // never whatever a symlink at that name points at.
  writeIfAllowed,
  RUNTIME_DEPENDENCIES,
  DEV_DEPENDENCIES,
};