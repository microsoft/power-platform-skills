'use strict'; // @test area=hosts layer=unit kind=golden
// The decorations every SDK a script makes is given moved out of host/maker-sdk.js into the engine (engine/transport/sdk-session.js),
// which takes what only the host has — the error type, the compiler, the url port, the token redaction, the leftover lister, where a
// warning goes — as arguments. This pins that nothing a script can see changed: the factory as it was (inlined below, verbatim but for
// its warned-folder set, which was one per process and is one per factory here so each comparison starts clean) and the factory as it
// is now hand `create` the same options, the same client — the same members read from the caller's client, in the same order, and the
// same answers and refusals — the same storage, the same warnings, and mark the same SDKs.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSessionDecorator } = require('../../../../../../plugins/model-apps/engine/transport/sdk-session.js');
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');
const { redactOutput, guardWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { guardPageNesting } = require('../../../../../../plugins/model-apps/engine/support/page-nesting.js');
const { guardTableLists } = require('../../../../../../plugins/model-apps/engine/transport/collection-answers.js');
// lib/app-header-text.js, the wrapper the old factory required (removed with this move: nothing else in production used it).
const guardAppHeaderWrites = (client, makeError) => require('../../../../../../plugins/model-apps/engine/transport/app-header-writes.js').guardAppHeaderWrites(client, makeError, { parseUrl: parseUrlFacts });
const { keepSensitiveConfigurationInMemory, legacyCopyFolders, legacyCopyWarning } = require('../../../../../../plugins/model-apps/scripts/host/workspace-configuration-memory.js');
const { isThemeReadGuarded } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');

// ---- the factory before the move (host/maker-sdk.js withVendoredCompiler at the commit before it) ------------------------------
function oldFactory(write) {
  const warnedLegacyFolders = new Set();
  function warnLegacyCopies(storage) {
    try {
      const root = typeof storage.getRoot === 'function' ? storage.getRoot() : null;
      if (typeof root !== 'string' || warnedLegacyFolders.has(root)) return;
      const folders = legacyCopyFolders(storage);
      if (folders.length === 0) return;
      warnedLegacyFolders.add(root);
      write(`WARNING: ${legacyCopyWarning(root, folders)}\n`);
    } catch { /* the warning is advice; the SDK is made regardless */ }
  }
  return function withVendoredCompiler(create) {
    return (options) => {
      const { connectivity, themeReads, ...forSdk } = options || {};
      const made = { typescript: () => guardPageNesting(loadVendoredTypeScript(), (code, message) => new bundle.SdkError(code, message)), ...forSdk };
      let themeGuard = null;
      if (themeReads && made.httpClient) {
        const { guardAppThemeReads } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
        made.httpClient = themeGuard = guardAppThemeReads(made.httpClient, (code, message) => new bundle.SdkError(code, message));
      }
      if (made.httpClient) made.httpClient = guardTableLists(made.httpClient, (code, message) => new bundle.SdkError(code, message));
      if (made.httpClient) made.httpClient = guardAppHeaderWrites(made.httpClient, (code, message) => new bundle.SdkError(code, message));
      if (made.workspaceStorage) {
        const own = made.workspaceStorage;
        made.workspaceStorage = keepSensitiveConfigurationInMemory(guardWorkspaceStorage(own), {
          prototype: own,
          refuse: (code, message) => new bundle.SdkError(code, message),
        });
        warnLegacyCopies(own);
      }
      if (connectivity && made.powerAppsServiceClient === undefined) {
        const { createPowerAppsServiceClient } = require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js');
        made.powerAppsServiceClient = createPowerAppsServiceClient();
      }
      const sdk = create(made);
      if (themeGuard) require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js').markThemeReadGuarded(sdk, themeGuard);
      return sdk;
    };
  };
}

// ---- the factory now: the engine decorator, with the host host/maker-sdk.js gives it (its warning written where the test reads it) --
function newFactory(write) {
  const session = createSessionDecorator({
    makeError: (code, message) => new bundle.SdkError(code, message),
    loadCompiler: loadVendoredTypeScript,
    parseUrl: parseUrlFacts,
    redact: (text) => redactOutput(text),
    listLegacyCopies: legacyCopyFolders,
    warn: (text) => write(`WARNING: ${text}\n`),
    loadThemeReads: () => require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js'),
    createServiceClient: () => require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js').createPowerAppsServiceClient(),
  });
  return (create) => session.decorate(create);
}

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const APP = '11111111-1111-1111-1111-111111111111';

// A caller's client that writes down every member read from it and every call made on it, and answers each read by its address.
function recordingClient(log) {
  const answer = (url) => {
    if (/\/EntityDefinitions\?/.test(url)) return /\$top=1/.test(url) ? { status: 200, headers: {}, body: {} } : { status: 200, headers: {}, body: { value: [{ LogicalName: 'account' }] } };
    if (/settingdefinitions/.test(url)) return { status: 200, headers: {}, body: { value: [] } };
    return { status: 200, headers: {}, body: { ok: true } };
  };
  const target = {
    async get(url) { log.push(['call', 'get', url]); return answer(url); },
    async post(url, body) { log.push(['call', 'post', url, JSON.stringify(body)]); return { status: 204, headers: {}, body: null }; },
    async patch(url, body) { log.push(['call', 'patch', url, JSON.stringify(body)]); return { status: 204, headers: {}, body: null }; },
    async patchRaw(url, body) { log.push(['call', 'patchRaw', url, String(body)]); return { status: 204, headers: {}, body: null }; },
    async delete(url) { log.push(['call', 'delete', url]); return { status: 204, headers: {}, body: null }; },
    note: 'own',
  };
  return new Proxy(target, { get: (t, key) => { if (typeof key === 'string') log.push(['read', key]); return t[key]; } });
}

const outcome = (promise) => Promise.resolve(promise).then(
  (value) => ({ value: JSON.stringify(value) }),
  (err) => ({ error: { name: err && err.name, code: err && err.code, message: err && err.message, transient: err && err.transient, sdk: err instanceof bundle.SdkError } }),
);

// What one factory does with one set of options: the options `create` was handed, what the client does over a fixed script of
// requests (the caller's client's log included), and whether the SDK was marked for the theme reads.
async function observe(factory, options) {
  const log = [];
  const handed = [];
  const create = factory((made) => { handed.push(made); return { made }; });
  const opts = typeof options === 'function' ? options(recordingClient(log)) : options;
  const sdk = create(opts);
  const made = handed[0];
  const shape = made === undefined || made === null ? made : Object.keys(made).sort().map((key) => [key, typeof made[key]]);
  const result = { shape, marked: isThemeReadGuarded(sdk), log, answers: [] };
  if (made && made.httpClient && typeof made.httpClient.get === 'function') {
    const client = made.httpClient;
    result.answers.push(await outcome(client.get(`${API}/EntityDefinitions?$select=LogicalName&$top=1`)));
    result.answers.push(await outcome(client.get(`${API}/EntityDefinitions?$select=LogicalName`)));
    result.answers.push(await outcome(client.get(`${API}/settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition'`)));
    result.answers.push(await outcome(client.get(`${API}/accounts`)));
    result.answers.push(await outcome(client.patch(`${API}/appmodules(${APP})`, { name: 5 })));
    result.answers.push(await outcome(client.patch(`${API}/appmodules(${APP})`, { name: 'Sales', description: 'Plain' })));
    result.answers.push(await outcome(client.patchRaw(`${API}/appmodules(${APP})`, JSON.stringify({ description: { text: 'x' } }))));
    result.answers.push(await outcome(client.post(`${API}/accounts`, { name: 1 })));
    result.answers.push(String(client.note));
    result.answers.push(typeof client.missing);
  }
  if (made && typeof made.typescript === 'function' && !(opts && opts.typescript)) result.compiler = made.typescript().version;
  return result;
}

const CASES = {
  'no options': () => undefined,
  'null': () => null,
  'plain, no client': () => ({ instanceUrl: ORG }),
  'a client': (client) => ({ instanceUrl: ORG, httpClient: client }),
  'a client, theme reads': (client) => ({ instanceUrl: ORG, httpClient: client, themeReads: true }),
  'theme reads, no client': () => ({ instanceUrl: ORG, themeReads: true }),
  'a client with no get': () => ({ instanceUrl: ORG, httpClient: { post() {} } }),
  'connectivity': () => ({ instanceUrl: ORG, connectivity: true }),
  'connectivity, own service client': () => ({ instanceUrl: ORG, connectivity: true, powerAppsServiceClient: { get() {} } }),
  'own compiler': () => ({ instanceUrl: ORG, typescript: { version: 'own' } }),
  'connectivity false, null storage': () => ({ instanceUrl: ORG, connectivity: false, workspaceStorage: null }),
};

test('old and new factory: the same options handed to create, the same client (members read in the same order, the same answers and refusals), the same SDKs marked', async () => {
  for (const [name, options] of Object.entries(CASES)) {
    const before = await observe(oldFactory(() => {}), options);
    const after = await observe(newFactory(() => {}), options);
    assert.deepEqual(after, before, name);
  }
  // The decoration order is visible: with theme reads the caller's client is read through three guards, without them through two.
  const withTheme = await observe(newFactory(() => {}), CASES['a client, theme reads']);
  const without = await observe(newFactory(() => {}), CASES['a client']);
  assert.equal(withTheme.marked, true);
  assert.equal(without.marked, false);
  assert.ok(withTheme.answers.some((a) => a.error && a.error.code === 'TABLES_UNREADABLE'), 'the table-list guard answered');
  assert.ok(withTheme.answers.some((a) => a.error && a.error.code === 'APP_HEADER_NOT_PLAIN_TEXT'), 'the header guard answered');
});

test('host/maker-sdk.js is the new factory: the same observations through its own withVendoredCompiler', async () => {
  for (const [name, options] of Object.entries(CASES)) {
    if (/connectivity|no options|null|plain/.test(name)) continue;
    assert.deepEqual(await observe(makerSdk.withVendoredCompiler, options), await observe(newFactory(() => {}), options), name);
  }
});

// What the factory before the move read from a caller's client while it made an SDK with theme reads, recorded by running the
// host/maker-sdk.js of that commit over the strict client below: `get` once (is it a client?), the theme guard's marker, then the
// table-list and header guards reading through the theme guard. The same trace whether or not a second read of `get` would answer.
const CLIENT_READS_BEFORE_THE_MOVE = [
  ['get', 'get'],
  ['get', 'Symbol(model-apps.app-theme-read-guard)'],
  ['get', 'Symbol(model-apps.table-list-guard)'],
  ['get', 'patch'],
  ['get', 'Symbol(model-apps.app-header-guard)'],
];

// A client that writes down every trap reached on it; `flaky` answers `get` only the first time it is read (an accessor, a
// client whose state changes), so a factory that looks twice sees no client the second time.
function strictClient(log, flaky) {
  let getReads = 0;
  const target = { async get() { return { status: 200, headers: {}, body: {} }; }, async post() {}, async patch() {} };
  return new Proxy(target, {
    get: (t, key) => {
      log.push(['get', String(key)]);
      if (key === 'get' && (getReads += 1) > 1 && flaky) return undefined;
      return t[key];
    },
    has: (t, key) => { log.push(['has', String(key)]); return key in t; },
    ownKeys: (t) => { log.push(['ownKeys']); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: (t, key) => { log.push(['getOwnPropertyDescriptor', String(key)]); return Reflect.getOwnPropertyDescriptor(t, key); },
  });
}

test('host/maker-sdk.js with theme reads reads the caller\'s client exactly as before the move: `get` once, so an answer that changes cannot unmake the SDK', () => {
  for (const flaky of [false, true]) {
    for (const factory of [makerSdk.withVendoredCompiler, oldFactory(() => {}), newFactory(() => {})]) {
      const log = [];
      const sdk = factory((made) => ({ made }))({ instanceUrl: ORG, httpClient: strictClient(log, flaky), themeReads: true });
      assert.deepEqual(log, CLIENT_READS_BEFORE_THE_MOVE, `flaky: ${flaky}`);
      assert.equal(isThemeReadGuarded(sdk), true, `flaky: ${flaky}`);
    }
  }
});

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-session-paired-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function recordingStorage(root, log) {
  return {
    getRoot() { return root; },
    pathFor(key) { return path.join(root, ...key); },
    async writeTextAtomic(key, text) { log.push(['write', key.join('/'), text]); },
    async readText(key) { log.push(['read', key.join('/')]); return null; },
    async deleteFile(key) { log.push(['delete', key.join('/')]); },
    async deleteByPrefix(key) { log.push(['deleteByPrefix', key.join('/')]); },
  };
}

async function storageRun(factory, root) {
  const log = [];
  const handed = [];
  const own = recordingStorage(root, log);
  factory((made) => { handed.push(made); return {}; })({ instanceUrl: ORG, workspaceStorage: own });
  const storage = handed[0].workspaceStorage;
  const answers = [Object.getPrototypeOf(storage) === own, storage.getRoot() === root];
  for (const step of [
    () => storage.writeTextAtomic(['forms', 'one.json'], '{"a":1}'),
    () => storage.writeTextAtomic(['environment-variables', 'ev.json'], '{"value":"secret"}'),
    () => storage.readText(['environment-variables', 'ev.json']),
    () => storage.readText(['forms', 'one.json']),
    () => storage.deleteFile(['connection-references', 'cr.json']),
  ]) answers.push(await outcome(step()));
  return { log, answers };
}

test('old and new factory: the same storage — what reaches the caller\'s storage, what is kept in memory, what is refused', async (t) => {
  const root = workspace(t);
  assert.deepEqual(await storageRun(newFactory(() => {}), root), await storageRun(oldFactory(() => {}), root));
  fs.mkdirSync(path.join(root, 'environment-variables'), { recursive: true });
  fs.writeFileSync(path.join(root, 'environment-variables', 'left.json'), '{}');
  assert.deepEqual(await storageRun(newFactory(() => {}), root), await storageRun(oldFactory(() => {}), root), 'with a leftover copy');
});

test('old and new factory: a token the process obtained is taken out of a stored text the same way (in a child: noting a token guards its streams)', () => {
  const { spawnSync } = require('node:child_process');
  const probe = `
    const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOi.sdk-session-paired.token';
    require('./host/output-redaction.js').noteToken(TOKEN);
    const { withVendoredCompiler, SdkError } = require('./host/maker-sdk.js');
    const { guardWorkspaceStorage } = require('./host/output-redaction.js');
    const { keepSensitiveConfigurationInMemory } = require('./host/workspace-configuration-memory.js');
    const run = async (wrap) => {
      const written = [];
      const own = { getRoot: () => null, async writeTextAtomic(key, text) { written.push([key.join('/'), text]); }, async readText() { return null; } };
      const storage = wrap(own);
      await storage.writeTextAtomic(['forms', 'one.json'], JSON.stringify({ echo: 'Bearer ' + TOKEN, plain: 'text' }));
      await storage.writeTextAtomic(['environment-variables', 'ev.json'], JSON.stringify({ value: TOKEN }));
      return written;
    };
    (async () => {
      const before = await run((own) => keepSensitiveConfigurationInMemory(guardWorkspaceStorage(own), { prototype: own, refuse: (c, m) => new SdkError(c, m) }));
      const after = await run((own) => withVendoredCompiler((made) => made)({ workspaceStorage: own }).workspaceStorage);
      console.log(JSON.stringify({ before, after, leaked: JSON.stringify(after).includes(TOKEN) }));
    })();`;
  const run = spawnSync(process.execPath, ['-e', probe], { cwd: path.resolve(PLUGIN_ROOT, 'scripts'), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { before, after, leaked } = JSON.parse(run.stdout);
  assert.deepEqual(after, before);
  assert.equal(leaked, false);
  assert.equal(after.length, 1, 'the environment variable copy stayed in memory');
});

test('old and new factory: the same leftover warning, once per workspace folder per factory; two factories each warn', async (t) => {
  const first = workspace(t);
  const second = workspace(t);
  for (const root of [first, second]) {
    fs.mkdirSync(path.join(root, '.metadata', 'connection-references'), { recursive: true });
    fs.writeFileSync(path.join(root, '.metadata', 'connection-references', 'cr.meta.json'), '{}');
  }
  const clean = workspace(t);
  const run = (makeFactory) => {
    const written = [];
    const create = makeFactory((text) => written.push(text))(() => ({}));
    for (const root of [first, first, clean, second, first, second]) create({ workspaceStorage: recordingStorage(root, []) });
    const other = makeFactory((text) => written.push(text))(() => ({}));
    other({ workspaceStorage: recordingStorage(first, []) });
    return written;
  };
  const before = run(oldFactory);
  assert.deepEqual(run(newFactory), before);
  assert.equal(before.length, 3, 'first, second, then first again from the second factory');
  assert.ok(before.every((line) => /^WARNING: the workspace .* \.metadata\/connection-references\./.test(line)));
});

test('the decorator: every host piece it needs is named; a warning that fails or a lister that throws never stops an SDK', () => {
  const host = {
    makeError: (code, message) => Object.assign(new Error(message), { code }),
    loadCompiler: () => ({}),
    parseUrl: parseUrlFacts,
    redact: (text) => text,
    listLegacyCopies: () => ['environment-variables'],
    warn: () => { throw new Error('stderr closed'); },
  };
  for (const name of ['makeError', 'loadCompiler', 'parseUrl', 'redact', 'listLegacyCopies', 'warn']) {
    assert.throws(() => createSessionDecorator({ ...host, [name]: undefined }), new RegExp(`host\\.${name} is required`));
  }
  const storage = { getRoot: () => '/w', writeTextAtomic: async () => {} };
  assert.deepEqual(createSessionDecorator(host).decorate(() => 'made')({ workspaceStorage: storage }), 'made');
  const lister = { ...host, warn: () => {}, listLegacyCopies: () => { throw new Error('unlistable'); } };
  assert.deepEqual(createSessionDecorator(lister).decorate(() => 'made')({ workspaceStorage: storage }), 'made');
  assert.throws(() => createSessionDecorator({ ...host, warn: () => {} }).decorate(() => 'made')({ httpClient: { get() {} }, themeReads: true }), /themeReads needs host\.loadThemeReads/);
  assert.throws(() => createSessionDecorator({ ...host, warn: () => {} }).decorate(() => 'made')({ connectivity: true }), /connectivity needs host\.createServiceClient/);
});
