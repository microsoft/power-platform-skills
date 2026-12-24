#!/usr/bin/env node
/**
 * generate-oob-binding-map.js — Build docs/oob-binding-map.json from an
 * approved plan (docs/plan-data.json).
 *
 * The map is the single source of truth the agent uses (via
 * `get-oob-binding.js` lookups) to keep every component / page file
 * importing the OOB composite the plan committed to.
 *
 * Usage:
 *   node generate-oob-binding-map.js --project <root>
 *   node generate-oob-binding-map.js --project <root> --plan <path>
 *   node generate-oob-binding-map.js --project <root> --output <path>
 *   node generate-oob-binding-map.js --project <root> --force
 *
 * React plans also need `--catalog <OOB_CATALOG_ROOT>` (the `root` printed by
 * fetch-oob-catalog.js); POWERPAGES_OOB_CATALOG is the fallback.
 *
 * Defaults:
 *   --plan    <root>/docs/plan-data.json
 *   --output  <root>/docs/oob-binding-map.json
 *
 * Exit codes:
 *   0  Wrote (or already present and not --force).
 *   1  Usage / IO error.
 *   2  plan-data.json missing.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('./lib/render-template');
const { buildOobBindingMap } = require('./lib/oob-resolver');

function main(argv) {
  // parseArgs() in lib/render-template.js only supports `--key value` pairs: a bare
  // `--force` would swallow the next flag (e.g. `--catalog`). Take it out first.
  const force = argv.includes('--force');
  const args = parseArgs(argv.filter((a) => a !== '--force'));
  if (!args.project) {
    process.stderr.write(
      'Usage: node generate-oob-binding-map.js --project <root> [--catalog <OOB_CATALOG_ROOT>] [--plan <path>] [--output <path>] [--force]\n'
    );
    return 1;
  }

  const projectRoot = path.resolve(args.project);
  const planPath = args.plan
    ? path.resolve(args.plan)
    : path.join(projectRoot, 'docs', 'plan-data.json');
  const outputPath = args.output
    ? path.resolve(args.output)
    : path.join(projectRoot, 'docs', 'oob-binding-map.json');

  if (!fs.existsSync(planPath)) {
    process.stderr.write(
      `[oob-binding] plan-data.json not found at: ${planPath}\n` +
        '[oob-binding] Re-run render-createsite-plan.js with --data <path> to persist the plan to disk.\n'
    );
    return 2;
  }

  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  } catch (err) {
    process.stderr.write(`[oob-binding] Failed to parse ${planPath}: ${err.message}\n`);
    return 1;
  }

  if (fs.existsSync(outputPath) && !force) {
    process.stdout.write(
      `[oob-binding] Map already exists at ${outputPath} (use --force to regenerate)\n`
    );
    return 0;
  }

  let map;
  try {
    map = buildOobBindingMap(plan, { catalogRoot: args.catalog });
  } catch (err) {
    process.stderr.write(`[oob-binding] Failed to build map: ${err.message}\n`);
    return 1;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(map, null, 2) + '\n', 'utf8');
  process.stdout.write(`[oob-binding] Wrote ${outputPath}\n`);
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv));
}

module.exports = { main };
