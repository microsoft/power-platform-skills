'use strict'; // @test area=cli layer=entry kind=behaviour
// scripts/modelapps.js — one dispatcher for the engine's operations, run in-process. It answers what the per-operation CLIs
// answer (the build's dry-run payload, the linter's report), and a batch runs several operations in ONE process: the seam a
// sign-in cache would sit behind (each CLI process signs in again today). No environment is contacted: the plan is offline.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const SAMPLE = path.resolve(SCRIPTS, '..', 'samples', 'app-spec.project-tracker.json');
const ENV_URL = 'https://contoso.crm.dynamics.com';

function run(script, args, cwd) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function workdir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modelapps-dispatcher-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(SAMPLE, path.join(dir, 'app-spec.json'));
  return dir;
}

const lines = (stdout) => stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('app.plan through the dispatcher answers what build-model-app.js prints for the same offline dry run', (t) => {
  const dir = workdir(t);
  const args = ['--env', ENV_URL, '--spec', '@app-spec.json', '--no-live-plan'];
  const cli = run('build-model-app.js', args, dir);
  const viaDispatcher = run('modelapps.js', ['app.plan', ...args], dir);
  assert.strictEqual(cli.code, 0, cli.stderr);
  assert.strictEqual(viaDispatcher.code, 0, viaDispatcher.stderr);
  const [envelope] = lines(viaDispatcher.stdout);
  assert.strictEqual(envelope.ok, true);
  assert.deepStrictEqual(envelope.result.payload, JSON.parse(cli.stdout));
  // The plan the build prints on stderr is printed the same way: the implementation behind the operation is the same code.
  assert.strictEqual(viaDispatcher.stderr, cli.stderr);
});

test('app.plan of an App Spec the validation refuses exits 1 through the dispatcher, as build-model-app.js does', (t) => {
  const dir = workdir(t);
  const spec = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ ...spec, entities: [] }));
  const args = ['--env', ENV_URL, '--spec', '@app-spec.json', '--no-live-plan'];
  const cli = run('build-model-app.js', args, dir);
  const viaDispatcher = run('modelapps.js', ['app.plan', ...args], dir);
  const [envelope] = lines(viaDispatcher.stdout);
  assert.equal(envelope.result.ok, false, 'the plan itself failed its validation');
  assert.strictEqual(cli.code, 1, cli.stderr);
  assert.strictEqual(viaDispatcher.code, 1, viaDispatcher.stderr);
});

test('spec.render of an App Spec its app view cannot draw answers SPEC_INVALID with the findings, not the renderer\'s crash', (t) => {
  const dir = workdir(t);
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify({ pages: [null] }));
  const r = run('modelapps.js', ['spec.render', '--spec', '@app-spec.json', '--view', 'app'], dir);
  assert.strictEqual(r.code, 1, r.stderr);
  const [envelope] = lines(r.stdout);
  assert.strictEqual(envelope.ok, false);
  assert.strictEqual(envelope.error.code, 'SPEC_INVALID');
  assert.strictEqual(envelope.error.outcome, 'nothing');
  assert.ok(envelope.error.details.errors.includes('pages[0] must be an object'), JSON.stringify(envelope.error.details));
});

test('spec.lint through the dispatcher answers what lint-app-spec.js --json prints', (t) => {
  const dir = workdir(t);
  const cli = run('lint-app-spec.js', ['--json', '--spec', '@app-spec.json'], dir);
  const [envelope] = lines(run('modelapps.js', ['spec.lint', '--spec', '@app-spec.json'], dir).stdout);
  assert.deepStrictEqual(envelope.result, JSON.parse(cli.stdout));
});

test('--batch runs several operations in one process and answers each in order, a bad line in place', (t) => {
  const dir = workdir(t);
  const batch = [
    ['spec.validate', '--spec', '@app-spec.json'],
    ['spec.render', '--spec', '@app-spec.json', '--view', 'app'],
    ['app.plan', '--env', ENV_URL, '--spec', '@app-spec.json', '--no-live-plan'],
    ['app.deploy', '--spec', '@app-spec.json'],
    ['spec.lint', '--spec', '@app-spec.json', '--profile', 'deploy'],
  ];
  fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify(batch));
  const r = run('modelapps.js', ['--batch', '@batch.json'], dir);
  const envelopes = lines(r.stdout);
  assert.deepStrictEqual(envelopes.map((e) => [e.op, e.ok]), [
    ['spec.validate', true], ['spec.render', true], ['app.plan', true], ['app.deploy', false], ['spec.lint', true],
  ]);
  assert.strictEqual(envelopes[3].error.code, 'INVALID_INPUT');
  assert.match(envelopes[3].error.message, /unknown operation 'app\.deploy'/);
  assert.strictEqual(envelopes[1].result.text, run('preview-app.js', ['app-spec.json'], dir).stdout);
  // One envelope failed, so the batch exits 1 — set through process.exitCode, after every line was answered.
  assert.strictEqual(r.code, 1);
});

test('--describe prints the catalogue the local profile allows', (t) => {
  const description = JSON.parse(run('modelapps.js', ['--describe'], workdir(t)).stdout);
  assert.strictEqual(description.profile.name, 'local');
  assert.deepStrictEqual(description.operations.map((o) => o.id), ['spec.validate', 'spec.lint', 'spec.render', 'app.plan', 'app.build', 'app.verify', 'app.read', 'app.teardown.plan', 'app.teardown', 'data.plan', 'data.add', 'data.fix', 'solution.provision', 'app.list', 'ai.preflight', 'page.sharedCheck', 'page.baseCheck', 'table.lookupMetadata', 'app.commandStates', 'connector.describe', 'connection.list', 'customApi.list', 'language.list', 'table.list', 'solution.inspect', 'spec.writeDoc', 'promotion.plan', 'solution.addPage', 'dataverse.request', 'dataverse.read', 'solution.settings', 'dataverseOperation.list', 'connectionReference.create', 'entities.provision', 'app.create', 'page.upload', 'page.command', 'configuration.recover']);
  for (const id of ['app.read', 'app.teardown.plan']) assert.strictEqual(description.operations.find((o) => o.id === id).native, true, id);
  // The dispatcher names each native operation it refuses, and the host module holds the command that runs each today: the two agree.
  assert.deepStrictEqual(Object.keys(require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js').NATIVE_COMMANDS), description.operations.filter((o) => o.native).map((o) => o.id));
});

// --describe lists app.read and app.teardown.plan as native: the host's ports come with each call, and this dispatcher supplies none, so it refuses the
// operation by name (not as unknown) and reads nothing.
test('a native operation is refused by name: the dispatcher does not supply the ports a native operation needs', (t) => {
  for (const id of ['app.read', 'app.teardown.plan']) {
    const r = run('modelapps.js', [id, '--input', '@missing.json'], workdir(t));
    assert.strictEqual(r.code, 1, id);
    const envelope = JSON.parse(r.stdout);
    assert.strictEqual(envelope.error.code, 'INVALID_INPUT', id);
    assert.match(envelope.error.message, /needs the host's ports for each call/, id);
    assert.doesNotMatch(envelope.error.message, /unknown operation/, id);
  }
});

test('a command line the dispatcher cannot read exits 2 with the reason', (t) => {
  const r = run('modelapps.js', ['--frobnicate'], workdir(t));
  assert.strictEqual(r.code, 2);
  assert.match(r.stderr, /Usage: node modelapps\.js/);
  assert.strictEqual(r.stdout, '');
});

// An --input file and explicit flags: the flags are applied whether or not --spec is given, at both levels of a plan's input, and a
// spec's defaults fill only what neither gives. Without this an explicitly offline plan (--no-live-plan) could run live reads.
test('explicit flags override an --input file for app.plan and app.verify, with or without --spec', (t) => {
  const { requestFor } = require('../../../../../../plugins/model-apps/scripts/modelapps.js');
  const dir = workdir(t);
  const old = { env: 'https://old.crm.dynamics.com', workspaceDir: path.join(dir, 'old-ws'), languageCode: 1033 };
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ ...old, spec: JSON.parse(fs.readFileSync(SAMPLE, 'utf8')), options: { ...old, livePlan: true } }));
  const newWs = path.join(dir, 'new-ws');
  const flags = ['--input', path.join(dir, 'plan.json'), '--env', ENV_URL, '--workspace', newWs, '--no-live-plan', '--language-code', '1036'];
  const plan = requestFor(['app.plan', ...flags]).input;
  for (const level of [plan, plan.options]) {
    assert.strictEqual(level.env, ENV_URL);
    assert.strictEqual(level.workspaceDir, newWs);
    assert.strictEqual(level.languageCode, 1036);
  }
  assert.strictEqual(plan.options.livePlan, false);

  // With --spec as well: the file's own value stands where no flag is given, and the spec's defaults fill what the file leaves out.
  fs.writeFileSync(path.join(dir, 'opts.json'), JSON.stringify({ options: { livePlan: false } }));
  const withSpec = requestFor(['app.plan', '--input', path.join(dir, 'opts.json'), '--spec', path.join(dir, 'app-spec.json'), '--env', ENV_URL]).input;
  assert.strictEqual(withSpec.options.livePlan, false);
  assert.strictEqual(withSpec.options.env, ENV_URL);
  assert.strictEqual(withSpec.options.profile, 'plan');
  assert.strictEqual(withSpec.workspaceDir, path.join(dir, '.maker-workspace'));
  assert.ok(Array.isArray(withSpec.options.phases) && withSpec.options.phases.length > 0);

  fs.writeFileSync(path.join(dir, 'verify.json'), JSON.stringify({ env: old.env, workspaceDir: old.workspaceDir }));
  const verify = requestFor(['app.verify', '--input', path.join(dir, 'verify.json'), '--workspace', newWs, '--env', ENV_URL]).input;
  assert.strictEqual(verify.workspaceDir, newWs);
  assert.strictEqual(verify.env, ENV_URL);
});

// A malformed `options` in an --input file is refused as the engine refuses it (INVALID_INPUT), before any merge: spread into the
// flags' object, `[]` became `{}`, and an empty options object is a LIVE plan — so the build would have run for an input it never took.
test('an --input file whose options is not an object is refused before the plan delegate is called, flags or not', async (t) => {
  const { runLines } = require('../../../../../../plugins/model-apps/scripts/modelapps.js');
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const dir = workdir(t);
  let delegated = 0;
  const { planFiles } = require('../../../engine/tests/helpers/plan-files.js');
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: () => { delegated += 1; return { ok: true }; } }) });
  const spec = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
  for (const [name, options] of [['array', []], ['null', null], ['string', 'live']]) {
    const file = path.join(dir, `bad-${name}.json`);
    fs.writeFileSync(file, JSON.stringify({ spec, env: ENV_URL, workspaceDir: path.join(dir, 'ws'), options }));
    for (const extra of [[], ['--env', ENV_URL], ['--spec', path.join(dir, 'app-spec.json')], ['--no-live-plan']]) {
      const [envelope] = await runLines([['app.plan', '--input', file, ...extra]], { engine });
      assert.strictEqual(envelope.ok, false, `${name} ${extra.join(' ')}`);
      assert.strictEqual(envelope.error.code, 'INVALID_INPUT');
      assert.match(envelope.error.message, new RegExp(`'options' must be an object, got ${name}`));
    }
  }
  assert.strictEqual(delegated, 0, 'the build was never asked to plan');
});

// --spec beside a file that gives env, workspaceDir and languageCode only at the top: each value is resolved ONCE (flag > file > the
// spec's default) and that one answer fills both levels. Before, the build got the file's workspace AND the spec folder's, and no
// opts.env / opts.languageCode — and the command-state planner reads opts.env for the environment's origin.
test('with --spec, a value the --input file gives only at the top reaches the build once, at both levels', async (t) => {
  const { runLines } = require('../../../../../../plugins/model-apps/scripts/modelapps.js');
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const dir = workdir(t);
  const { planFiles } = require('../../../engine/tests/helpers/plan-files.js');
  // `seen` is what the build's phases were handed (the plan host's env and workspace, and the options they ran with); `input` is the
  // request's own, for the top-level values the plan reads itself.
  let seen;
  let input;
  const nodeEngine = createNodeEngine({ env: {}, files: planFiles({ build: (command) => { seen = command; return { ok: true }; } }) });
  const engine = { run: (request, options) => { input = request.input; return nodeEngine.run(request, options); } };
  const fileWs = path.join(dir, 'file-ws');
  const file = path.join(dir, 'top.json');
  fs.writeFileSync(file, JSON.stringify({ env: ENV_URL, workspaceDir: fileWs, languageCode: 1036, options: { livePlan: false } }));
  const [envelope] = await runLines([['app.plan', '--input', file, '--spec', path.join(dir, 'app-spec.json')]], { engine });
  assert.strictEqual(envelope.ok, true, envelope.error && envelope.error.message);
  assert.strictEqual(seen.env, ENV_URL);
  assert.strictEqual(seen.opts.env, ENV_URL);
  assert.strictEqual(seen.workspaceDir, fileWs);
  assert.strictEqual(seen.opts.workspaceDir, fileWs);
  assert.strictEqual(input.languageCode, 1036);
  assert.strictEqual(seen.opts.languageCode, 1036);
  assert.strictEqual(seen.opts.livePlan, false);
  // The validation profile is the plan's own (engine/build/plan-run.js validates with it) rather than a phase option.
  assert.strictEqual(input.options.profile, 'plan', 'the spec still fills what neither the file nor a flag gives');

  // A value the file gives only inside options fills the top level too; a flag still outvotes the file.
  fs.writeFileSync(file, JSON.stringify({ options: { env: 'https://old.crm.dynamics.com', workspaceDir: fileWs, livePlan: false } }));
  await runLines([['app.plan', '--input', file, '--spec', path.join(dir, 'app-spec.json'), '--env', ENV_URL]], { engine });
  assert.strictEqual(seen.env, ENV_URL);
  assert.strictEqual(seen.opts.env, ENV_URL);
  assert.strictEqual(seen.workspaceDir, fileWs);
  assert.strictEqual(seen.opts.workspaceDir, fileWs);

  // Neither file nor flag names a workspace: the spec folder's default fills both levels.
  fs.writeFileSync(file, JSON.stringify({ env: ENV_URL, options: { livePlan: false } }));
  await runLines([['app.plan', '--input', file, '--spec', path.join(dir, 'app-spec.json')]], { engine });
  assert.strictEqual(seen.workspaceDir, path.join(dir, '.maker-workspace'));
  assert.strictEqual(seen.opts.workspaceDir, path.join(dir, '.maker-workspace'));
});

test('a batch whose operation cannot load its implementation fails before its first command, as when every implementation loaded with the engine', (t) => {
  // A damaged install: one module only spec.render's implementation loads (features/forms/preview.js) throws when it is required.
  // The batch names app.plan first, whose dry run answers and prints: before the implementations loaded lazily, the engine (and
  // every implementation) loaded before any command ran, so the batch did nothing but fail with the module's error. It still must:
  // nothing printed, no file written, and the same error (class, code, message) out of the dispatcher.
  const dir = workdir(t);
  const broken = path.join(SCRIPTS, '..', 'engine', 'features', 'forms', 'preview.js');
  fs.writeFileSync(path.join(dir, 'damage.js'), `'use strict';
    const Module = require('node:module'); const load = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(broken)}) throw Object.assign(new TypeError('damaged install'), { code: 'DAMAGED_INSTALL' });
      return load.apply(this, arguments);
    };`);
  fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify([
    ['app.plan', '--env', ENV_URL, '--spec', '@app-spec.json', '--no-live-plan'],
    ['spec.render', '--spec', '@app-spec.json', '--view', 'form'],
  ]));
  const before = fs.readdirSync(dir).sort();
  // The dispatcher is required and its main() called, so the error object itself is seen wherever it is thrown (on require, when
  // the engine loaded every implementation; at the batch's start now).
  const script = `(async () => {
    let failure = null;
    try { await require(${JSON.stringify(path.join(SCRIPTS, 'modelapps.js'))}).main(['--batch', '@batch.json']); } catch (e) { failure = { name: e.name, code: e.code, message: e.message }; }
    require('node:fs').writeFileSync(3, JSON.stringify(failure));
  })();`;
  const r = spawnSync(process.execPath, ['--require', path.join(dir, 'damage.js'), '-e', script], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'], env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.deepStrictEqual(JSON.parse(r.output[3]), { name: 'TypeError', code: 'DAMAGED_INSTALL', message: 'damaged install' });
  assert.strictEqual(r.stdout, '', 'no envelope: the first command did not run');
  assert.strictEqual(r.stderr, '');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), before, 'no file written');
});
