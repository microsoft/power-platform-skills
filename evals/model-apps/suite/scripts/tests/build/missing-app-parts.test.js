'use strict'; // @test area=build layer=entry kind=behaviour
// An App Spec without `app`, without `solution`, or without both. The build names the app from the two before its spec is validated (its
// lease and its records are kept under that name), so such a spec stopped a dry run, an apply and the plan operation with
// "Cannot read properties of undefined". Each answers the validation's own refusal now, naming every missing part, as verify and teardown
// always did: nothing is sent, no record or workspace is touched. The commands that take a partial spec still take it.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir, childConfigDir } = require('../helpers/temp-dirs.js');
const { appFolder, command, ENV } = require('../helpers/build-command-harness.js');
const { appUniqueName, missingAppParts } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');
const { runPlanCommand } = require('../../../../../../plugins/model-apps/engine/build/plan-run.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');

const SOLUTION = ['solution.uniqueName is required', 'solution.publisherPrefix is required'];
const APP = ['app.name is required'];
const WHOLE = Object.freeze({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoTasks', displayName: 'Tasks', publisherPrefix: 'contoso' },
  app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_Task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' } }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_Task', title: 'Tasks' }] }] }] },
});
const without = (...parts) => Object.fromEntries(Object.entries(WHOLE).filter(([name]) => !parts.includes(name)));
const PARTIAL = Object.freeze([
  ['no app', without('app'), APP],
  ['a null app', { ...WHOLE, app: null }, APP],
  ['no solution', without('solution'), SOLUTION],
  ['neither', without('app', 'solution'), [...SOLUTION, ...APP]],
]);

// The command in its own process, in the app folder. PATH holds node alone, so a run that got as far as a sign-in would answer that the
// Azure CLI is not there, and nothing it does can leave this machine.
function run(script, args, cwd) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir() };
    for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
    const child = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', script), ...args], { cwd, env: { ...env, PATH: path.dirname(process.execPath) }, stdio: ['ignore', 'pipe', 'pipe'] });
    const text = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr']) child[stream].setEncoding('utf8').on('data', (part) => { text[stream] += part; });
    child.on('error', reject);
    child.on('close', (exit) => resolve({ exit, ...text }));
  });
}
function folderWith(spec) {
  const dir = makeTempDir('missing-parts-');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(spec));
  return dir;
}
const treeOf = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .map((entry) => path.join(entry.parentPath || entry.path, entry.name)).sort()
  .map((file) => [path.relative(dir, file), fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null]));

const BUILDS = Object.freeze({
  'an offline dry run': ['--no-live-plan'],
  'a dry run': [],
  'a dry run of one stage': ['--no-live-plan', '--stage', 'data'],
  'an apply': ['--apply'],
  'a changed-only apply': ['--apply', '--changed-only'],
  'an apply that records a dashboard decision': ['--apply', '--authorize', 'resume:dashboard-create:00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002'],
});
for (const [what, flags] of Object.entries(BUILDS)) {
  test(`${what} of a spec without its app or its solution names what is missing, and leaves the folder as it was`, async () => {
    await Promise.all(PARTIAL.map(async ([lacks, spec, errors]) => {
      const dir = folderWith(spec);
      // What an earlier build of the whole spec left here is not this run's to touch.
      fs.mkdirSync(path.join(dir, '.maker-workspace'));
      fs.writeFileSync(path.join(dir, '.maker-workspace', 'kept.json'), '{"kept":true}');
      const before = treeOf(dir);
      const r = await run('build-model-app.js', ['--env', ENV, '--spec', '@app-spec.json', ...flags], dir);
      assert.equal(r.exit, 1, `${lacks}: ${r.stderr}`);
      assert.notEqual(r.stdout, '', `${lacks}: ${r.stderr}`);
      assert.deepEqual(JSON.parse(r.stdout), { ok: false, errors }, lacks);
      assert.equal(r.stderr, `Operation completed with ${errors.length} error(s); see stdout JSON\n`, lacks);
      assert.deepEqual(treeOf(dir), before, lacks);
    }));
  });
}

test('a spec that names its app but has no solution is refused by an apply before its lease and its sign-in', async () => {
  const dir = folderWith({ ...without('solution'), app: { name: 'Tasks', uniqueName: 'contoso_tasks' } });
  const r = await run('build-model-app.js', ['--env', ENV, '--spec', '@app-spec.json', '--apply'], dir);
  assert.deepEqual([r.exit, JSON.parse(r.stdout)], [1, { ok: false, errors: SOLUTION }]);
  assert.deepEqual(fs.readdirSync(dir), ['app-spec.json']);
});

test('the plan operation answers the same refusal, as a refused plan and not as a failed operation', async () => {
  await Promise.all(PARTIAL.map(async ([lacks, spec, errors]) => {
    const dir = makeTempDir('missing-parts-');
    fs.writeFileSync(path.join(dir, 'request.json'), JSON.stringify({ env: ENV, spec, workspaceDir: path.join(dir, 'workspace'), options: { appDir: dir, livePlan: false } }));
    const r = await run('modelapps.js', ['app.plan', '--input', '@request.json'], dir);
    assert.equal(r.exit, 1, lacks);
    assert.deepEqual(JSON.parse(r.stdout), { ok: true, op: 'app.plan', result: { ok: false, payload: { ok: false, errors } }, warnings: [] }, lacks);
    assert.equal(fs.existsSync(path.join(dir, 'workspace')), false, lacks);
  }));
});

test('the plan asks nothing of the workspace or the environment for such a spec, and verify, teardown and the form preview refuse it alike', async () => {
  const touched = [];
  const files = new Proxy({}, { get: (_, name) => (...args) => { touched.push(String(name)); throw new Error(`${String(name)} was called with ${args.length}`); } });
  for (const [lacks, spec, errors] of PARTIAL) {
    const answer = await runPlanCommand({ env: ENV, spec, workspaceDir: 'workspace', opts: { profile: 'plan' } }, { files, validate: validateAppSpec, url: {} });
    assert.deepEqual(answer, { ok: false, payload: { ok: false, errors } }, lacks);
    const dir = folderWith(spec);
    for (const [script, args] of [['verify-model-app.js', ['--env', ENV]], ['teardown-model-app.js', ['--env', ENV]]]) {
      const r = await run(script, [...args, '--spec', '@app-spec.json'], dir);
      assert.deepEqual([r.exit, JSON.parse(r.stdout)], [1, { ok: false, errors }], `${script}, ${lacks}`);
    }
    const form = await run('preview-form.js', ['--spec', '@app-spec.json', '--entity', 'contoso_Task'], dir);
    assert.equal(form.exit, 1);
    for (const error of errors) assert.ok(form.stderr.includes(error), `preview-form, ${lacks}: ${form.stderr}`);
  }
  assert.deepEqual(touched, []);
});

test('a direct caller of the build command is refused before the sign-in, the journal and the SDK', async () => {
  for (const [lacks, spec, errors] of PARTIAL) {
    const folder = appFolder(WHOLE);
    const run = command(folder, {});
    const answer = await run.cli.exports.runBuildCommand({ env: ENV, spec, workspaceDir: folder.workspaceDir, opts: { apply: true, appDir: folder.appDir } });
    assert.deepEqual(answer, { ok: false, payload: { ok: false, errors } }, lacks);
    assert.deepEqual(run.calls, [], lacks);
    assert.equal(fs.existsSync(folder.workspaceDir), false, lacks);
  }
});

test('the commands that take a partial spec still take it', async () => {
  for (const [lacks, spec] of PARTIAL) {
    const dir = folderWith(spec);
    const preview = await run('preview-app.js', ['--spec', '@app-spec.json'], dir);
    assert.equal(preview.exit, 0, `${lacks}: ${preview.stderr}`);
    const doc = await run('write-app-spec-doc.js', ['--spec', '@app-spec.json'], dir);
    assert.deepEqual([doc.exit, JSON.parse(doc.stdout).ok], [0, true], `${lacks}: ${doc.stderr}`);
  }
});

test('every spec the validation accepts names its app, and what is missing is told part by part', () => {
  assert.deepEqual(missingAppParts(WHOLE), []);
  assert.equal(appUniqueName(WHOLE), 'contoso_tasks');
  // Present but empty is the validation's to refuse, as it was: the name is made without failing.
  assert.deepEqual(missingAppParts({ app: {}, solution: {} }), []);
  for (const none of [null, undefined, [], {}, 'text']) {
    assert.deepEqual(missingAppParts(none), ['solution', 'app']);
    assert.equal(validateAppSpec(none, { profile: 'structural' }).ok, false);
  }
});
