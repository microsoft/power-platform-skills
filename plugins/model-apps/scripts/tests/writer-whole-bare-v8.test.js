'use strict'; // @test area=build layer=unit kind=behaviour
// The whole writer in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) does what it
// does under Node. The sealed engine entry (engine/build/entry-pair.js over engine/build/writer/entry.js) runs a full declared spec —
// tables, columns, relationships, views, forms with a declared layout, a business rule, a process flow, a dashboard, the app with a
// theme, its sitemap, a command, a page and a security role — against memory writer ports, a fake service and the REAL engine defaults
// (the run settlements, the command-state observer, the provisioning, the theme run, the pass-through creates), each made inside the
// realm the run happens in. The service's calls in order (method and arguments), the result, the warnings and what the host halves
// were asked are compared as JSON text, since values cross realms.
//
// What crosses in from the host is host-made on purpose: the memory ports, the fake service, the plain configuration lease and the
// Node host halves that have no memory supplier yet (the publication barrier, the configuration and view-recovery defaults, the
// stable creates, the page backend) — and a recording double for the dashboard settlement, whose create journal and recovery
// workspace are host halves too. The realm's guarantee is that the engine's own code reaches no Node global: the mutant case plants
// a `process` read in one writer phase and the comparison must then fail.
//
// Two values must be realm-native, as on a host that is not Node: the spec (the theme validation checks the identity of what it
// reads) and a file's bytes (the pages part refuses bytes that are not its realm's Uint8Array).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('./helpers/memory-writer-ports.js');
const { makeSimpleMockSdk } = require('./helpers/mock-sdk.js');
const { withPageType } = require('./helpers/page-component-type.js');
const { fakeGenpage } = require('./helpers/fake-genpage.js');
const lease = require('./helpers/plain-configuration-lease.js');
const { redactOutput } = require('../lib/output-redaction.js');
const { nodeWriterDefaults: host } = require('../lib/sdk-build.js');

const ROOT = path.resolve(__dirname, '..', '..');
const ENV = 'https://contoso.crm.dynamics.com';
const ENTRIES = {
  pair: 'build/entry-pair.js',
  body: 'build/writer/entry.js',
  settle: 'build/run-settlements.js',
  provision: 'features/tables/entity-provision.js',
  observer: 'features/commands/command-state-run.js',
  creates: 'managed/creates-passthrough.js',
  theme: 'features/app/app-theme.js',
};
const id = (tail) => `dd000000-0000-4000-8000-${tail.padStart(12, '0')}`;
const THEME_DEFINITION = id('d1');
const THEME_RESOURCE = id('d2');
const THEME_SETTING = id('d3');
const SOLUTION_ID = id('5a1');
const SITEMAP_ID = id('5e0');

const nodeEngine = () => Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(path.join(ROOT, 'engine', rel))]));

// The dashboard settlement's plain publication, as a recording double: its real create journal and recovery workspace are host halves
// with no memory supplier yet. It claims nothing, recovers nothing and creates through the push it is handed, so the part's own
// requests still reach the service. The declared-dashboard members are not reached by this spec.
function dashboardDouble(events) {
  const note = (name, args) => events.push([`dashboardSettlement.${name}`, args.length]);
  const unused = (name) => () => { throw new Error(`the dashboard settlement double has no ${name}`); };
  return Object.freeze({
    openPlainDashboardPublication: (...open) => {
      note('openPlainDashboardPublication', open);
      return Object.freeze({
        recover: async (...a) => { note('recover', a); },
        outcomeFor: (...a) => { note('outcomeFor', a); return null; },
        claimed: () => false,
        older: () => false,
        create: async (dash, made, push) => { note('create', [dash, made]); await push(); return made; },
        leftover: (...a) => { note('leftover', a); return []; },
      });
    },
    withDashboardWorkspaceScope: unused('withDashboardWorkspaceScope'),
    boundCoordinator: unused('boundCoordinator'),
    settleDeclaredDashboard: unused('settleDeclaredDashboard'),
    publishDeclaredDashboard: unused('publishDeclaredDashboard'),
  });
}

// The fake service: the shared simple mock with GUID ids, plus what the app, sitemap, page, role and theme paths read back. The theme
// is stored as a draft by setAppTheme and goes live when the app is published, as the service does.
function fakeService() {
  const { sdk: base } = makeSimpleMockSdk({ guids: true });
  const apps = [];
  const members = [];
  let theme = null;
  const ok = (value) => ({ status: 200, body: { value } });
  const service = {
    ...base,
    associateRecords: async () => undefined,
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
    createPersonaRole: async (role) => ({ roleId: id('a1'), name: role.name, reused: false, appliedPrivileges: [], assignedTeams: [], assignedUsers: [] }),
    createArtifact: async (type, def) => { const made = await base.createArtifact(type, def); if (type === 'app') apps.push(made.id); return made; },
    queryRecords: async (entity, o = {}) => {
      if (['organization', 'solution', 'publisher'].includes(entity)) return base.queryRecords(entity, o);
      if (entity === 'appmodule') return apps.map((appId) => ({ appmoduleid: appId, appmoduleidunique: appId }));
      if (entity === 'appmodulecomponent') return [{ objectid: SITEMAP_ID, componenttype: 62 }];
      if (entity === 'sitemap') return /sitemapnameunique eq/.test(o.filter || '') ? [{ sitemapid: SITEMAP_ID }] : [{ sitemapxml: '<SiteMap><Area><Group></Group></Area></SiteMap>' }];
      return [];
    },
    dataverse: {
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
  const calls = [];
  const sdk = new Proxy(service, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args) => {
        calls.push([String(key), JSON.stringify(args, (_, x) => (typeof x === 'function' ? 'ƒ' : x))]);
        return value.apply(target, args);
      };
    },
  });
  return { sdk, calls };
}

// One run of the sealed engine entry. `engine` is the entries' exports in the realm under test; `Bytes` is that realm's Uint8Array.
async function run(engine, spec, Bytes) {
  const memory = createMemoryWriterPorts();
  const ports = Object.freeze({
    ...memory.ports,
    files: Object.freeze({ ...memory.ports.files, readBytes: (p) => { const read = memory.ports.files.readBytes(p); const out = new Bytes(read.length); out.set(read); return out; } }),
  });
  const { sdk, calls } = fakeService();
  const events = [];
  const { managedContract, formSettlement, workflowSettlement } = engine.settle.createRunSettlements({
    clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: redactOutput,
  });
  const defaults = Object.freeze({
    publicationBarrier: host.publicationBarrier,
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
    dashboardSettlement: dashboardDouble(events),
  });
  const themeRun = engine.theme.createAppThemeRun(Object.freeze({
    guarded: () => true,
    open: (client, descriptor, work) => {
      events.push(['themeReads.open', JSON.stringify(descriptor)]);
      return work({ definitions: new Map([['CustomThemeDefinition', THEME_DEFINITION]]), incomplete: false, writes: 0 }, client);
    },
  }));
  const pair = engine.pair.entriesOver(engine.body.runSdkBuild, { portsOf: () => ports, defaults }).createEngineEntry();
  const creates = Object.freeze({ run: engine.creates.createPassthroughCreates({ newId: memory.ports.entropy.uuid }).run });
  const ops = Object.freeze({
    configuration: lease.configuration,
    theme: Object.freeze({ open: (base) => { events.push(['theme.open', base]); return themeRun; } }),
  });
  const sealed = pair.seal(ops, { state: () => 'ready', sdk, provisionSdk: sdk, creates, bound: { configurationView: lease.configurationView } });
  memory.state.ports.files.mkdirp('/memory/app');
  memory.state.ports.files.writeAtomic('/memory/app/overview.tsx', 'export default function Overview() { return null; }\n');
  const warn = [];
  let result;
  try {
    result = await pair.run(spec, { apply: true, env: ENV, workspaceDir: '/memory/ws', appDir: '/memory/app', genpage: fakeGenpage(), warn: (m) => warn.push(String(m)) }, sealed);
  } catch (error) {
    // Stacks differ between realms; the name and message are the answer.
    result = { thrown: `${error && error.name}: ${error && error.message}` };
  }
  return { result, calls, events, warn, text: JSON.stringify([result, calls, warn, events]) };
}

function fullSpec() {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
  // The sample-data stage is not wired to the engine's data operations yet.
  delete spec.sampleData;
  spec.forms[2] = { entity: 'new_comment', type: 'main', name: 'Comment', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'Body', fields: ['new_body', 'new_author'] }] }] };
  spec.businessRules = [{ entity: 'new_ticket', name: 'Hide notes', conditions: [{ field: 'new_status', operator: 'ContainsData', dataType: 'OptionSet' }], actions: [{ type: 'SetVisibility', field: 'new_description', visible: false }] }];
  spec.businessProcessFlows = [{ name: 'Ticket flow', entity: 'new_ticket', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Due', field: 'new_duedate' }] }] }];
  spec.dashboards = [{ name: 'Support overview', tiles: [{ type: 'chart', chart: 'Tickets by Priority', view: 'Active Tickets' }] }];
  spec.commands = [{ entity: 'new_ticket', label: 'Escalate' }];
  spec.personas = [{ persona: 'Agent', jobs: [{ name: 'Work tickets', privileges: [{ entity: 'new_ticket', access: ['read', 'write'], scope: 'user' }] }] }];
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  spec.app.theme = { basePaletteColor: '#0F6CBD' };
  return spec;
}

async function bareRun(spec, options) {
  const bare = loadBare(ENTRIES, options);
  const realmSpec = vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(spec))})`, bare.context);
  return run(bare.exports, realmSpec, vm.runInContext('Uint8Array', bare.context));
}

test('the whole writer builds a full declared spec on Node and in a bare V8 context with the same requests and result', async () => {
  const spec = fullSpec();
  const onNode = await run(nodeEngine(), spec, Uint8Array);
  assert.equal(onNode.result.ok, true, JSON.stringify(onNode.result).slice(0, 800));
  const sent = new Set(onNode.calls.map(([method]) => method));
  for (const method of ['createSolution', 'createTable', 'createColumn', 'createRelationship', 'createArtifact', 'pushArtifact', 'addElement', 'setFormSecurityRoles', 'createWebResource', 'setAppTheme', 'publishArtifact', 'createPersonaRole']) {
    assert.ok(sent.has(method), `the full spec sends ${method}`);
  }
  assert.ok(onNode.result.created.pages.overview, 'the page was created');
  assert.ok(onNode.events.some(([what]) => what === 'dashboardSettlement.create'), 'the dashboard was created through its settlement');
  const inBare = await bareRun(spec);
  assert.equal(inBare.text, onNode.text);
});

test('the proof fails when a writer phase reaches a Node global', async () => {
  const spec = fullSpec();
  const onNode = await run(nodeEngine(), spec, Uint8Array);
  const phase = path.join(ROOT, 'engine', 'build', 'writer', 'commands.js');
  const anchor = 'async function commandsPhase(callInputs, attemptState) {';
  assert.ok(fs.readFileSync(phase, 'utf8').includes(anchor), 'the mutant anchor is still in the commands phase');
  const mutant = await bareRun(spec, { transform: (abs, source) => (abs === phase ? source.replace(anchor, `${anchor} void process.pid;`) : source) });
  assert.notEqual(mutant.text, onNode.text);
  assert.match(JSON.stringify(mutant.result), /process is not defined/);
});
