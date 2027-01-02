'use strict'; // @test area=engine-core layer=unit kind=behaviour
// Result completeness on the REAL answers. For every registered operation and each materially different branch of its producers, the
// final raw answer the operation hands the engine — what op.run returned, before any projection — is held to the operation's declared
// result schema (engine/contract/result-schema.js `undeclared`). Under safe diagnostics the projection emits only declared fields, so a
// producer that answers a field its schema does not declare would lose it silently on a hosted run; this test makes that red instead.
//
// Each branch is observed twice, because an operation may answer differently per mode (spec.render projects the environment's evidence
// before it draws the document under safe diagnostics):
//   - 'full', through the engine: with no token source nothing is scrubbed, so the envelope's `result` is the operation's own answer;
//   - 'safe', by running the registered operation directly with `safe: true`, over the engine's own snapshot and copy — its raw answer
//     is never shown by the envelope, which is the point.
// The producers are the real ones wherever the branch is theirs (the authoring operations' are the engine's own): the validator, the
// guardrails (and lint's early return for an unknown profile), the three renderers and the document's gaps, the dry run of scripts/host/sdk-build.js, the push preview of
// scripts/host/push-preview.js with nothing to preview (its fixed disclaimer), verify-spec.js over an environment that holds nothing, and
// verify-model-app.js's component inspection — its note when there are no controls, and its failure answer (`summary: null`) — and
// the engine's own read for app.read, over the command line's recorded download.

const test = require('node:test');
const assert = require('node:assert/strict');

const { CAPABILITIES, CODES } = require('../../../../../../plugins/model-apps/engine/index.js');
// The answers are proved under hosting through app.plan or app.verify, which the registered hosting profile has 'later' (engine/tests/
// hosted-scope.test.js pins that refusal): here `profile: 'hosting'` names that profile with those cells on (engine/tests/helpers/registered-engine.js).
const createEngine = require('../../../engine/tests/helpers/registered-engine.js').deploymentEngine();
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { undeclared } = require('../../../../../../plugins/model-apps/engine/contract/result-schema.js');
const { snapshot } = require('../../../../../../plugins/model-apps/engine/snapshot.js');
const { readServices } = require('../../../../../../plugins/model-apps/engine/services.js');
const PROFILES = require('../../../../../../plugins/model-apps/engine/profiles/index.js');
const { runSdkBuild, appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { facts, pluginVersion } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { runPushPreview, DISCLAIMER } = require('../../../../../../plugins/model-apps/scripts/host/push-preview.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { memoryVerifyEnvironment } = require('../../../engine/tests/helpers/verify-environment.js');
const { membershipSpec } = require('../helpers/app-membership-sdk.js');
const { planFiles } = require('../../../engine/tests/helpers/plan-files.js');
const { applyPorts } = require('../../../engine/tests/helpers/apply-files.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { securedApp, recordDownload, hostAnswering, runInNode } = require('../helpers/app-read-replay.js');
const { recordPlan, runPlanInNode } = require('../helpers/teardown-plan-replay.js');
const { teardownOpCase } = require('../../../engine/tests/helpers/teardown-op-vectors.js');
const { dataFixVerbCase } = require('../../../engine/tests/helpers/data-fix-op-vectors.js');
const { sampleDataCase } = require('../../../engine/tests/helpers/sample-data-op-vectors.js');
const { settingsWorld } = require('../../../engine/tests/helpers/solution-settings-vectors.js');
const { registeredRecoveryHost } = require('../../../../../../plugins/model-apps/scripts/host/configuration-recovery-node.js');
// The recovery command line registers its host as it loads: load it (once) before asking for that host.
const recoveryHostNow = () => { require('../../../../../../plugins/model-apps/scripts/configuration-recovery.js'); return registeredRecoveryHost(); };

const ENV = 'https://contoso.crm.dynamics.com';
const failingSdk = () => new Proxy({}, {
  get(target, key) {
    // A double without the SDK's request port: the engine sends its requests through its `dataverse`, as a facade's raw client.
    if (key === 'then' || key === Symbol.for('power-platform-skills.model-apps.dataverse-request-port')) return undefined;
    if (key === 'dataverse') return failingSdk();
    return async () => { throw new Error('the read failed'); };
  },
});
// An environment that holds nothing: every lookup answers "not found", so every check verify-spec.js makes reports a missing artifact.
const emptySdk = () => ({ findTables: async () => [], findColumns: async () => [], queryRecords: async () => [], dataverse: { get: async () => ({ status: 404, body: null }) } });
// The push preview's own test seam (push-preview.js preparePushPreview `deps.makerSdk`): a throwaway SDK that initialises and holds nothing.
const inertMakerSdk = { makerSdk: { createNodeWorkspaceStorage: () => ({}), createMakerSdk: () => ({ initWorkspace: async () => {}, dispose() {} }) } };
const refusingClient = { get: async () => { throw new Error('nothing is read for an empty preview'); } };

// The authoring operations run in the engine and take nothing from a port; the engine is given the services the Node host gives it.
const services = { url: createNodeUrl(), facts: { pluginVersion: pluginVersion() } };
const dryRun = (spec, opts) => runSdkBuild(spec, { sdk: failingSdk(), apply: false, phases: ['data-model', 'app-shell'], emit: () => {}, warn: () => {}, ...opts });
// A spec verification accepts, with one command control to inspect.
const validCommand = () => ({ ...membershipSpec(), webResources: [{ name: 'contoso_/approve.js', type: 'js', content: 'function approve() {}' }], commands: [{ entity: 'contoso_item', label: 'Approve', location: 'MainTab', library: 'contoso_/approve.js', function: 'approve' }] });
// The run is the engine's own (engine/verify/verify-run.js) over memory members: the comparison is the real pass over an environment that holds
// nothing, and the inspection, when asked for, runs with the session's SDK: sdk, or one whose inspection answers nothing it can read, so a
// spec with a command control cannot be inspected at all.
const verifyPorts = (sdk = { inspectArtifact: async () => null }) => ({
  files: {},
  environment: memoryVerifyEnvironment({
    openSession: async () => ({ sdk, dispose() {} }),
    verifySpec: async (spec) => verifySpec(spec, readerFor(emptySdk(), appUniqueName(spec))),
  }),
});

// Each branch: the operation, the request input, the ports, and what the branch must show of the answer (so a case cannot pass by
// answering something else).
const BRANCHES = [
  { op: 'spec.validate', label: 'a valid spec', input: { spec: membershipSpec() }, ports: () => ({}), shows: (r) => r.ok === true },
  { op: 'spec.validate', label: 'an invalid spec', input: { spec: { schemaVersion: 2, entities: [{}] } }, ports: () => ({}), shows: (r) => r.ok === false && r.errors.length > 0 },
  { op: 'spec.lint', label: 'a valid spec', input: { spec: membershipSpec() }, ports: () => ({}), shows: (r) => typeof r.schemaVersion !== 'undefined' || r.ok !== undefined },
  { op: 'spec.lint', label: 'an invalid spec', input: { spec: { schemaVersion: 2, entities: [{}] } }, ports: () => ({}), shows: (r) => r.ok === false },
  { op: 'spec.lint', label: "lint's early return for an unknown profile", input: { spec: membershipSpec(), profile: 'nope' }, ports: () => ({}), shows: (r) => r.ok === false && r.profile === 'nope' && !('schemaVersion' in r) },
  { op: 'spec.render', label: 'the app view', input: { view: 'app', spec: membershipSpec() }, ports: () => ({}), shows: (r) => r.view === 'app' && typeof r.text === 'string' },
  { op: 'spec.render', label: 'the form view', input: { view: 'form', spec: membershipSpec() }, ports: () => ({}), shows: (r) => r.view === 'form' && typeof r.text === 'string' },
  { op: 'spec.render', label: 'the composed document, offline', input: { view: 'doc', spec: membershipSpec() }, ports: () => ({}), shows: (r) => r.view === 'doc' && typeof r.markdown === 'string' && Array.isArray(r.gaps) },
  {
    op: 'spec.render',
    label: 'the composed document, with an unreadable read',
    input: { view: 'doc', spec: membershipSpec(), envUrl: ENV },
    ports: () => ({ environment: { readAppAccess: async (url, spec) => ({ state: 'unreadable', appUnique: appUniqueName(spec), reason: 'the service said no' }) } }),
    shows: (r) => r.view === 'doc' && /could not be read/.test(r.markdown),
  },
  {
    op: 'app.plan',
    label: 'a live dry run whose reads fail',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: {} },
    ports: () => ({ files: planFiles({ build: ({ spec }) => dryRun(spec) }), environment: {} }),
    shows: (r) => r.payload.livePlan === true && r.payload.planItems.some((p) => p.state === 'unknown'),
  },
  {
    op: 'app.plan',
    label: 'an offline dry run',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { livePlan: false } },
    ports: () => ({ files: planFiles({ build: ({ spec, opts }) => dryRun(spec, { livePlan: opts.livePlan }) }) }),
    shows: (r) => r.payload.livePlan === false,
  },
  {
    // The dry run hands its push preview on as runPushPreview answered it (sdk-build.js); here the preview is the real one with nothing
    // to preview, so its answer is the fixed shape every preview has, the disclaimer included.
    op: 'app.plan',
    label: 'a dry run with the real, empty push preview',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { previewPush: true } },
    ports: () => ({
      files: planFiles({
        build: async ({ spec }) => ({ ...await dryRun(spec), pushPreview: await runPushPreview({ env: ENV, httpClient: refusingClient, items: [], deps: inertMakerSdk }) }),
      }),
      environment: {},
    }),
    shows: (r) => r.payload.pushPreview.disclaimer === DISCLAIMER && r.payload.pushPreview.ok === true,
  },
  // app.build's own answers: the sign-in check's refusal (runApplyCommand's), and the build's and the changed-only flow's, which are
  // the host's ports and answered in memory (engine/tests/helpers/apply-files.js).
  {
    op: 'app.build',
    label: 'an apply the sign-in check refuses',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { apply: true } },
    ports: () => { const { files, environment } = applyPorts(); return { files, environment: { ...environment, preflightAuth: async () => ({ ok: false, error: 'signed in as someone else' }) } }; },
    shows: (r) => r.ok === false && r.payload.ok === false && typeof r.payload.error === 'string',
  },
  {
    op: 'app.build',
    label: 'an apply the build answers, verified',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { apply: true, verify: true } },
    ports: () => { const { files, environment } = applyPorts({ build: () => ({ ok: true, errors: [], warnings: ['a warning'], verify: { ok: true, present: 2, total: 2, missing: [] } }) }); return { files, environment }; },
    shows: (r) => r.ok === true && r.payload.verify.ok === true,
  },
  {
    op: 'app.build',
    label: 'a changed-only apply of the spec the workspace last applied',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', changedOnly: true, options: { apply: true } },
    ports: () => { const { files, environment } = applyPorts({ workspace: new Map([['snapshot', JSON.stringify(membershipSpec())]]) }); return { files, environment }; },
    shows: (r) => r.ok === true && r.payload.changedOnly.decision === 'noop',
  },
  {
    op: 'app.verify',
    label: 'a report over an environment that holds nothing',
    input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' },
    ports: () => verifyPorts(),
    shows: (r) => r.report.ok === false && r.report.checks.length > 0 && r.components === undefined,
  },
  {
    op: 'app.verify',
    label: 'a component inspection with no controls to inspect',
    input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w', inspectComponents: true },
    ports: () => verifyPorts(),
    shows: (r) => r.components.ok === true && typeof r.components.note === 'string',
  },
  {
    op: 'app.verify',
    label: 'a component inspection that could not run',
    input: { spec: validCommand(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w', inspectComponents: true },
    ports: () => verifyPorts(),
    shows: (r) => r.components.ok === false && r.components.summary === null && r.components.problems.length === 1,
  },
];

// app.read is NATIVE (engine/operations/app-read.js): its producer is the engine's own read over the host's invocation ports, so a
// branch is the command line's download of an app from the stateful fake environment, replayed to the registered operation
// (helpers/app-read-replay.js). Its run takes no `safe` — the answer is one in both modes — so 'full' through the engine shows it.
const nativeRead = (label, app, shows) => ({
  op: 'app.read',
  label,
  native: async () => {
    const recorded = await recordDownload({ root: makeTempDir('result-answers-read-'), ...app });
    const { answer } = await runInNode(hostAnswering(recorded.sent), recorded.app, { diagnostics: 'full' });
    assert.equal(answer.ok, true, `app.read (${label}), full: ${JSON.stringify(answer.error)}`);
    return answer.result;
  },
  shows,
});
BRANCHES.push(
  nativeRead('the kitchen-sink app, its page read with the parser', { guessedPage: true }, (r) => r.pages === 1 && typeof r.notRoundTripped === 'object' && r.publication.state === 'published'),
  nativeRead('an app with secured columns, its field security reported', securedApp(), (r) => Array.isArray(r.fieldSecurityProfiles.omitted) && r.publication.state === 'published'),
);
// app.teardown.plan is NATIVE too: a branch is one case of the command line's plan oracle (helpers/teardown-plan-replay.js), replayed
// to the registered operation. A failed preview is an answer under full diagnostics (the command line prints it) and a refusal under
// safe, so 'full' shows both of its answers.
const nativePlan = (label, name, shows) => ({
  op: 'app.teardown.plan',
  label,
  native: async () => {
    const recorded = await recordPlan(name, { root: makeTempDir('result-answers-plan-') });
    const { answer } = await runPlanInNode(hostAnswering(recorded.sent), recorded, { diagnostics: 'full' });
    assert.equal(answer.ok, true, `app.teardown.plan (${label}), full: ${JSON.stringify(answer.error)}`);
    return answer.result;
  },
  shows,
});
BRANCHES.push(
  nativePlan('the kitchen-sink app, its page proven by its creation receipt', 'pages', (r) => r.ok === true && r.dryRun === true && r.plan.length === r.lines.length && !('errors' in r)),
  nativePlan('a preview whose page-ownership evidence is incomplete', 'malformed-receipt', (r) => r.ok === false && r.errors.length === 1 && r.lines.length === r.plan.length),
);
// solution.provision and app.list have one answer each: their producers are features/solution/provision.js and
// features/app/app-list.js over the environment port, here an in-memory one with the SDK's shape.
const PROVISION_ENV = {
  queryRecords: async (table) => (table === 'publisher' ? [{ publisherid: 'p1', uniquename: 'contoso', customizationprefix: 'cto' }] : []),
  createSolution: async () => ({ id: '5a1e0000-0000-4000-8000-000000000001' }),
};
const LIST_ENV = {
  apiUrl: (p) => `${ENV}/api/data/v9.2${p}`,
  get: async (p) => ({ status: 200, body: { value: p.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')
    ? [{ appmoduleid: '11111111-1111-4111-8111-111111111111', name: 'Alpha', uniquename: 'cto_alpha', description: null, componentstate: 1 }]
    : [] } }),
  getAbsolute: async () => ({ status: 500 }),
};
BRANCHES.push(
  {
    op: 'solution.provision',
    label: 'a solution made under the fallback publisher',
    input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' },
    ports: () => ({ environment: { ...PROVISION_ENV } }),
    shows: (r) => r.uniqueName === 'ContosoCore' && r.publisherUniqueName === 'contoso' && typeof r.solutionId === 'string',
  },
  {
    op: 'app.list',
    label: 'a draft that was never published, searched for',
    input: { search: 'alp' },
    ports: () => ({ environment: { ...LIST_ENV } }),
    shows: (r) => r.search === 'alp' && r.count === 1 && r.apps[0].published === false,
  },
);
// solution.addPage, dataverse.request and dataverse.read have one answer each, made in the operation over the environment port's
// `request`: an app, a page and a connection reference added; a request answered with its headers. The raw requests read the URL with
// the engine's url service, so their run is handed the facts the engine hands it (engine/services.js).
const PAGE_ENV = {
  origin: () => ENV,
  request: async ({ method, path }) => {
    if (method === 'POST') return { status: 204, data: null };
    if (path.startsWith('connectionreferences')) return { status: 200, data: { value: [{ connectionreferenceid: '33333333-3333-4333-8333-333333333333', connectionreferencelogicalname: 'cto_sharepoint' }] } };
    return { status: 200, data: { ObjectTypeCode: 10123 } };
  },
  ensureOk: () => {},
};
BRANCHES.push(
  {
    op: 'solution.addPage',
    label: 'an app, a page and a connection reference added',
    input: { solutionUniqueName: 'ContosoCore', appId: '11111111-1111-4111-8111-111111111111', pageIds: ['22222222-2222-4222-8222-222222222222'], connectionRefs: ['cto_sharepoint'] },
    ports: () => ({ environment: { ...PAGE_ENV } }),
    shows: (r) => r.added.map((a) => a.type).join() === 'appmodule,uxagentproject,connectionreference' && r.added[2].logicalName === 'cto_sharepoint',
  },
  {
    op: 'dataverse.request',
    label: 'a request answered with its headers',
    input: { env: ENV, method: 'GET', path: 'WhoAmI', includeHeaders: true },
    ports: () => ({ environment: { origin: () => ENV, request: async () => ({ status: 200, data: { UserId: 'u1' }, headers: { 'odata-version': '4.0' } }) } }),
    facts: readServices(services).facts,
    shows: (r) => r.status === 200 && r.data.UserId === 'u1' && r.headers['odata-version'] === '4.0',
  },
  {
    op: 'dataverse.read',
    label: 'a GET answered with its headers',
    input: { env: ENV, path: 'appmodules?$select=name', includeHeaders: true },
    ports: () => ({ environment: { origin: () => ENV, request: async ({ method }) => ({ status: 200, data: { UserId: 'u1', method }, headers: { 'odata-version': '4.0' } }) } }),
    facts: readServices(services).facts,
    shows: (r) => r.status === 200 && r.data.UserId === 'u1' && r.data.method === 'GET' && r.headers['odata-version'] === '4.0',
  },
);
// The read operations answer through the engine's own features (engine/features/…) over in-memory ports in the shapes the command
// line's bindings answer (helpers/read-op-ports.js), in plain words here. app.commandStates reads its URLs with the engine's url service.
const READ = require('../helpers/read-op-ports.js');
const plain = (where) => `contoso ${where}`;
function readBranch(op, label, make, shows, extra = {}) {
  const { input } = make(plain);
  return { op, label, input, ports: () => { const { input: _, ...ports } = make(plain); return ports; }, shows, ...extra };
}
BRANCHES.push(
  readBranch('ai.preflight', 'a gate off, its environment value indeterminate', READ.aiPreflight,
    (r) => r.features[0].effectiveIndeterminate === true && r.adminActions.length === 1 && !('appError' in r)),
  readBranch('ai.preflight', 'an app that could not be read', (say) => READ.aiPreflight(say, { appUnreadable: true }),
    (r) => /could not be read/.test(r.appError) && !('effectiveValue' in r.features[0])),
  readBranch('page.sharedCheck', 'shared with an app the user has not confirmed', READ.pageShared,
    (r) => r.shared === true && r.confirmed === false && r.unconfirmed.length === 1 && typeof r.message === 'string'),
  readBranch('page.sharedCheck', 'shared with an app the user confirmed', (say) => ({ ...READ.pageShared(say), input: { ...READ.pageShared(say).input, confirmed: [say('app')] } }),
    (r) => r.shared === true && r.confirmed === true),
  readBranch('page.baseCheck', 'the deployed page differs, no base marker', READ.pageBase,
    (r) => r.contentSame === false && typeof r.deployedText === 'string' && typeof r.deployedCopyPath === 'string'),
  readBranch('page.baseCheck', 'the deployed page could not be read', (say) => READ.pageBase(say, { pageUnreadable: true }),
    (r) => r.deployedSha256 === null && typeof r.downloadError === 'string'),
  readBranch('table.lookupMetadata', 'one table, one lookup', READ.lookupMetadata, (r) => r.tables[0].lookups.length === 1),
  readBranch('app.commandStates', "one app-scoped button on a table's form bar", READ.commandStates,
    (r) => r.count === 1 && r.commands[0].scope === 'app', { facts: readServices(services).facts }),
  readBranch('connector.describe', "the connector's operations, from the SDK", (say) => READ.connector(say, 'operations'),
    (r) => r.source === 'sdk' && r.operations.length === 1),
  readBranch('connector.describe', 'one operation, from pac after the SDK refused', (say) => READ.connector(say, 'operation'),
    (r) => r.source === 'pac' && r.fallback.code === 'CONNECTIVITY_NOT_CONFIGURED' && r.parameters.length === 1),
  readBranch('connector.describe', "a table's columns, from pac", (say) => READ.connector(say, 'table'),
    (r) => r.source === 'pac' && r.columns.length === 1),
  readBranch('connection.list', 'one connection from pac after the SDK refused, and its reference', READ.connections,
    (r) => r.connectionsSource === 'pac' && r.connections[0].readyToBind === true && r.connectionReferences.length === 1),
  readBranch('customApi.list', 'a global API and one bound to a table', READ.customApis,
    (r) => (Array.isArray(r.customApis) ? r.customApis.length === 2 : r.customApis === 2)),
  readBranch('language.list', 'the base language and one without a culture', READ.languages,
    (r) => (Array.isArray(r.languages) ? r.languages.length === 2 && r.unmapped.length === 1 : r.languages === 2)),
  readBranch('table.list', 'an exact search with a missing term', READ.tables,
    (r) => r.count === 1 && (Array.isArray(r.missing) ? r.missing[0] === 'contoso missing' : r.missing === 1)),
  readBranch('solution.inspect', 'an inventory with a kind it does not know', READ.solutionInspect,
    (r) => r.ok === true && r.cost.gets === 0 && (r.inventory.unknownKinds.length === 1 || r.inventory.unknownKinds === 1)),
  readBranch('solution.inspect', 'a read that failed', (say) => READ.solutionInspect(say, { failing: true }),
    (r) => r.ok === false && (r.error === true || r.error.code === 'SOLUTION_READ_FAILED')),
  readBranch('spec.writeDoc', "a document written beside the spec, the app's access unreadable", READ.specDoc,
    (r) => r.docPath === '/work/model-app-plan.md' && r.bytes > 0 && Array.isArray(r.warnings)),
  readBranch('promotion.plan', 'a plan the target refuses', READ.promotionPlan,
    (r) => r.ok === false && r.plan.ready === false && (Array.isArray(r.plan.refusals) ? r.plan.refusals.length === 1 : r.plan.refusals === 1)),
  readBranch('promotion.plan', 'a plan that could not be made', (say) => READ.promotionPlan(say, { failing: true }),
    (r) => r.ok === false && (r.error === true || r.error.code === 'PROMOTION_READ_FAILED')),
);

// app.teardown answers what the run (engine/teardown/run.js over engine/teardown/apply.js) and its refusals (engine/teardown/lines.js)
// answer: here over an SDK that records each call and a workspace journal held in memory (engine/tests/helpers/teardown-op-vectors.js),
// a fresh workspace per run.
const teardownBranch = (label, how, shows) => ({
  op: 'app.teardown',
  label,
  input: teardownOpCase(services.url, how).input,
  ports: () => teardownOpCase(services.url, how).ports,
  facts: readServices(services).facts,
  shows,
});
BRANCHES.push(
  teardownBranch('a clean teardown in a workspace it makes', {}, (r) => r.ok === true && r.dryRun === false && Object.keys(r.deleted).length > 0),
  teardownBranch('a delete that fails in the middle', { failAt: 2 }, (r) => r.ok === false && r.errors.length === 1),
  teardownBranch('a dry run', { options: { apply: false } }, (r) => r.dryRun === true),
  teardownBranch('not authorized', { options: { allowDestructive: false } }, (r) => r.ok === false && /requires --allow-destructive/.test(r.errors[0])),
  teardownBranch('configuration create evidence', { worldOver: { evidence: true } }, (r) => r.ok === false && r.code === 'configuration-create-pending' && r.retry === 'never' && typeof r.nextStep === 'string'),
  teardownBranch('a tombstone that cannot be written', { worldOver: { tombstoneRefused: true } }, (r) => r.ok === false && /could not fence/.test(r.errors[0])),
  teardownBranch('a release that keeps the snapshot for another teardown', { worldOver: { othersRunning: true }, options: { engineRoute: true } },
    (r) => r.ok === true && typeof r.snapshotKept === 'string'),
);

// data.fix answers what the runner (engine/data/fix-runner.js) answers each verb: here over an in-memory folder, clock and leases and a
// stand-in SDK (engine/tests/helpers/data-fix-op-vectors.js), a fresh folder per run holding what the verb reads.
const dataFixBranch = (label, verb, before, shows) => ({ op: 'data.fix', label, ...dataFixVerbCase(verb, before), shows });
BRANCHES.push(
  dataFixBranch('a plan', 'plan', [], (r) => typeof r.planDigest === 'string' && typeof r.review === 'string' && r.gets === 1),
  dataFixBranch('an approved plan applied', 'apply', ['plan'], (r) => r.phase === 'apply' && r.operation.status === 'repaired' && typeof r.resultFile === 'string'),
  dataFixBranch('an applied plan resumed: nothing remains', 'resume', ['plan', 'apply'], (r) => r.phase === 'resume' && r.nothingRemaining === true),
  dataFixBranch('a revert reviewed', 'revert review', ['plan', 'apply'], (r) => r.approvalNeeded === true && typeof r.revertDigest === 'string' && r.continuation === false && r.rows === 2),
);

// data.plan and data.add answer the build's sample-data phase: here over a stand-in environment and SDK
// (engine/tests/helpers/sample-data-op-vectors.js), two keyed groups of two rows each, the rows by reference through the port.
BRANCHES.push(
  { op: 'data.plan', label: 'a plan of two tables', ...sampleDataCase('data.plan'), shows: (r) => r.steps.length === 2 && r.steps.every((s) => s.phase === 'sample-data') },
  { op: 'data.add', label: 'two keyed groups inserted', ...sampleDataCase('data.add'), shows: (r) => r.tables.length === 2 && r.tables.every((t) => t.rows === 2) },
);
// solution.settings answers what the template and import runs (engine/features/solution/settings-run.js) answer: here over its two
// ports held in memory (engine/tests/helpers/solution-settings-vectors.js), a fresh world per run. A failed run throws, so only its
// answering branches are here.
const settingsBranch = (scenario, shows) => ({
  op: 'solution.settings',
  label: scenario,
  input: settingsWorld(scenario).input,
  ports: () => settingsWorld(scenario).ports,
  shows,
});
BRANCHES.push(
  settingsBranch('template', (r) => r.source === 'sdk' && r.out === '/work/settings.json' && r.environmentVariables === 1),
  settingsBranch('template-warned', (r) => r.source === 'sdk' && r.warnings.length === 1),
  settingsBranch('template-offline', (r) => r.source === 'pac' && r.connectionReferences === 1),
  settingsBranch('import', (r) => r.source === 'sdk' && typeof r.importJobId === 'string' && Array.isArray(r.applied.environmentVariables)),
  settingsBranch('import-resent', (r) => r.importAttempts === 2 && r.importRefusals.length === 1),
  settingsBranch('import-pac', (r) => r.source === 'pac' && r.fallback.code === 'SOLUTION_STAGING_UNREADABLE'),
);
// dataverseOperation.list answers the reviewed catalogue's listing (engine/features/pages/dataverse-operation-offer.js): it takes no port
// and no input. A catalogue that is not the reviewed pair fails the run, so only the answering branch is here.
BRANCHES.push(
  { op: 'dataverseOperation.list', label: 'the reviewed pair', input: {}, ports: () => ({}), shows: (r) => r.ok === true && r.operations.length === 2 },
);

// connectionReference.create answers only when the configuration helper saved or kept the reference; every other outcome is a failure
// with the maker's message (engine/features/configuration/connection-reference-create.js settle). An in-memory environment whose plan
// finds nothing unreadable and whose apply saves the line, or keeps it as it is.
const connectionReferenceWorld = (outcome) => ({ environment: {
  client: () => ({}),
  withThrowawaySdk: async (options, fn) => fn(() => ({ initWorkspace: async () => {} })),
  refusalText: () => null,
  readDeploymentBindings: () => ({ errors: [] }),
  configurationContext: () => ({}),
  planConfiguration: async () => ({ unknown: [] }),
  applyConfiguration: async () => ({ saved: [], unchanged: [], refused: [], unknown: [], [outcome]: [{ kind: 'connectionReference', id: '00000000-0000-4000-8000-000000000001' }] }),
} });
BRANCHES.push(...['saved', 'unchanged'].map((outcome) => ({
  op: 'connectionReference.create',
  label: outcome,
  input: { env: 'https://contoso.crm.dynamics.com', logicalName: 'contoso_ref', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' },
  ports: () => connectionReferenceWorld(outcome),
  shows: (r) => r.ok === true && r.logicalName === 'contoso_ref' && r.connectionReferenceId === '00000000-0000-4000-8000-000000000001',
})));

// entities.provision answers a dry run's plan, or what it provisioned (engine/features/tables/entities-provision.js assembleResult). An
// in-memory environment whose data model captured the table, one column and one relationship, and whose sample data made one row.
const provisionDocument = () => ({
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'cto' },
  entities: [{ schemaName: 'cto_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'cto_name' }, columns: [{ schemaName: 'cto_code', type: 'Text' }] }],
  relationships: [{ type: 'ManyToMany', schemaName: 'cto_ticket_ticket', entity1: 'cto_ticket', entity2: 'cto_ticket' }],
  sampleData: { cto_ticket: [{ cto_name: 'One' }] },
});
const provisionWorld = () => ({ environment: {
  emit: () => {},
  checkLocalizedLabelLanguages: async () => {}, checkCollectionNames: async () => {},
  provisionSolution: async () => {},
  provisionDataModel: async () => ({
    entities: { cto_ticket: { logicalName: 'cto_ticket', entitySetName: 'cto_tickets', metadataId: '00000000-0000-4000-8000-000000000002' } },
    columns: { cto_ticket: [{ schemaName: 'cto_code', logicalName: 'cto_code', metadataId: '00000000-0000-4000-8000-000000000003' }] },
    relationships: [{ schemaName: 'cto_ticket_ticket', metadataId: '00000000-0000-4000-8000-000000000004' }],
  }),
  provisionSampleData: async () => ({ records: { cto_ticket: ['00000000-0000-4000-8000-000000000005'] } }),
} });
BRANCHES.push(
  {
    op: 'entities.provision',
    label: 'dry run',
    input: { document: provisionDocument(), apply: false, sampleData: true },
    ports: provisionWorld,
    shows: (r) => r.ok === true && r.dryRun === true && (Array.isArray(r.plan) ? r.plan.length === 5 : r.plan === 5),
  },
  {
    op: 'entities.provision',
    label: 'applied',
    input: { document: provisionDocument(), apply: true, sampleData: true },
    ports: provisionWorld,
    shows: (r) => r.ok === true && r.solution === 'ContosoSolution' && r.entities.length === 1 && r.columns.length === 1 && r.relationships.length === 1,
  },
);

// app.create answers the app it made (engine/features/app/app-create.js writeApp). An in-memory environment: a throwaway workspace whose
// SDK finds the solution, the one page, a free unique name and the base language, reads no table for the page, and saves the push.
const APP_PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const appSdk = (solution) => {
  const rows = (value) => ({ status: 200, headers: {}, body: { value } });
  return {
    dataverse: {
      get: async (path) => {
        if (path.startsWith('/uxagentprojects/')) return rows([{ uxagentprojectid: APP_PAGE, name: 'Overview', componentstate: 0 }]);
        if (path.startsWith('/EntityDefinitions(')) return { status: 200, headers: {}, body: { ObjectTypeCode: 10372, MetadataId: '00000000-0000-4000-8000-000000000006' } };
        return rows([]);
      },
    },
    queryRecords: async (entity) => (entity === 'solution' ? [{ solutionid: '00000000-0000-4000-8000-000000000007', uniquename: solution, ismanaged: false }] : [{ languagecode: 1033 }]),
    resolveArtifact: async () => [],
    initWorkspace: async () => {},
    createArtifact: async (type, def) => ({ id: '00000000-0000-4000-8000-000000000008', ...def }),
    pushArtifact: async (type, id) => ({ id, saved: true }),
    addSolutionComponent: async () => {},
    publishArtifact: async () => ({ publish: { kind: 'submitted' } }),
  };
};
const appWorld = (solution) => () => ({ environment: {
  withThrowawaySdk: async (env, fn) => fn(() => appSdk(solution)),
  readViewPins: async () => ({ dataSources: [], viewIds: [], warnings: [] }),
  randomHex: () => '1a2b3c4d',
  newId: () => '00000000-0000-4000-8000-000000000009',
} });
const appInput = (publish) => ({ env: 'https://contoso.crm.dynamics.com', name: 'Account Metrics', solution: 'ContosoCore', pageIds: [APP_PAGE], publish });
BRANCHES.push(
  {
    op: 'app.create',
    label: 'published, in a solution',
    input: appInput(true),
    ports: appWorld('ContosoCore'),
    shows: (r) => r.ok === true && r.published === true && r.addedToSolution === true && r.navigation.pages.length === 1,
  },
  {
    op: 'app.create',
    label: 'a draft, in a system solution',
    input: { ...appInput(false), solution: 'Default' },
    ports: appWorld('Default'),
    shows: (r) => r.ok === true && r.published === false && r.systemSolution === true && r.inSolution.length === 0,
  },
);

// page.upload and page.command answer what scripts/genpage-upload.js and genpage.js print (engine/features/pages/page-upload.js,
// page-commands.js), over the in-memory backend and disk of engine/tests/helpers/page-upload-memory.js.
const pageMemory = require('../../../engine/tests/helpers/page-upload-memory.js');
const uploadInput = (extra) => ({ env: pageMemory.ENV, codeFile: pageMemory.SOURCE_FILE, ...extra });
const draftCreate = () => ({ pageId: pageMemory.PAGE, publish: { kind: 'skipped' }, saved: true, pendingPublish: true, draftFingerprint: 'f1' });
BRANCHES.push(
  {
    op: 'page.upload',
    label: 'created, placed in an app and added to a solution',
    input: uploadInput({ appId: pageMemory.APP, addToSitemap: true, solution: 'ContosoCore' }),
    ports: () => pageMemory.uploadWorld().ports,
    shows: (r) => r.ok === true && r.updated === false && r.addedToSitemap === true && r.addedToSolution === true,
  },
  {
    op: 'page.upload',
    label: 'a draft, created',
    input: uploadInput({ draft: true }),
    ports: () => pageMemory.uploadWorld({ environment: { create: draftCreate } }).ports,
    shows: (r) => r.ok === true && r.draft === true && r.saved === true && r.draftFingerprint === 'f1',
  },
  {
    op: 'page.command',
    label: 'the environment\'s pages listed',
    input: { verb: 'list', args: {} },
    ports: () => pageMemory.commandWorld().ports,
    shows: (r) => r.ok === true && r.scope === 'environment' && r.count === 1,
  },
  {
    op: 'page.command',
    label: 'a page deleted',
    input: { verb: 'delete', args: { pageId: pageMemory.PAGE, allowDestructive: true } },
    ports: () => pageMemory.commandWorld().ports,
    shows: (r) => r.ok === true && r.deleted.pageId === pageMemory.PAGE && r.verified === true,
  },
);

// configuration.recover answers inspect's report (engine/features/configuration/configuration-recovery-run.js inspect), here over the
// Node host and an app folder in a temp directory: a workspace that records nothing, and one whose receipt cannot be read. What prepare
// answers is held to the schema by configuration-recover-dispatch.test.js, over the recovery pins' faulted builds.
const recoveryApp = (receipt) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = makeTempDir('result-answers-recover-');
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(membershipSpec()));
  if (receipt !== undefined) {
    fs.mkdirSync(path.join(dir, '.maker-workspace'));
    fs.writeFileSync(path.join(dir, '.maker-workspace', 'configuration-create-state.v1.json'), receipt);
  }
  return { command: 'inspect', appDir: dir };
};
BRANCHES.push(
  {
    op: 'configuration.recover',
    label: 'inspect, nothing recorded',
    input: recoveryApp(),
    ports: () => ({ environment: recoveryHostNow() }),
    shows: (r) => r.ok === true && r.receipt === 'absent' && r.clear === true,
  },
  {
    op: 'configuration.recover',
    label: 'inspect, an unreadable receipt',
    input: recoveryApp('{not json'),
    ports: () => ({ environment: recoveryHostNow() }),
    shows: (r) => r.ok === true && r.receipt === 'invalid' && typeof r.receiptReason === 'string' && r.clear === false,
  },
);

async function rawAnswers(branch) {
  const op = OPERATIONS.find((o) => o.id === branch.op);
  if (branch.native) {
    assert.doesNotMatch(String(op.run).slice(0, String(op.run).indexOf(')')), /\bsafe\b/, `${branch.op}: its run takes no 'safe', so one mode shows its answer`);
    return { op, answers: { full: await branch.native() } };
  }
  const full = await createEngine(branch.ports(), { profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full', services }).run({ op: branch.op, input: branch.input });
  assert.equal(full.ok, true, `${branch.op} (${branch.label}), full: ${JSON.stringify(full.error)}`);
  const admitted = snapshot(branch.input, PROFILES.local.limits);
  assert.ok('value' in admitted, `${branch.op} (${branch.label}): the input is admitted`);
  const failure = (code, message) => { throw new Error(`${branch.op} (${branch.label}): the operation failed with ${code}: ${message}`); };
  const safe = await op.run({ input: admitted.value, ports: branch.ports(), warn: () => {}, failure, CODES, call: {}, copy: admitted.copy, facts: branch.facts || facts, safe: true, wrote: () => {} });
  return { op, answers: { full: full.result, safe } };
}

test('every operation has a branch here', () => {
  assert.deepEqual(OPERATIONS.map((o) => o.id).filter((id) => !BRANCHES.some((b) => b.op === id)), []);
});

test("the final raw answer of every operation, on each of its producers' branches and in both modes, declares every field it has", async () => {
  for (const branch of BRANCHES) {
    const { op, answers } = await rawAnswers(branch);
    for (const [mode, answer] of Object.entries(answers)) {
      const label = `${branch.op} (${branch.label}), ${mode}`;
      assert.ok(branch.shows(answer), `${label}: the branch answered something else: ${JSON.stringify(answer).slice(0, 300)}`);
      assert.deepEqual(undeclared(op.result, answer), [], `${label}: the operation answers a field its schema does not declare`);
    }
  }
});

test("a hosted plan keeps the push preview's fixed disclaimer, the producer's own words", async () => {
  const branch = BRANCHES.find((b) => b.label === 'a dry run with the real, empty push preview');
  for (const profile of ['local', 'hosting']) {
    const safe = await createEngine(branch.ports(), { profile, capabilities: [...CAPABILITIES], services }).run({ op: branch.op, input: branch.input });
    assert.equal(safe.ok, true, `${profile}: ${JSON.stringify(safe.error)}`);
    assert.equal(safe.result.payload.pushPreview.disclaimer, DISCLAIMER, profile);
  }
});
