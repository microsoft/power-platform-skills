'use strict'; // @test area=build layer=unit kind=behaviour
// configuration.recover's admission and its failures, through the engine over the Node host (createEngine with the recovery command
// line's own host, scripts/host/configuration-recovery-node.js):
//   - an input the command could not run (a wrong type, a blank value, a malformed id or token) is INVALID_INPUT before any capability
//     or port is read (an environment that offers no method answers the same), with nothing leased and the receipt untouched;
//   - once the build lease is asked for, the outcome is never 'nothing': a warning hook that throws after a dead owner's lock was
//     taken over is 'unknown';
//   - a failure carries what the command line prints (details.payload) and what it writes on stderr (details.stderr), the same bytes
//     the command line itself gives for that request: its usage line, a refusal's recovery hint, and a throw after admission;
//   - the read ports and the current intent take their ports before they read their options.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createEngine, CAPABILITIES } = require('../../../../../../plugins/model-apps/engine/index.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { CONFIGURATION_RECOVER_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/configuration-recover-ports.js');
const { createConfigurationRecoveryRun } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-recovery-run.js');
const { pluginVersion } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
// The recovery command line registers the host the operation runs over as it loads.
require('../../../../../../plugins/model-apps/scripts/configuration-recovery.js');
const { registeredRecoveryHost } = require('../../../../../../plugins/model-apps/scripts/host/configuration-recovery-node.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const W = require('../helpers/configuration-foldb-vectors.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const SCRIPT = path.join(PLUGIN, 'scripts', 'configuration-recovery.js');
const OPT_OUT = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
const services = { url: createNodeUrl(), facts: { pluginVersion: pluginVersion() } };
const op = OPERATIONS.find((o) => o.id === 'configuration.recover');
const UNIT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const TOKEN = `3.${'a'.repeat(64)}`;
const ORIGIN = 'https://contoso.crm.dynamics.com';

// The Node host's diagnostics are full (host/engine-node-core.js), so an error's details are the envelope's.
const run = (environment, input) => createEngine({ environment }, { profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full', services }).run({ op: 'configuration.recover', input });

// An app folder as the build lays it out, with a receipt whose bytes the case can compare: <app>/app-spec.json,
// <app>/.maker-workspace/configuration-create-state.v1.json.
function appFolder(spec = W.defaultSpec(), receipt = '{not json') {
  const appDir = makeTempDir('configuration-recover-admission-');
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), typeof spec === 'string' ? spec : JSON.stringify(spec));
  const workspaceDir = path.join(appDir, '.maker-workspace');
  fs.mkdirSync(workspaceDir);
  if (receipt !== null) fs.writeFileSync(path.join(workspaceDir, 'configuration-create-state.v1.json'), receipt);
  return { appDir, workspaceDir };
}
const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

// An environment that records every member read of it; a method it is asked to run throws, so a run past admission shows.
function recordingEnvironment(members = CONFIGURATION_RECOVER_PORTS.environment) {
  const reads = [];
  const target = Object.fromEntries(members.map((m) => [m, () => { throw new Error(`the port ${m} was called`); }]));
  return { reads, environment: new Proxy(target, { get: (t, key) => { reads.push(String(key)); return t[key]; } }) };
}

// What the command line itself prints for an argument vector: its stdout object and its stderr text.
function scriptAnswer(argv) {
  const r = spawnSync(process.execPath, [SCRIPT, ...argv], { cwd: PLUGIN, encoding: 'utf8', env: OPT_OUT });
  return { status: r.status, payload: JSON.parse(r.stdout), stderr: r.stderr };
}

const REFUSED = [
  ['a blank switch, with a valid token', { command: 'resolve', unit: UNIT, resolution: 'accept-current', env: ORIGIN, approvalToken: TOKEN, acceptCurrentPrivateState: '  ' }, 'acceptCurrentPrivateState'],
  ['a switch given a string', { command: 'resolve', resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: 'yes' }, 'acknowledgeUnknownDispatch'],
  ['a value flag given a number', { command: 'prepare', unit: UNIT, resolution: 'defer', env: ORIGIN, languageCode: 1033 }, 'languageCode'],
  ['a blank value flag', { command: 'prepare', unit: UNIT, resolution: 'defer', env: '   ' }, 'env'],
  ['a malformed unit id', { command: 'prepare', unit: 'not-a-unit', resolution: 'defer', env: ORIGIN }, 'unit'],
  ['a malformed quarantine id', { command: 'resolve', resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: true, quarantineId: 'q1' }, 'quarantineId'],
  ['a malformed approval token', { command: 'resolve', unit: UNIT, resolution: 'defer', env: ORIGIN, approvalToken: '3.abc' }, 'approvalToken'],
];

test('an input the command could not run is INVALID_INPUT before any port is read, with nothing leased and the receipt untouched', async () => {
  for (const [label, input, member] of REFUSED) {
    const { appDir, workspaceDir } = appFolder();
    const before = { files: listing(workspaceDir), receipt: fs.readFileSync(path.join(workspaceDir, 'configuration-create-state.v1.json')) };
    for (const offered of [CONFIGURATION_RECOVER_PORTS.environment, []]) {
      const { reads, environment } = recordingEnvironment(offered);
      const out = await run(environment, { ...input, appDir });
      assert.equal(out.ok, false, label);
      assert.deepEqual([out.error.code, out.error.outcome], ['INVALID_INPUT', 'nothing'], `${label}: ${JSON.stringify(out.error)}`);
      assert.ok(JSON.stringify(out.error).includes(member), `${label}: names ${member}: ${JSON.stringify(out.error)}`);
      assert.deepEqual(reads, [], `${label}: no port read`);
    }
    assert.deepEqual(listing(workspaceDir), before.files, `${label}: nothing written beside the receipt`);
    assert.deepEqual(fs.readFileSync(path.join(workspaceDir, 'configuration-create-state.v1.json')), before.receipt, `${label}: the receipt`);
  }
});

test('a usage refusal, a runtime refusal and a throw after admission carry the command line\'s printed object and its stderr', async () => {
  const empty = appFolder('{}', null).appDir;
  const nothing = appFolder('null', null).appDir;
  const cases = [
    ['--app-dir missing', { command: 'inspect' }, ['inspect'], 'INVALID_INPUT'],
    ['no receipt to quarantine', { command: 'resolve', appDir: appFolder(W.defaultSpec(), null).appDir, resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: true }, null, 'OPERATION_FAILED'],
    ['an App Spec of {}', { command: 'resolve', appDir: empty, resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: true }, null, 'OPERATION_FAILED'],
    ['an App Spec of null', { command: 'resolve', appDir: nothing, resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: true }, null, 'OPERATION_FAILED'],
  ];
  for (const [label, input, given, code] of cases) {
    const argv = given || ['resolve', '--app-dir', input.appDir, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch'];
    const script = scriptAnswer(argv);
    assert.equal(script.status, 1, `${label}: the command line refuses`);
    const out = await run(registeredRecoveryHost(), input);
    assert.equal(out.ok, false, label);
    assert.equal(out.error.code, code, `${label}: ${JSON.stringify(out.error)}`);
    assert.deepEqual(out.error.details && out.error.details.payload, script.payload, `${label}: the printed object`);
    assert.equal(out.error.details.stderr, script.stderr, `${label}: the stderr`);
  }
});

test('a warning hook that throws after a dead owner\'s lock was taken over answers unknown, never nothing', { timeout: 30000 }, async (t) => {
  const { appDir, workspaceDir } = appFolder();
  const holder = spawn(process.execPath, ['-e', `
    const { withAppBuildLease } = require(${JSON.stringify(path.join(PLUGIN, 'scripts', 'host', 'app-operation-lease.js'))});
    withAppBuildLease({ workspaceDir: ${JSON.stringify(workspaceDir)}, appUniqueName: ${JSON.stringify(W.appUniqueName(W.defaultSpec()))}, warn: () => {} },
      () => new Promise((resolve) => {
        // An unresolved promise alone does not keep Node alive after stdout drains.
        process.stdin.once('end', resolve);
        process.stdin.resume();
        process.stdout.write('held\\n');
      }));
  `], { stdio: ['pipe', 'pipe', 'inherit'], env: OPT_OUT });
  const gone = new Promise((resolve) => holder.once('close', (code, signal) => resolve([code, signal])));
  t.after(async () => {
    if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL');
    await gone;
  });
  const ready = new Promise((resolve, reject) => {
    let stdout = '';
    holder.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout === 'held\n') resolve();
    });
    holder.once('error', reject);
    gone.then(([code, signal]) => reject(new Error(`the lease holder ended before it was ready (${code}, ${signal})`)));
  });
  await ready;
  assert.ok(holder.kill('SIGKILL'), 'the lease holder was still running when killed');
  assert.deepEqual(await gone, [null, 'SIGKILL']);
  assert.equal(pinDeadLeases(workspaceDir, holder.pid).files.length, 1, 'the killed holder owned the build lease');
  const told = [];
  const failure = (code, message, extra) => ({ failed: { code, message, ...extra } });
  const answer = await op.run({
    input: { command: 'resolve', appDir, resolution: 'quarantine-unreadable', acknowledgeUnknownDispatch: true },
    ports: { environment: registeredRecoveryHost() },
    failure,
    warn: (text) => { told.push(text); throw new Error('the warning hook failed'); },
    CODES: { OPERATION_FAILED: 'OPERATION_FAILED' },
  });
  assert.equal(told.length, 1, 'the takeover was told');
  assert.equal(answer.failed.outcome, 'unknown', JSON.stringify(answer));
  assert.deepEqual(answer.failed.details.payload, { ok: false, error: 'configuration recovery stopped: the warning hook failed' });
});

test('the read ports and the current intent take their ports before they read their options', () => {
  const seen = [];
  const environment = new Proxy({}, { get: (t, key) => { seen.push(`port ${String(key)}`); return () => ({}); } });
  const options = (names) => Object.fromEntries(names.map((n) => [n, undefined]));
  const reading = (names) => new Proxy(options(names), { get: (t, key) => { seen.push('options'); return t[key]; } });
  // A fresh run for each: a run takes each port once, so a second call would be handed what the first took.
  for (const [label, call] of [
    ['readPortsOver', () => createConfigurationRecoveryRun(environment).readPortsOver({}, reading(['solutionUniqueName']))],
    ['currentIntentOf', () => createConfigurationRecoveryRun(environment).currentIntentOf({}, { rows: [], root: {} }, reading(['bindings', 'solution', 'parentId']))],
  ]) {
    seen.length = 0;
    try { call(); } catch { /* only the order of the reads is in question */ }
    const first = seen.indexOf('options');
    assert.ok(first > 0 && seen.slice(0, first).every((s) => s.startsWith('port ')), `${label}: ${seen.join(', ')}`);
  }
  assert.ok(!op.calls.environment.includes('warn'), 'the operation calls no warn port');
});
