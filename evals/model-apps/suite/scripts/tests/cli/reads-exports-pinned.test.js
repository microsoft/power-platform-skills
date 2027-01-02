'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The functions the read scripts export (to other modules, tests and the evaluation helpers) answer as they did before the scripts'
// logic moved into the engine: the same value, or the same class, code, status and message thrown, and the same requests — for the
// inputs their callers pass and the odd ones a caller could (helpers/reads-export-vectors.js). The golden was recorded from the
// scripts as they were before the move; it is not regenerated to accept a change (an export that must change says so in its own test).
// Recording: READS_EXPORTS_RECORD_FROM=<prefix> loads `scripts/<prefix><name>.js` (an earlier copy) and writes the golden.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runVectors } = require('../helpers/reads-export-vectors.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'reads-exports-pins.json');
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');

test('the read scripts\' exports answer what they answered before the move', async () => {
  const prefix = process.env.READS_EXPORTS_RECORD_FROM;
  const answers = await runVectors((name) => require(path.join(SCRIPTS, `${prefix || ''}${name}.js`)));
  if (prefix) {
    fs.writeFileSync(GOLDEN, JSON.stringify(answers, null, 2) + '\n');
    return;
  }
  const pinned = require('../helpers/lead-query.js').withoutLeadQuery(JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
  assert.deepEqual(Object.keys(answers), Object.keys(pinned));
  for (const name of Object.keys(pinned)) assert.deepEqual(answers[name], pinned[name], name);
});
