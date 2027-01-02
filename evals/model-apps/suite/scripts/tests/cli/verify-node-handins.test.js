'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What verify's command line hands its Node side (scripts/host/verify-node.js) and the dispatcher (scripts/host/engine-node-host.js),
// and when each is used: as the command used its own bindings when its logic was inline. A line is written as it is made, the stream
// chosen first; the flag validator gets a declaration of its own; the dispatcher makes its token getter before the workspace check, and
// verifies through the command its own require answers; the timer is looked up before its delay is read; the spec's folder is the
// command's own path module's answer; the modules a check loads late are loaded through the command's own loaders, at the check.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifyReaderHost, nodeVerifyEnvironment } = require('../../../../../../plugins/model-apps/scripts/host/verify-node.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'verify-handins-child.js');
const ENTRY = path.join(PLUGIN, 'scripts', 'verify-model-app.js');
const ENV = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };

function runCommand(mode) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-handins-'));
  try {
    const spec = path.join(scratch, 'app-spec.json');
    fs.writeFileSync(spec, '{}\n');
    return spawnSync(process.execPath, ['--require', CHILD, ENTRY, '--env', 'https://contoso.crm.dynamics.com', '--spec', `@${spec}`], {
      cwd: PLUGIN, env: { ...ENV, VERIFY_HANDINS_MODE: mode }, encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test('each line of a verification is written as it is made: its stream and write are chosen first, and the next line is made after it', () => {
  const run = runCommand('output');
  const lines = run.stderr.split(/\r?\n/).filter((line) => /^[AB]\|/.test(line));
  // Formatting the first line put writer B on stderr after writer A had been chosen for it; writing it renamed the second check.
  assert.deepEqual(lines.slice(0, 2), ['A|  ✓ table: first', 'B|  ✓ table: renamed'], run.stderr);
  assert.equal(JSON.parse(run.stdout.trim()).ok, true, run.stdout);
});

test('the flag validator is handed a fresh, mutable declaration of its own, bare and with two arguments; the engine\'s table stays frozen', () => {
  const run = runCommand('flags');
  const line = run.stderr.split(/\r?\n/).find((l) => l.startsWith('FLAGS '));
  assert.ok(line, run.stderr);
  assert.deepEqual(JSON.parse(line.slice('FLAGS '.length)), {
    receiver: 'bare', argc: 2, frozen: [false, false, false], changed: true,
    table: { frozen: true, known: ['env', 'spec', 'workspace', 'language-code', 'languageCode', 'inspect-components'], needValue: ['env', 'spec', 'workspace', 'language-code', 'languageCode'] },
  });
  assert.equal(run.status, 1);
});

test('the dispatcher makes its token getter before the workspace check, and verifies through the command its require answers now', () => {
  const run = spawnSync(process.execPath, [CHILD], { cwd: PLUGIN, env: ENV, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const answer = JSON.parse(run.stdout.trim().split(/\r?\n/).pop());
  assert.equal(answer.failed, undefined, answer.failed);
  assert.deepEqual(answer.events, ['token adapter module 1', 'workspace check (load 2)']);
  assert.equal(answer.ok, false);
});

test('the end-wait timer is looked up when it is set, before its delay is asked for, and called bare with the handler and the delay', (t) => {
  const events = [];
  const own = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
  t.after(() => Object.defineProperty(globalThis, 'setTimeout', own));
  const host = verifyReaderHost({});
  const spy = function setTimeout(...args) { events.push(['set', this === undefined ? 'bare' : 'other', args.length, args[1]]); return 'timer'; };
  Object.defineProperty(globalThis, 'setTimeout', { configurable: true, get() { events.push(['lookup']); return spy; } });
  assert.deepEqual(events, [], 'nothing is looked up before the timer is set');
  const handler = () => {};
  assert.equal(host.setTimer(handler, () => { events.push(['delay']); return 25; }), 'timer');
  assert.deepEqual(events, [['lookup'], ['delay'], ['set', 'bare', 2, 25]]);
});

test('the spec folder is the command\'s own path module\'s dirname, read at the call and called on that module', () => {
  const calls = [];
  const commandPath = { dirname(p) { calls.push(['first', this === commandPath, arguments.length, p]); return 'folder'; } };
  const { environment } = nodeVerifyEnvironment(null, { path: commandPath });
  assert.equal(environment.specFolder(path.join('apps', 'app-spec.json')), 'folder');
  commandPath.dirname = function dirname(p) { calls.push(['later', this === commandPath, arguments.length, p]); return 'replaced'; };
  assert.equal(environment.specFolder('x'), 'replaced');
  assert.deepEqual(calls, [['first', true, 1, path.join('apps', 'app-spec.json')], ['later', true, 1, 'x']]);
});

test('the configuration, URL-parser and ambient theme modules are loaded through the command\'s own loaders, each at its use', async () => {
  const events = [];
  const configuration = {
    configurationContext(context) { events.push(['configurationContext', this === configuration, Object.keys(context)]); return 'context'; },
    verifyConfiguration(spec, context) { events.push(['verifyConfiguration', this === configuration, arguments.length, context]); return ['finding']; },
  };
  const protectedModule = { protectedVerifyPort(input) { events.push(['protectedVerifyPort', this === protectedModule, Object.keys(input)]); return 'creates'; } };
  const contractHost = { parseUrlFacts: () => 'facts' };
  const themeReads = { ambientThemeRunFor(sdk) { events.push(['ambientThemeRunFor', this === themeReads, arguments.length, sdk]); return 'run'; } };
  const loader = (name, module) => () => { events.push(['load', name]); return module; };
  const host = verifyReaderHost({
    loadConfigurationArtifacts: loader('configuration-artifacts', configuration),
    loadConfigurationProtected: loader('configuration-protected', protectedModule),
    loadContractHost: loader('contract-host', contractHost),
    loadAppThemeReads: loader('app-theme-reads', themeReads),
  });
  const check = host.configurationCheck({ dataverse: 'dv' });
  assert.deepEqual(events, [], 'nothing is loaded before a check runs');
  assert.deepEqual(await check({ configurationIdentity: 'stable-v1', solution: { uniqueName: 'contoso' } }, 'bindings', 'manifest'), ['finding']);
  assert.equal(host.parseUrlFacts(), contractHost.parseUrlFacts);
  assert.equal(host.ambientThemeRunFor('sdk'), 'run');
  assert.deepEqual(events, [
    ['load', 'configuration-artifacts'],
    ['load', 'configuration-protected'],
    ['protectedVerifyPort', true, ['spec', 'manifest', 'dataverse', 'solution', 'bindings']],
    ['configurationContext', true, ['sdk', 'bindings', 'solutionUniqueName', 'creates']],
    ['verifyConfiguration', true, 2, 'context'],
    ['load', 'contract-host'],
    ['load', 'app-theme-reads'],
    ['ambientThemeRunFor', true, 1, 'sdk'],
  ]);
});

test('the reader\'s artifact reads and translation export are called bare, with the arguments they were given, through the ports the engine takes', () => {
  const { takePorts } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
  const { READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
  const names = ['readTranslationLabels', 'readLiveForm', 'readLiveDashboard', 'readLiveRule', 'readLiveBpf'];
  const calls = [];
  const captured = Object.fromEntries(names.map((name) => [name, function read(...args) { calls.push([name, this === undefined ? 'bare' : 'other', arguments.length, ...args]); return name; }]));
  const taken = takePorts('test', verifyReaderHost(captured), Object.fromEntries(READER_HOST_MEMBERS.map((m) => [m, null])));
  for (const name of names) assert.equal(taken[name]('sdk', 'id'), name);
  assert.equal(taken.readLiveForm('sdk'), 'readLiveForm');
  assert.deepEqual(calls, [...names.map((name) => [name, 'bare', 2, 'sdk', 'id']), ['readLiveForm', 'bare', 1, 'sdk']]);
});
