'use strict'; // @test area=cli layer=root kind=guard
// Pins the output of the host and developer tools (interaction mode, version notice, fixture capture, modelapps.js, the test runner's
// usage error) and the contract cases of the App Spec tools that engine-facade-goldens.test.js leaves out. Regenerate (only for an
// intended change) with UPDATE_GOLDENS=1. Also holds the guard that every entry script has a golden.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { cliGoldenSuite } = require('../helpers/cli-goldens-suite.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { GOLDEN_DIR } = require('../helpers/golden.js');

cliGoldenSuite('host-tools', require('../helpers/cli-cases-host-tools.js').all());

// The two entry scripts with no recording: each starts npm or npx straight away (helpers/cli-cases-host-tools.js says why).
const UNRECORDED = new Set(['regenerate-verified-icons.js', 'launch-playwright-mcp.js']);

test('every entry script has a golden of its own output, and every golden names a script', () => {
  const scriptsDir = path.join(PLUGIN_ROOT, 'scripts');
  const scripts = fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.js')).sort();
  const goldens = new Set(fs.readdirSync(GOLDEN_DIR).filter((f) => /^cli-.*\.json$/.test(f)));
  const missing = scripts.filter((s) => !UNRECORDED.has(s) && !goldens.has(`cli-${s.replace(/\.js$/, '')}.json`));
  assert.deepStrictEqual(missing, [], 'an entry script with no characterization: add its cases to a helpers/cli-cases-*.js family');
  const orphans = [...goldens].filter((g) => !scripts.includes(`${g.slice('cli-'.length, -'.json'.length)}.js`));
  assert.deepStrictEqual(orphans, [], 'a golden whose script is gone');
});
