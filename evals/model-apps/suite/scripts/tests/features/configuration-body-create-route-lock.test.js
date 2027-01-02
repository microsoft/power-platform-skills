'use strict'; // @test area=features layer=root kind=pin
// A lock on today's configuration create, on the route a build with no scope of its own takes (an ambient build and the standalone
// writers): for each of the four kinds, the port the context holds is asked once per new row with today's descriptor and a work
// function of four parameters (the last the write scope's view), and the row is pushed by a view of the context's own SDK that
// carries the send-once write scope, reached from the
// create (the opted-in build's protected port and a caller's port that hands no writer alike). And that such a create loads no
// module of the build root (scripts/host), no engine gate and no family helper: the engine route's protected creates are routed
// through a lease, and nothing about that may reach this route.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { writeThroughChild } = require('../helpers/configuration-write-view.js');
const { watchViews } = require('../helpers/sdk-views.js');
const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { makeTempDir, childConfigDir } = require('../helpers/temp-dirs.js');
const { API, RULE, configSpec, configHarness, shapeOf } = require('../helpers/protected-config-harness.js');

const VALUED = { schemaName: 'contoso_Url', type: 'string' };
const REFERENCE = { logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline', name: 'SharePoint' };
const ALL_KINDS = { environmentVariables: [VALUED], connectionReferences: [REFERENCE], customApis: [API], duplicateDetectionRules: [RULE] };
const deployment = (spec) => readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Url', Value: 'https://contoso.example' }] }, spec);
const notOptedIn = (spec) => { const { configurationIdentity, ...plain } = spec; return plain; };

// A stack line, e.g. `    at async applyCreate (D:\...\scripts\lib\configuration-artifacts.js:1480:9)`, as `<file>#<function>`; only named
// frames, node's own dropped.
function namedFrames(stack) {
  return stack.split('\n').slice(2).flatMap((line) => {
    const m = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!m || !m[1] || m[2].startsWith('node:')) return [];
    return [`${m[2].split(/[\\/]/).pop()}#${m[1]}`];
  });
}
// The port the context is handed, its `run` noted as the create calls it: the descriptor's own keys, the work's parameter count and kind.
const noted = (port, runs) => new Proxy(port, {
  get(t, k) {
    const v = Reflect.get(t, k, t);
    if (k !== 'run') return v;
    return (desc, work) => { runs.push({ desc: Object.keys(desc), kind: desc.kind, params: work.length, async: work.constructor.name }); return Reflect.apply(v, t, [desc, work]); };
  },
});
function callerPort() {
  const { run } = createPassthroughCreates();
  return { run, resolve: async () => ({ state: 'absent' }), protects: () => true, identityFor: () => null };
}

async function createsOf(spec, opted) {
  const h = await configHarness();
  const runs = [];
  const pushes = [];
  // The push leaves through a view of the context's SDK (engine/context/run-scope-gates.js scopedView): the watch is on the SDK and on
  // each view of it, and `inScope` is the write scope that view's requests carry.
  const scopeOf = watchViews(h.sdk, (sdk) => {
    const real = sdk.pushArtifact;
    sdk.pushArtifact = function pushArtifact(kind, ...rest) {
      pushes.push({ kind, receiver: this === sdk, inScope: scopeOf(this).configurationWrite === true, frames: namedFrames(new Error().stack).filter((f) => /configuration-(artifacts|transport)\.js#/.test(f)) });
      return Reflect.apply(real, this, [kind, ...rest]);
    };
  });
  const pc = h.protectedConfiguration;
  const opts = opted
    ? { protectedConfiguration: { ...pc, port: (args) => noted(pc.port(args), runs) }, configurationBindings: deployment(spec) }
    : { creates: noted(callerPort(), runs), configurationBindings: deployment(spec) };
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { workspaceDir: makeTempDir('body-create-lock-'), warn: () => {}, ...opts }, appUniqueName: 'contoso_configured' });
  await runtime.preflight();
  const mark = h.org.requests.length;
  const result = await runtime.apply('data-model');
  return { runs, pushes, outcome: result.outcome, writes: shapeOf(h.org.requests.slice(mark).filter((r) => r.method !== 'GET')) };
}

// Over the write scope's view the push's async stack also names the create's caller (applyConfiguration).
const FRAMES = ['configuration-transport.js#withConfigurationWriteView', 'configuration-artifacts.js#applyCreate', 'configuration-artifacts.js#applyConfiguration'];
const DESC = ['kind', 'key', 'identity', 'childKeys'];
const run = (kind) => ({ desc: DESC, kind, params: 4, async: 'AsyncFunction' });
const push = (kind) => ({ kind, receiver: true, inScope: true, frames: FRAMES });

test('today: an opted-in build creates each of the four kinds through its protected port once, with today\'s descriptor and four-parameter work, pushed by the context\'s SDK inside the write scope', async () => {
  const r = await createsOf(configSpec(ALL_KINDS), true);
  assert.deepEqual(r.runs, ['environmentVariable', 'connectionReference', 'customApi', 'duplicateRule'].map(run));
  assert.deepEqual(r.pushes, ['environmentVariable', 'connectionReference', 'customApi', 'duplicateRule'].map(push));
  assert.deepEqual(r.outcome.refused, []);
  assert.deepEqual(r.outcome.unknown, []);
  assert.equal(r.outcome.saved.filter((s) => s.action === 'create').length, 4);
});

test('today: a caller\'s port that hands no writer creates the same way: one run per row, pushed by the context\'s SDK inside the write scope', async () => {
  const r = await createsOf(notOptedIn(configSpec(ALL_KINDS)), false);
  assert.deepEqual(r.runs.map((x) => x.kind), ['environmentVariable', 'connectionReference', 'customApi', 'duplicateRule']);
  assert.ok(r.runs.every((x) => x.params === 4 && x.async === 'AsyncFunction'));
  assert.deepEqual(r.pushes.map((p) => [p.kind, p.receiver, p.inScope]), r.runs.map((x) => [x.kind, true, true]));
});

// How often the runtime reads the build's `opts.creates`, through a counting getter, over a whole preflight and apply. Today an
// accepted port is read twice (the acceptance check, then the take) and a refused one once; over a lease (a scope) never: the lease
// decides the configuration kinds' creates. The recording probe does not watch `opts`, so an extra read is caught only here.
async function optionReads(port, scoped) {
  const h = await configHarness();
  const spec = notOptedIn(configSpec({ environmentVariables: [VALUED] }));
  const opts = { workspaceDir: makeTempDir('body-create-reads-'), warn: () => {}, preResolvedLanguageCode: 1033, configurationBindings: deployment(spec) };
  let reads = 0;
  Object.defineProperty(opts, 'creates', { enumerable: true, get: () => { reads += 1; return port; } });
  const child = Object.freeze({ dataverse: h.sdk.dataverse.httpClient });
  const scope = scoped ? { write: (fn) => writeThroughChild(child, fn) } : undefined;
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts, appUniqueName: 'contoso_configured' }, scoped ? null : undefined, scope);
  await runtime.preflight();
  const result = await runtime.apply('data-model');
  return { reads, created: result.outcome.saved.filter((s) => s.action === 'create').length, refused: result.outcome.refused, unknown: result.outcome.unknown };
}

test('today: the build\'s `opts.creates` is read twice for a port the configuration kinds accept, once for one they refuse, and never over a lease', async () => {
  const refusing = { ...callerPort(), protects: () => false };
  const created = [];
  for (const [what, port, scoped, reads] of [['an accepted port', callerPort(), false, 2], ['a refused port', refusing, false, 1], ['over a lease', callerPort(), true, 0]]) {
    const r = await optionReads(port, scoped);
    assert.deepEqual([r.reads, r.refused, r.unknown], [reads, [], []], what);
    created.push(r.created);
  }
  assert.ok(created[0] > 0 && created.every((n) => n === created[0]), `every build creates the same rows: ${created}`);
});

// The child's environment. Under `node --test` this process carries NODE_TEST_CONTEXT=child-v8; a `node -e` child that inherits it and
// loads node:test (the harness helper does, through temp-dirs.js) writes node:test's binary v8-serialised reporter frames to its stdout
// at exit, straight after the LOADED line. Those bytes vary with timing, and a stray `}` among them once made the payload unparseable.
// Removing the variable means no node:test output on stdout at all; the config folder is then named here, as temp-dirs.js asks, so no
// telemetry log of the child lands in the real home folder.
function childEnv() {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir() };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

// The child's one machine-read line, `LOADED {"created":4,"loaded":[...]}` on a line of its own: anchored at both ends, so nothing
// written before or after it on stdout can be taken into the JSON.
function loadedLine(printed) {
  const m = /^LOADED (\{.*\})$/m.exec(printed);
  assert.ok(m, `the child printed no LOADED line; its stdout:\n${JSON.stringify(printed)}`);
  return JSON.parse(m[1]);
}

test('the LOADED line is read alone, whatever the child writes after it on stdout', () => {
  // The shape seen in CI: node:test's v8 frames straight after the line, one of their bytes a `}`.
  const frames = '\u000f\u0001\u00ff\u000fo"\u0004type"\ttest:plan}\u0002\u0000{';
  assert.deepEqual(loadedLine(`\nLOADED {"created":4,"loaded":[]}\n${frames}`), { created: 4, loaded: [] });
  assert.deepEqual(loadedLine(`noise}\nLOADED {"created":1,"loaded":["a}"]}\n${frames}\n}`), { created: 1, loaded: ['a}'] });
});

// In a process of its own, so a module this test file loads is not taken for one the create loaded.
test('today: a configuration create loads no build-root host module, no engine gate and no family helper', () => {
  const script = `
    const H = require(${JSON.stringify(require.resolve('../helpers/protected-config-harness.js'))});
    const { createConfigurationRuntime } = require(${JSON.stringify(require.resolve('../../../../../../plugins/model-apps/scripts/host/configuration-build.js'))});
    const { readDeploymentBindings } = require(${JSON.stringify(require.resolve('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js'))});
    (async () => {
      const spec = H.configSpec(${JSON.stringify(ALL_KINDS)});
      const h = await H.configHarness();
      const before = new Set(Object.keys(require.cache));
      const configurationBindings = readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Url', Value: 'https://contoso.example' }] }, spec);
      const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration, configurationBindings, warn: () => {} }, appUniqueName: 'contoso_configured' });
      await runtime.preflight();
      const result = await runtime.apply('data-model');
      process.stdout.write('\\nLOADED ' + JSON.stringify({ created: result.outcome.saved.filter((s) => s.action === 'create').length, loaded: Object.keys(require.cache).filter((k) => !before.has(k)) }) + '\\n');
    })().catch((e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const printed = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env: childEnv() });
  const out = loadedLine(printed);
  // Stdout is text: no binary reporter frame of node:test (which the harness the child loads requires) is written to it.
  assert.doesNotMatch(printed, /[\u0000-\u0008\u000e-\u001f]/, 'no node:test v8 frame on the child\'s stdout');
  const root = path.resolve(PLUGIN_ROOT);
  // A module the fold moved from scripts/lib/ to scripts/host/ (helpers/module-history.js) is Node composition the create
  // already loaded at its old path, not a module of the build root: it is named here by the path it had when this lock was taken.
  const movedFrom = new Map([...require('../helpers/module-history.js').readMoves()].filter(([from]) => from.startsWith('scripts/lib/')).map(([from, to]) => [to, from]));
  const loaded = out.loaded.map((f) => path.relative(root, f).split(path.sep).join('/')).map((f) => movedFrom.get(f) || f);
  assert.equal(out.created, 4);
  assert.deepEqual(loaded.filter((f) => f.startsWith('scripts/host/') || f.startsWith('engine/gates/') || /configuration-body|family/.test(f)), []);
});
