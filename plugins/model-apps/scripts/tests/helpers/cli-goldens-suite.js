'use strict';
// The test body shared by the cli-goldens-*.test.js files: one family's cases run once (helpers/cli-characterization.js runCases), then
// one test per script compares that script's runs with golden/cli-<script>.json. A family is a file of its own so that node --test runs
// the families side by side. Require this module first in a test file: it loads helpers/temp-dirs.js, which must register its cleanup
// before any test of the file is declared.
const { makeTempDir } = require('./temp-dirs.js');
const test = require('node:test');
const { runCases, assertCliGoldens } = require('./cli-characterization.js');

function cliGoldenSuite(family, cases) {
  let recorded;
  const all = () => (recorded = recorded || runCases(makeTempDir(`cli-goldens-${family}-`), cases));
  const scripts = [...new Set(cases.map((c) => c.script))].sort();
  for (const script of scripts) {
    // The first test waits for every run of the family; the rest compare what it recorded. The timeout only catches a hang: a family
    // runs its cases one at a time, and with every test file running side by side the env-reads family takes about twice as long as
    // alone (291 s alone, 577 s to over 600 s in a full run on a 32-thread machine), so ten minutes was too little headroom.
    test(`${script} prints exactly what it printed when its golden was recorded (${family})`, { timeout: 20 * 60 * 1000 }, async () => {
      assertCliGoldens(script, (await all())[script]);
    });
  }
}

module.exports = { cliGoldenSuite };
