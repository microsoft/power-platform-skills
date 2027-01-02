'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the authoring commands print when the code under them crashes on a malformed App Spec. preview-app.js, preview-form.js and
// lint-app-spec.js run the engine's spec.render / spec.lint, and a renderer or validator that throws (a list that is not a list,
// a name that is not a string) answers OPERATION_FAILED carrying the original error; the command rethrows it, so Node prints
// it as an uncaught exception and exits 1. That output is part of the command line's behaviour and was recorded from these
// commands as they ran before the operations moved into the engine (golden/crash-stderr-of-commands.json): one case per distinct crash
// found in the recorded App Spec corpus. A case a fix stops crashing (the input now gets a finding) leaves the recording, and the
// finding is tested where the rule is (corpus-460's `a webResource name must be text`: app-spec.test.js).
// preview-app.js's cases no longer crash: spec.render refuses an App Spec its app view cannot draw (SPEC_INVALID with the
// validator's errors), and the command prints those findings and exits 1; the recording holds that report in their place.
//
// Pinned byte for byte: the exit status, stdout, and stderr down to the error's own line — the throwing file and line, the
// source line, the caret under the failing expression and the error's name and message. Not pinned: the `    at …` frames and
// the closing `Node.js vNN` line (helpers/cli-crash.js pinCrash says why).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { pinCrash, runCrashCase } = require('../helpers/cli-crash.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'crash-stderr-of-commands.json');

test('a command that crashes on a malformed App Spec prints what it printed when it was recorded', (t) => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-crash-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const cases = Object.entries(golden.cases);
  assert.ok(cases.length >= 20, `only ${cases.length} cases recorded`);
  for (const [id, want] of cases) {
    const [command, index] = id.split('/corpus-');
    assert.deepEqual(runCrashCase(command, Number(index), PLUGIN, work), want, id);
  }
});

test('pinCrash keeps the report down to the error line and drops only the frames and the Node version', () => {
  const root = path.join(path.sep, 'checkout', 'plugins', 'model-apps');
  const file = path.join(root, 'engine', 'x.js');
  const raw = [`${file}:3`, '  a.b();', '    ^', '', 'TypeError: a.b is not a function', `    at f (${file}:3:5)`,
    '    at node:internal/main:1:1', '', 'Node.js v22.0.0', ''].join('\r\n');
  assert.equal(pinCrash(raw, root), ['<PLUGIN>/engine/x.js:3', '  a.b();', '    ^', '', 'TypeError: a.b is not a function', '', ''].join('\n'));
});
