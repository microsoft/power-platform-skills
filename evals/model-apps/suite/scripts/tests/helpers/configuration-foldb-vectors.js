'use strict';

// The protected configuration write modules (host/configuration-protected.js, -value-entrance.js, -build.js, -create-writer.js,
// -create-guard.js and declared-configuration-io.js) driven end to end against the REAL maker-SDK bundle, the strict in-memory org
// (helpers/fake-config-org.js), the real send-once gate and a real binding store, as a build under `configurationIdentity:
// "stable-v1"` makes them: each kind created, unchanged, updated, refused and adopted; a fault at each write in turn (an answer lost
// after the org committed it, 401, 412, 429, 500, a reset connection) and the next build after it; the read-only recovery command after a fault at each
// write of the default create writer; the receipt guards over each workspace those leave; and the restore of a download from the
// binding store a protected build wrote. configuration-foldb-pins.test.js, configuration-foldb-faults*.test.js and
// configuration-foldb-recovery*.test.js compare these records with the ones taken from the code before it moved into the engine;
// configuration-foldb-captures.test.js runs the same scenarios to see which library functions they reach.
//
// Records are made comparable across runs and platforms by helpers/configuration-fold-vectors.js caseNormaliser: ids become <g1>,
// <g2>, ... in the order a case first meets them, clock times <time>, the case's temporary folders <tmp>, with forward slashes.

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const V = require('./configuration-fold-vectors.js');
const { createConfigOrg } = require('./fake-config-org.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { createDeferredManagedCreateGate } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { createManagedCreateContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');

const SOL = 'ContosoSol';
const APP = 'contoso_configured';
// What the deployment settings bind under the protected route: none of it may reach a record, an error or a file.
const SECRETS = ['v1.contoso.com', 'v2.contoso.com', 'conn-1', 'conn-2'];

// The library modules are read through their old paths at each use, so a capture probe that replaces an export sees each read. A
// module since moved from scripts/lib to scripts/host is read at its new path.
const lib = (name) => {
  const old = path.join(PLUGIN_ROOT, 'scripts', 'lib', `${name}.js`);
  return require(fs.existsSync(old) ? old : path.join(PLUGIN_ROOT, 'scripts', 'host', `${name}.js`));
};

// The App Spec of a protected build: every protected kind, each with a field the deployment settings bind.
const protectedSpec = (over = {}) => ({
  minimumPluginVersion: '2.21.0', configurationIdentity: 'stable-v1',
  solution: { uniqueName: SOL, displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Configured', uniqueName: APP }, schemaVersion: 2, entities: [],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', defaultValue: 'https://api.contoso.com' }],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SP }],
  customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }],
  duplicateDetectionRules: [{ key: 'email', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
  ...over,
});
const settings = V.settings;
const SP = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
// The maker's connections, as the build lists them: the bound connection is one of them, so a reference is proven bound.
const connections = async () => [{ connectionId: 'conn-1', connectorId: SP }, { connectionId: 'conn-2', connectorId: SP }];

// A create the service refused before carrying it out: a 400 with a Dataverse error code. It leaves nothing behind, so the next build
// may send it again; a variable whose value alone was refused owes only its value (configuration-protected.js completeValueOnce).
const REFUSED = { 400: { statusCode: 400, body: { error: { code: '0x80072040', message: 'the request was refused' } } } };

// One org, SDK, gate, binding store and protected hookup for a case, with a fault answered in place of the n-th write (a `$batch`
// counts once): `lost` commits the request in the org and answers 503; the others answer without committing anything.
async function protectedHarness({ makeTemp, norm, fault = null, orgOptions = {}, bridgeWorkspace = null }) {
  const org = createConfigOrg({
    tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'lastname'] }],
    solution: { uniqueName: SOL, version: '1.0.0.0', prefix: 'contoso' },
    ...orgOptions,
  });
  const state = { fault, writes: 0, faulted: null };
  const request = async (req) => {
    const method = String(req.method).toUpperCase();
    if (method !== 'GET' && state.fault) {
      state.writes += 1;
      if (state.writes === state.fault.at) {
        state.faulted = `${method} ${String(req.url).replace(/^https:\/\/[^/]+\/api\/data\/v9\.\d/, '').replace(/\?.*$/, '')} body ${V.sha(norm.text(String(req.body === undefined ? '' : req.body)))}`;
        const answer = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
        if (state.fault.kind === 'lost') {
          await org.request(req);
          return answer(503, { error: { code: '0x80040216', message: 'Service unavailable' } });
        }
        // `reset`: the org committed the request and the connection was reset before its answer came back (no status at all).
        if (state.fault.kind === 'reset') {
          await org.request(req);
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        }
        const f = V.FAULTS[state.fault.kind] || REFUSED[state.fault.kind];
        return answer(f.statusCode, f.body, f.headers);
      }
    }
    return org.request(req);
  };
  const storeDir = makeTemp('foldb-store-');
  const sdkDir = makeTemp('foldb-sdk-');
  return withContext(await processOf({ org, state, request, makeTemp, bridgeWorkspace, storeDir, sdkDir, dirs: [sdkDir, storeDir] }));
}
// What one build process holds over the case's org and binding store: its own gate, client, SDK (over the case's SDK folder, which
// a later process reads again as it left it) and an open binding store.
async function processOf(h) {
  const gate = createDeferredManagedCreateGate();
  const httpClient = createAzHttpClient(h.org.origin, { getToken: () => 'test-token-0123456789abcdef', request: h.request, sleep: async () => {}, sendOnce: configurationSendOnce, workflowEffectGate: gate });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(h.sdkDir), instanceUrl: h.org.origin, httpClient, solutionUniqueName: SOL });
  await sdk.initWorkspace();
  lib('configuration-create-writer').attachConfigurationCreateBridge(sdk, { httpClient, apiUrl: (p) => sdk.dataverse.apiUrl(p), workspaceDir: h.bridgeWorkspace || h.storeDir, sleep: async () => {} });
  const store = openManagedBindings({ workspaceDir: h.storeDir, environment: h.org.origin, appUniqueName: APP, solutionUniqueName: SOL });
  gate.bind(store);
  return { ...h, sdk, store, gate, httpClient };
}
// The next build in a process of its own, with the invocation's approvals.
const nextProcess = async (h, approvals = []) => withContext(await processOf(h), approvals);
// A fresh managed create context and hookup over the same store (a later process), with the invocation's approvals.
function withContext(h, approvals = []) {
  const ctx = createManagedCreateContext({ store: h.store, approvals, notFoundCode: lib('configuration-create-bindings').NOT_FOUND_CODE });
  return { ...h, ctx, protectedConfiguration: lib('configuration-protected').createProtectedConfiguration({ store: h.store, gate: h.gate, ctx, apiBase: `${h.org.origin}/api/data/v9.0` }) };
}

// A case's normaliser: helpers/configuration-fold-vectors.js caseNormaliser, then two more things a record may hold that differ from
// run to run. A folder mkdtemp made under the case folder keeps its prefix only (`foldb-app-*`). A hash (a run of 16 or more hex
// digits: an approval token's, a pointer digest, an observed state's) is taken over ids the org drew at random, so each becomes
// <h1>, <h2>, ... in the order the case first meets it: two places holding the same hash still hold the same placeholder.
function caseNorm(tmpRoots) {
  const base = V.caseNormaliser(tmpRoots);
  const hashes = new Map();
  const more = (s) => s.replace(/(foldb-[a-z]+-)[A-Za-z0-9]{6}/g, '$1*').replace(/\b[0-9a-f]{16,}\b/g, (h) => {
    if (!hashes.has(h)) hashes.set(h, `<h${hashes.size + 1}>`);
    return hashes.get(h);
  });
  const text = (s) => more(base.text(s));
  const value = (v) => JSON.parse(JSON.stringify(base.value(v)), (_k, x) => (typeof x === 'string' ? more(x) : x));
  return { text, value };
}
const settle = async (fn) => {
  try {
    return { value: await fn() };
  } catch (e) {
    return { threw: { name: e && e.name, message: String(e && e.message), code: e && e.code, retry: e && e.retry, phase: e && e.phase }, raw: String(e && e.message) };
  }
};

// One configuration pass as the build runs it: preflight, the data-model step, the stop when it left work undone. Each part is
// recorded on its own, with every request the pass sent and the files under the case's store.
async function protectedPass(h, norm, spec, opts = {}) {
  const { createConfigurationRuntime } = lib('configuration-build');
  const mark = h.org.requests.length;
  const warnings = [];
  const out = {};
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts: { protectedConfiguration: h.protectedConfiguration, warn: (m) => warnings.push(m), ...opts }, appUniqueName: APP });
  const pre = await settle(() => runtime.preflight());
  out.preflight = norm.value({ ...pre, raw: undefined });
  // The exact approvals a stop printed, as the maker would copy them (raw: the record holds them normalised), typed as the build's
  // parser types them for the managed create context ("adopt:<kind>:<key>@<id>" -> "adopt-row:<kind>:<key>@<id>").
  Object.defineProperty(out, 'approvals', { value: pre.raw ? [...pre.raw.matchAll(/"adopt:([^"]+)"/g)].map((m) => `adopt-row:${m[1]}`) : [] });
  if (!pre.threw) {
    const step = await settle(() => runtime.apply('data-model'));
    out.step = norm.value({ ...step, raw: undefined });
    if (step.value) out.incomplete = norm.value({ ...(await settle(() => runtime.throwIfIncomplete(step.value))), raw: undefined });
  }
  out.warnings = warnings.map(norm.text);
  out.requests = h.org.requests.slice(mark).map((r) => requestRecord(r, norm));
  out.files = h.dirs.flatMap((d) => filesUnder(d, norm));
  return out;
}

const KEPT_HEADERS = ['if-match', 'if-none-match', 'mscrm.solutionuniquename', 'prefer', 'mscrm.suppressduplicatedetection', 'mscrm.bypasscustompluginexecution'];
function requestRecord(r, norm) {
  const headers = {};
  for (const [k, v] of Object.entries(r.headers || {})) if (KEPT_HEADERS.includes(k.toLowerCase())) headers[k.toLowerCase()] = norm.text(String(v));
  const body = r.operations ? r.operations.map((o) => ({ method: o.method, path: norm.text(o.path), body: norm.value(o.body) })) : norm.value(r.body);
  return [r.method, norm.text(r.path), r.status, body === null ? null : V.sha(JSON.stringify(body)), headers];
}
// The files under a folder, in name order, each with a hash of its normalised text; the store's lock files are left out (their
// content is a process stamp).
function filesUnder(dir, norm) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push([norm.text(path.relative(path.dirname(dir), full)).replace(/^(foldb-[a-z]+-)[^/]+/, '$1*'), V.sha(norm.text(fs.readFileSync(full, 'utf8')))]);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
// Every text the case left: its records and the files under its folders.
function leaks(records, dirs) {
  const texts = [JSON.stringify(records)];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else texts.push(fs.readFileSync(full, 'utf8'));
    }
  };
  for (const d of dirs) if (fs.existsSync(d)) walk(d);
  return SECRETS.filter((secret) => texts.some((t) => t.includes(secret)));
}

const bindingsOf = (spec, value, connection) => lib('configuration-artifacts').readDeploymentBindings(settings(value, connection), spec);

// The protected route's scenarios: each kind created, unchanged, updated, refused and adopted.
const PROTECTED_SCENARIOS = {
  async createdThenUnchanged(env) {
    const h = await protectedHarness(env);
    const s = protectedSpec();
    const b = bindingsOf(s, 'https://v1.contoso.com', 'conn-1');
    const runs = [await protectedPass(h, env.norm, s, { configurationBindings: b, connections })];
    runs.push(await protectedPass(withContext(h), env.norm, s, { configurationBindings: b, connections }));
    return { h, runs };
  },
  async valuesUpdatedAndCleared(env) {
    const h = await protectedHarness(env);
    const s = protectedSpec();
    const runs = [await protectedPass(h, env.norm, s, { configurationBindings: bindingsOf(s, 'https://v1.contoso.com', 'conn-1') })];
    const v2 = bindingsOf(s, 'https://v2.contoso.com', 'conn-2');
    runs.push(await protectedPass(withContext(h), env.norm, s, { configurationBindings: v2 }));
    runs.push(await protectedPass(withContext(h), env.norm, s, { configurationBindings: v2, authorizedDestructive: V.allow('environmentVariableValue:contoso_apibase:value', 'connectionReference:contoso_sp:connectionId') }));
    runs.push(await protectedPass(withContext(h), env.norm, s, { configurationBindings: lib('configuration-artifacts').readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: '' }] }, s) }));
    return { h, runs };
  },
  async editsRefusedAndMade(env) {
    const h = await protectedHarness(env);
    const runs = [await protectedPass(h, env.norm, protectedSpec())];
    const label = protectedSpec();
    label.customApis[0].displayName = 'Calculate';
    runs.push(await protectedPass(withContext(h), env.norm, label));
    const child = protectedSpec();
    child.customApis[0].requestParameters.push({ uniqueName: 'B', type: 'string', isOptional: true });
    runs.push(await protectedPass(withContext(h), env.norm, child));
    const typed = protectedSpec();
    typed.customApis[0].requestParameters[0].type = 'string';
    runs.push(await protectedPass(withContext(h), env.norm, typed));
    const rule = protectedSpec();
    rule.duplicateDetectionRules[0].description = 'changed';
    runs.push(await protectedPass(withContext(h), env.norm, rule));
    const removed = protectedSpec();
    removed.customApis[0].responseProperties = [];
    runs.push(await protectedPass(withContext(h), env.norm, removed));
    return { h, runs };
  },
  async adoptedNamesakes(env) {
    // Rows a build made before the opt-in (the library route, no create port), then the protected build: a stop with the exact
    // approvals, and the build that gives them.
    const h = await protectedHarness(env);
    // A Custom API's or a rule's namesake is never adoptable (create-identity-conflict, pinned in the faults); a variable's and a
    // reference's are, each under its own approval.
    const plain = protectedSpec({ customApis: [], duplicateDetectionRules: [] });
    delete plain.configurationIdentity;
    const C = lib('configuration-artifacts');
    const before = await settle(async () => {
      const ctx = { sdk: h.sdk };
      const plan = await C.planConfiguration(plain, ctx);
      return C.applyConfiguration(plan, ctx);
    });
    const runs = [{ plain: env.norm.value(before) }];
    const s = protectedSpec({ customApis: [], duplicateDetectionRules: [] });
    const stopped = await protectedPass(withContext(h), env.norm, s);
    runs.push(stopped);
    runs.push(await protectedPass(withContext(h, stopped.approvals.slice(0, 1)), env.norm, s));
    runs.push(await protectedPass(withContext(h, stopped.approvals), env.norm, s));
    runs.push(await protectedPass(withContext(h), env.norm, s));
    return { h, runs };
  },
  async optInRemoved(env) {
    // A build that drops the opt-in while the binding store holds its items stops on the store's obligations.
    const h = await protectedHarness(env);
    const s = protectedSpec();
    const runs = [await protectedPass(h, env.norm, s)];
    const plain = protectedSpec();
    delete plain.configurationIdentity;
    runs.push(await protectedPass(withContext(h), env.norm, plain));
    const fewer = protectedSpec({ customApis: [], duplicateDetectionRules: [] });
    runs.push(await protectedPass(withContext(h), env.norm, fewer));
    return { h, runs };
  },
  async noHookup(env) {
    const h = await protectedHarness(env);
    const runs = [await protectedPass({ ...h, protectedConfiguration: undefined }, env.norm, protectedSpec())];
    return { h, runs };
  },
};

// A fault at the n-th write of a first protected build, then the next build (a later process) with nothing faulted, then one more.
async function protectedFaultCase(env, kind, at) {
  const h = await protectedHarness({ ...env, fault: { kind, at } });
  const s = protectedSpec();
  const b = bindingsOf(s, 'https://v1.contoso.com', 'conn-1');
  const runs = [await protectedPass(h, env.norm, s, { configurationBindings: b, connections })];
  h.state.fault = null;
  runs.push(await protectedPass(await nextProcess(h), env.norm, s, { configurationBindings: b, connections }));
  runs.push(await protectedPass(await nextProcess(h), env.norm, s, { configurationBindings: b, connections }));
  return { h, runs, dirs: h.dirs, faulted: h.state.faulted && env.norm.text(h.state.faulted), writes: h.state.writes };
}

// The default build (no opt-in) of the protected spec, whose new rows the default create writer sends through a receipt in the app's
// workspace, as the build lays it out: <app>/app-spec.json and <app>/.maker-workspace.
const defaultSpec = () => {
  const s = protectedSpec();
  delete s.configurationIdentity;
  return s;
};
async function appHarness(env, fault) {
  const appDir = env.makeTemp('foldb-app-');
  const workspaceDir = path.join(appDir, '.maker-workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify(defaultSpec()));
  const h = await protectedHarness({ ...env, fault, bridgeWorkspace: workspaceDir });
  return { ...h, protectedConfiguration: undefined, appDir, workspaceDir, dirs: [...h.dirs, appDir] };
}

// The receipt guards over a workspace, each answer settled: what a build, a changed-only run and a teardown are told.
function guardsOver(h, norm, spec) {
  const G = lib('configuration-create-guard');
  const at = (fn) => {
    try {
      return { value: norm.value(fn()) };
    } catch (e) {
      return { threw: norm.value({ name: e && e.name, message: String(e && e.message), code: e && e.code, retry: e && e.retry, phase: e && e.phase }) };
    }
  };
  return {
    clear: at(() => G.assertConfigurationCreatesClear(h.workspaceDir, { spec, env: h.org.origin })),
    clearPages: at(() => G.assertConfigurationCreatesClear(h.workspaceDir, { spec, env: h.org.origin, phases: ['pages'] })),
    clearNoEnv: at(() => G.assertConfigurationCreatesClear(h.workspaceDir, { spec, configurationWork: true })),
    teardown: at(() => G.assertTeardownClear(h.workspaceDir)),
    acknowledge: at(() => G.acknowledgeQuarantines(h.workspaceDir, [])),
  };
}

const ROOT_LISTS = { 'env-definition': 'environmentVariables', 'connection-reference': 'connectionReferences', 'custom-api': 'customApis', 'duplicate-rule': 'duplicateDetectionRules' };

// The read-only recovery command (scripts/configuration-recovery.js) as a maker runs it, over the case's org; every request it sends
// is recorded with its answer.
async function recoveryRun(h, norm, argv) {
  const { runRecoveryCommand } = require('../../../../../../plugins/model-apps/scripts/configuration-recovery.js');
  const mark = h.org.requests.length;
  const httpClient = (origin) => createAzHttpClient(origin, { getToken: () => 'test-token-0123456789abcdef', request: (r) => h.org.request(r), sleep: async () => {} });
  const warned = [];
  const r = await settle(() => runRecoveryCommand(argv, { warn: (m) => warned.push(m), httpClient }));
  return { out: norm.value({ ...r, raw: undefined }), warned: warned.map((m) => norm.text(String(m))), requests: h.org.requests.slice(mark).map((q) => requestRecord(q, norm)), answer: r.value };
}

// A fault at the n-th write of a first default build, then the guards, `inspect`, the resolution a maker prepares and resolves
// (`accept-current` or `defer`) for each open unit, the guards and `inspect` again, and the next build.
async function recoveryCase(env, kind, at, resolution) {
  const h = await appHarness(env, { kind, at });
  const s = defaultSpec();
  const b = bindingsOf(s, 'https://v1.contoso.com', undefined);
  const opts = { configurationBindings: b, connections, workspaceDir: h.workspaceDir };
  const record = { first: await protectedPass(h, env.norm, s, opts) };
  h.state.fault = null;
  // The maker hands the recovery the same deployment settings the build bound, so its current intent is the recorded one.
  const settingsFile = path.join(env.makeTemp('foldb-settings-'), 'deployment-settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settings('https://v1.contoso.com', undefined)));
  record.guards = guardsOver(h, env.norm, s);
  const inspect = await recoveryRun(h, env.norm, ['inspect', '--app-dir', h.appDir, '--env', h.org.origin]);
  record.inspect = inspect.out;
  record.inspectRequests = inspect.requests;
  record.resolutions = [];
  const units = inspect.answer && inspect.answer.payload && Array.isArray(inspect.answer.payload.units) ? inspect.answer.payload.units : [];
  let s2 = s;
  for (const unit of units) {
    // A unit is deferred only once the build no longer declares its root: the maker removes it from the App Spec first.
    if (resolution === 'defer' && unit.root) {
      s2 = { ...s2, [ROOT_LISTS[unit.root.kind]]: [] };
      fs.writeFileSync(path.join(h.appDir, 'app-spec.json'), JSON.stringify(s2));
    }
    const base = ['--app-dir', h.appDir, '--env', h.org.origin, '--unit', unit.unitId, '--resolution', resolution, '--deployment-settings', settingsFile];
    const prepared = await recoveryRun(h, env.norm, ['prepare', ...base]);
    const token = prepared.answer && prepared.answer.payload && prepared.answer.payload.approvalToken;
    const accept = resolution === 'accept-current' ? ['--accept-current-private-state'] : [];
    const resolved = typeof token === 'string' ? await recoveryRun(h, env.norm, ['resolve', ...base, '--approval-token', token, ...accept]) : null;
    record.resolutions.push({ prepared: prepared.out, preparedRequests: prepared.requests, resolved: resolved && resolved.out, resolvedRequests: resolved && resolved.requests });
  }
  record.guardsAfter = guardsOver(h, env.norm, s2);
  record.inspectAfter = (await recoveryRun(h, env.norm, ['inspect', '--app-dir', h.appDir, '--env', h.org.origin])).out;
  record.next = await protectedPass(await nextProcess(h), env.norm, s2, { ...opts, configurationBindings: bindingsOf(s2, 'https://v1.contoso.com', undefined) });
  record.files = h.dirs.flatMap((d) => filesUnder(d, env.norm));
  return { h, record, dirs: h.dirs, faulted: h.state.faulted && env.norm.text(h.state.faulted), writes: h.state.writes };
}

// A protected build, then the download's restore of its configuration from the binding store it wrote (host/declared-configuration-io.js),
// over a fresh SDK; once as built, once after a row changed outside the plugin, once with the store of another environment.
async function restoreCase(env) {
  const h = await protectedHarness(env);
  const s = protectedSpec();
  const b = bindingsOf(s, 'https://v1.contoso.com', 'conn-1');
  const built = await protectedPass(h, env.norm, s, { configurationBindings: b, connections });
  const store = path.join(h.storeDir, fs.readdirSync(h.storeDir).find((f) => f.startsWith('managed-bindings.')));
  const { restoreManagedConfiguration } = lib('declared-configuration-io');
  // What the app's plain download answers: the spec without its configuration lists.
  const plain = { solution: s.solution, app: s.app, schemaVersion: s.schemaVersion, entities: [], appShell: s.appShell };
  // Each download's workspace is scanned for a leak with the case's own folders.
  const dlDir = () => {
    const d = env.makeTemp('foldb-dl-');
    h.dirs.push(d);
    return d;
  };
  const restore = async (over = {}) => {
    const sdk = createMakerSdk({
      workspaceStorage: createNodeWorkspaceStorage(dlDir()),
      instanceUrl: h.org.origin,
      httpClient: createAzHttpClient(h.org.origin, { getToken: () => 'test-token-0123456789abcdef', request: (r) => h.org.request(r), sleep: async () => {} }),
    });
    await sdk.initWorkspace();
    const mark = h.org.requests.length;
    const r = await settle(() => restoreManagedConfiguration({ sdk, spec: JSON.parse(JSON.stringify(plain)), file: store, environment: h.org.origin, appUniqueName: APP, solutionUniqueName: SOL, validate: () => ({ ok: true }), connections, ...over }));
    return { out: env.norm.value({ ...r, raw: undefined }), requests: h.org.requests.slice(mark).map((q) => requestRecord(q, env.norm)) };
  };
  const runs = [built, await restore()];
  const rows = h.org.sets.get('customapis');
  const [id, row] = [...rows][0];
  rows.set(id, { ...row, description: 'changed outside', versionnumber: row.versionnumber + 1000 });
  runs.push(await restore(), await restore({ environment: 'https://fabrikam.crm.dynamics.com' }), await restore({ connections: undefined }));
  return { h, runs };
}

module.exports = {
  SOL, APP, SECRETS, protectedSpec, protectedHarness, withContext, nextProcess, protectedPass, PROTECTED_SCENARIOS, protectedFaultCase, leaks, filesUnder,
  requestRecord, settle, bindingsOf, appUniqueName, defaultSpec, appHarness, guardsOver, recoveryRun, recoveryCase, restoreCase, lib, caseNorm,
};
