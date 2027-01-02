'use strict'; // @test area=build layer=unit kind=behaviour
// The managed binding store's rules take their file store once (engine/managed/managed-bindings.js createManagedBindings, through
// engine/support/required-ports.js takePorts): a store that is not there, lacks a member, or whose getter throws is refused PORT_MISSING
// naming every member it lacks, before any file is touched; each member is read once and called with the store as receiver. And two
// guards answer as the store module did before its cut: a URL check whose parse throws answers false, and a record that is a link is
// refused as not a plain file without being asked whether it is one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createManagedBindings } = require('../../../../../../plugins/model-apps/engine/managed/managed-bindings.js');
const { MANAGED_BINDINGS_STORE_METHODS } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');
const { managedBindingsStore } = require('../../../../../../plugins/model-apps/scripts/host/node/managed-bindings-store.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const scope = (workspaceDir) => ({ workspaceDir, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
const ALL = MANAGED_BINDINGS_STORE_METHODS.map((m) => `store.${m}`);
const refused = (names) => (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && JSON.stringify(e.ports) === JSON.stringify(names);

test('a store that is not there, lacks a member, or whose getter throws is refused PORT_MISSING, naming every member, before any call', () => {
  for (const port of [null, undefined, 'a store', {}]) assert.throws(() => createManagedBindings(port), refused(ALL), String(port));
  const calls = [];
  const counting = Object.fromEntries(MANAGED_BINDINGS_STORE_METHODS.map((m) => [m, (...args) => { calls.push(m); return managedBindingsStore[m](...args); }]));
  const { epochHold: _, ...noHold } = counting;
  assert.throws(() => createManagedBindings(noHold), refused(['store.epochHold']));
  const throwing = { ...counting };
  Object.defineProperty(throwing, 'inspect', { enumerable: true, get() { throw new Error('a getter that throws'); } });
  assert.throws(() => createManagedBindings({ ...noHold, redact: 1, get inspect() { throw new Error('a getter'); } }), refused(['store.inspect', 'store.epochHold', 'store.redact']));
  assert.throws(() => createManagedBindings(throwing), refused(['store.inspect']));
  assert.deepEqual(calls, [], 'no member was called');
});

test('each member is read once, when the rules are made, and every call reaches it with the store as receiver', () => {
  const reads = Object.fromEntries(MANAGED_BINDINGS_STORE_METHODS.map((m) => [m, 0]));
  const receivers = new Set();
  const store = {};
  for (const m of MANAGED_BINDINGS_STORE_METHODS) {
    Object.defineProperty(store, m, {
      enumerable: true,
      get() {
        reads[m] += 1;
        return function member(...args) { receivers.add(this === store ? 'the store' : String(this)); return managedBindingsStore[m](...args); };
      },
    });
  }
  const rules = createManagedBindings(store);
  assert.ok(Object.values(reads).every((n) => n === 1), JSON.stringify(reads));
  const ws = makeTempDir('mb-factory-');
  const { store: handle } = rules.openManagedContext(scope(ws));
  const token = handle.prepareAttempt({ family: 'form', key: 'account/main', baseGeneration: null, root: { kind: 'form', key: 'account/main', id: '11111111-1111-4111-8111-111111111111' }, knownScopes: [{ type: 'table', table: 'account' }], declarationSha256: 'e'.repeat(64), publication: null });
  assert.equal(typeof token, 'string');
  rules.discoverManagedStore(scope(ws));
  rules.isStoreEnvironment(ENV);
  rules.checkDeclaration('form', 'account/main', { name: 'Main' });
  assert.ok(Object.values(reads).every((n) => n === 1), `read again: ${JSON.stringify(reads)}`);
  assert.deepEqual([...receivers], ['the store']);
});

test('the URL check answers false when the parse, or a property of what it answers, throws', () => {
  const thrower = (text) => { throw new Error(`cannot parse ${text}`); };
  const brokenAnswer = () => ({ get protocol() { throw new Error('a protocol getter that throws'); } });
  for (const parseUrl of [thrower, brokenAnswer]) {
    const rules = createManagedBindings({ ...managedBindingsStore, parseUrl });
    assert.equal(rules.isStoreEnvironment(ENV), false);
    assert.deepEqual(rules.readManagedManifest(scope(makeTempDir('mb-factory-url-'))), rules.managedManifestView(null), 'verify reads no store');
  }
});

test('a record that is a link is refused as not a plain file, without being asked whether it is a file', (t) => {
  const ws = makeTempDir('mb-factory-link-');
  const rules = createManagedBindings(managedBindingsStore);
  rules.openManagedBindings(scope(ws)).prepareAttempt({ family: 'form', key: 'account/main', baseGeneration: null, root: { kind: 'form', key: 'account/main', id: '11111111-1111-4111-8111-111111111111' }, knownScopes: [{ type: 'table', table: 'account' }], declarationSha256: 'e'.repeat(64), publication: null });
  const file = rules.openManagedBindings(scope(ws)).file;
  const real = fs.lstatSync;
  t.after(() => { fs.lstatSync = real; });
  // The host's lstat says the record is a link whose isFile throws: the store module's check never asked a link that.
  fs.lstatSync = (p, ...rest) => {
    const st = real(p, ...rest);
    if (path.resolve(String(p)) !== path.resolve(file)) return st;
    return { isSymbolicLink: () => true, isFile: () => { throw new Error('isFile asked of a link'); }, nlink: 1, size: st.size };
  };
  assert.throws(() => rules.discoverManagedStore(scope(ws)), (e) => e.code === 'managed-binding-store-unreadable' && /is not a plain file/.test(e.message));
});
