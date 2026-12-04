'use strict'; // @test area=build layer=entry kind=pin
// The Node engine host serves app.build (host/engine-node-host.js createNodeEngine with its default ports, host/build-apply-node.js):
// the build command run whole with its apply sent through the engine instead (helpers/engine-app-build-preload.js) gives what the
// command gives on its own — every request with its body and in order, every file in order, the printed text and the exit — for:
//   - committed route-oracle recordings of the command (replayed): a cold apply, an apply again, a changed-only apply, a removal (the
//     theme's setting row), a rebuild that needs approvals and prints them, and the approved rebuild;
//   - the apply pins' sweep (fixtures/apply-pins/sweep.json, the command's own runs summarised): a fault at one write and the rerun
//     after it, for an answer lost after the write and for a 500, and another process holding the app's build lease.
// And, in a process of its own: the engine refuses a malformed spec and a dry run's option before it takes the lease (nothing loaded
// of the build, nothing written), and an engine start-up and its --describe load nothing of the build.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const recorder = require('./helpers/route-oracle-recorder.js');
const fold = require('./helpers/fold-switch.js');
const { sweepOne } = require('./record-apply-pins.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const PRELOAD = path.join(__dirname, 'helpers', 'engine-app-build-preload.js');
const RECORDINGS = path.resolve(PLUGIN, '..', '..', 'evals', 'model-apps', 'engine', 'recordings', 'route-oracle', 'build');
const SWEEP = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'apply-pins', 'sweep.json'), 'utf8'));
const SIDECAR = 'engine-app-build.json';

const REPLAYS = ['cold-representative', 'full-reapply-unchanged', 'changed-only-unchanged', 'theme-removed', 'command-state-approval-required', 'command-state-new'];
const SWEEPS = ['entity~lost', 'entity~lost~rerun', 'entity~500', 'entity~500~rerun', 'lease-held'];

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-app-build-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const servedBeside = (events) => {
  const at = path.join(path.dirname(events), SIDECAR);
  return fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : null;
};

// Every run starts at once: each is its own child process.
const replays = Object.fromEntries(REPLAYS.map((name) => [name, (async () => {
  const expected = fold.foldRecording(fs.readFileSync(path.join(RECORDINGS, `${name}.jsonl`), 'utf8').replace(/\r\n/g, '\n'));
  const header = JSON.parse(expected.slice(0, expected.indexOf('\n')));
  const run = await recorder.runEntry({ header, mode: 'replay', workDir: path.join(root, name, 'run'), preloads: [PRELOAD], buildRoute: null });
  const same = (text) => (fold.relaxed() ? recorder.foldProvenance(text) : text);
  const actual = recorder.oracleLines(header, run).split('\n').filter((l) => !l.includes(`/${SIDECAR}"`)).join('\n');
  return { diff: recorder.diffLines(same(expected), same(actual)) };
})()]));
const sweeps = Object.fromEntries(SWEEPS.map((name) => [name, sweepOne(name, path.join(root, `sweep-${name.replace(/~/g, '-')}`), [PRELOAD])]));

for (const name of REPLAYS) {
  test(`app.build through the Node engine host gives the command's own recording: ${name}`, async () => {
    const { diff } = await replays[name];
    assert.deepEqual(diff, []);
  });
}

for (const name of SWEEPS) {
  test(`app.build through the Node engine host gives the command's own run: ${name}`, async () => {
    const summary = await sweeps[name];
    assert.deepEqual(summary, SWEEP[name]);
  });
}

// The runs above went through the engine (not the command's own call of the apply): the preload's sidecar names one app.build each.
test('each run sent its apply through the engine once', async () => {
  const dirs = fs.readdirSync(root);
  await Promise.all([...Object.values(replays), ...Object.values(sweeps)]);
  const served = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.name === SIDECAR) served.push(JSON.parse(fs.readFileSync(at, 'utf8')));
    }
  };
  for (const dir of dirs) walk(path.join(root, dir));
  assert.equal(served.length, REPLAYS.length + SWEEPS.length);
  for (const one of served) assert.deepEqual(one.map((s) => s.op), ['app.build']);
  // The lease another process holds is refused by the operation's own lease (files.appLease).
  assert.ok(served.some((one) => one[0].ok === false), 'no run ended in a refusal from the engine');
});

// In a process of its own, so that what the build loads is not already loaded by this file. The operation's own descriptor
// (engine/operations/app-build.js) is not counted: the engine's operation list loads every descriptor at its start, and the descriptor
// loads the apply (engine/build/apply-run.js) only when it runs.
test('the engine refuses before the lease and loads nothing of the build until app.build runs', () => {
  const work = fs.mkdtempSync(path.join(root, 'refuse-'));
  const script = `
    const fs = require('fs');
    const build = () => Object.keys(require.cache).map((k) => k.replace(/\\\\/g, '/')).filter((k) => /scripts\\/build-model-app\\.js$|scripts\\/host\\/build-apply-ports\\.js$|engine\\/build\\/|scripts\\/lib\\/sdk-build\\.js$/.test(k)).map((k) => k.split('/').slice(-2).join('/')).sort();
    const { createNodeEngine } = require('./scripts/host/engine-node-host.js');
    const engine = createNodeEngine({ env: process.env, defaults: true });
    const afterStart = build();
    engine.describe();
    const afterDescribe = build();
    const base = { env: 'https://contoso.crm.dynamics.com', workspaceDir: ${JSON.stringify(work)} };
    const spec = { schemaVersion: 2, solution: { uniqueName: 'Desk', publisherPrefix: 'new' }, app: { name: 'Desk' } };
    (async () => {
      const malformed = await engine.run({ op: 'app.build', input: { ...base, spec: 'not a spec', options: { apply: true } } });
      const dryRun = await engine.run({ op: 'app.build', input: { ...base, spec, options: { apply: true, livePlan: true } } });
      process.stdout.write(JSON.stringify({ afterStart, afterDescribe, refusals: [malformed, dryRun].map((e) => [e.ok, e.error && e.error.code]), afterRefusals: build(), written: fs.readdirSync(${JSON.stringify(work)}) }));
    })();`;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.afterStart, []);
  assert.deepEqual(out.afterDescribe, []);
  assert.deepEqual(out.refusals, [[false, 'INVALID_INPUT'], [false, 'INVALID_INPUT']]);
  assert.deepEqual(out.afterRefusals, []);
  assert.deepEqual(out.written, []);
});
