'use strict'; // @test area=architecture layer=root kind=guard
// THE VENDORED SDK AS ONE HOSTED CORE PLUS NODE ADAPTERS (scripts/_vendor-build/build-sdk.js).
//
// One copy of the SDK is meant to serve every host: this CLI skill, PCF and a hosted service that builds from this public
// repository at a pinned commit. So the SDK is vendored as
//   cds-maker-sdk.core.cjs  what the SDK's own `npm run hosting` evaluates, loading NOTHING (no Node built-in, no
//                              package, no file), so an engine without Node evaluates it with only the documented bootstrap;
//   cds-maker-sdk.node.cjs  the package's `./node` entry (the file-system workspace store, loadNodeTypeScript), which
//                              takes every class it shares with the core FROM the core file.
// This file pins both halves of that: the core is portable, and the two files share one runtime identity.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { loadBare } = require('../helpers/bare-context');
const { hostBootstrap, provenanceRecord } = require('../helpers/sdk-host-bootstrap');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { moduleLoads } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js');

const VENDOR = path.resolve(PLUGIN_ROOT, 'scripts', 'vendor');
const CORE = path.join(VENDOR, 'cds-maker-sdk.core.cjs');
const NODE = path.join(VENDOR, 'cds-maker-sdk.node.cjs');
const DTS = path.join(VENDOR, 'cds-maker-sdk.d.ts');
const ts = loadVendoredTypeScript();
const ORG = 'https://contoso.crm.dynamics.com';
const ACCOUNT = '11111111-1111-1111-1111-111111111111';
const MISSING = '00000000-0000-0000-0000-00000000dead';

// A Dataverse that knows one account: metadata for the entity set, the record, and a 404 for anything else.
function fakeDataverse(trail) {
  const answer = (method, url) => {
    trail.push(`${method} ${url.slice(ORG.length)}`);
    if (/EntityDefinitions\(LogicalName='account'\)/.test(url)) return { status: 200, headers: {}, body: { EntitySetName: 'accounts' } };
    if (url.includes(`accounts(${ACCOUNT})`)) return { status: 200, headers: {}, body: { accountid: ACCOUNT, name: 'Contoso' } };
    return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'account With Id = dead Does Not Exist' } } };
  };
  return {
    get: async (url) => answer('GET', url),
    post: async (url) => answer('POST', url),
    patch: async (url) => answer('PATCH', url),
    delete: async (url) => answer('DELETE', url),
  };
}

test('the core loads nothing at all: no Node built-in, no package, no file', () => {
  assert.deepStrictEqual(moduleLoads(ts, fs.readFileSync(CORE, 'utf8')), []);
});

test('the Node adapters load the core, crypto, fs and path, and the compiler only when asked', () => {
  const loads = moduleLoads(ts, fs.readFileSync(NODE, 'utf8')).map((l) => l.specifier);
  // crypto: the Node workspace storage's conditional replace (replaceTextIf) writes a temporary file beside the target and names it
  // with random bytes from Node's own crypto, so two writers never share one; the core still loads nothing.
  assert.deepStrictEqual([...new Set(loads)].sort(), ['./cds-maker-sdk.core.cjs', 'crypto', 'fs', 'path', 'typescript']);
});

test('the module-load scan finds every form of load, minified or not, and ignores text inside strings', () => {
  const kinds = (text) => moduleLoads(ts, text).map((l) => `${l.kind} ${l.specifier}`);
  assert.deepStrictEqual(kinds('var a=require("fs");'), ['require fs']);
  assert.deepStrictEqual(kinds('var t=m&&m.require&&m.require("util").types;'), ['member require util']);
  assert.deepStrictEqual(kinds('import("typescript").then(x=>x)'), ['import() typescript']);
  assert.deepStrictEqual(kinds('var n="x";require(n)'), ['require (computed)']);
  assert.deepStrictEqual(kinds('throw new Error("options require(a workspaceStorage)")'), []);
});

// A complementary test of a hosted core: the documented host bootstrap is installed first, so this is not evidence that the core
// loads bare (engine/tests/bare-core-operation.test.js holds that contract).
test('the core runs in a V8 context holding only the documented host bootstrap', async () => {
  const { exports: sdk, context } = loadBare({ files: [CORE], globals: hostBootstrap() });
  for (const absent of ['Buffer', 'global', 'setImmediate', 'TextEncoder', 'XMLHttpRequest', 'DOMParser']) {
    assert.strictEqual(context[absent], undefined, `${absent} is not part of the bootstrap`);
  }

  const trail = [];
  const connection = sdk.createDataverseConnection({ instanceUrl: ORG, httpClient: fakeDataverse(trail) });
  const scoped = [];
  const wrap = (transport) => ({
    get: (url, options) => { scoped.push(`GET ${url.slice(ORG.length)}`); return transport.get(url, options); },
    post: (url, body, options) => { scoped.push(`POST ${url.slice(ORG.length)}`); return transport.post(url, body, options); },
    patch: (url, body, options) => { scoped.push(`PATCH ${url.slice(ORG.length)}`); return transport.patch(url, body, options); },
    delete: (url, options) => { scoped.push(`DELETE ${url.slice(ORG.length)}`); return transport.delete(url, options); },
  });

  const record = await sdk.createRecordsApi(sdk.withTransport(connection, wrap)).getRecord('account', ACCOUNT, ['name']);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(record)), { accountid: ACCOUNT, name: 'Contoso' });
  assert.deepStrictEqual(scoped, [
    "GET /api/data/v9.0/EntityDefinitions(LogicalName='account')?$select=EntitySetName",
    `GET /api/data/v9.0/accounts(${ACCOUNT})?$select=name`,
  ]);

  // The base connection is untouched by the view: its requests do not pass through the wrap.
  const refused = await sdk.createRecordsApi(connection).getRecord('account', MISSING, ['name']).then(() => null, (err) => err);
  assert.ok(refused instanceof sdk.SdkError, 'the refusal is the core\'s own SdkError');
  assert.strictEqual(scoped.length, 2);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sdk.toSafeError(refused))), { code: 'CONNECTION_ERROR', message: 'The request failed.', statusCode: 404 });
  assert.strictEqual(trail.length, 4);
});

test('the two files share one runtime identity: an adapter error is an instance of the core\'s classes', async () => {
  // Under Node the adapters file is loaded FIRST, in the order host/sdk-bundle.js loads them, then requires the core.
  const adapters = require(NODE);
  const core = require(CORE);
  assert.deepStrictEqual(Object.keys(adapters).sort(), ['NodeFileSystemStorage', 'createNodeWorkspaceStorage', 'loadNodeTypeScript']);
  for (const name of Object.keys(adapters)) assert.ok(!(name in core), `${name} lives only in the adapters`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-split-'));
  try {
    const storage = adapters.createNodeWorkspaceStorage(root);
    const escaped = await storage.readText(['..', '..', 'outside']).then(() => null, (err) => err);
    assert.ok(escaped instanceof core.PathTraversalError, 'the adapter throws the core\'s PathTraversalError');
    assert.ok(escaped instanceof core.SdkError, 'and so the core\'s SdkError');
    assert.strictEqual(core.toSafeError(escaped).code, 'PATH_TRAVERSAL');
    await storage.writeTextAtomic(['a', 'b.json'], '{}');
    assert.strictEqual(await storage.readText(['a', 'b.json']), '{}');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cds-maker-sdk.provenance.json records the commit and the hash of every vendored SDK file', () => {
  const prov = JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8'));
  assert.match(prov.commit, /^[0-9a-f]{40}$/);
  assert.strictEqual(prov.dirtySdkPackage, 0);
  const record = provenanceRecord;
  assert.deepStrictEqual(prov.files, {
    'cds-maker-sdk.core.cjs': record(CORE),
    'cds-maker-sdk.node.cjs': record(NODE),
    'cds-maker-sdk.d.ts': record(DTS),
    'cds-maker-sdk.notices.txt': record(path.join(VENDOR, 'cds-maker-sdk.notices.txt')),
  });
  assert.deepEqual(fs.readdirSync(VENDOR).filter((name) => /^cds-maker-sdk\.v\d/.test(name)), [], 'no versioned SDK file is vendored');
});
