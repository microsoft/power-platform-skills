'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The verify command line hands the verify host its own deployment check once, as it composes the engine
// (scripts/verify-model-app.js), and the host recognises that check from where it holds it (by it, the host names the command's own
// environment read-only; the run itself is the engine's, engine/verify/verify-run.js): it never reads verify-model-app.js's
// public export `verifyDeployment`, neither to recognise the command's check nor to call it. So what the export holds, or
// whether it is there at all, changes nothing a verify does — as before the host had a copy-free path, when the export was
// never read — and a function of anyone else's, however it is handed to the host, is handed a writable copy of the spec, never
// the admitted (frozen) one. Each state runs the real command line in a fresh process against the repository's fake Dataverse
// (helpers/memory-budget.js, the `small` spec), with helpers/verify-export-probe.js preloaded to set the state, and is compared
// with the same command run with the export untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook, not the hook of one of the
// concurrent cases below.
require('../helpers/temp-dirs.js');

const PROBE = path.join(SORTED_TESTS_DIR, 'helpers', 'verify-export-probe.js');
const STATES = ['replaced-before', 'deleted-before', 'replaced-after', 'deleted-after', 'callable-after', 'getter-genuine', 'getter-throws', 'second'];

test('what verify-model-app.js publishes as verifyDeployment never changes what a verify does, nor whose check gets the frozen spec', { timeout: 240000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const run = (state) => {
    if (!state) return measure({ command: 'verify', input: 'small', traceGc: false });
    const record = path.join(dir, `${state}.json`);
    const preload = path.join(dir, `${state}.js`);
    fs.writeFileSync(preload, `require(${JSON.stringify(PROBE)})(${JSON.stringify(state)}, ${JSON.stringify(record)});\n`);
    return measure({ command: 'verify', input: 'small', traceGc: false, nodeFlags: ['--require', preload] })
      .then((result) => ({ ...result, record: JSON.parse(fs.readFileSync(record, 'utf8')) }));
  };
  const [control, ...states] = await Promise.all([run(null), ...STATES.map(run)]);
  assert.equal(control.status, 0, control.stderr);
  assert.ok(control.requests > 0, 'the control verified against the fake environment');
  // All states at once, so a difference names every state it is in.
  const seen = {};
  const want = {};
  for (const [i, state] of STATES.entries()) {
    const got = states[i];
    seen[state] = { status: got.status, requests: got.requests, stdout: got.stdout, stderr: got.stderr, leftovers: got.leftovers, getterReads: got.record.getterReads, replacementCalls: got.record.replacementCalls };
    want[state] = { status: control.status, requests: control.requests, stdout: control.stdout, stderr: control.stderr, leftovers: control.leftovers, getterReads: 0, replacementCalls: 0 };
  }
  // The second module's check ran through each channel the host offers, and each time was handed a writable copy.
  seen.second.secondFrozen = states[STATES.indexOf('second')].record.secondFrozen;
  want.second.secondFrozen = typeof require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js').ownVerifyCheck === 'function' ? [false, false] : [false];
  assert.deepEqual(seen, want, 'as with the export untouched, which is never read and never called; a second module\'s check gets a copy');
});
