'use strict'; // @test area=cli layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The grant:role: approval keys (engine/features/security/grant-approval.js) load where they are first needed, not with the plan and
// build operations that need them: a plan that declares no grant and is handed no grant approval never loads them
// (command-module-count.test.js). Moving a load from an operation's start to its first use makes a failing load observable where it
// was not before - an installation that cannot load that one file used to stop every plan and build as it started. So each run that
// does need the keys is checked here against an installation that cannot load them (helpers/grant-approval-unloadable.js), each in
// a fresh process: the run that never needs them runs, and every run that does refuses - none goes on without its keys, and an apply
// sends no write.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { measure } = require('../helpers/memory-budget.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const UNLOADABLE = path.join(SORTED_TESTS_DIR, 'helpers', 'grant-approval-unloadable.js');
const LOAD_FAILED = 'grant-approval.js cannot be loaded in this installation';
const PERSONA = Object.freeze({ persona: 'Kitchen Planner', jobs: [{ name: 'Plan projects', surfaces: ['Projects'], privileges: [{ entity: 'contoso_project', access: ['read'], scope: 'businessUnit' }] }] });
const PERSONA_KEY = 'grant:role:kitchen%20planner@root/contoso_project/read=businessUnit';

function sampleFolder(change = null) {
  const dir = makeTempDir('grant-approval-unloadable-');
  fs.mkdirSync(path.join(dir, 'app'));
  const sample = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'app', 'app-spec.json'), JSON.stringify(change ? change(sample) : sample, null, 2));
  return { dir, specFile: path.join(dir, 'app', 'app-spec.json') };
}

function unloadable(args, cwd) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return spawnSync(process.execPath, args, {
    cwd, encoding: 'utf8', timeout: 120000,
    env: { ...env, NODE_OPTIONS: `--require "${UNLOADABLE.split(path.sep).join('/')}"`, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
}
const dryPlan = ({ dir, specFile }, ...more) => unloadable([path.join(PLUGIN, 'scripts', 'build-model-app.js'),
  '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${specFile}`, '--no-live-plan', ...more], dir);

test('an installation that cannot load the approval keys still makes the plan of a spec that declares no grant', () => {
  const ran = dryPlan(sampleFolder());
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /"ok":true,"dryRun":true,"livePlan":false/);
  assert.ok(!ran.stderr.includes(LOAD_FAILED), ran.stderr);
});

test('an installation that cannot load the approval keys refuses a plan handed a grant approval, and makes no plan', () => {
  const ran = dryPlan(sampleFolder(), '--authorize', PERSONA_KEY);
  assert.notEqual(ran.status, 0, ran.stdout);
  assert.equal(ran.stdout, '');
  assert.ok(ran.stderr.includes(LOAD_FAILED), ran.stderr);
});

test('an installation that cannot load the approval keys refuses the plan of a spec that declares a grant, rather than show it without its key', () => {
  const ran = dryPlan(sampleFolder((sample) => ({ ...sample, personas: [PERSONA] })));
  assert.notEqual(ran.status, 0, ran.stdout);
  assert.doesNotMatch(ran.stdout, /"ok":true/);
  assert.ok(ran.stderr.includes(LOAD_FAILED), ran.stderr);
});

test('an installation that cannot load the approval keys has the plan and build operations refuse a grant approval they cannot check', () => {
  const { dir, specFile } = sampleFolder();
  const probe = `const { findOperation } = require(${JSON.stringify(path.join(PLUGIN, 'engine', 'operations', 'registry.js'))});
const spec = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(specFile)}, 'utf8'));
process.stdout.write(JSON.stringify(['app.plan', 'app.build'].map((id) => findOperation(id).admit({ spec, options: { authorizedRoleGrants: [${JSON.stringify(PERSONA_KEY)}] } }))));`;
  const ran = unloadable(['-e', probe], dir);
  assert.equal(ran.status, 0, ran.stderr);
  const refusal = { code: 'not-in-enum', path: ['options', 'authorizedRoleGrants'], problem: 'the grant:role: approvals could not be checked against this spec' };
  for (const findings of JSON.parse(ran.stdout)) assert.deepEqual(findings.filter((f) => f.path[1] === 'authorizedRoleGrants'), [refusal]);
});

test('an installation that cannot load the approval keys sends no write for the apply of a persona', { timeout: 300000 }, async () => {
  const result = await measure({ command: 'cold', input: 'persona', traceGc: false, nodeFlags: ['--require', UNLOADABLE] });
  assert.notEqual(result.status, 0, result.stderr);
  assert.equal(result.writes, 0, result.stderr);
  assert.ok(result.stderr.includes(LOAD_FAILED), result.stderr);
});
