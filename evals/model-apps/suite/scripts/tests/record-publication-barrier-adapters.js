'use strict';
// Records which Node adapters the publication barrier's old path makes, when, and which of them each of its reads goes through
// (helpers/publication-barrier-adapters.js), into golden/publication-barrier-adapters.json. The table was recorded from a checkout
// of the barrier before it moved into the engine, so the binding left at its old path is pinned to hand the engine the same
// adapter instances at the same moments (publication-barrier-capture.test.js reads it).
//   node scripts/tests/record-publication-barrier-adapters.js --root <plugins/model-apps of a checkout>   write the table
//   node scripts/tests/record-publication-barrier-adapters.js --check                                    compare this checkout
const fs = require('node:fs');
const path = require('node:path');
const { adapterTable } = require('./helpers/publication-barrier-adapters.js');

const GOLDEN = path.join(__dirname, 'golden', 'publication-barrier-adapters.json');

function main(argv) {
  if (argv.includes('--check')) {
    const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    const got = adapterTable();
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      process.stderr.write('publication barrier adapters: this checkout differs from golden/publication-barrier-adapters.json\n');
      return 1;
    }
    process.stdout.write(`publication barrier adapters: ${Object.keys(want).length} load orders ok\n`);
    return 0;
  }
  const at = argv.indexOf('--root');
  if (at < 0 || !argv[at + 1]) {
    process.stderr.write('usage: --root <plugins/model-apps of a checkout> | --check\n');
    return 2;
  }
  const table = adapterTable(path.resolve(argv[at + 1]));
  fs.writeFileSync(GOLDEN, `${JSON.stringify(table, null, 1)}\n`);
  process.stdout.write(`wrote ${path.relative(process.cwd(), GOLDEN)}\n`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
