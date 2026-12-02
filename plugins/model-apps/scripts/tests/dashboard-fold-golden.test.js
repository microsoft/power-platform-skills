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

// The same scenarios on the engine's own dashboard modules in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in, no
// Buffer, no URL, no timers of Node's), each factory handed memory ports (helpers/dashboard-hosted.js): the scenarios' folder and
// maker SDK double, and the engine's own instance of the managed feature contract. Every request, record, decision and stop's words
// must be the recorded ones, and nothing may reach outside the realm.
test('the engine\'s dashboard modules in a bare-V8 realm, handed memory ports and the contract, answer exactly as the library did', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: {
      recovery: 'features/dashboards/dashboard-recovery-workspace.js',
      reopen: 'features/dashboards/dashboard-create-reopen.js',
      plain: 'features/dashboards/dashboard-plain-publication.js',
      reconcile: 'features/dashboards/dashboard-reconcile.js',
      contract: 'managed/managed-feature-contract.js',
      answers: 'managed/dashboard-create-answers.js',
      effect: 'managed/workflow-effect-context.js',
      facts: 'managed/binding-facts.js',
      sha256: 'support/sha256.js',
      utf8: 'support/utf8.js',
      entropy: 'ports/entropy.js',
      compiler: 'ports/compiler.js',
      shape: 'ports/shape.js',
      records: 'ports/records.js',
      declared: 'contract/declared-reconcile.js',
      scope: 'context/request-scope.js',
    },
    helpers: { ports: 'hosted-ports.js', store: 'memory-managed-store.js', vectors: 'managed-contract-vectors.js', hosted: 'managed-contract-hosted.js', dashboards: 'dashboard-vectors.js', run: 'dashboard-hosted.js' },
  });
  const run = createRealmCopy({ realm: hosted.realm }).toHost(hosted.helpers.run.hostedDashboardAnswers);
  const answers = JSON.parse(JSON.stringify(await run((text) => nodeUrlFacts(text))));
  for (const [name, recorded] of Object.entries(GOLDEN)) assert.deepStrictEqual(answers[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
  assert.deepStrictEqual(hosted.trespass(), []);
});

// A host that composes a dashboard module without one of its ports is refused at once, by name, before anything is made or sent.
test('each dashboard factory refuses a missing port by name before it does anything', () => {
  const { createDashboardRecoveryWorkspace } = require('../../engine/features/dashboards/dashboard-recovery-workspace.js');
  const { createDashboardReconcile } = require('../../engine/features/dashboards/dashboard-reconcile.js');
  const { createDashboardPlainPublication } = require('../../engine/features/dashboards/dashboard-plain-publication.js');
  const refused = (fn, ports) => assert.throws(fn, (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && assert.deepStrictEqual(e.ports, ports) === undefined);
  let made = 0;
  refused(() => createDashboardRecoveryWorkspace({ makerSdk: { load() {} }, scratch: { make() { made += 1; } } }), ['scratch.remove']);
  assert.strictEqual(made, 0);
  const recovery = createDashboardRecoveryWorkspace({ makerSdk: { load() {} }, scratch: { make() {}, remove() {} } });
  refused(() => createDashboardReconcile({ contract: { runManagedFeature() {} }, recovery, expectedCreateBody() {}, makerSdk: { load() {} } }), ['contract.publishManagedScope']);
  refused(() => createDashboardReconcile({ contract: { runManagedFeature() {}, publishManagedScope() {} }, recovery: {}, makerSdk: { load() {} } }),
    ['recovery.readRetainedCopy', 'recovery.runnerOf', 'recovery.permitFacet', 'recovery.createWiring', 'recovery.retainedAdoption', 'recovery.unsentCopyMessage',
      'recovery.requestRetainedDigest', 'recovery.requireRetainedPresent', 'recovery.unknownWriteStop', 'expectedCreateBody']);
  refused(() => createDashboardPlainPublication({ contract: {}, journal: { openDashboardJournal() {}, declarationOf() {} } }), ['contract.settleSleep']);
});

// The declared reconcile bounds a completion record by its UTF-8 size, counted on every host by the engine's own count where the
// library asked Buffer.byteLength: the same number for every text it is handed, a lone surrogate (3 bytes, as Node encodes it) included.
test('the engine\'s UTF-8 count is Buffer.byteLength\'s for every text the completion bound counts', () => {
  const { utf8ByteLength } = require('../../engine/support/utf8.js');
  for (const text of ['', 'contoso_app', 'status board/tile-1', 'Status \u00e9 \u4e2d \ud83d\ude00', 'lone \ud800 high', 'lone \udc00 low', '\ud83d', 'end \udbff',
    JSON.stringify({ name: 'Status \ud800 \u00e9', tiles: [{ key: 'k' }] }, null, 2)]) {
    assert.strictEqual(utf8ByteLength(text), Buffer.byteLength(text, 'utf8'), JSON.stringify(text));
  }
});

// Each library path is a binding over its engine module: a member that holds no state is the engine module's own function, so a
// caller of either path (a writer part that moves into the engine included) gets the same one.
test('the library dashboard bindings hand on the engine modules\' stateless members as they are', () => {
  const pairs = {
    'dashboard-recovery-workspace.js': ['readRetainedCopy', 'boundRunner', 'permitFacet', 'declaredScope', 'publisherOf', 'unsentCopyMessage', 'unknownWriteMessage', 'unknownWrite', 'unknownWriteStop'],
    'dashboard-plain-publication.js': ['recoverRecordedDashboard', 'readSavedSystemForm', 'classifyCreateAnswer'],
    'dashboard-reconcile.js': ['KIND', 'OWNED_PARAMS', 'PROOF_SCHEMA', 'TILE_KIND', 'canonicalDeclaration', 'committedDeclaration', 'committedProjectionInput', 'dashboardKey',
      'isDeclaredDashboard', 'layoutOf', 'liveTile', 'preservationMatches', 'projectDashboard', 'seedInPlace', 'validateDeclaredDashboard'],
    'dashboard-create-reopen.js': ['provenRefusedCreate', 'rateLimitedWords', 'reopenedDraft'],
  };
  for (const [file, names] of Object.entries(pairs)) {
    const lib = require(path.join(__dirname, '..', 'lib', file));
    const engine = require(path.join(__dirname, '..', '..', 'engine', 'features', 'dashboards', file));
    for (const name of names) assert.ok(engine[name] !== undefined && lib[name] === engine[name], `${file} ${name}`);
  }
});

// The factories changed what each library path is made of, never how it is called: an export that was an ordinary function stays one
// (constructible), an async one stays async, and each keeps its name and declared arity, as the merge-base had them.
test('the library dashboard paths keep the call surface they had before the move', () => {
  const pinned = require('./fixtures/dashboard-old-path-shapes.json');
  const constructible = (f) => { try { Reflect.construct(String, [], f); return true; } catch { return false; } };
  for (const [file, want] of Object.entries(pinned)) {
    if (file === '//') continue;
    const mod = require(path.join(__dirname, '..', '..', file));
    const got = Object.fromEntries(Object.keys(mod).sort().map((k) => [k, typeof mod[k] === 'function' ? ['function', mod[k].length, mod[k].name, constructible(mod[k]), mod[k].constructor.name] : [typeof mod[k]]]));
    assert.deepStrictEqual(got, want, file);
  }
});

// The factories read each hand-in and each member once, when made: a getter that answers once and then nothing cannot split a
// create from its publish. A function the library once called as a plain import is called bare (`this` undefined), as it was;
// a port for I/O the module did itself is bound to its port, as takePorts binds it; and a refusal is the shared one, word for word.
test('the dashboard factories take each hand-in once, call the library\'s imports bare and refuse as takePorts does', () => {
  const { takeHandIns } = require('../../engine/features/dashboards/hand-ins.js');
  const { takePorts } = require('../../engine/support/required-ports.js');
  let reads = 0;
  const seen = [];
  const contract = { get runManagedFeature() { reads += 1; return reads === 1 ? function run() { seen.push(this); return 'ran'; } : null; } };
  const makerSdk = { load() { seen.push(this); return 'sdk'; } };
  const env = takeHandIns('where', { contract, makerSdk, body() { seen.push(this); } }, { contract: ['runManagedFeature'], makerSdk: ['load'], body: null }, ['contract', 'body']);
  assert.strictEqual(reads, 1);
  assert.strictEqual((0, env.contract.runManagedFeature)(), 'ran');
  assert.strictEqual(reads, 1);
  (0, env.body)();
  assert.strictEqual(env.makerSdk.load(), 'sdk');
  assert.deepStrictEqual(seen, [undefined, undefined, makerSdk]);
  const spec = { contract: ['runManagedFeature', 'publishManagedScope'], recovery: ['runnerOf'], body: null };
  for (const ports of [undefined, {}, { contract: null, recovery: 1 }, { contract: { get runManagedFeature() { throw new Error('gone'); }, publishManagedScope() {} }, recovery: { runnerOf: 'no' }, body() {} }]) {
    const message = (fn) => { try { fn(); } catch (e) { return [e.constructor.name, e.code, e.message, e.ports]; } return null; };
    assert.deepStrictEqual(message(() => takeHandIns('where', ports, spec, ['contract'])), message(() => takePorts('where', ports, spec)));
  }
});
