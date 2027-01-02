'use strict';
// Conformance cases for the writer's `stores.managedBindings` port (engine/ports/managed-bindings-store.js: the FILE side of the binding
// store of record), for any host: ONE table, run on the Node store (scripts/host/node/managed-bindings-store.js) and the memory one
// (scripts/tests/helpers/memory-writer-host-stores.js) by scripts/tests/build/writer-host-ports.test.js.
//
//   registerManagedBindingsConformance(label, async () => ({ port, workspace(), missing(), obtain(token), plantUnreadable(scope), plant(scope, envelope),
//     fileOf(scope), plantFile(full, text), plantDir(full), list(dir), failNextWrite() }))
//     workspace() answers a fresh, empty workspace; missing() one that was never made; obtain(token) makes `token` one this process
//     obtained (what a write must not keep); plantUnreadable(scope) leaves, for that
//     { workspaceDir, environment, appUniqueName, solutionUniqueName }, a store the host cannot trust; plant(scope, envelope) leaves that
//     store holding `envelope`, as the store writes it; fileOf(scope) is that store's file; plantFile and plantDir leave a file or a
//     folder at a path the port joined; list(dir) answers the names in a folder; failNextWrite() makes the next atomic write fail before
//     it replaces its file (as a full disk or a refused rename does).
//
// Two parts. The file store's own members, each held to its contract: a workspace never made is none and is made when asked; one name
// for every spelling of an origin; what is not there is null to inspect and an error to read; a write replaces the file whole, its
// tokens this process obtained masked, and is what a read answers next; a lease has one holder, and a change it could not run is not run; the
// epoch-hold registry is one object; the hash, ids, clock, URL parse and redaction answer as the contract says. Then the store's rules
// (engine/managed/managed-bindings.js) made over the port, which must answer alike over any conforming store: discovery reads and
// never writes, a store that is not there is absent and installs nothing, a scope with no app or solution is refused
// (`managed-not-settled`), an unreadable store is refused (`managed-binding-store-unreadable`), and a handle already open is answered
// as it is; the store of one environment is found by any spelling of its origin; what a store holds is discovered as its units and its
// debt, and opening installs that debt on the barrier it is handed — a pending attempt held under its token, a group the store cannot
// vouch for quarantined — in the same calls, with the same labels; the handle answers the reads the writer makes (snapshot, refresh,
// readGroup, observeRetirement), refuses a barrier call when it was opened without one, and its writes reach the store. Every other
// rule of the store's records is the rules' own tests' (scripts/tests/managed-bindings*.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const { MANAGED_BINDINGS_STORE_METHODS } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');
const { createManagedBindings } = require('../../../../../../plugins/model-apps/engine/managed/managed-bindings.js');

const ENV = 'https://contoso.crm.dynamics.com';
// A value the command line never prints and the store never keeps (engine/contract/output-redaction.js): a JSON Web Token.
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'eyJzdWIiOiIxMjM0NTY3ODkwIn0'}.${'S'.repeat(43)}`;
const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return (e && e.code) || e; } };
// The store names its environment by the SHA-256 of its lowercased origin (host/page-ownership-records.js environmentFingerprint).
const FINGERPRINT = 'e18dcb8d70cd77ed3905a49454684aaf8edc4648e1861d5a311caa9937e07c15';
const TOKEN = '11111111-2222-4333-8444-555555555555';
const ROOT = '22222222-3333-4444-8555-666666666666';
const KEY = 'contoso_project/main';

// A store of one environment, app and solution, holding one pending form attempt (prepared, never sent): its debt is a hold under the
// attempt's token. `phase` 'bogus' makes the attempt one the store cannot vouch for: its debt is a quarantine.
function storeHolding(fingerprint, { phase = 'prepared' } = {}) {
  return {
    schemaVersion: 1, environmentFingerprint: fingerprint, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', revision: 3,
    groups: [], workflowEffects: [],
    attempts: [{
      family: 'form', key: KEY, token: TOKEN, baseGeneration: null, phase, root: { kind: 'form', key: KEY, id: ROOT },
      knownScopes: [{ type: 'table', table: 'contoso_project' }], declarationSha256: 'c'.repeat(64), expected: null, acknowledgedRoot: false,
      savedObservation: null, publication: null, completionReserve: { bytes: 262144, used: 0 },
    }],
  };
}

// A barrier that records each call it is given (host/publication-barrier.js has these methods).
function recordingBarrier() {
  const calls = [];
  const barrier = {};
  for (const name of ['registerKnown', 'hold', 'release', 'quarantine', 'allowScope', 'blockScope']) barrier[name] = (...args) => { calls.push([name, ...args]); };
  return { barrier, calls };
}

function registerManagedBindingsConformance(label, makeFixture) {
  const fileCase = (name, body) => test(`${label}: managedBindings: ${name}`, async () => body(await makeFixture()));
  // A rules case runs on the rules made over the fixture's port, through their opener and discovery.
  const run = (name, body) => test(`${label}: managedBindings: rules: ${name}`, async () => {
    const fixture = await makeFixture();
    const rules = createManagedBindings(fixture.port);
    return body({ ...fixture, port: { open: rules.openManagedContext, discover: rules.discoverManagedStore } });
  });
  const scopeIn = (workspaceDir) => ({ workspaceDir, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution' });

  fileCase('the store has every member the writer takes', async ({ port }) => {
    for (const method of MANAGED_BINDINGS_STORE_METHODS) assert.equal(typeof port[method], 'function', method);
  });

  fileCase('a workspace never made is none, and is made when asked; a store needs one', async ({ port, workspace, missing }) => {
    const never = missing();
    assert.equal(port.workspaceRoot(never), null);
    const made = port.workspaceRoot(never, true);
    assert.equal(typeof made, 'string');
    assert.equal(port.workspaceRoot(never), made, 'made once, found after');
    const folder = port.inspect(made);
    assert.deepEqual([folder.symbolicLink, folder.file], [false, false], 'a folder');
    assert.equal(typeof port.workspaceRoot(workspace()), 'string');
    assert.equal(port.workspaceRoot(''), null);
    assert.throws(() => port.workspaceRoot('', true), /workspace is required/);
  });

  fileCase('an environment has one name for every spelling of its origin', async ({ port }) => {
    for (const environment of [ENV, 'HTTPS://Contoso.CRM.Dynamics.com/', 'https://contoso.crm.dynamics.com:443/main.aspx?appid=1']) {
      assert.equal(port.fingerprint(environment), FINGERPRINT, environment);
    }
    assert.notEqual(port.fingerprint('https://fabrikam.crm.dynamics.com'), FINGERPRINT);
  });

  fileCase('what is not there is null to inspect and an error to read; a write replaces the file whole, and a read answers it', async ({ port, workspace }) => {
    const root = port.workspaceRoot(workspace());
    const file = port.join(root, 'managed-bindings.test.json');
    assert.equal(port.inspect(file), null);
    assert.throws(() => port.readText(file), (e) => e.code === 'ENOENT');
    // A size is the UTF-8 byte count: 'é' is two bytes, so 13 characters are 14 bytes.
    port.writeAtomic(file, '{"name":"é"}\n');
    assert.deepEqual(port.inspect(file), { symbolicLink: false, file: true, links: 1, size: 14 });
    assert.equal(port.readText(file), '{"name":"é"}\n');
    port.writeAtomic(file, '{}\n');
    assert.deepEqual([port.readText(file), port.inspect(file).size], ['{}\n', 3], 'replaced whole, nothing of the longer text left');
  });

  fileCase('a write keeps no token this process obtained, and redact answers the text the command line prints', async ({ port, workspace, obtain }) => {
    const file = port.join(port.workspaceRoot(workspace()), 'managed-bindings.test.json');
    obtain(JWT);
    port.writeAtomic(file, `{"note":"${JWT}"}\n`);
    assert.ok(!port.readText(file).includes(JWT), 'the token is not kept');
    assert.ok(!port.redact(`got ${JWT}`).includes(JWT), 'nor printed');
    assert.equal(port.redact('nothing secret'), 'nothing secret');
  });

  fileCase('a lease has one holder: a change runs under it, and a second take while it is held is refused without running', async ({ port, workspace }) => {
    const root = port.workspaceRoot(workspace());
    const once = { attempts: 1, sleep: () => {} };
    const ran = [];
    const outer = port.withLease(root, 'managed-bindings.test.json', () => {
      ran.push('outer');
      const inner = port.withLease(root, 'managed-bindings.test.json', () => { ran.push('inner'); }, once);
      assert.equal(inner.ok, false);
      assert.match(inner.reason, /managed-bindings\.test\.json\.lock/);
      return 'value';
    }, once);
    assert.deepEqual([outer, ran], [{ ok: true, value: 'value' }, ['outer']]);
    assert.deepEqual(port.withLease(root, 'managed-bindings.test.json', () => 'again', once), { ok: true, value: 'again' }, 'let go after the change');
    assert.throws(() => port.withLease(root, 'managed-bindings.test.json', () => { throw new Error('the change failed'); }, once), /the change failed/);
    assert.deepEqual(port.withLease(root, 'managed-bindings.test.json', () => 'after a throw', once), { ok: true, value: 'after a throw' }, 'let go after a throw');
  });

  fileCase('the epoch-hold registry is one object, with the calls the rules make', async ({ port }) => {
    const registry = port.epochHold();
    assert.equal(port.epochHold(), registry);
    for (const name of ['holdAttemptEpoch', 'arm', 'carry', 'witnessedAt', 'markClaim', 'admitUnwindowed']) assert.equal(typeof registry[name], 'function', name);
  });

  fileCase('the hash, the ids, the clock and the URL parse answer as the contract says', async ({ port }) => {
    assert.equal(port.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(port.sha256Hex('\u00e9'), '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c', 'of the UTF-8 bytes');
    const [a, b] = [port.uuid(), port.uuid()];
    for (const id of [a, b]) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(a, b);
    const now = port.clock();
    assert.equal(typeof now, 'function', 'the clock is a function');
    const [t1, t2] = [now(), now()];
    assert.ok(Number.isFinite(t1) && t2 >= t1);
    const url = port.parseUrl('https://contoso.crm.dynamics.com/main.aspx');
    assert.deepEqual([url.protocol, url.hostname, url.username], ['https:', 'contoso.crm.dynamics.com', '']);
    assert.equal(port.parseUrl('not a url'), null);
  });

  fileCase('a plain file is no workspace, found or made', async ({ port, workspace, plantFile }) => {
    const plain = port.join(port.workspaceRoot(workspace()), 'plain');
    plantFile(plain, 'x');
    for (const create of [false, true]) {
      assert.throws(() => port.workspaceRoot(plain, create), (e) => e.code === 'UNSAFE_OUTPUT' && /it is not a directory/.test(e.message), String(create));
    }
  });

  fileCase('an origin with credentials, one that is not https, and what is not a URL have no name', async ({ port }) => {
    for (const environment of ['https://maker:secret@contoso.crm.dynamics.com', 'http://contoso.crm.dynamics.com']) {
      assert.throws(() => port.fingerprint(environment), /requires a target HTTPS environment origin without credentials/, environment);
    }
    for (const environment of ['not a url', null, undefined, '']) {
      assert.throws(() => port.fingerprint(environment), /a target HTTPS environment origin is required/, String(environment));
    }
  });

  fileCase('an empty file and a folder are told apart, and read as the host reads them; nothing under a missing folder is there', async ({ port, workspace, missing, plantFile, plantDir }) => {
    const root = port.workspaceRoot(workspace());
    const empty = port.join(root, 'empty.json');
    plantFile(empty, '');
    assert.deepEqual(port.inspect(empty), { symbolicLink: false, file: true, links: 1, size: 0 });
    assert.equal(port.readText(empty), '');
    const folder = port.join(root, 'folder.json');
    plantDir(folder);
    assert.deepEqual([port.inspect(folder).symbolicLink, port.inspect(folder).file], [false, false]);
    assert.throws(() => port.readText(folder), (e) => e.code === 'EISDIR');
    assert.equal(port.inspect(port.join(missing(), 'store.json')), null);
  });

  fileCase('a write that fails replaces nothing and leaves no file beside its target; a folder in its place is not replaced', async ({ port, workspace, plantDir, list, failNextWrite }) => {
    const root = port.workspaceRoot(workspace());
    const file = port.join(root, 'managed-bindings.test.json');
    port.writeAtomic(file, '{"before":true}\n');
    failNextWrite();
    assert.throws(() => port.writeAtomic(file, '{"after":true}\n'));
    assert.equal(port.readText(file), '{"before":true}\n', 'the previous text');
    assert.deepEqual(list(root), ['managed-bindings.test.json'], 'no temporary sibling');
    port.writeAtomic(file, `{"longer":"${'x'.repeat(64)}"}\n`);
    port.writeAtomic(file, '{}\n');
    assert.equal(port.readText(file), '{}\n', 'a shorter text keeps nothing of the longer');
    const folder = port.join(root, 'folder.json');
    plantDir(folder);
    assert.throws(() => port.writeAtomic(folder, '{}\n'));
    assert.equal(port.inspect(folder).file, false, 'still a folder');
    assert.deepEqual(list(root), ['folder.json', 'managed-bindings.test.json'], 'no temporary sibling');
  });

  fileCase('a lease is retried as asked, waiting between tries, and names its holder; a root never made is made for it', async ({ port, workspace, missing }) => {
    const root = port.workspaceRoot(workspace());
    const slept = [];
    const once = { attempts: 1, sleep: () => {} };
    const inner = port.withLease(root, 'r.json', () => port.withLease(root, 'r.json', () => 'inner', { attempts: 3, sleep: (ms) => slept.push(ms) }), once);
    assert.equal(inner.ok, true);
    assert.equal(inner.value.ok, false);
    assert.match(inner.value.reason, /r\.json\.lock is held by another build of this workspace \(lease held by pid \S+ \(age \d+ms\)\)$/);
    assert.deepEqual(slept, [100, 100], 'two waits between three tries');
    const never = port.join(missing(), 'nested');
    assert.deepEqual(port.withLease(never, 'r.json', () => 'ran', once), { ok: true, value: 'ran' });
    assert.equal(port.inspect(never).file, false, 'made, as a folder');
  });

  // The registry is loaded lazily on the Node host (scripts/host/node/managed-bindings-store.js), so a build that holds no epoch never
  // loads it: the rules ask for it only when they hold one.
  fileCase('the epoch-hold registry is not asked for to discover, open or read a store', async ({ port, workspace, plant }) => {
    let asked = 0;
    const counted = Object.freeze({
      ...Object.fromEntries(MANAGED_BINDINGS_STORE_METHODS.map((m) => [m, (...args) => port[m](...args)])),
      epochHold: () => { asked += 1; return port.epochHold(); },
    });
    const rules = createManagedBindings(counted);
    const scope = scopeIn(workspace());
    plant(scope, storeHolding(FINGERPRINT));
    rules.discoverManagedStore(scope);
    const { store } = rules.openManagedContext({ ...scope, barrier: recordingBarrier().barrier });
    store.snapshot();
    store.readGroup('form', KEY);
    assert.equal(asked, 0);
  });

  run('a torn, empty, over-size or folder record is a store it cannot trust', async ({ port, workspace, fileOf, plantFile, plantDir }) => {
    // The rules refuse a record over 32 MiB without reading it (engine/managed/managed-bindings.js MAX_BYTES).
    const MAX_BYTES = 32 * (1 << 20);
    const plants = {
      torn: (file) => plantFile(file, '{"schemaVersion":1,"environmentFingerprint":"'),
      empty: (file) => plantFile(file, ''),
      'over-size': (file) => plantFile(file, `${JSON.stringify(storeHolding(FINGERPRINT))}${' '.repeat(MAX_BYTES)}`),
      folder: (file) => plantDir(file),
    };
    for (const [name, plantAt] of Object.entries(plants)) {
      const scope = scopeIn(workspace());
      plantAt(fileOf(scope));
      assert.equal(codeOf(() => port.discover(scope)), 'managed-binding-store-unreadable', name);
      assert.equal(codeOf(() => port.open(scope)), 'managed-binding-store-unreadable', name);
    }
  });

  run('with no store, discovery answers absent, and opening answers an empty debt over a handle', async ({ port, workspace, missing }) => {
    for (const ws of [workspace(), missing()]) {
      assert.deepEqual(port.discover(scopeIn(ws)), { absent: true });
      const opened = port.open(scopeIn(ws));
      assert.deepEqual([opened.debt, opened.absent], [[], true]);
      assert.ok(opened.store !== null && typeof opened.store === 'object', 'a handle');
      assert.deepEqual(port.discover(scopeIn(ws)), { absent: true }, 'opening wrote nothing');
    }
  });

  run('a scope with no app or no solution is refused, by discovery and by opening', async ({ port, workspace }) => {
    const ws = workspace();
    for (const scope of [{ ...scopeIn(ws), appUniqueName: '' }, { ...scopeIn(ws), solutionUniqueName: undefined }]) {
      assert.equal(codeOf(() => port.discover(scope)), 'managed-not-settled');
      assert.equal(codeOf(() => port.open(scope)), 'managed-not-settled');
    }
  });

  run('a store it cannot trust is refused, by discovery and by opening', async ({ port, workspace, plantUnreadable }) => {
    const scope = scopeIn(workspace());
    plantUnreadable(scope);
    assert.equal(codeOf(() => port.discover(scope)), 'managed-binding-store-unreadable');
    assert.equal(codeOf(() => port.open(scope)), 'managed-binding-store-unreadable');
    assert.deepEqual(port.discover(scopeIn(workspace())), { absent: true }, 'another workspace is apart');
  });

  run('the store of one environment is found by any spelling of its origin, and its app and solution names as written', async ({ port, workspace, plant }) => {
    const ws = workspace();
    plant(scopeIn(ws), storeHolding(FINGERPRINT));
    for (const environment of [ENV, 'HTTPS://Contoso.CRM.Dynamics.com/', 'https://contoso.crm.dynamics.com:443/main.aspx?appid=1']) {
      const found = port.discover({ ...scopeIn(ws), environment });
      assert.equal(found.loaded.revision, 3, environment);
    }
    assert.deepEqual(port.discover({ ...scopeIn(ws), environment: 'https://fabrikam.crm.dynamics.com' }), { absent: true }, 'another environment is apart');
    assert.throws(() => port.discover({ ...scopeIn(ws), environment: 'http://contoso.crm.dynamics.com' }), /HTTPS environment origin/);
  });

  run('a pending attempt is discovered as a unit and a hold, and opening holds it on the barrier under its token', async ({ port, workspace, plant }) => {
    const scope = scopeIn(workspace());
    plant(scope, storeHolding(FINGERPRINT));
    const found = port.discover(scope);
    assert.deepEqual(found.loaded.units().map((u) => [u.family, u.key, u.attempt && u.attempt.token, u.invalid]), [['form', KEY, TOKEN, null]]);
    assert.deepEqual(found.debt, [{ family: 'form', key: KEY, kind: 'hold', targets: { scopes: [{ type: 'table', table: 'contoso_project' }], ids: [ROOT] }, token: TOKEN }]);
    const { barrier, calls } = recordingBarrier();
    const opened = port.open({ ...scope, barrier });
    assert.deepEqual([opened.debt, opened.absent], [found.debt, false]);
    assert.deepEqual(calls, [
      ['registerKnown', [{ type: 'table', table: 'contoso_project' }], [ROOT]],
      ['hold', TOKEN, [{ type: 'table', table: 'contoso_project' }], [ROOT], `managed form "${KEY}" (an earlier change is not yet proved)`],
    ]);
    const { store } = opened;
    assert.equal(store.snapshot().revision, 3);
    assert.equal(store.readGroup('form', KEY).pending.token, TOKEN);
    assert.match(store.observeRetirement({ family: 'form', key: KEY }).observation, /^retirement-v1:[0-9a-f]{64}$/);
    // A write reaches the store: the attempt, never sent, is retired, its hold released after the write.
    assert.deepEqual(store.retireUnsentAttempt({ token: TOKEN, baseGeneration: null }), { retired: true, effects: 0 });
    assert.deepEqual(calls.at(-1), ['release', TOKEN]);
    const after = port.discover(scope);
    assert.deepEqual([after.loaded.revision, after.debt, after.loaded.units()], [4, [], []]);
    assert.equal(store.refresh().revision, 4);
  });

  run('a group the store cannot vouch for is discovered as corrupt, and opening quarantines it; reading it is refused', async ({ port, workspace, plant }) => {
    const scope = scopeIn(workspace());
    plant(scope, storeHolding(FINGERPRINT, { phase: 'bogus' }));
    const found = port.discover(scope);
    assert.deepEqual(found.debt.map((d) => [d.family, d.key, d.kind]), [['form', KEY, 'corrupt']]);
    assert.deepEqual(found.loaded.units().map((u) => u.invalid), ['attempts[0]: has an unknown phase']);
    const { barrier, calls } = recordingBarrier();
    const { store } = port.open({ ...scope, barrier });
    assert.deepEqual(calls, [
      ['registerKnown', [{ type: 'table', table: 'contoso_project' }], [ROOT]],
      ['quarantine', [{ type: 'table', table: 'contoso_project' }], [ROOT], `managed form "${KEY}" (its stored record is not usable)`],
    ]);
    assert.equal(codeOf(() => store.readGroup('form', KEY)), 'managed-binding-group-invalid');
  });

  run('an empty store opens to a handle with nothing in it, which refuses a barrier call without a barrier and forwards one with it', async ({ port, workspace }) => {
    const scope = scopeIn(workspace());
    const bare = port.open(scope).store;
    assert.deepEqual([bare.snapshot().revision, bare.snapshot().units(), bare.readGroup('form', KEY)], [0, [], { committed: null, pending: null, effects: [] }]);
    assert.equal(codeOf(() => bare.hold(TOKEN, [], [], 'x')), 'managed-not-settled');
    const { barrier, calls } = recordingBarrier();
    port.open({ ...scope, barrier }).store.release(TOKEN);
    assert.deepEqual(calls, [['release', TOKEN]]);
    assert.equal(codeOf(() => bare.observeRetirement({ family: 'form', key: KEY })), 'managed-not-settled');
  });

  run('a handle already open is answered as it is, with nothing read', async ({ port }) => {
    const existing = Object.freeze({ store: 'the CLI\'s own handle' });
    assert.equal(port.open({ existing }), existing);
  });
}

module.exports = { registerManagedBindingsConformance };
