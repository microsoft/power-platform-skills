'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build's engine entry (engine/build/entry-pair.js createEngineEntry) checks the writer's ports and its default makers at the start of
// the invocation that uses it (its `check`, which engine/build/apply-run.js calls before the sign-in check, the journal or the snapshot),
// so a host that left out one this invocation will call is refused there — PORT_MISSING naming the port and the member, never retried —
// before the apply reads or sends anything. The pair is made without taking them, so a host that completes its writer later, a plan, a
// changed-only apply that ends in a no-op, and a composition with no check of its own (whose body's needs the pair cannot know) are not
// refused for a member they never call. A refusal made once the lease has called back is not proven to have changed nothing (the lease
// is a host call the engine cannot see into): it answers 'unknown', as it did. With every port present nothing changes.
//   - each port and method of the writer (engine/ports/writer.js WRITER_PORTS), and each default every build calls, left out of the
//     Node composition (scripts/host/sdk-build.js nodeWriterPorts, nodeWriterDefaults) is refused by the check; the solution's
//     provisioning only for an apply that runs the solution phase;
//   - app.build over memory ports (engine/tests/helpers/apply-files.js) whose entry lacks a port calls nothing but its lease;
//   - through Node in a child process, its sockets and its file system recorded (helpers/socket-spy-preload.js,
//     helpers/fs-effects-preload.js): reading every member of the Node host's ports records nothing, a refusal that answers 'nothing'
//     records nothing at all (the raw record is empty), and an app.build refused for a missing port touches no file but its lease;
//   - the run settlements' and the settings run's own port refusals carry the same shape;
//   - the command line's page.command types to an output name that is a folder prints the failure as it did;
//   - spec.writeDoc to a document name that is a folder, over the Node files port: the port refuses before it writes anything
//     (UNSAFE_OUTPUT), so it answers 'nothing', under both diagnostics levels, as it did.
require('../helpers/own-temp-folder.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { WRITER_PORTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
// The public entry: what a host that embeds the engine is answered. Where a test also pins what the COMMAND LINE is answered (the
// refusal itself as the cause), it asks for that engine by name.
const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
const { createCommandLineEngine } = require('../../../engine/tests/helpers/command-line-engine.js');
const { SERVICES } = require('../../../engine/tests/helpers/node-url-facts.js');
const { applyPorts } = require('../../../engine/tests/helpers/apply-files.js');
const { planSpec } = require('../../../engine/tests/helpers/plan-files.js');
const { checkSdkBuild } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const { planPortsOver } = require('../../../../../../plugins/model-apps/scripts/host/build-plan-ports.js');

const ENV = 'https://contoso.crm.dynamics.com';
const NEVER_RUNS = async () => { throw new Error('the build body is not reached by a refused entry'); };

// The Node composition with one member left out: `name` a port (or a store, 'stores.<store>'), `method` one of its methods or undefined
// for the whole port.
function withoutPort(name, method) {
  const ports = { ...sdkBuild.nodeWriterPorts() };
  const [head, store] = name.split('.');
  const holder = store === undefined ? ports : (ports[head] = { ...ports[head] });
  const key = store === undefined ? head : store;
  if (method === undefined) delete holder[key];
  else {
    const kept = { ...holder[key] };
    delete kept[method];
    holder[key] = kept;
  }
  return ports;
}

const APPLY = Object.freeze({ apply: true });
function refusalAtCheck(composition, spec = planSpec(), opts = APPLY) {
  const pair = entriesOver(NEVER_RUNS, { check: checkSdkBuild, ...composition }).createEngineEntry();
  try {
    pair.check(spec, opts);
  } catch (error) {
    return { code: error.code, port: error.port, member: error.member, transient: error.transient, ports: [...error.ports] };
  }
  return null;
}

test('every writer port and method the host leaves out is refused when the invocation checks its entry, naming the port and the member', () => {
  const defaults = sdkBuild.nodeWriterDefaults;
  let cases = 0;
  for (const [name, methods] of Object.entries(WRITER_PORTS)) {
    assert.deepEqual(refusalAtCheck({ portsOf: () => withoutPort(name), defaults }),
      { code: 'PORT_MISSING', port: name, member: methods[0], transient: false, ports: methods.map((m) => `${name}.${m}`) }, name);
    cases += 1;
    // A managed binding store is taken whole only where the build uses it (engine/ports/managed-bindings-store.js): a store that lacks
    // a member is refused where the build asks it, as before, so only its absence is refused here.
    if (name === 'stores.managedBindings') continue;
    for (const method of methods) {
      assert.deepEqual(refusalAtCheck({ portsOf: () => withoutPort(name, method), defaults }),
        { code: 'PORT_MISSING', port: name, member: method, transient: false, ports: [`${name}.${method}`] }, `${name}.${method}`);
      cases += 1;
    }
  }
  for (const name of ['publicationBarrier', 'commandStateObserver']) {
    const partial = { ...defaults };
    delete partial[name];
    assert.deepEqual(refusalAtCheck({ portsOf: sdkBuild.nodeWriterPorts, defaults: partial }),
      { code: 'PORT_MISSING', port: name, member: null, transient: false, ports: [name] }, name);
    cases += 1;
  }
  assert.ok(cases > 60, `${cases} cases`);
});

test('a composition with no check of its own is refused nothing at the entry: a custom body that uses the writer\'s ports and no default maker runs, as it did', async () => {
  let taken = 0;
  const body = async (spec, opts, ops, bound, ports, invocation, defaults) => ({ ok: true, ports: Object.keys(ports).length > 0, defaults });
  const pair = entriesOver(body, { portsOf: () => { taken += 1; return sdkBuild.nodeWriterPorts(); } }).createEngineEntry();
  pair.check(planSpec(), APPLY);
  assert.equal(taken, 0, 'the check takes nothing for a body whose needs it cannot know');
  const lease = { state: () => 'ready', bound: {}, creates: Object.freeze({ run: async () => ({}) }) };
  const answer = await pair.run({}, {}, pair.seal(Object.freeze({}), lease));
  assert.deepEqual(answer, { ok: true, ports: true, defaults: undefined });
  // Nor one whose defaults lack the makers a default build calls: its body may call none.
  const partial = { ...sdkBuild.nodeWriterDefaults };
  delete partial.publicationBarrier;
  delete partial.commandStateObserver;
  const custom = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: partial }).createEngineEntry();
  custom.check(planSpec(), APPLY);
});

test('the solution\'s provisioning is checked only for an apply that runs the solution phase', () => {
  const defaults = { ...sdkBuild.nodeWriterDefaults };
  delete defaults.provisioning;
  const composition = { portsOf: sdkBuild.nodeWriterPorts, defaults };
  assert.deepEqual(refusalAtCheck(composition, planSpec(), { apply: true, phases: ['solution', 'tables'] }),
    { code: 'PORT_MISSING', port: 'provisioning', member: null, transient: false, ports: ['provisioning'] });
  assert.equal(refusalAtCheck(composition, planSpec(), { apply: true, phases: ['tables'] }), null);
  assert.equal(refusalAtCheck(composition, planSpec(), { apply: false }), null, 'a dry run');
});

test('the pair is made without taking its ports: a host may complete its writer before the invocation checks it, and every attempt runs on what the check took', async () => {
  let made = 0;
  const seen = [];
  const late = {};
  const body = async (spec, opts, ops, bound, ports, invocation, defaults) => { seen.push({ ports, defaults }); return { ok: true }; };
  const pair = entriesOver(body, { portsOf: () => { made += 1; return late; }, defaults: sdkBuild.nodeWriterDefaults, check: checkSdkBuild }).createEngineEntry();
  assert.deepEqual(Object.keys(pair), ['seal', 'run', 'check', 'admit']);
  assert.ok(Object.isFrozen(pair));
  assert.equal(made, 0, 'making the pair takes nothing');
  Object.assign(late, sdkBuild.nodeWriterPorts());
  pair.check(planSpec(), APPLY);
  assert.equal(made, 1, 'the check takes the ports');
  const lease = { state: () => 'ready', bound: {}, creates: Object.freeze({ run: async () => ({}) }) };
  const sealed = pair.seal(Object.freeze({}), lease);
  assert.deepEqual(await pair.run({}, {}, sealed), { ok: true });
  assert.deepEqual(await pair.run({}, {}, sealed), { ok: true });
  assert.equal(made, 1, 'and never again');
  assert.equal(seen[0].ports, seen[1].ports, 'every attempt of the invocation runs on the same taken ports');
  assert.equal(seen[0].defaults, seen[1].defaults);
  assert.ok(sdkBuild.createEngineEntry(), 'the Node composition hands every port');
  sdkBuild.createEngineEntry().check(planSpec(), APPLY);
});

test('the plan host makes its entry without refusing a writer port it never checks', () => {
  const incomplete = () => entriesOver(NEVER_RUNS, { portsOf: () => withoutPort('scratch'), defaults: sdkBuild.nodeWriterDefaults, check: checkSdkBuild }).createEngineEntry();
  const capture = () => ({ createEngineEntry: incomplete, nodeTransport: () => ({}), dataverseRequest: async () => ({}), readProvisionedLanguages: async () => [] });
  const ports = planPortsOver(capture, () => {}, () => ({ make: async () => ({}) }));
  assert.equal(typeof ports.openPlanHost(ENV).make, 'function');
});

const buildRequest = (workspaceDir) => ({ op: 'app.build', input: { spec: planSpec(), env: ENV, workspaceDir, options: { apply: true, nonInteractive: true } } });

// The lease is a host call the engine cannot see into (the Node host makes the workspace and writes its locks inside it), so a refusal
// made after it is not proven to have changed nothing.
test('app.build whose entry lacks a writer port calls nothing but its lease, and answers that what changed is not known', async () => {
  for (const [diagnostics, make] of [['full', createEngine], ['full', createCommandLineEngine], [undefined, createEngine]]) {
    const ports = applyPorts();
    ports.environment.openEntry = () => entriesOver(NEVER_RUNS, { portsOf: () => withoutPort('scratch', 'remove'), defaults: sdkBuild.nodeWriterDefaults, check: checkSdkBuild }).createEngineEntry();
    const engine = make({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) });
    const answer = await engine.run(buildRequest('w'));
    assert.deepEqual(ports.trace, [['files.appLease', 'w', 'contoso_tasks'], ['files.appLease.release']], String(diagnostics));
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.equal(answer.error.outcome, 'unknown', String(diagnostics));
    if (make === createCommandLineEngine) {
      const { code, port, member, transient } = answer.error.cause;
      assert.deepEqual({ code, port, member, transient }, { code: 'PORT_MISSING', port: 'scratch', member: 'remove', transient: false });
    } else if (diagnostics === 'full') {
      // A host that embeds the engine: the refusal's words name the port; what was thrown is not handed back, only its code, which
      // is one of the codes a failure keeps (engine/support/refusal.js FAILURE_CODES).
      assert.match(answer.error.message, /scratch\.remove/);
      assert.deepEqual(answer.error.cause, { code: 'PORT_MISSING' });
    } else {
      assert.equal(answer.error.message, 'operation \'app.build\' failed; whether it changed anything is not known');
    }
  }
});

test('a changed-only apply that ends in a no-op is not refused for a writer it never calls; the same entry is refused by an apply that builds', async () => {
  const workspace = new Map();
  const first = applyPorts({ workspace });
  const engineOver = (ports) => createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' });
  assert.equal((await engineOver(first).run(buildRequest('w'))).ok, true, 'the first apply leaves its snapshot');
  const incomplete = () => entriesOver(NEVER_RUNS, { portsOf: () => withoutPort('scratch'), defaults: sdkBuild.nodeWriterDefaults, check: checkSdkBuild }).createEngineEntry();
  const again = applyPorts({ workspace });
  again.environment.openEntry = incomplete;
  const noop = await engineOver(again).run({ ...buildRequest('w'), input: { ...buildRequest('w').input, changedOnly: true } });
  assert.equal(noop.ok, true, JSON.stringify(noop.error));
  assert.ok(again.trace.some(([name]) => name === 'changedOnly.noop'), JSON.stringify(again.trace));
  const full = applyPorts({ workspace });
  full.environment.openEntry = incomplete;
  const refused = await engineOver(full).run(buildRequest('w'));
  assert.deepEqual([refused.ok, refused.error.code], [false, 'OPERATION_FAILED']);
  assert.match(refused.error.message, /scratch/);
  assert.deepEqual(full.trace, [['files.appLease', 'w', 'contoso_tasks'], ['files.appLease.release']]);
  // The command line's engine is answered the refusal itself as the cause.
  const printed = applyPorts({ workspace });
  printed.environment.openEntry = incomplete;
  const refusedPrinted = await createCommandLineEngine({ files: printed.files, environment: printed.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' }).run(buildRequest('w'));
  assert.equal(refusedPrinted.error.cause.code, 'PORT_MISSING');
});

// A child process with its sockets and file system recorded: `script` runs with the plugin at REFUSAL_PLUGIN and writes its answer to
// stdout as JSON. `az` is kept off its PATH, so nothing can sign in either. Answers what it printed and both records: the sockets it
// opened, and each file-system mutation it attempted, as `<op> <path>[ -> <path>]` lines (e.g. `open <workspace>\\apply-snapshot.lock wx`;
// a descriptor write names the path it was opened with, `write fd:<path>`).
function recorded(script, env = {}, prepare = () => {}) {
  const dir = makeTempDir('refusal-before-send-');
  prepare(dir);
  const socketLog = path.join(dir, 'sockets.json');
  const fsLog = path.join(dir, 'fs-effects.txt');
  const helpers = path.join(SORTED_TESTS_DIR, 'helpers');
  const r = spawnSync(process.execPath, ['--require', path.join(helpers, 'socket-spy-preload.js'), '--require', path.join(helpers, 'fs-effects-preload.js'), '-e', script], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      PATH: path.dirname(process.execPath),
      Path: path.dirname(process.execPath),
      SOCKET_SPY_LOG: socketLog,
      FS_EFFECTS_LOG: fsLog,
      REFUSAL_PLUGIN: PLUGIN_ROOT,
      REFUSAL_DIR: dir,
      REFUSAL_FACTS: require.resolve('../../../engine/tests/helpers/node-url-facts.js'),
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      ...env,
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return { dir, answer: JSON.parse(r.stdout), sockets: JSON.parse(fs.readFileSync(socketLog, 'utf8')), effects: JSON.parse(fs.readFileSync(fsLog, 'utf8')) };
}

// Every member of the Node host's ports, two levels down, read and never called: the engine's capabilities (scripts/host/engine-node-core.js),
// the apply's (scripts/host/build-apply-node.js) and the writer's ports and default makers (scripts/host/sdk-build.js).
const GETTERS_CHILD = `
const path = require('node:path');
const root = process.env.REFUSAL_PLUGIN;
const { NODE_CAPABILITIES } = require(path.join(root, 'scripts/host/engine-node-core.js'));
const { nodeApplyPorts } = require(path.join(root, 'scripts/host/build-apply-node.js'));
const sdkBuild = require(path.join(root, 'scripts/host/sdk-build.js'));
let read = 0;
const readAll = (value, depth) => {
  if (depth > 2 || value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof value === 'function' && ['caller', 'callee', 'arguments', 'prototype'].includes(key)) continue;
    read += 1;
    readAll(value[key], depth + 1);
  }
};
for (const ports of [NODE_CAPABILITIES, nodeApplyPorts(), sdkBuild.nodeWriterPorts(), sdkBuild.nodeWriterDefaults]) readAll(ports, 0);
process.stdout.write(JSON.stringify({ read }));
`;

test('a port member is an inert declaration: reading every member of the Node host\'s ports sends nothing and changes no file', () => {
  const { answer, sockets, effects } = recorded(GETTERS_CHILD);
  assert.ok(answer.read > 50, `${answer.read} members read`);
  assert.deepEqual(sockets, []);
  assert.deepEqual(effects, []);
});

// Each way a run answers 'nothing', through Node, and the nearest runs that answer 'unknown'. 'nothing': a request refused at admission
// for its shape, and one the operation's own admit refuses (an invalid unique name, a token source given). 'unknown': a mutating operation
// that failed having called no port (it read them: the dispatcher), one whose warning is not plain data under safe diagnostics, and a page
// command whose output name is a folder — its files port answered that, so the failure it prints names no outcome of its own.
const NOTHING_CHILD = `
const path = require('node:path');
const root = process.env.REFUSAL_PLUGIN;
const { createNodeEngine } = require(path.join(root, 'scripts/host/engine-node-core.js'));
const { createEngine } = require(path.join(root, 'engine/index.js'));
const { SERVICES } = require(process.env.REFUSAL_FACTS);
const provision = require(path.join(root, 'engine/operations/solution-provision.js'));
const recover = require(path.join(root, 'engine/operations/configuration-recover.js'));
const { CONFIGURATION_RECOVER_PORTS } = require(path.join(root, 'engine/contract/configuration-recover-ports.js'));
const { runPageCommand, failureOf } = require(path.join(root, 'engine/features/pages/page-commands.js'));
const { pageCommandPorts } = require(path.join(root, 'scripts/host/page-command-node.js'));
const safeFs = require(path.join(root, 'scripts/host/safe-fs.js'));
const fs = require('node:fs');
const asked = () => { throw new Error('a port was called'); };
const outcomeOf = (a) => ({ code: a.error && a.error.code, outcome: a.error && a.error.outcome });
(async () => {
  const out = { nothing: {}, unknown: {} };
  const node = createNodeEngine({ capabilities: ['environment'], environment: { queryRecords: asked, createSolution: asked } });
  out.nothing.admission = outcomeOf(await node.run({ op: 'solution.provision', input: { uniqueName: 5 } }));
  let identities = 0;
  const tokens = { read: asked, now: asked, identity: () => { identities += 1; return 'maker'; } };
  const credentialed = createEngine({ environment: { queryRecords: asked, createSolution: asked }, tokens }, { profile: 'local', capabilities: ['environment'], services: SERVICES });
  out.nothing.admit = { ...outcomeOf(await credentialed.run({ op: 'solution.provision', input: { uniqueName: 'not valid', friendlyName: 'Contoso' } })), identities };
  const folder = path.join(process.env.REFUSAL_DIR, 'types-out');
  const ports = pageCommandPorts({ runtimeTypes: asked }, { fs, path, ...safeFs });
  try {
    await runPageCommand('types', { dataSources: [], outputFile: folder, detailLevel: 0 }, ports);
    out.unknown.types = 'wrote';
  } catch (error) {
    const failure = failureOf(error);
    out.unknown.types = { code: failure.code, outcome: failure.outcome };
  }
  provision.run = async () => { throw new Error('refused before any request'); };
  out.unknown.dispatcher = outcomeOf(await node.run({ op: 'solution.provision', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' } }));
  recover.run = async ({ warn }) => { warn({ toJSON: () => 'x' }); return { ok: true }; };
  const environment = Object.fromEntries(CONFIGURATION_RECOVER_PORTS.environment.map((m) => [m, asked]));
  const safe = createEngine({ environment }, { profile: 'local', capabilities: ['environment'], services: SERVICES });
  out.unknown.notPlain = outcomeOf(await safe.run({ op: 'configuration.recover', input: { command: 'inspect', appDir: 'app' } }));
  process.stdout.write(JSON.stringify(out));
})();
`;

test('every way a run answers that it changed nothing, through Node, sends no request and changes no file', () => {
  // The output folder of the page command is made before the child starts, so the child's own record is the whole record.
  const { answer, sockets, effects } = recorded(NOTHING_CHILD, {}, (dir) => fs.mkdirSync(path.join(dir, 'types-out')));
  assert.deepEqual(answer, {
    nothing: {
      admission: { code: 'INVALID_INPUT', outcome: 'nothing' },
      admit: { code: 'INVALID_INPUT', outcome: 'nothing', identities: 0 },
    },
    unknown: {
      types: { code: 'UNSAFE_OUTPUT' },
      dispatcher: { code: 'OPERATION_FAILED', outcome: 'unknown' },
      notPlain: { code: 'NOT_PLAIN_DATA', outcome: 'unknown' },
    },
  });
  assert.deepEqual(sockets, []);
  assert.deepEqual(effects, [], effects.join('\n'));
});

// The child: the Node engine host's app.build (scripts/host/build-apply-node.js), its build entry made over the Node composition less
// one port, run once.
const BUILD_CHILD = `
const path = require('node:path');
const root = process.env.REFUSAL_PLUGIN;
const sdkBuild = require(path.join(root, 'scripts/host/sdk-build.js'));
const { entriesOver } = require(path.join(root, 'engine/build/entry-pair.js'));
const { checkSdkBuild } = require(path.join(root, 'engine/build/writer/entry.js'));
const ports = { ...sdkBuild.nodeWriterPorts() };
delete ports.scratch;
sdkBuild.openApplyEntry = entriesOver(async () => { throw new Error('never'); }, { portsOf: () => ports, defaults: sdkBuild.nodeWriterDefaults, check: checkSdkBuild }).createEngineEntry;
const { nodeApplyPorts } = require(path.join(root, 'scripts/host/build-apply-node.js'));
// The engine as the command line's host makes it (engine-node-core.js), over these ports: the internal factory, with the command line's reading.
const { createEngineWithProfile } = require(path.join(root, 'engine/create-with-profile.js'));
const createEngine = (given, { profile, ...options }) => createEngineWithProfile(given, require(path.join(root, 'engine/profiles/index.js'))[profile], options, { redaction: require(path.join(root, 'scripts/host/command-line-redaction.js')).openCommandLineReading });
const { SERVICES } = require(process.env.REFUSAL_FACTS);
const { files, environment } = nodeApplyPorts();
createEngine({ files, environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' })
  .run(JSON.parse(process.env.REFUSAL_REQUEST))
  .then((answer) => {
    const cause = answer.error && answer.error.cause;
    process.stdout.write(JSON.stringify({ ok: answer.ok, code: answer.error && answer.error.code, outcome: answer.error && answer.error.outcome,
      cause: cause && { code: cause.code, port: cause.port, member: cause.member, transient: cause.transient } }));
  });
`;

test('through the Node engine host, an app.build refused for a missing writer port sends no request and touches no file but its lease', () => {
  const workspaceDir = path.join(makeTempDir('refusal-before-send-ws-'), 'workspace');
  fs.mkdirSync(workspaceDir);
  const { answer, sockets, effects } = recorded(BUILD_CHILD, { REFUSAL_REQUEST: JSON.stringify(buildRequest(workspaceDir)) });
  assert.deepEqual(answer, { ok: false, code: 'OPERATION_FAILED', outcome: 'unknown', cause: { code: 'PORT_MISSING', port: 'scratch', member: 'make', transient: false } });
  assert.deepEqual(sockets, [], 'no request was sent');
  // What the app's build lease writes, and nothing else: its locks taken and released inside the workspace. It is the reason the answer is
  // 'unknown': the engine cannot see what its lease did.
  assert.ok(effects.length > 0, 'the lease was taken');
  const pathsOf = (line) => line.slice(line.indexOf(' ') + 1).split(' -> ').map((p) => p.replace(/^fd:/, '').replace(/ \S+$/, ''));
  const outside = effects.filter((line) => !pathsOf(line).every((p) => p.startsWith(workspaceDir)));
  assert.deepEqual(outside, [], effects.join('\n'));
});

test('the run settlements and the settings run refuse a missing port in the one shape, and the settings facade still reads its list', async (t) => {
  const contractModule = require('../../../../../../plugins/model-apps/engine/managed/managed-feature-contract.js');
  const { createRunSettlements } = require('../../../../../../plugins/model-apps/engine/build/run-settlements.js');
  const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
  let given;
  const made = contractModule.createManagedFeatureContract;
  t.mock.method(contractModule, 'createManagedFeatureContract', (options) => { given = options; return made(options); });
  const memory = createMemoryWriterPorts();
  const s = createRunSettlements({ clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: (x) => x });
  // Asking the contract's group for a member makes the contract (run-settlements.js instances), handing it the transport default.
  try { await s.managedContract.confirmUncertainPublication(); } catch { /* only the options it was made with are asked */ }
  const shape = (e) => ({ code: e.code, port: e.port, member: e.member, transient: e.transient, ports: [...e.ports] });
  assert.throws(() => given.defaultTransport(), (e) => {
    assert.deepEqual(shape(e), { code: 'PORT_MISSING', port: 'sendObserver', member: 'transport', transient: false, ports: ['sendObserver.transport'] });
    return true;
  });
  const { createSettingsRun } = require('../../../../../../plugins/model-apps/engine/features/solution/settings-run.js');
  const { SETTINGS_PORTS, PORT_REFUSED } = require('../../../../../../plugins/model-apps/engine/contract/solution-settings-ports.js');
  const stub = (names) => Object.fromEntries(names.map((n) => [n, async () => {}]));
  const ports = { environment: { ...stub(SETTINGS_PORTS.environment), tokens: () => null }, files: stub(SETTINGS_PORTS.files) };
  await assert.rejects(createSettingsRun(ports).runTemplate({ outPath: 'settings.json' }), (e) => {
    assert.deepEqual(shape(e), { code: 'PORT_MISSING', port: 'environment', member: 'tokens', transient: false, ports: ['environment.tokens'] });
    assert.deepEqual(e.missing, ['environment.tokens']);
    assert.equal(e[PORT_REFUSED], true);
    return true;
  });
});

test('the command line\'s page.command types to an output name that is a folder prints the failure as it did: no outcome inside it, and the envelope\'s not known', () => {
  const dir = makeTempDir('refusal-types-');
  const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'modelapps.js'), 'page.command', 'types', '--env', 'https://contoso.crm.dynamics.com', '--data-sources', 'account', '--output-file', '.'], {
    cwd: dir, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(r.status, 1, r.stderr);
  const printed = JSON.parse(r.stdout);
  assert.equal(printed.error.code, 'OPERATION_FAILED');
  assert.equal(printed.error.outcome, 'unknown');
  assert.equal(printed.error.details.outcome.code, 'UNSAFE_OUTPUT');
  assert.deepEqual(Object.keys(printed.error.details.outcome), ['ok', 'error', 'code']);
});

test('spec.writeDoc whose document name is a folder answers as it did: the Node writer refuses before writing, so it changed nothing', async () => {
  const { createNodeStateFiles } = require('../../../../../../plugins/model-apps/scripts/host/node/state-files.js');
  const dir = makeTempDir('refusal-writedoc-');
  fs.mkdirSync(path.join(dir, 'out-dir'));
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(planSpec()));
  const input = { specFile: path.join(dir, 'app-spec.json'), out: path.join(dir, 'out-dir') };
  for (const [diagnostics, message] of [['full', /^refusing to write .*out-dir: it is not a regular file/], ['safe', /^operation 'spec\.writeDoc' failed; it changed nothing$/]]) {
    const answer = await createEngine({ files: createNodeStateFiles() }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics }).run({ op: 'spec.writeDoc', input });
    assert.equal(answer.ok, false, diagnostics);
    assert.equal(answer.error.code, 'OPERATION_FAILED', diagnostics);
    assert.match(answer.error.message, message, diagnostics);
    assert.equal(answer.error.outcome, 'nothing', diagnostics);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['app-spec.json', 'out-dir'], diagnostics);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'out-dir')), [], diagnostics);
  }
});

test('spec.writeDoc whose document is a read-only file answers as it did: the Node writer refuses before opening it, so it changed nothing', async (t) => {
  const { createNodeStateFiles } = require('../../../../../../plugins/model-apps/scripts/host/node/state-files.js');
  const dir = makeTempDir('refusal-writedoc-ro-');
  const doc = path.join(dir, 'plan.md');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(planSpec()));
  fs.writeFileSync(doc, 'the maker\'s own plan');
  fs.chmodSync(doc, 0o444);
  // The temporary folder is removed after the test; a read-only file in it must be writable again first.
  t.after(() => fs.chmodSync(doc, 0o666));
  const input = { specFile: path.join(dir, 'app-spec.json'), out: doc };
  for (const [diagnostics, message] of [['full', /^refusing to write .*plan\.md: it is read-only$/], ['safe', /^operation 'spec\.writeDoc' failed; it changed nothing$/]]) {
    const answer = await createEngine({ files: createNodeStateFiles() }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics }).run({ op: 'spec.writeDoc', input });
    assert.equal(answer.ok, false, diagnostics);
    assert.equal(answer.error.code, 'OPERATION_FAILED', diagnostics);
    assert.match(answer.error.message, message, diagnostics);
    assert.equal(answer.error.outcome, 'nothing', diagnostics);
    assert.equal(fs.readFileSync(doc, 'utf8'), 'the maker\'s own plan', diagnostics);
  }
});