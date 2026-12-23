#!/usr/bin/env node
'use strict';

/**
 * CLI: install picked OOB composites + their transitive shadcn primitives
 * into a scaffolded project.
 *
 * Usage:
 *   node scripts/components/install-oob-composites.js <projectRoot> \
 *        --pick Form --pick DataTable --pick FeatureCard \
 *        [--root <catalogRoot>]
 *
 * Each --pick takes a single OOB composite name (PascalCase, matching
 * `oob_components/<Name>.tsx`). The installer auto-resolves transitive OOB
 * dependencies and the union of required shadcn primitives by parsing
 * `@/components/ui/*` and `@/components/oob/*` imports in the source.
 *
 * Exit codes: 0 success, 1 install error, 2 usage.
 */

const fs = require('node:fs');
const path = require('node:path');
const { installOobComposites } = require('../lib/install-oob-composites');

function usage(msg) {
  if (msg) process.stderr.write(`error: ${msg}\n`);
  process.stderr.write('usage: install-oob-composites.js <projectRoot> --pick <Name> [...] [--root <catalogRoot>]\n');
  process.exit(2);
}

function main() {
  const args = process.argv.slice(2);
  if (!args.length) usage('missing <projectRoot>');

  let projectRoot = null;
  let catalogRoot = null;
  const picks = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--pick') {
      const v = args[i + 1];
      if (!v) usage('--pick requires <Name>');
      picks.push({ name: v });
      i += 1;
    } else if (a === '--root') {
      catalogRoot = args[i + 1];
      if (!catalogRoot) usage('--root requires a path');
      i += 1;
    } else if (!projectRoot) {
      projectRoot = path.resolve(a);
    } else {
      usage(`unknown argument: ${a}`);
    }
  }

  if (!projectRoot) usage('missing <projectRoot>');
  if (!picks.length) usage('at least one --pick is required');
  if (!fs.existsSync(projectRoot)) usage(`projectRoot not found: ${projectRoot}`);

  let result;
  try {
    result = installOobComposites({
      projectRoot,
      componentsRoot: catalogRoot ? path.resolve(catalogRoot) : undefined,
      picks,
    });
  } catch (err) {
    process.stderr.write(`install-oob-composites: ${err.message}\n`);
    process.exit(1);
  }

  process.stdout.write(JSON.stringify({ status: 'ok', ...result }, null, 2) + '\n');
}

if (require.main === module) main();
