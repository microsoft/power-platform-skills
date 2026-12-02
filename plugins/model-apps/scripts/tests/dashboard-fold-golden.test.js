'use strict'; // @test area=build layer=recorded kind=golden
// The dashboard modules a build creates, recovers and publishes a dashboard through, pinned as recorded from the code before they
// moved into the engine (helpers/dashboard-vectors.js): exactly when the recovery workspace's isolated folder is made and
// removed on every path (a finished settle, a failed one, an initialisation that fails, a second activation, a removal that
// fails, a coordinator whose close throws), what the maker SDK it builds is handed, the create reopen's rules, the plain
// publication's saved-layer read, its create-answer classification (a 201 naming another form included) and its recovery of a
// recorded dashboard (each request, guard, add and clear in order, and each stop's words), and the declared reconcile's pure
// members and publish over the contract. A changed answer can let a build create a second dashboard, adopt a row that is not
// its own, delete a folder it did not make or publish what it never proved, so the record is never regenerated to make this
// pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const GOLDEN = require('./fixtures/dashboard-fold-golden.json');

// The library's Node modules, in a process of their own (their folder and maker SDK replaced process-wide by the scenarios').
function nodeAnswers() {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'helpers', 'dashboard-fold-node.js')], {
    encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out);
}

test('the library\'s dashboard modules make and remove the recovery workspace, recover, classify and publish exactly as recorded', () => {
  const answers = nodeAnswers();
  for (const [name, recorded] of Object.entries(GOLDEN)) assert.deepStrictEqual(answers[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
});
