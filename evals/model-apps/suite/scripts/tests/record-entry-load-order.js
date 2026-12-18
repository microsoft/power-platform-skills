#!/usr/bin/env node
'use strict';
// Record the order in which the build command loads its modules (helpers/entry-load-order.js loadOrders: a help, a dry run and an apply
// on each route), as the reference sdk-build-entry.test.js compares the current checkout's order against: every module both load must
// be loaded in the same relative order.
//
// The reference is an EARLIER checkout's order, not this one's: run this file in a checkout of the commit whose order is to be kept
// (with this file and helpers/entry-load-order.js copied into it when it predates them), and write into this checkout's fixture:
//
//   git worktree add --detach <dir> <commit>
//   copy scripts/tests/record-entry-load-order.js and scripts/tests/helpers/{entry-load-order,plugin-root}.js into <dir>/evals/model-apps/suite
//   node <dir>/evals/model-apps/suite/scripts/tests/record-entry-load-order.js --out <this checkout>/evals/model-apps/suite/scripts/tests/fixtures/entry-load-order.json
//   git worktree remove --force <dir>
//
// No test writes the reference; re-record it only when a change is meant to change what the command loads, and say so in that change.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { loadOrders } = require('./helpers/entry-load-order.js');

async function main() {
  const at = process.argv.indexOf('--out');
  if (at === -1 || !process.argv[at + 1]) throw new Error('usage: record-entry-load-order.js --out <file>');
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim();
  const orders = await loadOrders();
  fs.writeFileSync(path.resolve(process.argv[at + 1]), `${JSON.stringify({ recordedAt: commit, orders }, null, 1)}\n`);
  for (const [what, names] of Object.entries(orders)) process.stdout.write(`${what}: ${names.length} modules\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exit(1);
});
