'use strict';
// The test body shared by the cli-goldens-*.test.js files: one family's cases run once (helpers/cli-characterization.js runCases), then
// one test per script compares that script's runs with golden/cli-<script>.json. A family is a file of its own so that node --test runs
// the families side by side. Require this module first in a test file: it loads helpers/temp-dirs.js, which must register its cleanup
// before any test of the file is declared.
//
// About half of these command lines are run a second time by the pin tests (read-scripts-pinned, reads-pinned, write-scripts-pinned,
// page-write-scripts-pinned), which record the same fields and the requests sent as well. A case whose golden record is the pin's, field
// for field, is therefore left to its pin: the same change of output fails there. What only this suite runs is the script with nothing
// recording around it, so every script keeps at least one such run. A case whose two records differ (the recorder lets it past sign-in,
// say) is run here as before, and so is all of it when the goldens are written (UPDATE_GOLDENS=1).
const { makeTempDir } = require('./temp-dirs.js');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { runCases, assertCliGoldens } = require('./cli-characterization.js');
const { GOLDEN_DIR, UPDATE } = require('./golden.js');

const PINS = ['read', 'reads', 'write', 'page-write'].map((kind) => `${kind}-pins-`);
const FIELDS = ['argv', 'exit', 'stdout', 'stderr', 'files'];
const recordsOf = (name) => (fs.existsSync(path.join(GOLDEN_DIR, name)) ? JSON.parse(fs.readFileSync(path.join(GOLDEN_DIR, name), 'utf8')) : {});

/** The golden records of `cases` a pin holds as well, as { [script]: { [id]: record } }, short of one plain run a script. */
function leftToPins(cases) {
  const left = {};
  if (UPDATE) return left;
  for (const script of new Set(cases.map((c) => c.script))) {
    const stem = script.replace(/\.js$/, '');
    const golden = recordsOf(`cli-${stem}.json`);
    const pins = PINS.map((prefix) => recordsOf(`${prefix}${stem}.json`));
    const same = (id) => golden[id] && pins.some((pin) => pin[id] && FIELDS.every((f) => JSON.stringify(pin[id][f]) === JSON.stringify(golden[id][f])));
    const ids = cases.filter((c) => c.script === script).map((c) => c.id);
    const pinned = ids.filter(same);
    // The plain run: one that goes past the argument checks and succeeds, where the script has such a case.
    const kept = pinned.length < ids.length ? null : pinned.find((id) => id.startsWith('fake/') && golden[id].exit === 0) || pinned[0];
    left[script] = Object.fromEntries(pinned.filter((id) => id !== kept).map((id) => [id, golden[id]]));
  }
  return left;
}

function cliGoldenSuite(family, cases) {
  const left = leftToPins(cases);
  const plain = cases.filter((c) => !(left[c.script] && c.id in left[c.script]));
  let recorded;
  const all = () => (recorded = recorded || runCases(makeTempDir(`cli-goldens-${family}-`), plain));
  const scripts = [...new Set(cases.map((c) => c.script))].sort();
  for (const script of scripts) {
    // The first test waits for every run of the family; the rest compare what it recorded. The timeout only catches a hang: a family
    // runs its cases one at a time, and with every test file running side by side the env-reads family takes about twice as long as
    // alone (291 s alone, 577 s to over 600 s in a full run on a 32-thread machine), so ten minutes was too little headroom.
    test(`${script} prints exactly what it printed when its golden was recorded (${family})`, { timeout: 20 * 60 * 1000 }, async () => {
      assertCliGoldens(script, { ...left[script], ...(await all())[script] });
    });
  }
}

module.exports = { cliGoldenSuite, leftToPins };
