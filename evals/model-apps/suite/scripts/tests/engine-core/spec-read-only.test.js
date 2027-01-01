'use strict'; // @test area=engine-core layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The spec operations read the admitted App Spec as it is, with no second copy of their own (engine/snapshot.js), so each must
// change nothing in it; and every port a host injects is handed a mutable copy of its own, save the command line's own stock
// read-only methods (engine/support/local-inputs.js), and every answer is the caller's own. engine/tests/helpers/spec-read-only-vectors.js
// runs every one of them over a corpus of specs — the route oracle's build families, a legacy (version 1) spec, and the memory
// budget's shapes (sample rows, many tables, an inline web resource, page files) at a small size — through the engine and directly
// on a deeply frozen and on a mutable copy, with ports that write into what they are handed. Each answers the same frozen as
// mutable, leaves the mutable copy as it was, and does so on Node's modules and in a hosted realm (bare V8) alike. Its ports are
// stand-ins: app.plan's delegate (the legacy build plan) is a stub here, so what the real one does with its copy is the build
// recorders' to show; the real page-file check, which the host hands the frozen spec, is run on frozen specs below.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { specReadOnlyVectors } = require('../../../engine/tests/helpers/spec-read-only-vectors.js');
const { memoryVerifyEnvironment } = require('../../../engine/tests/helpers/verify-environment.js');
const { specs } = require('../fixtures/route-oracle/build/scenarios.js');

const urlText = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

// The memory budget's inputs (helpers/memory-budget.js generate), each at a size a unit test runs in milliseconds.
function memoryShapes() {
  const base = () => ({
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoKitchen', displayName: 'Contoso Kitchen', publisherPrefix: 'contoso' },
    app: { name: 'Memory Review' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notes', type: 'Text' }] }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Projects', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] },
  });
  const rows = base();
  rows.sampleData = { contoso_project: Array.from({ length: 50 }, (_, i) => ({ contoso_name: `P${i}`, contoso_notes: `note ${i}` })) };
  const wide = base();
  const columns = Array.from({ length: 5 }, (_, j) => ({ schemaName: `contoso_field${j}`, displayName: `Field ${j}`, type: 'Text' }));
  wide.entities = Array.from({ length: 4 }, (_, i) => ({ schemaName: `contoso_project${i}`, displayName: `Project ${i}`, pluralName: `Projects ${i}`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns }));
  wide.appShell.areas[0].groups[0].subAreas = [{ entity: 'contoso_project0', title: 'Projects' }];
  const inline = base();
  inline.webResources = [{ name: 'contoso_benchmark.js', displayName: 'Benchmark source', type: 'js', content: '/* source */' }];
  const pages = base();
  pages.pages = [0, 1].map((i) => ({ key: `page${i}`, name: `Page ${i}`, purpose: `Review ${i}`, dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: `Page${i}.tsx` } }));
  pages.appShell.areas[0].groups[0].subAreas.push(...pages.pages.map((p) => ({ page: p.key, title: p.name })));
  return [['sample rows', rows], ['many tables', wide], ['inline web resource', inline], ['page files', pages]];
}

// A version 1 spec: no schemaVersion, pages named rather than keyed, so the migration rewrites it into a new object.
const legacySpec = () => ({
  solution: { uniqueName: 'ContosoLegacy', publisherPrefix: 'contoso' },
  app: { name: 'Legacy' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  pages: [{ name: 'Overview', purpose: 'A page.', dataSources: [], source: { kind: 'tsx', codeFile: 'Overview.tsx' } }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ page: 'Overview', title: 'Overview' }] }] }] },
});

const CORPUS = [
  ...['appSpec', 'ruleSpec', 'declaredFormSpec', 'declaredDashboardSpec', 'managedSpec', 'protectedSpec', 'configSpec', 'pageSpec', 'viewSpec']
    .map((name) => ({ name, spec: specs[name]() })),
  { name: 'noteFormSpec', spec: specs.noteFormSpec(['contoso_name']) },
  { name: 'legacy (version 1)', spec: legacySpec() },
  ...memoryShapes().map(([name, spec]) => ({ name, spec })),
];

test('each spec operation reads the spec it is handed and changes nothing in it, every injected port owns what it is handed, and every answer is the caller own', async () => {
  const vectors = await specReadOnlyVectors(urlText, CORPUS);
  assert.equal(vectors.length, CORPUS.length * 10 * 2);
  for (const v of vectors) {
    assert.equal(v.frozen, v.mutable, `${v.name}: the frozen run answers as the mutable one`);
    assert.ok(!/"threw"/.test(v.frozen), `${v.name}: nothing threw: ${v.frozen.slice(0, 300)}`);
    assert.equal(v.unchanged, true, `${v.name}: the mutable copy is as it was`);
    assert.equal(v.answerFrozen, false, `${v.name}: no object in an answer is frozen`);
    // A port that writes is handed a copy of its own; only the host's named read-only methods are handed the snapshot itself (a
    // legacy spec's, the migration's new object). No call sees what another wrote — save app.plan's: the plan is one conversation
    // with the host's build (engine/contract/app-plan-ports.js) over the one copy the operation made of the spec, as the build's
    // delegate was handed it whole, so its members share that copy, and only the first is handed it unwritten.
    v.handed.forEach(([port, frozen, clean], index) => {
      const plan = v.op === 'app.plan';
      const shared = !plan && v.trusted && (port === 'files.appSourceFileErrors' || port === 'environment.verifySpec') && !v.name.startsWith('legacy');
      assert.equal(frozen, shared, `${v.name}: ${port} was handed ${shared ? 'the deeply frozen snapshot' : 'a copy of its own'}`);
      if (!plan || index === 0) assert.equal(clean, true, `${v.name}: ${port} saw no earlier call's write`);
    });
    if (v.engine !== null) {
      assert.ok(JSON.parse(v.engine).ok !== undefined, v.name);
      assert.ok(!/"threw"|Cannot assign|read.only/.test(v.engine), `${v.name}: ${v.engine.slice(0, 300)}`);
      assert.equal(v.engineAgain, v.engine, `${v.name}: a second run, after the caller wrote into the first answer, answers the same`);
    }
  }
  // Every port that takes a spec was reached somewhere, frozen; and the engine answered every family that is not native.
  const reached = new Set(vectors.flatMap((v) => v.handed.map(([port]) => port)));
  assert.deepEqual([...reached].sort(), ['environment.readAppAccess', 'environment.verifySpec', 'files.appSourceFileErrors', 'files.openPlanHost', 'files.runBuild']);
  assert.ok(vectors.some((v) => v.handed.some(([, frozen]) => frozen)), 'a named read-only port was handed the snapshot itself');
  assert.ok(vectors.filter((v) => v.op === 'app.teardown.plan').some((v) => JSON.parse(v.frozen).answer.lines), 'a teardown preview was drawn');
  assert.ok(vectors.filter((v) => v.op === 'spec.render').some((v) => /"text"/.test(v.frozen)), 'a view was drawn');
});

test('the host stock page-file check, which the engine hands its frozen snapshot, reads a deeply frozen spec and answers as on a mutable one', () => {
  const { appSourceFileErrors } = require('../../../../../../plugins/model-apps/scripts/host/content-hash.js');
  const deepFreeze = (value) => { if (value !== null && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; };
  const appDir = path.join(SORTED_TESTS_DIR, 'fixtures', 'no-such-app-folder');
  let checked = 0;
  for (const { name, spec } of CORPUS) {
    const mutable = JSON.parse(JSON.stringify(spec));
    const answer = appSourceFileErrors(mutable, appDir);
    assert.deepEqual(appSourceFileErrors(deepFreeze(JSON.parse(JSON.stringify(spec))), appDir), answer, name);
    assert.deepEqual(mutable, JSON.parse(JSON.stringify(spec)), `${name}: the spec is as it was`);
    checked += answer.length;
  }
  assert.ok(checked > 0, 'some page source file was looked for');
});
test('the command line host hands a port a caller injects a copy of its own, and only its own stock methods the frozen snapshot', async () => {
  const { createNodeEngine, NODE_CAPABILITIES } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
  const spec = { ...CORPUS.find((c) => c.name === 'page files').spec };
  const handed = [];
  const writer = (port) => (s) => { handed.push([port, Object.isFrozen(s)]); s.wrote = port; return port === 'files' ? [] : { ok: true, app: s.app }; };
  // The comparison pass is the member a verification hands the spec (engine/verify/verify-run.js); the rest of the members open nothing.
  const injected = createNodeEngine({ env: {}, files: { appSourceFileErrors: writer('files') }, environment: memoryVerifyEnvironment({ verifySpec: writer('verify') }) });
  const lint = await injected.run({ op: 'spec.lint', input: { spec, appDir: path.join(SORTED_TESTS_DIR, 'fixtures', 'no-such-app-folder') } });
  assert.equal(lint.ok, true, JSON.stringify(lint.error));
  const verify = await injected.run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
  assert.equal(verify.ok, true, JSON.stringify(verify.error));
  verify.result.report.app.callerWrote = true;
  assert.deepEqual(handed, [['files', false], ['verify', false]], 'each injected port was handed a copy it could write into');
  // The host's own stock page-file check (named read-only by identity) reads the frozen snapshot and finds the missing files.
  const stock = createNodeEngine({ env: {}, files: { appSourceFileErrors: NODE_CAPABILITIES.files.appSourceFileErrors } });
  const stockLint = await stock.run({ op: 'spec.lint', input: { spec, appDir: path.join(SORTED_TESTS_DIR, 'fixtures', 'no-such-app-folder') } });
  assert.equal(stockLint.ok, true, JSON.stringify(stockLint.error));
  assert.equal(stockLint.result.errors.filter((e) => /codeFile 'Page\d\.tsx' does not exist/.test(e)).length, 2);
});
test('a caller cannot make its own port a stock read-only one: however it is passed in, a writing delegate is handed a writable copy of its own', async () => {
  const core = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
  const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
  const spec = deepFreeze(structuredClone(CORPUS.find((c) => c.name === 'page files').spec));
  const handed = [];
  // A caller's deployment check, handed where the command line hands its own, and the member a verification hands the spec, which writes.
  const verifyDeployment = () => { throw new Error('a deployment check is not called: the run is the engine\'s own'); };
  const verifySpec = (s) => { handed.push(['verify', Object.isFrozen(s)]); s.app.name = 'edited by host'; return { ok: true, app: s.app }; };
  const appSourceFileErrors = (s) => { handed.push(['files', Object.isFrozen(s)]); s.app.name = 'edited by host'; return []; };
  const ports = { env: {}, environment: memoryVerifyEnvironment({ verifyDeployment, verifySpec }), files: { appSourceFileErrors } };
  // Every way the host's exports offer: each exported function is handed the delegates, alone and as ports (whatever it does with them).
  for (const [name, value] of Object.entries(core)) {
    if (typeof value !== 'function') continue;
    for (const arg of [verifyDeployment, verifySpec, appSourceFileErrors, ports, ports.environment, ports.files]) {
      // Alone, and after this module or the process's main module as the module that hands it (ownVerifyCheck's form).
      for (const args of [[arg], [module, arg], [require.main, arg]]) {
        try { value(...args); } catch { /* an export that refuses the argument enrols nothing either */ }
      }
    }
    assert.ok(name, 'every export was called');
  }
  const makers = [core.createNodeEngine, core.createNodeVerifyEngine].filter((make) => typeof make === 'function');
  // ...and the verify host's own channel for the command's check: a caller's function handed there is not the command line's.
  if (typeof core.createNodeVerifyEngine === 'function') makers.push((p) => core.createNodeVerifyEngine({ env: p.env, files: p.files, environment: p.environment }, p.environment.verifyDeployment));
  // ...and through the hand-over the command line makes as it loads, in a process whose main module is not verify-model-app.js.
  if (typeof core.ownVerifyCheck === 'function') {
    for (const owner of [module, require.main]) {
      assert.equal(core.ownVerifyCheck(owner, verifyDeployment), verifyDeployment, 'handed back as it is, unwrapped');
      makers.push((p) => core.createNodeVerifyEngine({ env: p.env, files: p.files, environment: p.environment }, core.ownVerifyCheck(owner, p.environment.verifyDeployment)));
    }
  }
  for (const make of makers) {
    const engine = make(ports);
    for (let i = 0; i < 2; i++) {
      const lint = await engine.run({ op: 'spec.lint', input: { spec, appDir: path.join(SORTED_TESTS_DIR, 'fixtures', 'no-such-app-folder') } });
      assert.equal(lint.ok, true, JSON.stringify(lint.error));
      const verify = await engine.run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
      assert.equal(verify.ok, true, JSON.stringify(verify.error));
      assert.equal(verify.result.report.app.name, 'edited by host');
      verify.result.report.app.callerWrote = true;
    }
  }
  assert.deepEqual(handed, makers.flatMap(() => [['files', false], ['verify', false], ['files', false], ['verify', false]]), 'every call handed the delegate a copy it could write into');
  assert.equal(spec.app.name, 'Memory Review');
});
test("the command line's verify host reaches its own deployment check only as verify-model-app.js, which exports it before main() runs", async () => {
  // The command line hands its check to the host once, as it is first evaluated (ownVerifyCheck), and the host calls it from that
  // binding, never through the export (scripts/tests/hosts/verify-host-binding.test.js runs the real command with the export changed).
  // Its copy-free path is the command line's alone: the route oracle's verify runs and the memory probe (verify r128 within 64 MiB)
  // take it. With no check, the host refuses, and calls nothing of a caller's.
  const source = require('node:fs').readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'verify-model-app.js'), 'utf8');
  const exported = source.indexOf('module.exports = {');
  assert.ok(exported > 0 && exported < source.indexOf('if (require.main === module)'), 'module.exports precedes the main() call');
  assert.match(source, /\nconst \{ createNodeVerifyEngine, ownVerifyCheck, rethrow \} = require\('\.\/host\/engine-node-core\.js'\);[^\n]* const ownCheck = ownVerifyCheck\(module, verifyDeployment\);\r?\n/, 'the command line hands the host exactly the check it exports, as it loads');
  assert.match(source, /createNodeVerifyEngine\(\{ env: process\.env, pluginVersion: enginePluginVersion\(\), environment: verifyEnvironment \}, ownCheck\)/, 'and composes its engine with what it got back');
  assert.match(source, /\nasync function verifyDeployment\(/, 'that check is the module\'s own declaration, the function module.exports names');
  const { createNodeVerifyEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');
  const spec = CORPUS.find((c) => c.name === 'page files').spec;
  const verify = await createNodeVerifyEngine({ env: {} }).run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
  assert.equal(verify.ok, false);
  assert.equal(verify.error.code, 'CAPABILITY_UNAVAILABLE', 'a host with no verification members is refused before anything is asked of it');
  // The command's own check, evaluated where it is not the process's main module (as an in-process harness runs the script), is
  // installed as it is, so it names nothing read-only: the comparison pass is handed a copy of its own, and what it writes stays there.
  const handed = [];
  const check = () => { throw new Error('a deployment check is not called: the run is the engine\'s own'); };
  const verifySpec = (s) => { handed.push(Object.isFrozen(s)); s.app.name = 'edited by check'; return { ok: true, app: s.app }; };
  const own = await createNodeVerifyEngine({ env: {}, environment: memoryVerifyEnvironment({ verifySpec }) }, check).run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
  assert.equal(own.ok, true, JSON.stringify(own.error));
  assert.equal(own.result.report.app.name, 'edited by check');
  assert.deepEqual(handed, [false]);
  assert.notEqual(spec.app.name, 'edited by check');
});
test('the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: {
      index: 'index.js', services: 'services.js', snapshot: 'snapshot.js', localInputs: 'support/local-inputs.js',
      validate: 'operations/spec-validate.js', lint: 'operations/spec-lint.js', render: 'operations/spec-render.js',
      verify: 'operations/app-verify.js', plan: 'operations/app-plan.js', teardownPlan: 'operations/app-teardown-plan.js',
    },
    helpers: { vectors: 'spec-read-only-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.specReadOnlyVectors)(copy.toBare(urlText), copy.toBare(CORPUS));
  assert.deepEqual(inRealm, await specReadOnlyVectors(urlText, CORPUS));
  assert.deepEqual(hosted.trespass(), [], 'the operations reached for nothing the hosting worker lacks');
});
