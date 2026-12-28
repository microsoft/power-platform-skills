'use strict'; // @test area=architecture layer=unit kind=guard
// Every pcf test file carries the stamp the model-apps suite uses (plugins/model-apps/AGENTS.md "Test stamps"), so
// `node scripts/run-tests.js --area ...` can select it. The parser and its labels are the suite's, read from the checkout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const PARSER = path.join(REPO_ROOT, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', 'test-stamp.js');

function testFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'fixtures' ? [] : testFiles(full);
    return entry.name.endsWith('.test.js') ? [full] : [];
  });
}

test('every pcf test and pcf eval test file is stamped', (t) => {
  if (!fs.existsSync(PARSER)) {
    t.skip('the model-apps suite is not present (installed plugin, not a repo checkout)');
    return;
  }
  const { readStamp, TEMPLATE } = require(PARSER);
  const files = [path.join(PLUGIN_ROOT, 'scripts', 'tests'), path.join(REPO_ROOT, 'evals', 'pcf', 'tests')].flatMap(testFiles);
  const findings = files.flatMap((file) => {
    const { stamp, problem } = readStamp(fs.readFileSync(file, 'utf8'));
    return stamp ? [] : [`${path.relative(REPO_ROOT, file)}: ${problem || `no stamp: make line 1 ${TEMPLATE}`}`];
  });
  assert.deepEqual(findings, []);
});
