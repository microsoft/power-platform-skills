'use strict';

// The configuration plan and create modules (host/configuration-artifacts.js, -create-plan.js, -create-bindings.js,
// -protected-sets.js) driven end to end against the REAL maker-SDK bundle and the strict in-memory org (helpers/fake-config-org.js):
// what each plan and apply decides, every request it sends (in order, with a hash of its body), the files it leaves, and what a
// fault at each write in turn leaves behind and what the next build does after it. configuration-fold-pins.test.js compares these
// records with the ones taken from the code before it moved into the engine; the capture probe (helpers/configuration-fold-capture.js)
// runs the same scenarios to see which library functions they reach.
//
// Every record is made comparable across runs and platforms here: the ids the org makes at random become <g1>, <g2>, ... in the order
// they first appear in a case, clock times become <time>, and the temporary folders become <tmp> (both the path the test made and the
// one the system resolves it to: macOS reaches temp through a link, Windows runners through a short name), with forward slashes.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createMemoryStorage } = require('../../../../../../plugins/model-apps/engine/support/memory-storage.js');
const { createConfigOrg } = require('./fake-config-org.js');
const { createStableCreatePort, readFromOrg } = require('./stable-create-port.js');
const { configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');

const SP = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const SQL = '/providers/Microsoft.PowerApps/apis/shared_sql';
// What the deployment settings bind: none of it may reach a plan, a result, a printed line or a file the build writes.
const SECRETS = ['v1.contoso.com', 'v2.contoso.com', 'conn-1', 'conn-2'];

const spec = () => ({
  minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'ContosoSol', publisherPrefix: 'contoso', version: '1.2.0.0' },
  environmentVariables: [
    { schemaName: 'contoso_List', type: 'dataSource', connectorId: SP, parameterKey: 'table', parentSchemaName: 'contoso_Site' },
    { schemaName: 'contoso_Site', type: 'dataSource', connectorId: SP, parameterKey: 'dataset' },
    { schemaName: 'contoso_ApiBase', type: 'string', defaultValue: 'https://api.contoso.com' },
  ],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SP }],
  customApis: [{ uniqueName: 'contoso_Calc', isFunction: true,
    requestParameters: [{ uniqueName: 'A', type: 'integer' }, { uniqueName: 'B', type: 'integer', isOptional: true }],
    responseProperties: [{ uniqueName: 'R', type: 'string' }] }],
  duplicateDetectionRules: [{ key: 'email', name: 'Contacts with same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
});
const settings = (value, connectionId) => ({
  EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: value }],
  ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: connectionId }],
});
const allow = (...tokens) => new Set(tokens);

const GUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// One case's normaliser: the ids it has seen keep their placeholder for the whole case, so a record still shows that the rerun
// reads the row the first run made.
function caseNormaliser(tmpRoots) {
  const ids = new Map();
  const bases = () => tmpRoots.flatMap((dir) => [dir, fs.realpathSync.native(dir)]).sort((a, b) => b.length - a.length);
  const text = (s) => {
    let out = s;
    for (const base of bases()) out = out.split(base).join('<tmp>');
    out = out.replace(/\\/g, '/').replace(/\r\n/g, '\n').replace(TIME, '<time>');
    return out.replace(GUID, (g) => {
      const k = g.toLowerCase();
      if (!ids.has(k)) ids.set(k, `<g${ids.size + 1}>`);
      return g === k ? ids.get(k) : ids.get(k).toUpperCase();
    });
  };
  const value = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v, (_k, x) => {
    if (x instanceof Map) return { map: [...x.entries()] };
    if (x instanceof Set) return { set: [...x] };
    if (x instanceof Error) return { error: x.message, code: x.code };
    if (typeof x === 'bigint') return { bigint: String(x) };
    if (typeof x === 'function') return `[function ${x.name}]`;
    return typeof x === 'string' ? text(x) : x;
  })));
  return { text, value };
}

const KEPT_HEADERS = ['if-match', 'if-none-match', 'mscrm.solutionuniquename', 'prefer', 'mscrm.suppressduplicatedetection', 'mscrm.bypasscustompluginexecution'];
function requestRecord(r, norm) {
  const headers = {};
  for (const [k, v] of Object.entries(r.headers || {})) if (KEPT_HEADERS.includes(k.toLowerCase())) headers[k.toLowerCase()] = norm.text(String(v));
  const body = r.operations ? r.operations.map((o) => ({ method: o.method, path: norm.text(o.path), body: norm.value(o.body) })) : norm.value(r.body);
  return [r.method, norm.text(r.path), r.status, body === null ? null : sha(JSON.stringify(body)), headers];
}

function filesUnder(dir, norm) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push([norm.text(path.relative(dir, full)), sha(norm.text(fs.readFileSync(full, 'utf8')))]);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
function textsUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(fs.readFileSync(full, 'utf8'));
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

// A fault answered in place of the n-th write a case sends (a `$batch` counts once): `lost` commits the request in the org and
// answers 503, as a gateway that dropped the answer does; the others answer without committing anything.
const FAULTS = {
  lost: null,
  401: { statusCode: 401, body: { error: { code: '0x80072560', message: 'The user is not authenticated' } } },
  412: { statusCode: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match' } } },
  429: { statusCode: 429, headers: { 'retry-after': '1' }, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit' } } },
  500: { statusCode: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred' } } },
};
const faultAnswer = (f) => ({ statusCode: f.statusCode, headers: { 'content-type': 'application/json', ...(f.headers || {}) }, body: JSON.stringify(f.body) });

// One org, one SDK and one create port for a case: `C` is the configuration module to drive (host/configuration-artifacts.js, or
// whatever stands at that path), `makeTemp` makes the case's folders.
async function harness({ C, makeTemp, norm, fault = null, ...orgOptions }) {
  const org = createConfigOrg({
    tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'lastname'] }],
    solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso' },
    ...orgOptions,
  });
  const state = { fault, writes: 0, faulted: null };
  const request = async (req) => {
    const method = String(req.method).toUpperCase();
    if (method !== 'GET' && state.fault) {
      state.writes += 1;
      if (state.writes === state.fault.at) {
        state.faulted = `${method} ${String(req.url).replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d/, '').replace(/\?.*$/, '')} body ${sha(norm.text(String(req.body === undefined ? '' : req.body)))}`;
        if (state.fault.kind === 'lost') {
          await org.request(req);
          return faultAnswer({ statusCode: 503, body: { error: { code: '0x80040216', message: 'Service unavailable' } } });
        }
        return faultAnswer(FAULTS[state.fault.kind]);
      }
    }
    return org.request(req);
  };
  const sdkDir = makeTemp('config-fold-sdk-');
  const httpClient = createAzHttpClient(org.origin, { getToken: () => 'test-token-0123456789abcdef', request, sleep: async () => {}, sendOnce: configurationSendOnce });
  const sdk = createMakerSdk({ workspaceStorage: createMemoryStorage({ maxBytes: 64 * 1024 * 1024, maxEntries: 100000 }), instanceUrl: org.origin, httpClient, solutionUniqueName: 'ContosoSol' });
  await sdk.initWorkspace();
  const creates = createStableCreatePort({ read: readFromOrg(org) });
  return { org, sdk, httpClient, creates, state, C };
}

// One build step of the library route: plan, plan the solution version, apply. Returns the record of the step.
async function step(h, norm, s, extra = {}) {
  const ctx = { sdk: h.sdk, creates: h.creates, ...extra };
  const mark = h.org.requests.length;
  const out = {};
  try {
    const plan = await h.C.planConfiguration(s, ctx);
    await h.C.planSolutionVersion(s, ctx, plan);
    out.plan = norm.value(plan);
    out.result = norm.value(await h.C.applyConfiguration(plan, ctx));
  } catch (e) {
    out.threw = norm.value({ message: String(e && e.message), code: e && e.code });
  }
  out.requests = h.org.requests.slice(mark).map((r) => requestRecord(r, norm));
  return out;
}

// One build step of the build runtime (host/configuration-build.js) with the build's default create writer (no create port of its
// own): the route the default create plan and bindings modules serve.
async function runtimeStep(h, norm, s, { bindings, workspaceDir, creates }) {
  const { createConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
  const mark = h.org.requests.length;
  const out = {};
  try {
    const step = await createConfigurationRuntime({ spec: s, sdk: h.sdk, opts: { ...(creates ? { creates } : {}), configurationBindings: bindings, workspaceDir }, appUniqueName: 'contoso_app' }).apply('data-model');
    out.step = norm.value(step);
  } catch (e) {
    out.threw = norm.value({ message: String(e && e.message), code: e && e.code });
  }
  out.requests = h.org.requests.slice(mark).map((r) => requestRecord(r, norm));
  out.files = filesUnder(workspaceDir, norm);
  return out;
}

function bridge(h) {
  const { attachConfigurationCreateBridge } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-writer.js');
  attachConfigurationCreateBridge(h.sdk, { httpClient: h.httpClient, apiUrl: (p) => h.sdk.dataverse.apiUrl(p), sleep: async () => {} });
}

// Every secret the case bound, wherever the case put text: its records and the files under its folders.
function leaks(records, dirs) {
  const texts = [JSON.stringify(records), ...dirs.flatMap(textsUnder)];
  return SECRETS.filter((secret) => texts.some((t) => t.includes(secret)));
}

// The library route's scenarios: each kind created, unchanged, updated, refused and adopted.
const SCENARIOS = {
  async createdThenUnchanged(env) {
    const h = await harness(env);
    const s = spec();
    const bindings = env.C.readDeploymentBindings(settings('https://v1.contoso.com', 'conn-1'), s);
    return { h, runs: [await step(h, env.norm, s, { bindings }), await step(h, env.norm, s, { bindings })] };
  },
  async valuesUpdatedRefusedCleared(env) {
    const h = await harness(env);
    const s = spec();
    const C = env.C;
    const runs = [await step(h, env.norm, s, { bindings: C.readDeploymentBindings(settings('https://v1.contoso.com', 'conn-1'), s) })];
    const v2 = C.readDeploymentBindings(settings('https://v2.contoso.com', 'conn-2'), s);
    runs.push(await step(h, env.norm, s, { bindings: v2, authorizedDestructive: true }));
    runs.push(await step(h, env.norm, s, { bindings: v2, authorizedDestructive: allow('environmentVariableValue:contoso_apibase:value', 'connectionReference:contoso_sp:connectionId') }));
    runs.push(await step(h, env.norm, s, { bindings: C.readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: '' }] }, s) }));
    runs.push(await step(h, env.norm, s, { bindings: C.readDeploymentBindings(settings(null, null), s), authorizedDestructive: allow('environmentVariableValue:contoso_apibase:value', 'connectionReference:contoso_sp:connectionId') }));
    return { h, runs };
  },
  async refusedAndLabelled(env) {
    const h = await harness({ ...env, languages: [1033, 1036] });
    const s = spec();
    delete s.duplicateDetectionRules;
    const runs = [await step(h, env.norm, s)];
    const wrong = spec();
    wrong.connectionReferences[0].connectorId = SQL;
    wrong.customApis[0].isFunction = false;
    wrong.customApis[0].requestParameters[0].type = 'string';
    delete wrong.duplicateDetectionRules;
    runs.push(await step(h, env.norm, wrong, { solutionUniqueName: 'ContosoSol' }));
    const label = spec();
    delete label.duplicateDetectionRules;
    label.customApis[0].displayName = 'Calculate';
    runs.push(await step(h, env.norm, label), await step(h, env.norm, label));
    return { h, runs };
  },
  async childrenEdited(env) {
    const h = await harness(env);
    const runs = [await step(h, env.norm, spec())];
    const edited = spec();
    edited.customApis[0].requestParameters = [{ uniqueName: 'A', type: 'integer', displayName: 'Alpha' }, { uniqueName: 'C', type: 'string' }];
    edited.duplicateDetectionRules[0].status = 'published';
    edited.duplicateDetectionRules[0].description = 'changed';
    edited.duplicateDetectionRules[0].conditions.push({ key: 'l', column: 'lastname', match: 'firstCharacters', characters: 3 });
    runs.push(await step(h, env.norm, edited, { authorizedDestructive: allow('customApi:contoso_calc') }));
    runs.push(await step(h, env.norm, edited, { authorizedDestructive: allow('customApi:contoso_calc:request:b') }));
    runs.push(await step(h, env.norm, edited));
    return { h, runs };
  },
  async adoptedWithoutPort(env) {
    // Rows made by a build with no create port of its own, then a build with one: what it finds, keeps or refuses.
    const h = await harness(env);
    const s = spec();
    delete s.solution.version;
    const runs = [await step(h, env.norm, s, { creates: undefined }), await step(h, env.norm, s), await step(h, env.norm, s, { creates: undefined })];
    return { h, runs };
  },
  async solutionVersion(env) {
    const h = await harness(env);
    const s = { minimumPluginVersion: '2.21.0', solution: { uniqueName: 'ContosoSol', publisherPrefix: 'contoso' } };
    const runs = [await step(h, env.norm, s), await step(h, env.norm, { ...s, solution: { ...s.solution, version: '1.0.0.0' } }),
      await step(h, env.norm, { ...s, solution: { uniqueName: 'OtherSol', publisherPrefix: 'contoso', version: '2.0.0.0' } })];
    const managed = await harness({ ...env, solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso', managed: true } });
    runs.push(await step(managed, env.norm, { ...s, solution: { ...s.solution, version: '2.0.0.0' } }));
    return { h, runs };
  },
  async detectionDisabled(env) {
    const h = await harness({ ...env, tables: [{ logicalName: 'contact', duplicateDetectionEnabled: false, attributes: ['emailaddress1'] }] });
    const runs = [await step(h, env.norm, spec())];
    const declared = { ...spec(), entities: [{ schemaName: 'contact', duplicateDetectionEnabled: true }] };
    runs.push(await step(h, env.norm, declared));
    h.org.table('contact').duplicateDetectionEnabled = true;
    runs.push(await step(h, env.norm, declared));
    return { h, runs };
  },
  async runtimeDefaultWriter(env) {
    // The build runtime with no create port: the default create writer plans and creates every kind at derived ids.
    const h = await harness(env);
    bridge(h);
    const s = spec();
    delete s.solution.version;
    const workspaceDir = env.makeTemp('config-fold-ws-');
    const bindings = env.C.readDeploymentBindings(settings('https://v1.contoso.com', undefined), s);
    const runs = [await runtimeStep(h, env.norm, s, { bindings, workspaceDir }), await runtimeStep(h, env.norm, s, { bindings, workspaceDir })];
    const edited = spec();
    delete edited.solution.version;
    edited.customApis[0].requestParameters.push({ uniqueName: 'C', type: 'string' });
    edited.duplicateDetectionRules[0].conditions.push({ key: 'l', column: 'lastname', match: 'exact' });
    runs.push(await runtimeStep(h, env.norm, edited, { bindings: env.C.readDeploymentBindings(settings('https://v2.contoso.com', undefined), edited), workspaceDir }));
    return { h, runs, dirs: [workspaceDir] };
  },
};

// A fault at the n-th write of a first build, then the next build with nothing faulted: the library route with the stable port,
// and the build runtime with the default create writer.
async function faultCase(env, route, kind, at) {
  const h = await harness({ ...env, fault: { kind, at } });
  const s = spec();
  const runs = [];
  const dirs = [];
  if (route === 'library') {
    const bindings = env.C.readDeploymentBindings(settings('https://v1.contoso.com', 'conn-1'), s);
    runs.push(await step(h, env.norm, s, { bindings }));
    h.state.fault = null;
    runs.push(await step(h, env.norm, s, { bindings }));
  } else {
    bridge(h);
    delete s.solution.version;
    const workspaceDir = env.makeTemp('config-fold-ws-');
    dirs.push(workspaceDir);
    const bindings = env.C.readDeploymentBindings(settings('https://v1.contoso.com', undefined), s);
    runs.push(await runtimeStep(h, env.norm, s, { bindings, workspaceDir }));
    h.state.fault = null;
    runs.push(await runtimeStep(h, env.norm, s, { bindings, workspaceDir }));
  }
  return { h, runs, dirs, faulted: h.state.faulted && env.norm.text(h.state.faulted), writes: h.state.writes };
}

// The maker SDK waits two seconds between polls of a publish job; the org answers at once, so a wait of a second or more is cut to
// nothing for the case. The order of every request is unchanged: a wait only delays the next one.
function fastTimers() {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = function setTimeout(fn, ms, ...args) { return real(fn, ms >= 1000 ? 0 : ms, ...args); };
  return () => { globalThis.setTimeout = real; };
}

module.exports = { fastTimers, SCENARIOS, FAULTS, faultCase, harness, step, caseNormaliser, leaks, spec, settings, allow, sha };
