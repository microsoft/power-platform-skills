'use strict'; // @test area=build layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The dashboard modules a build creates, recovers and publishes a dashboard through, pinned as recorded from the code before they
// moved into the engine (helpers/dashboard-vectors.js): exactly when the recovery workspace's isolated folder is made and
// removed on every path (a finished settle, a failed one, an initialisation that fails, a second activation, a removal that
// fails, a coordinator whose close throws), what the maker SDK it builds is handed, the create reopen's rules, the plain
// publication's saved-layer read, its create-answer classification (a 201 naming another form included) and its recovery of a
// recorded dashboard (each request, guard, add and clear in order, and each stop's words), and the declared reconcile's pure
// members and publish over the contract. A changed answer can let a build create a second dashboard, adopt a row that is not
// its own, delete a folder it did not make or publish what it never proved, so the record is never regenerated to make this
// pass: a difference is a behaviour change to explain.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const GOLDEN = require('../fixtures/dashboard-fold-golden.json');

// The library's Node modules, in a process of their own (their folder and maker SDK replaced process-wide by the scenarios').
function nodeAnswers() {
  const out = execFileSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'dashboard-fold-node.js')], {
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
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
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
      flags: 'contract/cli-failure.js',
      layers: 'managed/systemform-published.js',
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

// A host that composes a dashboard module wrongly is refused at once, with ONE PORT_MISSING naming every member it lacks, before anything is
// made, loaded or sent: no hand-in at all, a member whose read throws (counted absent, as takePorts counts it), and members missing from
// two hand-ins at once. Every function of a complete hand-in set counts its calls; none may be called by the factory, refused or not.
test('each dashboard factory refuses missing hand-ins by name, all at once, before it does anything', () => {
  const { createDashboardRecoveryWorkspace } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-recovery-workspace.js');
  const { createDashboardReconcile } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-reconcile.js');
  const { createDashboardPlainPublication } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-plain-publication.js');
  const calls = [];
  const port = (name, methods) => Object.fromEntries(methods.map((m) => [m, () => { calls.push(`${name}.${m}`); }]));
  const factories = {
    createDashboardRecoveryWorkspace: [createDashboardRecoveryWorkspace, {
      makerSdk: ['load'], scratch: ['make', 'remove'], flags: ['authorizeFlag'], reopen: ['rateLimitedWords'], facts: ['dashboardCreateAcknowledged'],
    }],
    createDashboardReconcile: [createDashboardReconcile, {
      contract: ['runManagedFeature', 'publishManagedScope'],
      recovery: ['readRetainedCopy', 'runnerOf', 'permitFacet', 'createWiring', 'retainedAdoption', 'unsentCopyMessage', 'requestRetainedDigest', 'requireRetainedPresent', 'unknownWriteStop'],
      expectedCreateBody: null, reopen: ['reopenedDraft'], makerSdk: ['load'],
    }],
    createDashboardPlainPublication: [createDashboardPlainPublication, { contract: ['settleSleep'], journal: ['openDashboardJournal', 'declarationOf'] }],
  };
  for (const [where, [factory, spec]] of Object.entries(factories)) {
    const whole = () => Object.fromEntries(Object.entries(spec).map(([name, methods]) => [name, methods === null ? () => { calls.push(name); } : port(name, methods)]));
    const all = Object.entries(spec).flatMap(([name, methods]) => (methods === null ? [name] : methods.map((m) => `${name}.${m}`)));
    const refused = (ports, missing) => assert.throws(() => factory(ports), (e) => {
      assert.ok(e instanceof TypeError, where);
      assert.strictEqual(e.code, 'PORT_MISSING', where);
      assert.deepStrictEqual([...e.ports], missing, where);
      assert.strictEqual(e.message, `${where}: the host must supply ${missing.join(', ')}`);
      return true;
    });
    refused(null, all);
    refused(undefined, all);
    const [first, second] = Object.keys(spec).filter((name) => spec[name] !== null);
    const throwing = whole();
    Object.defineProperty(throwing[first], spec[first][0], { get() { throw new Error('gone'); } });
    refused(throwing, [`${first}.${spec[first][0]}`]);
    const lacking = whole();
    delete lacking[first][spec[first].at(-1)];
    delete lacking[second];
    refused(lacking, [`${first}.${spec[first].at(-1)}`, ...spec[second].map((m) => `${second}.${m}`)]);
    assert.strictEqual(typeof factory(whole()), 'object', where);
    assert.deepStrictEqual(calls, [], where);
  }
});

// The declared reconcile bounds a completion record by its UTF-8 size, counted on every host by the engine's own count where the
// library asked Buffer.byteLength: the same number for every text it is handed, a lone surrogate (3 bytes, as Node encodes it) included.
test('the engine\'s UTF-8 count is Buffer.byteLength\'s for every text the completion bound counts', () => {
  const { utf8ByteLength } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
  for (const text of ['', 'contoso_app', 'status board/tile-1', 'Status \u00e9 \u4e2d \ud83d\ude00', 'lone \ud800 high', 'lone \udc00 low', '\ud83d', 'end \udbff',
    JSON.stringify({ name: 'Status \ud800 \u00e9', tiles: [{ key: 'k' }] }, null, 2)]) {
    assert.strictEqual(utf8ByteLength(text), Buffer.byteLength(text, 'utf8'), JSON.stringify(text));
  }
});

// The dashboard modules hash a create body's text and count a completion record's bytes where the library asked crypto and Buffer, and
// a value that is no text is refused as those refused it: the same error class, code, message and printed form, in a bare-V8 realm too.
test('the engine\'s text digest refuses what crypto and Buffer refused, word for word, in a bare-V8 realm', () => {
  const crypto = require('node:crypto');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const hosted = createHostedRealm({ entries: { digest: 'features/dashboards/text-digest.js' }, helpers: {} });
  const said = (fn) => { try { return ['ok', fn()]; } catch (e) { return [e.name, e.code, e.message, String(e)]; } };
  for (const value of [undefined, null, Symbol('bad-body'), function named() {}, () => {}, {}, [], 1, true, 10n, 'Status \u00e9 \ud800 board']) {
    const at = typeof value === 'symbol' ? 'symbol' : String(value);
    assert.deepStrictEqual(said(() => hosted.engine.digest.textSha256(value)), said(() => crypto.createHash('sha256').update(value).digest('hex')), `sha256 ${at}`);
    assert.deepStrictEqual(said(() => hosted.engine.digest.textByteLength(value)), said(() => Buffer.byteLength(value, 'utf8')), `byteLength ${at}`);
  }
  assert.deepStrictEqual(hosted.trespass(), []);
});

// Each library path is a binding over its engine module: a member that holds no state is the engine module's own function, so a
// caller of either path (a writer part that moves into the engine included) gets the same one.
test('the library dashboard bindings hand on the engine modules\' stateless members as they are', () => {
  const pairs = {
    'dashboard-recovery-workspace.js': ['readRetainedCopy', 'boundRunner', 'permitFacet', 'declaredScope', 'publisherOf'],
    'dashboard-plain-publication.js': ['recoverRecordedDashboard', 'readSavedSystemForm', 'classifyCreateAnswer'],
    'dashboard-reconcile.js': ['KIND', 'OWNED_PARAMS', 'PROOF_SCHEMA', 'TILE_KIND', 'canonicalDeclaration', 'committedDeclaration', 'committedProjectionInput', 'dashboardKey',
      'isDeclaredDashboard', 'layoutOf', 'liveTile', 'preservationMatches', 'projectDashboard', 'seedInPlace', 'validateDeclaredDashboard'],
  };
  for (const [file, names] of Object.entries(pairs)) {
    const lib = require(require('../helpers/lib-or-host.js').libOrHost(file));
    const engine = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'dashboards', file));
    for (const name of names) assert.ok(engine[name] !== undefined && lib[name] === engine[name], `${file} ${name}`);
  }
});

// The factories changed what each library path is made of, never how it is called: an export that was an ordinary function stays one
// (constructible), an async one stays async by the native predicate (a bound async function is not one, though it keeps the tag), and
// each keeps its name and declared arity, as the merge-base had them (helpers/dashboard-old-path-shapes.js recorded them there).
test('the library dashboard paths keep the call surface they had before the move', () => {
  const { PATHS, shapes } = require('../helpers/dashboard-old-path-shapes.js');
  const { '//': note, ...pinned } = require('../fixtures/dashboard-old-path-shapes.json');
  assert.ok(note);
  assert.deepStrictEqual(Object.keys(pinned), PATHS);
  // Keyed by the recorded paths; each module is read where the recorded moves put it now.
  const got = shapes(undefined, require('../helpers/module-history.js').currentPath);
  for (const file of PATHS) assert.deepStrictEqual(got[file], pinned[file], file);
});

// The factories read each hand-in and each member once, when made: a getter that answers once and then nothing cannot split a
// create from its publish. A function the library once called as a plain import is called bare (`this` undefined), as it was;
// a port for I/O the module did itself is bound to its port, as takePorts binds it; and a refusal is the shared one, word for word.
test('the dashboard factories take each hand-in once, call the library\'s imports bare and refuse as takePorts does', () => {
  const { takeHandIns } = require('../../../../../../plugins/model-apps/engine/features/dashboards/hand-ins.js');
  const { takePorts } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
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

// The one hand-in check is takePorts': over every spec form it knows (a port with methods, one with none (`[]`, a plain object), a function
// port, and ports kept in a dotted group) and every way a hand-in set can be wrong, takeHandIns refuses exactly when takePorts refuses,
// with the same error word for word, and otherwise answers the same ports; only a port named bare keeps its functions unbound.
test('takeHandIns is takePorts for every spec form, bare ports aside', () => {
  const { takeHandIns } = require('../../../../../../plugins/model-apps/engine/features/dashboards/hand-ins.js');
  const { takePorts } = require('../../../../../../plugins/model-apps/engine/support/required-ports.js');
  const spec = { env: [], fn: null, port: ['a', 'b'], 'group.inner': ['c'], 'group.other': null };
  const valid = () => ({ env: { k: 1 }, fn() { return this; }, port: { a() { return this; }, b() { return this; } }, group: { inner: { c() { return this; } }, other() { return this; } } });
  const variants = [undefined, null, {}, 1, 'text'];
  for (const env of [[], () => {}, null, 1, { k: 1 }]) variants.push({ ...valid(), env });
  for (const group of [1, null, {}, { inner: [], other: 1 }, { inner: { c: 1 }, other() {} }]) variants.push({ ...valid(), group });
  variants.push({ ...valid(), port: { a() {} } }, { ...valid(), fn: {} }, valid());
  const throwing = valid();
  Object.defineProperty(throwing, 'group', { get() { throw new Error('gone'); } });
  Object.defineProperty(throwing.port, 'b', { get() { throw new Error('gone'); } });
  variants.push(throwing);
  const outcome = (fn) => {
    try {
      const got = fn();
      return ['taken', Object.keys(got), got.env, Object.keys(got.group), Object.keys(got.port)];
    } catch (e) {
      return [e.constructor.name, e.code, e.message, e.ports && [...e.ports]];
    }
  };
  for (const ports of variants) {
    const want = outcome(() => takePorts('where', ports, spec));
    for (const bare of [[], ['port'], ['fn'], ['port', 'fn', 'env']]) {
      assert.deepStrictEqual(outcome(() => takeHandIns('where', ports, spec, bare)), want, `${JSON.stringify(bare)} ${String(ports && Object.keys(ports))}`);
    }
  }
  const ports = valid();
  const plain = takePorts('where', ports, spec);
  const loose = takeHandIns('where', ports, spec, ['port', 'fn']);
  assert.strictEqual(plain.port.a(), ports.port);
  assert.strictEqual((0, loose.port.a)(), undefined);
  assert.strictEqual((0, loose.fn)(), undefined);
  assert.strictEqual(takeHandIns('where', ports, spec, ['port']).fn(), ports);
  assert.strictEqual(takeHandIns('where', ports, spec, ['port']).group.other(), ports.group);
  assert.strictEqual(takeHandIns('where', ports, spec, ['port']).group.inner.c(), ports.group.inner);
});
