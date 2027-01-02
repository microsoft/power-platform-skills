'use strict'; // @test area=build layer=unit kind=behaviour
// The protected configuration write modules the engine holds (engine/features/configuration/: the value entrance, the create writer,
// the create receipt guard, the configuration runtime and protected configuration; engine/managed/: the managed configuration
// restore) take from their host exactly the members each operation uses. Members a module held from the moment it loaded are taken
// when it is made, so a host without one is refused before the module exists. Members an operation reaches later (a wait, a lazily
// required module, a URL parse, the file system) are taken by that operation at its entry, before it reads its own options: a host
// missing one is refused, typed PORT_MISSING, with nothing read, sent or written — and an operation that does not use one never
// touches it. Every module's surface is a frozen object, and the old paths export it name for name.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createConfigurationValueEntrance } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-value-entrance.js');
const { createConfigurationCreateWriter } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-writer.js');
const { createConfigurationCreateGuard } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-guard.js');
const { createConfigurationBuild } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-build.js');
const { createConfigurationProtected } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-protected.js');
const { createDeclaredConfigurationIo } = require('../../../../../../plugins/model-apps/engine/managed/declared-configuration-io.js');

// A host member whose every read throws: an operation that took it fails with this, not with its own answer.
const untouchable = (names, base = {}) => {
  const host = { ...base };
  for (const name of names) Object.defineProperty(host, name, { get() { throw new Error(`${name} was taken`); }, enumerable: true });
  return host;
};
// Options no operation may read before its members are taken: any read of them throws.
const unreadable = () => new Proxy({}, { get(_, key) { throw new Error(`the options were read (${String(key)})`); }, has() { throw new Error('the options were read'); } });
const refused = (error) => (error && error.code === 'PORT_MISSING' ? [...error.ports] : `${error && (error.code || error.name)}: ${error && error.message}`);
const missing = (fn) => {
  try { fn(); } catch (e) { return refused(e); }
  return 'nothing refused';
};
const missingAsync = async (fn) => {
  try { await fn(); } catch (e) { return refused(e); }
  return 'nothing refused';
};
const fn = () => () => {};

// What each module takes when it is made (as its Node binding hands it), and what its operations take on use.
const MODULES = {
  'configuration-value-entrance': {
    make: createConfigurationValueEntrance,
    made: () => ({ bindings: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js') }),
    onUse: [],
  },
  'configuration-create-writer': {
    make: createConfigurationCreateWriter,
    made: () => ({ plan: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js'), bindings: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js'), state: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js'), withConfigurationWriteView: fn() }),
    onUse: ['wait'],
    // The create bridge has a module of its own with no requires; the old path re-exports it beside the writer.
    alongside: ['attachConfigurationCreateBridge', 'configurationCreateBridgeOf'],
  },
  'configuration-create-guard': {
    make: createConfigurationCreateGuard,
    made: () => ({ BuildHalt: require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js').BuildHalt, RETRY: require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js').RETRY }),
    onUse: ['files', 'parseUrl', 'createRecovery', 'createState', 'createPlan', 'configurationArtifacts', 'pageBindingTargets', 'pageBindings'],
    // The guard's whole-workspace check takes these, in this order: the file system by the members it reads first.
    clearTakes: ['files.resolve', 'files.lstat', 'files.readdir', 'createRecovery', 'createState', 'createPlan', 'parseUrl', 'configurationArtifacts', 'pageBindingTargets', 'pageBindings'],
  },
  'configuration-build': {
    make: createConfigurationBuild,
    made: () => ({ artifacts: require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js'), BuildHalt: require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js').BuildHalt, RETRY: require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js').RETRY }),
    onUse: ['createWriter', 'createState', 'createPlan', 'bodyCreates', 'createRecovery', 'parseUrl'],
  },
  'configuration-protected': {
    make: createConfigurationProtected,
    made: () => ({
      bindings: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js'), entrance: require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js'), artifacts: require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js'),
      defaultApprovalToken: fn(), attemptProvenUnsent: fn(), withConfigurationWriteView: fn(),
      setThroughPort: fn(), portSetRefusal: fn(), sealOperationSeam: fn(), leaseBindingsOf: fn(), sealLeasePorts: fn(), portValuePair: fn(), portCheckedAnswer: fn(),
      // A value, read once when the module is made: refused last, with the rest, when absent.
      pendingCode: require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js').CODES.pending,
    }),
    onUse: ['wait', 'copyMemory'],
  },
  'declared-configuration-io': {
    make: createDeclaredConfigurationIo,
    made: () => ({
      readManagedFormFile: fn(), bindings: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js'), protectedConfiguration: require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js'),
      omission: fn(), compareVersions: fn(), isPluginVersion: fn(), namedByPages: fn(), connectionInventory: fn(), pagesStatingBindings: fn(),
    }),
    onUse: [],
  },
};
const madeOver = (name) => MODULES[name].make(untouchable(MODULES[name].onUse, MODULES[name].made()));

// Each module's old path; one since moved from scripts/lib to scripts/host is read there.
const oldPath = (name) => { try { return require.resolve(`../../../../../../plugins/model-apps/scripts/lib/${name}.js`); } catch { return require.resolve(`../../../../../../plugins/model-apps/scripts/host/${name}.js`); } };

test('each module takes the members it held from loading when it is made, and is refused, by name, without one', () => {
  for (const [name, { make, made, alongside = [] }] of Object.entries(MODULES)) {
    const host = made();
    assert.deepEqual(missing(() => make({})), Object.keys(host), `${name}: an empty host`);
    for (const member of Object.keys(host)) {
      const partial = { ...host };
      delete partial[member];
      assert.deepEqual(missing(() => make(partial)), [member], `${name} without ${member}`);
    }
    const instance = madeOver(name);
    assert.ok(Object.isFrozen(instance), `${name} answers a frozen surface`);
    assert.deepEqual(Object.keys(require(oldPath(name))).filter((key) => !alongside.includes(key)), Object.keys(instance), `${name}: the old path exports it name for name`);
  }
});

test('the writer\'s default writer takes the wait before it reads its options', () => {
  const W = madeOver('configuration-create-writer');
  const host = MODULES['configuration-create-writer'].made();
  assert.deepEqual(missing(() => createConfigurationCreateWriter(host).createDefaultConfigurationWriter(unreadable())), ['wait']);
  assert.deepEqual(missing(() => W.createDefaultConfigurationWriter(unreadable())), ['wait'], 'an unreadable wait is not taken as one');
  assert.equal(missing(() => W.classifyCreateAcknowledgment({ status: 204, headers: {} }, { id: '00000000-0000-0000-0000-000000000001', idColumn: 'x' })), 'nothing refused', 'classifying takes no member');
});

test('each receipt guard takes exactly the members it reaches, before it reads the workspace or its options', () => {
  const host = MODULES['configuration-create-guard'].made();
  const G = () => createConfigurationCreateGuard(host);
  assert.deepEqual(missing(() => G().assertConfigurationCreatesClear('unused', unreadable())), MODULES['configuration-create-guard'].clearTakes);
  assert.deepEqual(missing(() => G().assertTeardownClear('unused')), ['files.resolve', 'files.lstat', 'files.readdir', 'createState', 'createPlan']);
  // Both of acknowledging's members in one refusal, before it reads its arguments.
  assert.deepEqual(missing(() => G().acknowledgeQuarantines('unused', unreadable())), ['files.resolve', 'createRecovery']);
  const resolving = { ...host, files: { resolve: (p) => p } };
  assert.deepEqual(missing(() => createConfigurationCreateGuard(resolving).acknowledgeQuarantines('unused', unreadable())), ['createRecovery']);
  assert.deepEqual(missing(() => G().createDeclarationsOf(unreadable())), ['pageBindingTargets', 'pageBindings']);
  assert.deepEqual(missing(() => G().configurationWorkOf(unreadable(), unreadable())), ['configurationArtifacts']);
});

test('both runtime makers take every create member before they read their parts', () => {
  const host = MODULES['configuration-build'].made();
  const R = () => createConfigurationBuild(host);
  assert.deepEqual(missing(() => R().createConfigurationRuntime(unreadable())), MODULES['configuration-build'].onUse);
  assert.deepEqual(missing(() => R().createEngineConfigurationRuntime(unreadable(), {})), MODULES['configuration-build'].onUse);
  const made = madeOver('configuration-build');
  assert.equal(missing(() => made.sweepPendingConfiguration({}, {})), 'nothing refused', 'the sweep takes no create member');
  // Carrying a lease's configuration refuses a build handed none, by its own code — not for a missing member.
  assert.match(String(missing(() => made.carriedConfiguration({}, {}))), /^configuration-carrier-missing: /, 'carrying takes no create member');
});

test('protected configuration\'s entries take the wait and the copy memory before they read their options; the rest take neither', async () => {
  const host = MODULES['configuration-protected'].made();
  const P = () => createConfigurationProtected(host);
  assert.deepEqual(await missingAsync(() => P().preflightProtectedConfiguration(unreadable())), ['copyMemory']);
  assert.deepEqual(missing(() => P().protectedConfigurationPort(unreadable())), ['wait']);
  assert.deepEqual(missing(() => P().createProtectedConfiguration(unreadable())), ['wait', 'copyMemory']);
  const made = madeOver('configuration-protected');
  assert.deepEqual(made.pendingSweep({ spec: {}, store: null }), { halts: [], retired: [] });
  assert.deepEqual(made.optInObligations({ spec: {}, store: null }), { halts: [] });
  assert.equal(made.configurationIdentityOf({ configurationIdentity: 'stable-v1' }), true);
  assert.equal(missing(() => made.protectedVerifyPort({ spec: {}, manifest: null })), 'nothing refused');
  assert.deepEqual(await made.restoreProofOf({ spec: {}, manifest: null, kind: 'environmentVariable', key: 'x' }), { ok: false, code: 'unread' });
});

test('protected configuration\'s port takes one argument: a second one is ignored, and the port is not a constructor', () => {
  const leases = [];
  const host = { ...MODULES['configuration-protected'].made(), wait: fn(), copyMemory: fn(), leaseBindingsOf: (given) => { leases.push(given); return given; } };
  const forged = { configurationPort: { claimValue: fn(), valueWrite: fn() }, managedPort: { set: fn() } };
  for (const surface of [createConfigurationProtected(host), require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js')]) {
    const port = surface.protectedConfigurationPort;
    assert.equal(port.length, 1);
    assert.equal(typeof port({}, 'not bindings'), 'object', 'a second argument that is no lease is not refused: it is not read');
    assert.equal(typeof port({}, forged), 'object');
    assert.throws(() => Reflect.construct(String, [], port), TypeError);
  }
  assert.deepEqual(leases, [], 'no lease bindings reach a port but through the hookup\'s sealed accessor');
});

test('an entry called with no options fails as it always did once its members are taken', async () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');
  const textOf = async (call) => { try { await call(); } catch (e) { return `${e.name}: ${e.message}`; } return 'no error'; };
  assert.equal(await textOf(() => lib.preflightProtectedConfiguration()), 'TypeError: Cannot destructure property \'spec\' of \'undefined\' as it is undefined.');
  assert.equal(await textOf(() => lib.protectedConfigurationPort()), 'TypeError: Cannot destructure property \'spec\' of \'undefined\' as it is undefined.');
  assert.equal(await textOf(() => lib.preflightProtectedConfiguration(null)), 'TypeError: Cannot destructure property \'spec\' of \'object null\' as it is null.');
  assert.equal(await textOf(() => lib.protectedConfigurationPort(null)), 'TypeError: Cannot destructure property \'spec\' of \'object null\' as it is null.');
  assert.equal(await textOf(() => lib.createProtectedConfiguration(null)), 'TypeError: Cannot destructure property \'store\' of \'(intermediate value)(intermediate value)(intermediate value)\' as it is null.');
  assert.equal(await textOf(() => lib.createProtectedConfiguration()), 'TypeError: createProtectedConfiguration needs the managed binding store');
});
