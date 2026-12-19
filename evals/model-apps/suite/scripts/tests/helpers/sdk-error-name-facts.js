'use strict';
// The names the vendored SDK's errors carry at run time, as the two plugins reach them: what sdk-error-names.test.js holds a rebuilt
// core to. The core is minified, so an SDK error's `name` and its `constructor.name` are the minifier's spelling (ConnectionError was
// `D` in one build); a rebuild must keep the spelling of the build it replaces (the vendor build's error-names.js), because both
// reach the plugins' output, records and comparisons even where nothing prints them.
//
// Collected, for the plugin checkout at `repoRoot` (so the same code reads a parent checkout to record the fixture):
//   exports    every error class the core exports: its export name, its own `name`, and the `name` and `constructor.name` of an
//              instance it makes;
//   failures   real failures of SDK calls, each the chain of errors the caller receives (the error, then each `cause`): `name`,
//              `constructor.name` and `code` of each link. They are reached through each plugin's own entry - model-apps' bundle
//              (scripts/host/sdk-bundle.js) and its compatibility `createMakerSdk`, pcf's makePcfSdk (scripts/lib/pcf-dataverse.js)
//              - over a fake HTTP client, so no service is contacted.
// Only names, codes and statuses are collected: no message, URL or path.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ORG = 'https://contoso.crm.dynamics.com';
const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE_ID = '22222222-2222-2222-2222-222222222222';

// The error, then each cause: [{ name, ctor, code, status }].
function chainOf(error) {
  const out = [];
  for (let e = error, depth = 0; e && depth < 6; e = e.cause, depth += 1) {
    if (typeof e !== 'object' && typeof e !== 'function') { out.push({ value: typeof e }); break; }
    out.push({
      name: e.name === undefined ? null : String(e.name),
      ctor: e.constructor ? String(e.constructor.name) : null,
      code: e.code === undefined ? null : String(e.code),
      status: e.statusCode === undefined ? null : e.statusCode,
    });
  }
  return out;
}

async function failureOf(work) {
  try {
    await work();
  } catch (error) {
    return chainOf(error);
  }
  return 'no failure';
}

// A fake HTTP client: `answer(method, url)` returns a response ({ status, headers, body }) or throws (a transport failure).
function client(answer) {
  const call = (method) => async (url) => answer(method, url);
  return { get: call('get'), getAbsolute: call('get'), post: call('post'), patch: call('patch'), put: call('put'), delete: call('delete'), postRaw: call('post'), patchRaw: call('patch') };
}

const odataError = (status, code) => ({ status, headers: {}, body: { error: { code, message: 'refused' } } });
const unreachable = () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }); };

// The answers each scenario's service gives: a transport failure, an OData error status, or a sitemap that cannot be read.
const SERVICES = {
  'unreachable service': () => unreachable(),
  'service answers 401': () => odataError(401, '0x80072560'),
  'service answers 403': () => odataError(403, '0x80040220'),
  'service answers 404': () => odataError(404, '0x80060888'),
  'service answers 412': () => odataError(412, '0x80060882'),
  'service answers 429': () => ({ ...odataError(429, '0x80072322'), headers: { 'retry-after': '0' } }),
  'service answers 500': () => odataError(500, '0x80040216'),
  'service answers no JSON': () => ({ status: 200, headers: {}, body: '<html/>' }),
};

async function exportsOf(core) {
  const out = [];
  for (const [key, value] of Object.entries(core).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (typeof value !== 'function' || !(value.prototype instanceof Error)) continue;
    let instance = null;
    for (const args of [['measure'], [], ['measure', 'measure'], ['MEASURE', 'measure', {}], ['measure', []], [[]]]) {
      try { instance = Reflect.construct(value, args); break; } catch { /* another argument list */ }
    }
    out.push({ export: key, name: value.name, instanceName: instance ? String(instance.name) : null, instanceCtor: instance && instance.constructor ? instance.constructor.name : null });
  }
  return out;
}

/** The facts for the checkout at `repoRoot`. */
async function errorNameFacts(repoRoot) {
  const bundle = require(path.join(repoRoot, 'plugins', 'model-apps', 'scripts', 'host', 'sdk-bundle.js'));
  const { makePcfSdk } = require(path.join(repoRoot, 'plugins', 'pcf', 'scripts', 'lib', 'pcf-dataverse.js'));
  const pcfCore = require(path.join(repoRoot, 'plugins', 'pcf', 'scripts', 'lib', 'sdk-core.js'));
  const failures = {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-error-names-'));
  try {
    for (const [service, answer] of Object.entries(SERVICES)) {
      const http = client((method, url) => answer(method, url));
      const pcf = await makePcfSdk(ORG, null, http);
      failures[`pcf: query rows, ${service}`] = await failureOf(() => pcf.queryRecords('customcontrol', { select: ['name'], top: 2 }));
      failures[`pcf: read a form, ${service}`] = await failureOf(() => pcf.readResource({ kind: 'form', id: APP_ID }));
      const records = bundle.createRecordsApi(bundle.createDataverseConnection({ instanceUrl: ORG, httpClient: http, deadlockResend: false }));
      failures[`model-apps core: query rows, ${service}`] = await failureOf(() => records.queryRecords('account', { select: ['name'], top: 1 }));
      const work = path.join(dir, service.replace(/\W+/g, '-'));
      const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(work), instanceUrl: ORG, httpClient: http });
      failures[`model-apps: delete an app, ${service}`] = await failureOf(async () => { await sdk.initWorkspace(); await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID); });
    }
    // A caller's mistake, refused before any request.
    const idle = client(() => { throw new Error('no request is expected'); });
    const pcf = await makePcfSdk(ORG, null, idle);
    failures['pcf: query rows of no table'] = await failureOf(() => pcf.queryRecords('', {}));
    failures['model-apps core: a connection to no URL'] = await failureOf(() => bundle.createDataverseConnection({ instanceUrl: 'not a url', httpClient: idle }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { modelApps: await exportsOf(bundle), pcf: await exportsOf(pcfCore), failures };
}

module.exports = { errorNameFacts, chainOf };
