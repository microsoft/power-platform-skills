'use strict'; // @test area=build layer=root kind=behaviour
// The build root's protected configuration hookup: the one managed create context of a build, made over the store the build
// latched. Today's route makes its own hookup in sdk-build.js; the root's is made through the composition's terminal part, so the
// first tests here lock what the root's must not change on today's route before anything of it exists.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// The ports the cell selects are heard where they are made: the hookup takes `selectLeasePort` when it is loaded, so the listener
// is installed before it is. `onSelect` sees what the cell hands the create drivers and may answer the port itself; null lets the
// real one run.
const drivers = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const realSelect = drivers.selectLeasePort;
let onSelect = null;
drivers.selectLeasePort = (...args) => (onSelect && onSelect(...args)) || realSelect(...args);
const { createTerminalAuthority, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createProtectedHookup } = require('../../../../../../plugins/model-apps/scripts/host/build-protected-hookup.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { evidencedBuildRoot } = require('../helpers/write-root-probe.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { witness } = require('../helpers/build-root-witness.js');
const { buildGraph, closureOf, checkBuildRouteEdges, BUILD_ROUTE_SELECTION } = require('../helpers/architecture.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const never = () => { throw new Error('not reached in these tests'); };
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);

// Every production module of the plugin (tests and their helpers left out), as path relative to the plugin and source text.
function productionModules() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') walk(at); } else if (entry.name.endsWith('.js')) {
        out.push([path.relative(PLUGIN, at).split(path.sep).join('/'), fs.readFileSync(at, 'utf8')]);
      }
    }
  };
  walk(path.join(PLUGIN_ROOT, 'scripts'));
  walk(path.join(PLUGIN_ROOT, 'engine'));
  return out;
}

test('today\'s route makes its protected hookup in one place, and only the engine host\'s make loads the root\'s composition parts, which the build command cannot reach without the engine edge', () => {
  assert.deepEqual(checkBuildRouteEdges().failures, [], 'the engine edge is the one selection site and the engine host\'s make');
  const modules = productionModules();
  // The Node host's supplier of the writer's configuration default (host/sdk-build.js nodeWriterDefaults.configuration) is the
  // library's maker handed in, forwarded as written here: it is what the build asks through, not a second ask, so its one
  // forwarding line is not counted (a second call anywhere in that file still is).
  const SUPPLIER = "protectedConfigurationFor: (...args) => require('./managed-create-context.js').protectedConfigurationFor(";
  const asked = (file, text) => (file === 'scripts/host/sdk-build.js' ? text.split(SUPPLIER).join('') : text);
  const calls = modules.map(([file, text]) => [file, asked(file, text)]).filter(([, text]) => /protectedConfigurationFor\(/.test(text)).map(([file, text]) => [file, text.match(/protectedConfigurationFor\(/g).length]);
  // The build writer is host/sdk-build.js and the parts it was cut into (host/build-writer/, and engine/build/writer/ for the parts
  // moved on into the engine): across all of it, the hookup is asked for
  // once, by the run's feature state.
  const writer = calls.filter(([file]) => file === 'scripts/host/sdk-build.js' || file.startsWith('scripts/host/build-writer/') || file.startsWith('engine/build/writer/'));
  assert.deepEqual(writer, [['engine/build/writer/run-feature-state.js', 1]], 'the build asks for its hookup once');
  // The parts reach only through `require('./engine-build-parts.js')`, which only the engine host's `make` writes; with the build
  // command's one selection edge cut, nothing on today's route reaches that module, so a member the parts add reaches no build that
  // runs as today.
  const requirers = modules.filter(([file, text]) => file !== 'scripts/host/engine-build-parts.js' && /require\([^)]*engine-build-parts(\.js)?['"]\)/.test(text)).map(([file]) => file);
  assert.deepEqual(requirers, [BUILD_ROUTE_SELECTION.target], 'the engine host alone requires the composition parts');
  const graph = buildGraph();
  const parts = 'scripts/host/engine-build-parts.js';
  assert.ok(closureOf(graph, BUILD_ROUTE_SELECTION.importer).has(parts), 'the uncut command reaches the parts (control)');
  assert.ok(graph.get(BUILD_ROUTE_SELECTION.importer).edges.delete(BUILD_ROUTE_SELECTION.target), 'the selection edge is cut');
  assert.ok(!closureOf(graph, BUILD_ROUTE_SELECTION.importer).has(parts), 'the parts are unreachable from today\'s route');
  // The root's own modules name the hookup maker only as the terminal part's member, which reaches no route (above).
  const root = ['scripts/host/build-root.js', 'scripts/host/build-protected-hookup.js', 'engine/build/apply-root.js', 'engine/build/apply-protected-hookup.js'];
  for (const [file] of calls) {
    assert.ok(['engine/build/writer/run-feature-state.js', 'scripts/host/managed-create-context.js', 'scripts/host/engine-build-parts.js', ...root].includes(file), `${file} asks for a protected hookup`);
  }
});

// A protected-eligible lease the authority's port is composed over: its store is read through `store()` as the root's is.
function eligibleLease(storeOf) {
  return {
    ready: () => true, store: storeOf, managed: true, context: { claimValue: never }, valueSet: never, open: never,
    protectedDriver: () => Promise.reject(new Error('the protected body ran')), plainDriver: never, openManagedSet: never, push: never, rowSeen: never, readRow: never,
  };
}

test('a lease\'s terminal port fixes protected or missing once, when it is made: a store latched after the port was made does not turn a missing port protected', async () => {
  let store = null;
  const authority = createTerminalAuthority({ postValue: never, deleteCode: 'unused' });
  const early = authority.port(eligibleLease(() => store));
  store = Object.freeze({ name: 'latched later' });
  assert.equal(await codeOf(early.creates.run({ kind: 'customApi', key: 'k' }, never)), TERMINAL_CODES.STORE_MISSING, 'still refused, never protected');
  const late = authority.port(eligibleLease(() => store));
  assert.equal(await codeOf(late.creates.run({ kind: 'customApi', key: 'k' }, never)), 'the protected body ran', 'a port made after the latch is protected');
});

// ---- the root's hookup cell (build-protected-hookup.js), over a real run, a real store and the real hookup maker ----

const ENV = 'https://contoso.crm.dynamics.com';
const ROOT_SOURCES = Object.freeze({ dataverse: Object.freeze({ audience: 'dataverse', getToken: () => 'token' }) });

// A real store (host/managed-bindings.js), a real build write root's run made with the managed create kit, and the real terminal
// maker counted: `made` lists each call's arguments, `answer` may replace what the maker answers.
function cellWorld({ managed = true, kit = true, answer = null, run = null, ...rest } = {}) {
  const configuration = Object.hasOwn(rest, 'configuration') ? rest.configuration : CONFIGURATION;
  const store = openManagedContext({ workspaceDir: makeTempDir('root-hookup-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  const { root } = evidencedBuildRoot(ENV, ROOT_SOURCES, { extra: { barrier: createPublicationBarrier(), managedCreate: MC_KIT } }).make();
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const made = [];
  const input = Object.freeze({ env: ENV, ...(configuration === ABSENT ? {} : { configuration }) });
  const cell = createProtectedHookup({
    run: run || root.run, managed, kit, input, notComposed: (message, options) => Object.assign(new Error(message, options), { code: 'not-composed' }),
    make: (...args) => { made.push(args); return answer ? answer(args, real) : real(...args); },
  });
  return { store, root, cell, made };
}
const ABSENT = Symbol('no carrier');
const CONFIGURATION = Object.freeze({ approvals: Object.freeze(['adopt:view:one']), retirements: Object.freeze([]), bindings: null });
const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };

test('the root binds an accepted store once and makes one hookup at its first protected use, over the latched store and its own gate — never the run', () => {
  const w = cellWorld();
  assert.equal(w.root.run.managedCreateBoundTo(w.store), false);
  w.cell.bind(w.store);
  w.cell.bind(w.store);
  assert.equal(w.root.run.managedCreateBoundTo(w.store), true, 'bound when latched');
  assert.equal(w.made.length, 0, 'nothing made before the first protected use');
  const view = w.cell.hookup();
  assert.equal(w.cell.hookup(), view, 'one hookup for the build');
  assert.equal(w.made.length, 1);
  const [gate, store, args] = w.made[0];
  assert.equal(store, w.store);
  assert.equal(gate, w.cell.gate);
  assert.notEqual(gate, w.root.run);
  assert.deepEqual(Object.keys(gate), ['boundTo']);
  assert.equal(gate.boundTo(w.store), true);
  assert.equal(gate.boundTo(Object.freeze({})), false);
  assert.deepEqual(args, { env: ENV, approvals: CONFIGURATION.approvals, retirements: CONFIGURATION.retirements });
  assert.ok(Object.isFrozen(view));
  assert.deepEqual(Object.keys(view).sort(), ['ctx', 'gate', 'obligations', 'port', 'preflight', 'publicationHint', 'store', 'sweep']);
  assert.equal(typeof checkedRunOf(view.ctx), 'function');
});

test('the root\'s claim stays the one of the context checked when the hookup was made: a claimValue put on that context later is never called', () => {
  const w = cellWorld();
  w.cell.bind(w.store);
  const view = w.cell.hookup();
  let swapped = 0;
  // The context is not frozen (the managed create context module hands it as it is), so a holder can replace its member.
  view.ctx.claimValue = () => { swapped += 1; return 'swapped'; };
  const refused = thrown(() => w.cell.claimValue('contoso_unknown', {}));
  assert.ok(refused instanceof Error && /attempt the store does not hold/.test(refused.message), String(refused));
  assert.equal(swapped, 0, 'the replaced member was not called');
});

test('the hookup is made over the approvals and retirements the command\'s own engine input carries', () => {
  const { engineInput } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
  const approvals = new Set(['adopt:envvar:contoso_url']);
  const retirements = new Set(['retire:envvar:contoso_old']);
  const input = engineInput({
    env: ENV, spec: {}, workspaceDir: makeTempDir('root-hookup-input-'), authoringLanguageCode: 1033, throttle: null, seal: () => {}, bootstrap: {},
    opts: { apply: true, configurationApprovals: approvals, configurationRetirements: retirements },
    gates: { workflow: () => false, managed: () => true },
  });
  const w = cellWorld({ configuration: input.configuration });
  w.cell.bind(w.store);
  w.cell.hookup();
  assert.equal(w.made.length, 1);
  assert.deepEqual(w.made[0][2], { env: ENV, approvals: ['adopt:envvar:contoso_url'], retirements: ['retire:envvar:contoso_old'] });
});

test('the hookup is refused protected-store-missing, the maker never asked, for a plain build, no latched store, a refused bind, a run not bound to it, or no managed create kit', () => {
  const cases = [
    ['a plain build', { managed: false }, (w) => w.cell.bind(w.store), /not eligible/],
    ['no latched store', {}, () => {}, /not latched/],
    ['a store the run refused', {}, (w) => { w.root.run.bindManagedCreateStore(Object.freeze({ snapshot() {}, sealRowDispatch() {} })); w.cell.bind(w.store); }, /refused to bind/],
    ['a run not bound to it', { run: Object.freeze({ bindManagedCreateStore() {}, managedCreateBoundTo: () => false }) }, (w) => w.cell.bind(w.store), /not bound/],
    ['no managed create kit', { kit: false }, (w) => w.cell.bind(w.store), /no managed create kit/],
  ];
  for (const [what, opts, arrange, why] of cases) {
    const w = cellWorld(opts);
    arrange(w);
    const error = thrown(() => w.cell.hookup());
    assert.equal(error && error.code, TERMINAL_CODES.STORE_MISSING, what);
    assert.match(error.message, why, what);
    assert.equal(w.made.length, 0, `${what}: the maker was not asked`);
  }
  const refused = cellWorld();
  refused.root.run.bindManagedCreateStore(Object.freeze({ snapshot() {}, sealRowDispatch() {} }));
  refused.cell.bind(refused.store);
  assert.match(String(thrown(() => refused.cell.hookup()).cause), /already bound to another managed binding store/, 'the refused bind is the cause');
  assert.equal(cellWorld({ managed: false }).root.run.managedCreateBoundTo(null), false);
  const plain = cellWorld({ managed: false });
  plain.cell.bind(plain.store);
  assert.equal(plain.root.run.managedCreateBoundTo(plain.store), false, 'a plain build binds nothing');
});

test('the hookup is made only over the input\'s frozen protected configuration: an absent or malformed carrier is not-composed, never read as no approvals', () => {
  for (const [what, configuration] of [
    ['absent', ABSENT], ['undefined', undefined], ['null', null], ['not frozen', { ...CONFIGURATION }], ['no bindings', Object.freeze({ approvals: [], retirements: [] })],
    ['approvals not a list', Object.freeze({ ...CONFIGURATION, approvals: new Set() })], ['retirements not a list', Object.freeze({ ...CONFIGURATION, retirements: 'x' })],
    ['a getter', Object.freeze(Object.defineProperty({ retirements: [], bindings: {} }, 'approvals', { get: () => [], enumerable: true }))],
  ]) {
    const w = cellWorld({ configuration });
    w.cell.bind(w.store);
    assert.equal(thrown(() => w.cell.hookup()).code, 'not-composed', what);
    assert.equal(w.made.length, 0, `${what}: the maker was not asked`);
  }
});

test('a hookup the maker fails to make, or answers unchecked, is kept as that failure: the same error again, the maker asked once; a maker that asks again while making is refused', () => {
  const boom = new Error('the maker failed');
  const cases = [
    ['a throw', () => { throw boom; }, (e) => e === boom],
    ['another store', ([gate, , args], real) => real(gate, cellWorld().store, args), (e) => /another store/.test(e.message)],
    ['another gate', ([, store, args], real) => real(Object.freeze({ boundTo: () => true }), store, args), (e) => /another gate/.test(e.message)],
    ['a member left out', (a, real) => { const h = real(...a); delete h.sweep; return h; }, (e) => /no 'sweep'/.test(e.message)],
    ['a member behind a getter', (a, real) => { const h = real(...a); const port = h.port; delete h.port; Object.defineProperty(h, 'port', { get: () => port }); return h; }, (e) => /no 'port'/.test(e.message)],
    ['a member not a function', (a, real) => ({ ...real(...a), publicationHint: null }), (e) => /publicationHint/.test(e.message)],
    ['a look-alike context', (a, real) => ({ ...real(...a), ctx: Object.freeze({ begin() {}, run() {}, settle() {} }) }), (e) => /not a managed create context/.test(e.message)],
    ['no hookup', () => undefined, (e) => /no hookup/.test(e.message)],
  ];
  for (const [what, answer, expected] of cases) {
    const w = cellWorld({ answer });
    w.cell.bind(w.store);
    const first = thrown(() => w.cell.hookup());
    assert.ok(first && expected(first), `${what}: ${first && first.message}`);
    assert.equal(thrown(() => w.cell.hookup()), first, `${what}: the same failure again`);
    assert.equal(w.made.length, 1, `${what}: the maker asked once`);
  }
  let inner;
  const w = cellWorld({ answer: () => { inner = thrown(() => w.cell.hookup()); throw inner; } });
  w.cell.bind(w.store);
  assert.match(thrown(() => w.cell.hookup()).message, /while it was being made/);
  assert.equal(w.made.length, 1);
});

test('a maker that answers a promise is refused as making no hookup, its later rejection observed rather than left unhandled', async () => {
  const unhandled = [];
  const note = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', note);
  try {
    const late = new Error('the hookup was made asynchronously and failed');
    const w = cellWorld({ answer: () => Promise.reject(late) });
    w.cell.bind(w.store);
    const first = thrown(() => w.cell.hookup());
    assert.match(first && first.message, /synchronously/);
    assert.equal(thrown(() => w.cell.hookup()), first);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally { process.off('unhandledRejection', note); }
});

test('the root binds a protected build\'s accepted store to its run at the latch, once; a plain build binds none; null is the known absence of a store and spends the latch', async () => {
  const counting = () => {
    const store = openManagedContext({ workspaceDir: makeTempDir('root-latch-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
    const reads = { seal: 0 };
    const seen = Object.create(store, { sealRowDispatch: { get: () => { reads.seal += 1; return store.sealRowDispatch; } } });
    return { store: seen, reads };
  };
  for (const managed of [true, false]) {
    const w = await witness({ managed, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: MC_KIT } });
    try {
      const { store, reads } = counting();
      assert.equal(reads.seal, 0);
      w.built.latchBindingGroups({ store });
      assert.equal(reads.seal, managed ? 1 : 0, managed ? 'bound once at the latch' : 'a plain build binds nothing');
      await w.built.withAttempt('attempt', async () => {});
      await w.built.withAttempt('post', async () => {});
      assert.equal(reads.seal, managed ? 1 : 0, 'never again at a lease');
    } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  }
  const w = await witness({ managed: true });
  try {
    assert.equal(w.built.latchBindingGroups(null), undefined, 'no store: not handed to the gate as malformed');
    const { store, reads } = counting();
    assert.equal(thrown(() => w.built.latchBindingGroups({ store })).code, 'workflow-store-latched', 'the latch is spent');
    assert.equal(reads.seal, 0);
    assert.equal(thrown(() => w.built.latchBindingGroups(null)).code, 'workflow-store-latched');
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
  const refused = await witness({ managed: true });
  try {
    assert.ok(thrown(() => refused.built.latchBindingGroups(undefined)) instanceof TypeError, 'any other non-object: the gate\'s own refusal');
    assert.ok(thrown(() => refused.built.latchBindingGroups({ store: {} })) instanceof TypeError, 'a store the gate refuses');
    const { store, reads } = counting();
    refused.built.latchBindingGroups({ store });
    assert.equal(reads.seal, 1, 'a refused latch spent nothing: the accepted store is bound');
  } finally { await refused.built.settle({ r: { ok: true }, thrown: null }); await refused.server.close(); }
});
test('a lease\'s port is handed the deployment bindings as the two lookups the configuration code reads: each list of entries rebuilt into a Map, none kept as none, and a malformed list refused not-composed with no port made', () => {
  const { engineInput } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
  const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const carrierOf = (configurationBindings) => engineInput({
    env: ENV, spec: {}, workspaceDir: makeTempDir('root-hookup-bindings-'), authoringLanguageCode: 1033, throttle: null, seal: () => {}, bootstrap: {},
    opts: { apply: true, configurationBindings }, gates: { workflow: () => false, managed: () => true },
  }).configuration;
  const handed = (configuration) => {
    const w = cellWorld({ configuration });
    w.cell.bind(w.store);
    const seen = [];
    onSelect = (hookup, args) => { seen.push(args.bindings); return Object.freeze({}); };
    try {
      return { error: thrown(() => w.cell.select({ spec: {}, dataverse: null, solution: 'contoso', sdk: null }, undefined)), seen };
    } finally {
      onSelect = null;
    }
  };
  const read = readDeploymentBindings({
    EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'https://value.contoso.example' }, { SchemaName: 'contoso_Retired', Value: null }],
    ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: 'connection-sp' }, { LogicalName: 'contoso_sql', ConnectionId: 'connection-sql' }],
  }, {});
  const bound = handed(carrierOf(read));
  assert.equal(bound.error, null);
  assert.equal(bound.seen.length, 1);
  const [bindings] = bound.seen;
  assert.ok(Object.isFrozen(bindings));
  assert.deepEqual(Object.keys(bindings), ['environmentVariables', 'connectionReferences']);
  assert.ok(bindings.environmentVariables instanceof Map && bindings.connectionReferences instanceof Map, 'two Maps, as the command reads them');
  assert.deepEqual([...bindings.environmentVariables], [...read.environmentVariables], 'every variable, in order');
  assert.deepEqual([...bindings.connectionReferences], [...read.connectionReferences], 'every reference, in order');
  assert.deepEqual(bindings.environmentVariables.get('contoso_retired'), { value: null }, 'a cleared value stays a clear, never read as unbound');
  assert.deepEqual(bindings.connectionReferences.get('contoso_sql'), { connectionId: 'connection-sql' });
  assert.deepEqual(handed(carrierOf(undefined)), { error: null, seen: [null] }, 'no deployment settings: no bindings');
  const SECRET = 'a-secret-value';
  const variables = (entries) => Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: Object.freeze({ environmentVariables: entries, connectionReferences: Object.freeze([]) }) });
  for (const [what, configuration] of [
    ['no lookups', Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: Object.freeze({}) })],
    ['a Map rather than its entries', variables(new Map([['contoso_apibase', { value: SECRET }]]))],
    ['a name given twice', variables([['contoso_apibase', { value: SECRET }], ['contoso_apibase', { value: 'b' }]])],
    ['a reference given twice', Object.freeze({ ...carrierOf(read), bindings: Object.freeze({ environmentVariables: [], connectionReferences: [['contoso_sp', { connectionId: 'a' }], ['contoso_sp', { connectionId: 'b' }]] }) })],
    ['an entry that is not a pair', variables([['contoso_apibase']])],
    ['an entry with no name', variables([['', { value: SECRET }]])],
    ['an entry with no binding', variables([['contoso_apibase', null]])],
    ['a binding without its value', variables([['contoso_apibase', { connectionId: SECRET }]])],
  ]) {
    const refused = handed(configuration);
    assert.equal(refused.error && refused.error.code, 'not-composed', what);
    assert.deepEqual(refused.seen, [], `${what}: no port was made`);
    assert.ok(!refused.error.message.includes(SECRET), `${what}: the refusal quotes no value`);
  }
});
