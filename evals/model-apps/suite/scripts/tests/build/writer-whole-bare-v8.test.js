'use strict'; // @test area=build layer=unit kind=behaviour
// The whole writer in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) does what it
// does under Node. The sealed engine entry (engine/build/entry-pair.js over engine/build/writer/entry.js) runs a full spec — tables,
// columns, relationships, views, forms with a declared layout, a business rule, a process flow, a keyed dashboard, the app with a
// theme, its sitemap, a command, a command state, a page and a security role, made at stable create identities — against memory
// writer ports, a fake service and the REAL defaults (the run settlements, the command-state observer, the provisioning, the theme
// run, the pass-through creates made inside the realm the run happens in; the dashboard settlement, the stable creates and the
// configuration guard as the Node host hands them). The service's calls in order — every SDK method, every `sdk.dataverse.*` call
// and every request of the command rows' client, with their arguments; bytes by the digest of their content — the result, the
// warnings and what the host halves were asked are compared as JSON text, since values cross realms.
//
// The declared settlements run in their own cases: a declared form, a declared rule, a declared process flow and the configuration
// kinds. Each one opens its binding groups over the memory binding store, as the command line opens them, and its settlement is
// reached and does the same in both realms — the record it leaves in that store byte for byte — up to the host half it stops at (what
// a host composes; each case says which). An apply that runs only the solution step builds without the view recovery
// and the configuration runtime, which it never calls (engine/build/writer/when-used.js), in both realms alike.
//
// What crosses in from the host is host-made on purpose: the memory ports, the fake service, the command rows' client, the plain
// configuration lease and the Node host halves that have no memory supplier yet (the publication barrier, the configuration and
// view-recovery defaults, the stable creates, the dashboard settlement, the page backend). The stable creates' own code is in
// engine/managed/ and is proven apart, over their Node store (managed-create-chain-bare-v8.test.js, stable-creates-bare-v8.test.js);
// here they still cross in as the Node host composes them, since their binding store and refusal companion have no memory supplier
// this run could hand the realm. The page backend's own logic (engine/features/app/genpage-backend.js) runs in a bare realm in
// genpage-backend-bare-v8.test.js; what it is handed — the vendored SDK and its compiler, the HTTP client, the workspace folder and
// the committed provenance files — is still Node's, so it is handed here as the Node host makes it. The realm's guarantee is that the engine's
// own code reaches no Node global: the mutant case plants a `process` read in one writer phase and the comparison must then fail.
// No path of the real disk but this file's own temp folder is named: the Node configuration guard reads the workspace folder it is
// handed.
//
// Two values must be realm-native, as on a host that is not Node: the spec (the theme validation checks the identity of what it
// reads) and a file's bytes (the pages part refuses bytes that are not its realm's Uint8Array).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { withPageType } = require('../helpers/page-component-type.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const lease = require('../helpers/plain-configuration-lease.js');
const { commandStateSendOnce } = require('../helpers/command-state-node-transport.js');
const { createCommandStateOrg, commandRow, APP_ID } = require('../helpers/command-state-org.js');
const { T, MD, ROW, API, HIDE } = require('../helpers/command-state-build-harness.js');
const { redactOutput } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeWriterDefaults: host } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { withRoles, idOf, ORG_OWNED } = require('../helpers/role-wire.js');

const ROOT = path.resolve(PLUGIN_ROOT);
const ENV = 'https://contoso.crm.dynamics.com';
const ENTRIES = {
  pair: 'build/entry-pair.js',
  body: 'build/writer/entry.js',
  settle: 'build/run-settlements.js',
  provision: 'features/tables/entity-provision.js',
  observer: 'features/commands/command-state-run.js',
  creates: 'managed/creates-passthrough.js',
  theme: 'features/app/app-theme.js',
  groups: 'build/writer/binding-groups.js',
};
const id = (tail) => `dd000000-0000-4000-8000-${tail.padStart(12, '0')}`;
const THEME_DEFINITION = id('d1');
const THEME_RESOURCE = id('d2');
const THEME_SETTING = id('d3');
const SOLUTION_ID = id('5a1');
const SITEMAP_ID = id('5e0');
const DASHBOARD_ID = id('da5');
const DASHBOARD = 'Support overview';
// The defaults whose members a case counts: each member, called, notes `<group>.<member>` before it forwards to the real one.
const COUNTED = ['managedContract', 'formSettlement', 'workflowSettlement', 'dashboardSettlement', 'stableCreates', 'configuration'];

const nodeEngine = () => Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(path.join(PLUGIN_ROOT, 'engine', rel))]));

// An argument list as JSON text: a function as `ƒ`, bytes of any realm (ArrayBuffer.isView reads a foreign view too) as the digest of
// their content, so two calls that send different bytes of one length differ.
const argText = (args) => JSON.stringify(args, (_, x) => {
  if (typeof x === 'function') return 'ƒ';
  if (ArrayBuffer.isView(x)) return `sha256:${crypto.createHash('sha256').update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)).digest('hex')}`;
  return x;
});

// Every function reached through `target`, at any depth (`sdk.dataverse.get` as well as `sdk.createTable`), notes its path and its
// arguments in `calls` before it runs. A nested object is wrapped once, so a part that keeps `sdk.dataverse` sees one object.
function recording(target, calls, prefix = '') {
  const wrapped = new Map();
  return new Proxy(target, {
    get(t, key) {
      const value = Reflect.get(t, key);
      const name = `${prefix}${String(key)}`;
      if (typeof value === 'function') {
        return (...args) => {
          calls.push([name, argText(args)]);
          return value.apply(t, args);
        };
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (!wrapped.has(key)) wrapped.set(key, recording(value, calls, `${name}.`));
        return wrapped.get(key);
      }
      return value;
    },
  });
}

// The environment's security roles for a persona: the role wire (helpers/role-wire.js) over the app module and each table the build creates,
// the plugin's own HTTP client over it, and the REAL vendored SDK over that client, whose transport view the grant boundary sends the
// persona's role through. Each request that reaches the wire is a call of the service's too. `read` answers `{ status, data }` for a Web
// API path, as the apply command's admission read does.
function roleClient(calls) {
  const wire = { log: [], request: async () => ({ statusCode: 404, headers: {}, body: '' }) };
  const roles = withRoles(wire);
  roles.table('appmodule', ORG_OWNED);
  const served = wire.request;
  const request = (req) => { calls.push(['role-wire', argText([req.method, req.url, req.body === undefined ? null : String(req.body)])]); return served(req); };
  const client = createAzHttpClient(ENV, { getToken: () => 'test-token-0123456789-abcdefghij', request, sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('writer-whole-roles-')), instanceUrl: ENV, httpClient: client, languageCode: 1033 });
  const read = async (apiPath) => { const answer = await client.get(`${ENV}/api/data/v9.0/${apiPath}`); return { status: answer.status, data: answer.body }; };
  return { sdk, read, roles };
}

// The fake service: the shared simple mock with GUID ids, plus what the app, sitemap, page, role and theme paths read back, and a
// dashboard of the spec's name that is already there (so the real dashboard settlement reuses it: its create journal is a host half
// that refuses a create through this ungated service). The theme is stored as a draft by setAppTheme and goes live when the app is
// published, as the service does.
function fakeService(calls, roleEnv) {
  const { sdk: base } = makeSimpleMockSdk({ guids: true });
  const apps = [];
  const members = [];
  let theme = null;
  const ok = (value) => ({ status: 200, body: { value } });
  const service = {
    ...base,
    associateRecords: async () => undefined,
    diffArtifact: async () => ({ changes: [] }),
    resolveArtifact: async (kind, identity) => (kind === 'dashboard' ? [{ id: DASHBOARD_ID, name: DASHBOARD }] : base.resolveArtifact(kind, identity)),
    getSolution: async (name) => ({ solutionId: SOLUTION_ID, uniqueName: name }),
    addSolutionComponent: async (o) => { if (o.componentType === 61 || o.componentType === 10900) members.push({ objectid: o.componentId, componenttype: o.componentType }); },
    publishArtifact: async (type, artifactId) => {
      if (type === 'app' && theme) theme = { ...theme, row: { state: 'published', latestValue: 'new_theme' }, resolved: theme.afterPublish, pendingPublish: false };
      return base.publishArtifact(type, artifactId);
    },
    getAppTheme: async () => theme || { row: { latestValue: null }, afterPublish: null, pendingPublish: false },
    setAppTheme: async (appId, declared) => {
      theme = { row: { state: 'draft', latestValue: 'new_theme' }, afterPublish: { source: 'app', exact: true, theme: declared }, resolved: null, pendingPublish: true };
      return { appId, outcome: 'created', webResource: { id: THEME_RESOURCE, name: 'new_theme' }, published: false, resolved: null, rowState: 'draft', pendingPublish: true, pendingReasons: [], superseded: [], solutionComponentsAdded: [], warnings: [] };
    },
    // A table the build creates exists on the role wire from then on (admission found it absent), and is acknowledged with its
    // MetadataId, as the service does: the one the wire's table reads answer, so the grant boundary finds the table it is about to grant
    // on to be the one this run created.
    createTable: async (o) => {
      const made = await base.createTable(o);
      roleEnv.roles.table(made.logicalName);
      return { ...made, metadataId: idOf(`table:${made.logicalName}`) };
    },
    // The persona's role is made through a view of the SDK's own HTTP client (engine/build/writer/grant-boundary.js): the REAL vendored
    // SDK's view, over the role wire (helpers/role-wire.js), as the compat SDK hands one. Every request it sends is a call of the service.
    withTransport: (wrap) => roleEnv.sdk.withTransport(wrap),
    // A form made at a stable identity keeps the id it was created with, as the service does (the shared mock mints its own).
    createArtifact: async (type, def) => {
      if (type === 'form' && def && def.id) {
        const art = Object.assign(await base.fetchArtifact('form', def.id), { name: def.name, entityLogicalName: def.entityLogicalName, formType: def.formType, status: def.status });
        return JSON.parse(JSON.stringify(art));
      }
      const made = await base.createArtifact(type, def); if (type === 'app') apps.push(made.id); return made; },
    queryRecords: async (entity, o = {}) => {
      if (['organization', 'solution', 'publisher'].includes(entity)) return base.queryRecords(entity, o);
      if (entity === 'appmodule') return apps.map((appId) => ({ appmoduleid: appId, appmoduleidunique: appId }));
      if (entity === 'appmodulecomponent') return [{ objectid: SITEMAP_ID, componenttype: 62 }];
      if (entity === 'sitemap') return /sitemapnameunique eq/.test(o.filter || '') ? [{ sitemapid: SITEMAP_ID }] : [{ sitemapxml: '<SiteMap><Area><Group></Group></Area></SiteMap>' }];
      return [];
    },
    dataverse: {
      apiUrl: (p) => `${API}${p}`,
      post: async () => ({ status: 204, headers: {}, body: null }),
      get: withPageType(async (url) => {
        if (url.startsWith('/appmodules/')) return ok(apps.map((appId) => ({ appmoduleid: appId, appmoduleidunique: appId, uniquename: 'new_supportdesk', componentstate: 0 })));
        if (url.startsWith("/EntityDefinitions(LogicalName='appsetting')/Keys")) return ok([{ LogicalName: 'k', EntityKeyIndexStatus: 'Active', KeyAttributes: ['componentstate', 'overwritetime', 'parentappmoduleid', 'settingdefinitionid'] }]);
        if (url.startsWith('/webresourceset?') && theme) return ok([{ webresourceid: THEME_RESOURCE, name: 'new_theme', webresourcetype: 4 }]);
        if (url.startsWith('/settingdefinitions?')) return ok([{ settingdefinitionid: THEME_DEFINITION, uniquename: 'CustomThemeDefinition', displayname: 'Theme' }]);
        if (url.startsWith('/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') && theme) return ok([{ appsettingid: THEME_SETTING, value: 'new_theme', componentstate: 1 }]);
        if (url.startsWith('/appsettings')) return ok([]);
        if (url.startsWith('/solutioncomponentdefinitions?')) return ok([{ solutioncomponenttype: 10900, primaryentityname: 'appsetting' }]);
        if (url.startsWith('/solutioncomponents?')) return ok(members);
        if (url.startsWith('/sitemaps/')) return ok([]);
        return { status: 404, body: null };
      }),
    },
  };
  return recording(service, calls);
}

// The counted defaults: each member of a COUNTED group, and the view recovery, notes its call in `events` and forwards to the real one.
function counted(defaults, events) {
  const out = { ...defaults };
  for (const group of COUNTED) {
    const real = defaults[group];
    out[group] = Object.freeze(Object.fromEntries(Object.keys(real).map((member) => [member, (...args) => {
      events.push(['reach', `${group}.${member}`]);
      return real[member](...args);
    }])));
  }
  out.viewRecovery = () => { events.push(['reach', 'viewRecovery']); return defaults.viewRecovery(); };
  return out;
}

// One run of the sealed engine entry. `engine` is the entries' exports in the realm under test; `Bytes` is that realm's Uint8Array.
// `declared` adds what a declared rule or flow and a declared form ask of the lease: its workflow port, bound (engine/managed/
// workflow-port-bind.js), and a managed runner — a double of the host's managed lifecycle (engine/build/managed-lifecycle.js, composed
// by scripts/host/build-root-leases.js) that runs the attempt on the realm's own contract over the binding groups the case opened, as
// the lifecycle hands the attempt the store the build latched (none of its dispatch owner or keyed facet). `omit`
// names defaults the host leaves out (`group` or `group.member`); `phases` limits an apply to those.
async function run(engine, spec, Bytes, { declared = false, omit = [], phases, approvals } = {}) {
  const memory = createMemoryWriterPorts();
  const calls = [];
  const roles = roleClient(calls);
  const ports = Object.freeze({
    ...memory.ports,
    files: Object.freeze({ ...memory.ports.files, readBytes: (p) => { const read = memory.ports.files.readBytes(p); const out = new Bytes(read.length); out.set(read); return out; } }),
  });
  const sdk = fakeService(calls, roles);
  const events = [];
  // A declared case's barrier is made here, once: the attempt's (the maker below answers it) and the one its binding groups open over.
  const barrier = declared ? host.publicationBarrier() : null;
  const settlements = engine.settle.createRunSettlements({
    clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: redactOutput,
  });
  const { managedContract, formSettlement, workflowSettlement } = settlements;
  const all = counted({
    publicationBarrier: declared ? () => barrier : host.publicationBarrier,
    commandStateObserver: engine.observer.createCommandStatePublicationObserver,
    managedContract,
    formSettlement,
    workflowSettlement,
    provisioning: Object.freeze({ provisionSolution: engine.provision.provisionSolution }),
    configuration: host.configuration,
    viewRecovery: host.viewRecovery,
    stableCreates: host.stableCreates,
    themeRun: host.themeRun,
    genpageSdk: host.genpageSdk,
    dashboardSettlement: host.dashboardSettlement,
  }, events);
  for (const name of omit) {
    const [group, member] = name.split('.');
    if (member) all[group] = Object.freeze(Object.fromEntries(Object.entries(all[group]).filter(([k]) => k !== member)));
    else delete all[group];
  }
  const defaults = Object.freeze(all);
  const themeRun = engine.theme.createAppThemeRun(Object.freeze({
    guarded: () => true,
    open: (client, descriptor, work) => {
      events.push(['themeReads.open', JSON.stringify(descriptor)]);
      return work({ definitions: new Map([['CustomThemeDefinition', THEME_DEFINITION]]), incomplete: false, writes: 0 }, client);
    },
  }));
  // A spec that grants opens its pair over the role wire's reads, as the apply command opens it over the environment it writes to
  // (engine/build/apply-run.js): the pair admits over that, and never over what a call hands it.
  const binding = (spec.personas || []).length ? { environment: ENV, read: roles.read, callerId: async () => (await roles.read('WhoAmI')).data.UserId, approved: [] } : undefined;
  const pair = engine.pair.entriesOver(engine.body.runSdkBuild, { portsOf: () => ports, defaults }).createEngineEntry(binding);
  const creates = Object.freeze({ run: engine.creates.createPassthroughCreates({ newId: memory.ports.entropy.uuid }).run });
  const ops = Object.freeze({
    configuration: lease.configuration,
    theme: Object.freeze({ open: (base) => { events.push(['theme.open', base]); return themeRun; } }),
    ...(declared ? { workflow: Object.freeze({ bindStore: () => { events.push(['workflow.bindStore']); return true; } }) } : {}),
  });
  // A declared case opens its binding groups as the command line does (scripts/build-model-app.js: once, before the attempt, over the
  // run's publication barrier) through the realm's own opener over the memory binding store, and hands them in; the runner hands the
  // attempt that store, as the lifecycle hands the one the build latched.
  const workspaceDir = makeTempDir('writer-whole-');
  const bindingGroups = declared
    ? engine.groups.createBindingGroupOpeners(ports).openBuildBindingGroups(spec, { apply: true, env: ENV, workspaceDir, appDir: '/memory/app', barrier, ports })
    : null;
  const runners = (base) => (args) => {
    events.push(['runner', base]);
    return settlements.made().contract.runManagedFeature({ ...args, store: bindingGroups.store });
  };
  const bound = { configurationView: lease.configurationView, ...(declared ? { runners } : {}) };
  // The command rows, read and written through the plugin's own HTTP client over an in-memory org (helpers/command-state-org.js), handed
  // as the lease's client is (scripts/host/engine-build-deps.js); each of its requests is a call of the service's too.
  const org = createCommandStateOrg({ writable: true, apps: [{ appmoduleid: APP_ID, uniquename: 'new_supportdesk' }], tables: { [T]: { metadataId: MD } }, rows: [commandRow(ROW, T, MD)] });
  const request = (req) => { calls.push(['command-rows', argText([req.method, req.url, req.body === undefined ? null : req.body])]); return org.request(req); };
  const commandStateClient = createAzHttpClient(ENV, { getToken: () => 'test-token', request, sleep: async () => {}, sendOnce: commandStateSendOnce });
  const sealed = pair.seal(ops, { state: () => 'ready', sdk, provisionSdk: sdk, creates, bound });
  memory.state.ports.files.mkdirp('/memory/app');
  memory.state.ports.files.writeAtomic('/memory/app/overview.tsx', 'export default function Overview() { return null; }\n');
  const warn = [];
  let result;
  let approvalDisplay;
  // A spec that grants is admitted first, through the pair's own admission over the role wire's reads, as the apply command admits it
  // (engine/build/apply-run.js): the build is handed only the pair's handle.
  let admission = {};
  if ((spec.personas || []).length) {
    const answer = await pair.admit(spec, { brand: {} });
    assert.ok(answer.handle, JSON.stringify(answer.refusal));
    admission = { grantAdmission: answer.handle };
  }
  try {
    result = await pair.run(spec, { ...admission, apply: true, publish: true, env: ENV, workspaceDir, appDir: '/memory/app', genpage: fakeGenpage(), commandStateClient, warn: (m) => warn.push(String(m)), ...(phases ? { phases } : {}), ...(declared ? { bindingGroups } : {}), ...(approvals ? { commandStateApprovals: approvals } : {}) }, sealed);
  } catch (error) {
    // Stacks differ between realms; the name and message are the answer.
    result = { thrown: `${error && error.name}: ${error && error.message}` };
    approvalDisplay = error && error.approvalDisplay;
  }
  // The binding record a declared case leaves in the memory store, as its text: the same bytes in both realms.
  let record = null;
  if (declared) {
    const file = memory.bindings.fileOf({ workspaceDir, environment: ENV, appUniqueName: spec.app.uniqueName, solutionUniqueName: spec.solution.uniqueName });
    try { record = memory.state.ports.files.readText(file); } catch { record = null; }
  }
  const reached = [...new Set(events.filter(([what]) => what === 'reach').map(([, member]) => member))];
  // The workspace folder is a fresh temp folder per run: its name is not part of the answer. Nor is a configuration create unit's id: the
  // Node configuration runtime (a host half handed across) mints it from the process's own entropy.
  const text = JSON.stringify([result, calls, warn, events, record]).split(JSON.stringify(workspaceDir).slice(1, -1)).join('<ws>')
    .replace(/\(unit [0-9a-f-]{36},/g, '(unit <unit>,');
  return { result, calls, events, warn, reached, text, approvalDisplay, record };
}

// The command state's approvals, as a maker passes back what the build printed: the first build halts command-state-approval-required
// before it writes anything and carries the exact --authorize tokens on the halt (command-state-run.js withApprovalDisplay); the row's
// token, and the table publish's.
async function approvalsFor(spec, extra) {
  const { approvalDisplay } = await run(nodeEngine(), spec, Uint8Array, extra);
  const tokens = [...String(approvalDisplay).matchAll(/--authorize ((?:overwrite|publish):\S+)/g)].map((m) => m[1]);
  assert.equal(tokens.length, 2, String(approvalDisplay));
  return { rows: new Set(tokens.filter((t) => t.startsWith('overwrite:'))), tables: new Set(tokens.filter((t) => t.startsWith('publish:'))) };
}

function fullSpec() {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
  // The sample-data stage is not wired to the engine's data operations yet.
  delete spec.sampleData;
  spec.minimumPluginVersion = '2.24.0';
  spec.app.uniqueName = 'new_supportdesk';
  spec.createIdentity = 'stable-v1';
  spec.forms[2] = { entity: 'new_comment', type: 'main', name: 'Comment', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'Body', fields: ['new_body', 'new_author'] }] }] };
  spec.businessRules = [{ entity: 'new_ticket', name: 'Hide notes', conditions: [{ field: 'new_status', operator: 'ContainsData', dataType: 'OptionSet' }], actions: [{ type: 'SetVisibility', field: 'new_description', visible: false }] }];
  spec.businessProcessFlows = [{ name: 'Ticket flow', entity: 'new_ticket', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Due', field: 'new_duedate' }] }] }];
  spec.dashboards = [{ key: 'overview', name: DASHBOARD, tiles: [{ type: 'chart', chart: 'Tickets by Priority', view: 'Active Tickets' }] }];
  // A new command bar on a table other than the command state's: a build does not create one where it edits an existing button.
  spec.commands = [{ entity: 'new_comment', label: 'Escalate' }];
  spec.commandStates = [HIDE];
  // A persona: admitted first, and its role sent through the real SDK's view of its own HTTP client (roleClient). Its table is made in the
  // same run, so its grant needs no key.
  spec.personas = [{ persona: 'Agent', jobs: [{ name: 'Work tickets', privileges: [{ entity: 'new_ticket', access: ['read', 'write'], scope: 'user' }] }] }];
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  spec.app.theme = { basePaletteColor: '#0F6CBD' };
  return spec;
}

async function bareRun(spec, options, extra) {
  const bare = loadBare(ENTRIES, options);
  const realmSpec = vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(spec))})`, bare.context);
  // The approvals are the realm's own Sets, as the spec is: a host reads them with its own Set.
  const approvals = extra && extra.approvals
    ? vm.runInContext('(rows, tables) => ({ rows: new Set(rows), tables: new Set(tables) })', bare.context)([...extra.approvals.rows], [...extra.approvals.tables])
    : undefined;
  return run(bare.exports, realmSpec, vm.runInContext('Uint8Array', bare.context), { ...extra, ...(approvals ? { approvals } : {}) });
}

test('the whole writer builds a full spec on Node and in a bare V8 context with the same requests and result', async () => {
  const spec = fullSpec();
  const extra = { approvals: await approvalsFor(spec) };
  const onNode = await run(nodeEngine(), spec, Uint8Array, extra);
  assert.equal(onNode.result.ok, true, JSON.stringify(onNode.result).slice(0, 800));
  const sent = new Set(onNode.calls.map(([method]) => method));
  for (const method of ['createSolution', 'createTable', 'createColumn', 'createRelationship', 'createArtifact', 'pushArtifact', 'addElement', 'setFormSecurityRoles', 'createWebResource', 'setAppTheme', 'publishArtifact', 'withTransport', 'resolveArtifact', 'dataverse.get', 'command-rows']) {
    assert.ok(sent.has(method), `the full spec sends ${method}`);
  }
  assert.ok(onNode.result.created.pages.overview, 'the page was created');
  // The persona's role was created and given its privileges, through the view the grant boundary checked.
  const roleWrites = onNode.calls.filter(([what, text]) => what === 'role-wire' && !text.startsWith('["GET"')).map(([, text]) => JSON.parse(text).slice(0, 2).join(' ').replace(ENV, ''));
  assert.deepEqual(roleWrites.map((w) => w.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')), ['POST /api/data/v9.0/roles', 'POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
  assert.ok(onNode.result.created.roles && Object.keys(onNode.result.created.roles).length, JSON.stringify(onNode.result.created.roles));
  for (const member of ['configuration.assertCreatesClear', 'configuration.sweepPendingConfiguration', 'stableCreates.createStableCreates', 'managedContract.createManagedTablePublisher', 'dashboardSettlement.openPlainDashboardPublication']) {
    assert.ok(onNode.reached.includes(member), `the run reached ${member}: ${onNode.reached}`);
  }
  const inBare = await bareRun(spec, undefined, extra);
  assert.equal(inBare.text, onNode.text);
});

// Each declared settlement is reached and answers alike in both realms, over the memory binding store (the record it leaves, byte for
// byte, is part of the answer). Where it stops is past the store, at what the service double does not model: a declared form's saved
// form XML (the proof reads the saved systemform; on the command line the vendored maker SDK's push writes it), a declared rule's or
// flow's prepared push (the maker SDK's, over its Node workspace storage; then the lease's managed lifecycle facet, composed by
// engine/build/apply-lease-ports.js), the configuration create context (the Node configuration runtime). `stored` is what the record
// must hold: the form's attempt, marked sending before its create; a rule or flow prepares none before that push.
const DECLARED = {
  'a declared form': { reach: 'formSettlement.reconcileDeclaredForm', declare: (s) => { s.forms[2].reconcile = 'declared'; }, stop: /declared form "new_comment\/main\/comment": managed-publication-unverified — the saved systemform [0-9a-f-]{36} could not be read \(status 404\)/, stored: { family: 'form', key: 'new_comment/main/comment', phase: 'sending' } },
  'a declared business rule': { reach: 'workflowSettlement.settleDeclaredRule', declare: (s) => { Object.assign(s.businessRules[0], { reconcile: 'declared', conditions: [{ ...s.businessRules[0].conditions[0], key: 'has-status' }], actions: [{ ...s.businessRules[0].actions[0], key: 'hide-description' }] }); }, stop: /declared business rule "Hide notes" on new_ticket: managed-not-settled — sdk\.preparePush is not a function/ },
  'a declared process flow': { reach: 'workflowSettlement.settleDeclaredBpf', declare: (s) => { Object.assign(s.businessProcessFlows[0], { reconcile: 'declared', stages: [{ ...s.businessProcessFlows[0].stages[0], key: 'triage', steps: [{ ...s.businessProcessFlows[0].stages[0].steps[0], key: 'due' }] }] }); }, stop: /declared business process flow "Ticket flow" on new_ticket: managed-not-settled — sdk\.preparePush is not a function/ },
  'the configuration kinds': { reach: 'configuration.createConfigurationRuntime', declare: (s) => { s.environmentVariables = [{ schemaName: 'new_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://api.contoso.com' }]; }, stop: /environmentVariable new_ApiBase \(configuration-create-pending\)/ },
};
for (const [name, { reach, declare, stop, stored }] of Object.entries(DECLARED)) {
  test(`${name}: its settlement runs inside the realm as on Node over the memory binding store, up to the host half it needs`, async () => {
    const spec = fullSpec();
    declare(spec);
    const extra = { declared: true, approvals: await approvalsFor(spec, { declared: true }) };
    const onNode = await run(nodeEngine(), spec, Uint8Array, extra);
    assert.ok(onNode.reached.includes(reach), `the run reached ${reach}: ${onNode.reached}`);
    assert.match(String(onNode.result.thrown), stop);
    if (stored) {
      const attempt = JSON.parse(onNode.record).attempts.find((a) => a.family === stored.family && a.key === stored.key);
      assert.equal(attempt && attempt.phase, stored.phase, onNode.record);
    }
    const inBare = await bareRun(spec, undefined, extra);
    assert.equal(inBare.record, onNode.record);
    assert.equal(inBare.text, onNode.text);
  });
}
test('an apply of the solution step alone builds without the view recovery and the configuration runtime, in both realms alike', async () => {
  const spec = fullSpec();
  // Command states are applied only by a full build.
  delete spec.commandStates;
  const extra = { omit: ['viewRecovery', 'configuration.createConfigurationRuntime', 'configuration.protectedConfigurationFor'], phases: ['solution'] };
  const onNode = await run(nodeEngine(), spec, Uint8Array, extra);
  assert.equal(onNode.result.ok, true, JSON.stringify(onNode.result).slice(0, 800));
  assert.deepEqual(onNode.calls.map(([method]) => method).filter((m) => /^create/.test(m)), ['createSolution']);
  const inBare = await bareRun(spec, undefined, extra);
  assert.equal(inBare.text, onNode.text);
});

test('the proof fails when a writer phase reaches a Node global', async () => {
  const spec = fullSpec();
  const extra = { approvals: await approvalsFor(spec) };
  const onNode = await run(nodeEngine(), spec, Uint8Array, extra);
  const phase = path.join(ROOT, 'engine', 'build', 'writer', 'commands.js');
  const anchor = 'async function commandsPhase(callInputs, attemptState) {';
  assert.ok(fs.readFileSync(phase, 'utf8').includes(anchor), 'the mutant anchor is still in the commands phase');
  const mutant = await bareRun(spec, { transform: (abs, source) => (abs === phase ? source.replace(anchor, `${anchor} void process.pid;`) : source) }, extra);
  assert.notEqual(mutant.text, onNode.text);
  assert.match(JSON.stringify(mutant.result), /process is not defined/);
});
