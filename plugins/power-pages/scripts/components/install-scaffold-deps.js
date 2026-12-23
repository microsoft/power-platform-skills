#!/usr/bin/env node
'use strict';

/**
 * CLI wrapper for scripts/lib/install-scaffold-deps.js.
 *
 * Usage:
 *   node scripts/components/install-scaffold-deps.js <projectRoot> [--skip-npm]
 *
 * Resolves the catalog root automatically by walking up from this file until
 * `components/react/_runtime` is found.
 *
 * Exit codes:
 *   0 — success
 *   1 — install error (npm or file patch failed)
 *   2 — usage error
 */

const fs = require('fs');
const path = require('path');
const { installScaffoldDeps } = require('../lib/install-scaffold-deps');

function usage(message) {
  if (message) process.stderr.write(`error: ${message}\n`);
  process.stderr.write(
    'usage: install-scaffold-deps.js <projectRoot> [--skip-npm]\n'
  );
  process.exit(2);
}

function resolveCatalogRoot() {
  let dir = __dirname;
  for (let i = 0; i < 8; i += 1) {
    const candidate = path.join(dir, 'components', 'react', '_runtime');
    if (fs.existsSync(candidate)) return path.join(dir, 'components');
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '..', '..', 'components');
}

function main() {
  const args = process.argv.slice(2);
  if (!args.length) usage('missing <projectRoot>');
  const projectRoot = path.resolve(args[0]);
  const skipNpmInstall = args.includes('--skip-npm');

  let result;
  try {
    result = installScaffoldDeps({
      projectRoot,
      componentsRoot: resolveCatalogRoot(),
      skipNpmInstall,
    });
  } catch (err) {
    process.stderr.write(`install-scaffold-deps: ${err.message}\n`);
    process.exit(1);
  }

  process.stdout.write(JSON.stringify({ status: 'ok', ...result }, null, 2) + '\n');
}

if (require.main === module) main();
