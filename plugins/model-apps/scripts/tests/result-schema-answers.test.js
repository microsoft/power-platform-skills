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
// guardrails (and lint's early return for an unknown profile), the three renderers and the document's gaps, the dry run of scripts/lib/sdk-build.js, the push preview of
// scripts/lib/push-preview.js with nothing to preview (its fixed disclaimer), verify-spec.js over an environment that holds nothing, and
// verify-model-app.js's component inspection — its note when there are no controls, and its failure answer (`summary: null`) — and
// the engine's own read for app.read, over the command line's recorded download.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createEngine, CAPABILITIES, CODES } = require('../../engine/index.js');
const { OPERATIONS } = require('../../engine/operations/registry.js');
const { undeclared } = require('../../engine/contract/result-schema.js');
const { snapshot, copy } = require('../../engine/snapshot.js');
const { readServices } = require('../../engine/services.js');
const PROFILES = require('../../engine/profiles/index.js');
const { runSdkBuild, appUniqueName } = require('../lib/sdk-build.js');
const { facts, pluginVersion } = require('../lib/app-spec.js');
const { createNodeUrl } = require('../host/node/url.js');
const { runPushPreview, DISCLAIMER } = require('../lib/push-preview.js');
const { verifySpec } = require('../lib/verify-spec.js');
const { readerFor, inspectComponents } = require('../verify-model-app.js');
const { membershipSpec } = require('./helpers/app-membership-sdk.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { securedApp, recordDownload, hostAnswering, runInNode } = require('./helpers/app-read-replay.js');
const { recordPlan, runPlanInNode } = require('./helpers/teardown-plan-replay.js');

const ENV = 'https://contoso.crm.dynamics.com';
const failingSdk = () => new Proxy({}, {
  get(target, key) {
    if (key === 'then') return undefined;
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
const withCommand = (location) => ({ ...membershipSpec(), commands: [{ entity: 'contoso_item', label: 'Approve', ...(location ? { location } : {}) }] });
const verifyPorts = (inspected) => ({
  files: {},
  environment: {
    verifyDeployment: async ({ spec }) => ({
      report: await verifySpec(spec, readerFor(emptySdk(), appUniqueName(spec))),
      components: inspected === undefined ? undefined : await inspectComponents({}, inspected),
    }),
  },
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
    ports: () => ({ legacy: { planBuild: async ({ spec }) => ({ ok: true, payload: await dryRun(spec) }) }, files: {}, environment: {} }),
    shows: (r) => r.payload.livePlan === true && r.payload.planItems.some((p) => p.state === 'unknown'),
  },
  {
    op: 'app.plan',
    label: 'an offline dry run',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { livePlan: false } },
    ports: () => ({ legacy: { planBuild: async ({ spec, opts }) => ({ ok: true, payload: await dryRun(spec, { livePlan: opts.livePlan }) }) }, files: {} }),
    shows: (r) => r.payload.livePlan === false,
  },
  {
    // The dry run hands its push preview on as runPushPreview answered it (sdk-build.js); here the preview is the real one with nothing
    // to preview, so its answer is the fixed shape every preview has, the disclaimer included.
    op: 'app.plan',
    label: 'a dry run with the real, empty push preview',
    input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { previewPush: true } },
    ports: () => ({
      legacy: {
        planBuild: async ({ spec }) => ({
          ok: true,
          payload: { ...await dryRun(spec), pushPreview: await runPushPreview({ env: ENV, httpClient: refusingClient, items: [], deps: inertMakerSdk }) },
        }),
      },
      files: {},
      environment: {},
    }),
    shows: (r) => r.payload.pushPreview.disclaimer === DISCLAIMER && r.payload.pushPreview.ok === true,
  },
  {
    op: 'app.verify',
    label: 'a report over an environment that holds nothing',
    input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' },
    ports: () => verifyPorts(undefined),
    shows: (r) => r.report.ok === false && r.report.checks.length > 0 && r.components === undefined,
  },
  {
    op: 'app.verify',
    label: 'a component inspection with no controls to inspect',
    input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w', inspectComponents: true },
    ports: () => verifyPorts(membershipSpec()),
    shows: (r) => r.components.ok === true && typeof r.components.note === 'string',
  },
  {
    op: 'app.verify',
    label: 'a component inspection that could not run',
    input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w', inspectComponents: true },
    ports: () => verifyPorts(withCommand('Nowhere')),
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
// solution.addPage and dataverse.request have one answer each, made in the operation over the environment port's `request`: an app, a
// page and a connection reference added; a request answered with its headers. dataverse.request reads the URL with the engine's url
// service, so its run is handed the facts the engine hands it (engine/services.js).
const PAGE_ENV = {
  request: async ({ method, path }) => {
    if (method === 'POST') return { status: 204, data: null };
    if (path.startsWith('connectionreferences')) return { status: 200, data: { value: [{ connectionreferenceid: '33333333-3333-4333-8333-333333333333' }] } };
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
);

// The read scripts' operations over in-memory environment ports of the shapes their command lines bind.
const inspectPorts = (name, failing) => ({
  environment: {
    sdkHttpClient: () => ({ get: async () => ({ data: {} }) }),
    makeSdk: () => ({
      getSolution: async (unique) => {
        if (failing) throw new Error('the read failed');
        return { solutionId: 's1', uniqueName: unique, friendlyName: 'Core', version: '1.0.0.0', isManaged: false, publisherUniqueName: 'contoso' };
      },
      initWorkspace: async () => {},
      fetchSolution: async () => ({ summaries: [{ type: 'form', id: 'f1', name: 'Main', entityLogicalName: 'account' }, { type: 'gadget', id: 'g1', name: 'G' }], skipped: ['webresource w1'] }),
    }),
  },
});
// spec.writeDoc's files port in memory: the spec at /work/app-spec.json, the document kept where it is written.
const docFiles = () => {
  const stored = { '/work/app-spec.json': JSON.stringify(membershipSpec()) };
  return {
    resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`), dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/', join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
    readText: (p) => stored[p], safeDir: () => {}, writeSafe: (p, text) => { stored[p] = text; },
  };
};
const promotionPorts = (plan, failure) => ({
  files: { readBytes: () => new Uint8Array([80, 75, 3, 4]), readText: () => '{}' },
  environment: {
    sdkHttpClient: () => ({ get: async () => ({ status: 200, data: {} }) }),
    promotionCodec: () => ({ encodeBase64: (bytes) => `${bytes.length}bytes`, inflateRaw: () => new Uint8Array(0), sha256: () => '' }),
    makeSdk: (client, side) => ({ side, planPromotion: async () => { if (failure) throw failure; return plan; } }),
  },
});
const promotionPlan = {
  outcome: 'refused', importKind: 'undetermined', planDigest: 'd'.repeat(64), package: { solutionUniqueName: 'ContosoTickets' },
  intent: { appUniqueName: 'contoso_Tickets', mode: 'managed', values: [], connections: [], settingOverrides: [], overwriteUnmanagedCustomizations: false, publishWorkflows: false, acknowledgeNonAtomicImport: false, publishApp: false },
  problems: [{ code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: 'A table cannot be promoted.' }],
  coverage: [{ subject: { kind: 'table', logicalName: 'contoso_ticket' }, delivery: 'refused', required: true, complete: false }], steps: [], reads: { getAttempts: 0 },
};
BRANCHES.push(
  {
    op: 'customApi.list',
    label: 'a global API and one bound to a table',
    input: { entities: ['account'] },
    ports: () => ({ environment: { compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0), origin: () => ENV, customApiQuery: async () => ({ value: [
      { uniquename: 'contoso_Global', isprivate: false, bindingtype: 0, isfunction: false, CustomAPIRequestParameters: [{ uniquename: 'Target', type: 10 }], CustomAPIResponseProperties: [] },
      { uniquename: 'contoso_Bound', isprivate: false, bindingtype: 1, boundentitylogicalname: 'account', isfunction: true, CustomAPIRequestParameters: [], CustomAPIResponseProperties: [{ uniquename: 'Out', type: 10 }] },
    ] }) } }),
    shows: (r) => (Array.isArray(r.customApis) ? r.customApis.length === 2 : r.customApis === 2),
  },
  {
    op: 'language.list',
    label: 'the base language and one without a culture',
    input: {},
    ports: () => ({ environment: { environmentLanguages: async () => ({ baseLanguage: 1033, provisioned: [1033, 4096] }), languageName: (code) => (code === 'en-US' ? 'English (United States)' : undefined) } }),
    shows: (r) => (Array.isArray(r.languages) ? r.languages.length === 2 && r.unmapped.length === 1 : r.languages === 2),
  },
  {
    op: 'table.list',
    label: 'an exact search with a missing term',
    input: { terms: ['account', 'incident'], exact: true, type: 'all' },
    ports: () => ({ environment: { findTables: async () => [{ logicalName: 'account', schemaName: 'Account', displayName: 'Account', isCustom: false }] } }),
    shows: (r) => r.count === 1 && (Array.isArray(r.missing) ? r.missing[0] === 'incident' : r.missing === 1),
  },
  {
    op: 'solution.inspect',
    label: 'an inventory with a kind it does not know',
    input: { solution: 'ContosoCore', includeArtifacts: true },
    ports: () => inspectPorts('ContosoCore'),
    shows: (r) => r.ok === true && r.cost.gets === 0 && (r.inventory.unknownKinds.length === 1 || r.inventory.unknownKinds === 1),
  },
  {
    op: 'solution.inspect',
    label: 'a read that failed',
    input: { solution: 'ContosoCore' },
    ports: () => inspectPorts('ContosoCore', true),
    shows: (r) => r.ok === false && (r.error === true || r.error.code === 'SOLUTION_READ_FAILED'),
  },
  {
    op: 'spec.writeDoc',
    label: 'a document written beside the spec, with the app\'s roles read',
    input: { specFile: 'app-spec.json', envUrl: ENV },
    ports: () => ({ files: docFiles(), environment: { readAppAccess: async () => ({ state: 'absent', appUnique: 'x' }) } }),
    shows: (r) => r.docPath === '/work/model-app-plan.md' && r.bytes > 0 && Array.isArray(r.warnings),
  },
  {
    op: 'promotion.plan',
    label: 'a plan the target refuses',
    input: { package: 'pkg.zip', app: 'contoso_Tickets' },
    ports: () => promotionPorts(promotionPlan),
    shows: (r) => r.ok === false && r.plan.ready === false && (Array.isArray(r.plan.refusals) ? r.plan.refusals.length === 1 : r.plan.refusals === 1),
  },
  {
    op: 'promotion.plan',
    label: 'a plan that could not be made',
    input: { package: 'pkg.zip', app: 'contoso_Tickets' },
    ports: () => promotionPorts(null, Object.assign(new Error('the read failed'), { code: 'PROMOTION_READ_FAILED' })),
    shows: (r) => r.ok === false && (r.error === true || r.error.code === 'PROMOTION_READ_FAILED'),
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
  const safe = await op.run({ input: admitted.value, ports: branch.ports(), warn: () => {}, failure, CODES, call: {}, copy, facts: branch.facts || facts, safe: true });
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
    const safe = await createEngine(branch.ports(), { profile, capabilities: [...CAPABILITIES, 'legacy'] }).run({ op: branch.op, input: branch.input });
    assert.equal(safe.ok, true, `${profile}: ${JSON.stringify(safe.error)}`);
    assert.equal(safe.result.payload.pushPreview.disclaimer, DISCLAIMER, profile);
  }
});
