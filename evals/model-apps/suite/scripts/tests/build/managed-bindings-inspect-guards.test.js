'use strict'; // @test area=build layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The managed binding store's check of its record file asks lstat's answer in the order it did before its rules moved into the engine
// and its file work behind the store port, and turns only a failed lstat into its own "could not be inspected" refusal
// (fixtures/managed-bindings-inspect-guards.json, recorded from that code by this file's --write). A link is refused "is not a plain
// file" without being asked whether it is a file or its link count; a non-file without its link count; a file with two links without
// its size; and what asking the stats throws reaches the caller as it was thrown (no code), not as the store's refusal. Over lstat
// doubles an embedder could supply (helpers/managed-bindings-inspect-guards-child.js); the stock Node stats throw from none of these.
//
//   node managed-bindings-inspect-guards.test.js --write <plugin root>   records the fixture from that plugin
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'managed-bindings-inspect-guards-child.js');
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'managed-bindings-inspect-guards.json');

function answersOf(root) {
  const run = spawnSync(process.execPath, [CHILD, root, makeTempDir('mb-inspect-guards-')], {
    encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  if (run.status !== 0) throw new Error(`the guard child failed: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

if (process.argv[2] === '--write') {
  if (!process.argv[3]) throw new Error('usage: node managed-bindings-inspect-guards.test.js --write <plugin root>');
  fs.writeFileSync(FIXTURE, `${JSON.stringify(answersOf(path.resolve(process.argv[3])), null, 2)}\n`);
} else {
  require('../helpers/own-temp-folder.js');
  test('each lstat double is asked what it was asked, and answered as it was answered, before the cut', () => {
    const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepEqual(answersOf(path.join(PLUGIN_ROOT)), recorded);
  });
}
