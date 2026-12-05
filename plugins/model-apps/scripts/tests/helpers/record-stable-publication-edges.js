'use strict';
// Records fixtures/stable-publication-edges.json from a checkout of the code BEFORE the stable creates' fold, so the record is
// that code's answers and never this tree's: the old paths' export shapes (stable-publication-vectors.js exportShapes) and the
// publisher's and recovery's edge scenarios (publisherEdgeAnswers, recoveryEdgeAnswers), run on the checkout's own
// scripts/lib modules. stable-publication-golden.test.js holds today's code to it.
//   node scripts/tests/helpers/record-stable-publication-edges.js <plugin root of the old checkout> <its commit>
// e.g. after `git worktree add --detach ../old <merge-base>`: `... ../old/plugins/model-apps <merge-base sha>`; remove the
// worktree after. Never run it against this tree to make the test pass: a difference is a behaviour change to explain.
const fs = require('node:fs');
const path = require('node:path');
const V = require('../../../engine/tests/helpers/stable-publication-vectors.js');

// The three modules as they are named in the OLD checkout this recorder reads: its input paths and the fixture's `shapes` keys, so they
// stay as that commit has them whatever later moves do (the move tool keeps the marked lines as they are). The test that holds today's
// tree to the fixture finds each where it is now (fold-switch.js currentPath), on its own side.
// move-module: keep as recorded
const OLD_PATHS = ['scripts/lib/managed-scope-publisher.js', 'scripts/lib/view-publication-recovery.js', 'scripts/lib/creates-stable-build.js'];
// move-module: end keep

async function main([root, source]) {
  if (!root || !/^[0-9a-f]{40}$/.test(source || '')) throw new Error('usage: record-stable-publication-edges.js <old plugin root> <its full commit sha>');
  const load = (rel) => require(path.resolve(root, rel));
  const lib = { ...load(OLD_PATHS[0]), ...load(OLD_PATHS[1]) };
  const record = {
    source,
    shapes: Object.fromEntries(OLD_PATHS.map((rel) => [rel, V.exportShapes(load(rel))])),
    publisher: await V.publisherEdgeAnswers(lib),
    recovery: await V.recoveryEdgeAnswers(lib),
  };
  const out = path.join(__dirname, '..', 'fixtures', 'stable-publication-edges.json');
  fs.writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`wrote ${out}\n`);
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { process.stderr.write(`${e.stack || e}\n`); process.exitCode = 1; });
