'use strict'; // @test area=engine-core layer=unit kind=behaviour
// Safe answers are assembled from each operation's declared result schema (engine/result-schema.js). This test plants a distinct
// marker in every DIAGNOSTIC source the producers have — what a service, the SDK, a reader, a port or an exception said — and asserts
// that no marker reaches the serialized safe envelope, while the authored parts of the answer stay. It runs the real producers where
// the diagnostic comes from them: the plan's `stateWhy` from a failed read through the real dry run (scripts/lib/sdk-build.js), the
// validator's and the guardrails' own lines, and the design document drawn by the real renderer from an unreadable read's `reason` and
// a read's role names. The rest (a verify report, a push preview, a command-state plan, a configuration-create note) are fixtures of
// the shapes those producers document, each field planted. app.read's producer is the engine's own read: two of its diagnostic
// fields are planted in the environment it reads, and all of them in a fixture its safe projection is held to.
//
// Completeness, three ways: every registered operation has a case; every diagnostic field (and every withheld name) its schema declares
// has a marker planted in some case; and the raw answer of each case has no field its schema does not declare, so a producer that adds
// one fails here until its schema says what class of text it is. Under `diagnostics: 'full'` the answer is the producer's, byte for byte.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createEngine, CAPABILITIES } = require('../../engine/index.js');
const { OPERATIONS } = require('../../engine/operations/registry.js');
const { leaves, undeclared } = require('../../engine/contract/result-schema.js');
const { safeAppAccess } = require('../../engine/operations/spec-render.js');
const { runSdkBuild, appUniqueName } = require('../lib/sdk-build.js');
const { validateAppSpec, migrateAppSpec, pluginVersion } = require('../lib/app-spec.js');
const { lintSpec } = require('../lint-app-spec.js');
const { renderAppSpecDoc } = require('../../engine/features/app/spec-doc.js');
const { createNodeUrl } = require('../host/node/url.js');
const { membershipSpec } = require('./helpers/app-membership-sdk.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { securedApp, recordDownload, hostAnswering, runInNode } = require('./helpers/app-read-replay.js');
const { recordPlan, runPlanInNode } = require('./helpers/teardown-plan-replay.js');
const { createSafeProjector } = require('../../engine/safe-envelope.js');

const MARK = 'zqdiag';
const mark = (where) => `${MARK}-${where}`;
const ENV = 'https://contoso.crm.dynamics.com';
// The services the Node host gives the engine, so the authoring operations judge a spec as the command line's validator does.
const services = { url: createNodeUrl(), facts: { pluginVersion: pluginVersion() } };

// An SDK whose every read rejects with a marked message: what a failed environment read looks like to the dry run.
const failingSdk = () => new Proxy({}, {
  get(target, key) {
    if (key === 'then') return undefined;
    if (key === 'dataverse') return failingSdk();
    return async () => { throw new Error(`${mark('read')} the read failed`); };
  },
});

// Each case: the operation, the request, the ports, and the schema paths it plants a marker in. `raw` is the producer's own answer,
// captured as the engine was handed it, for the completeness and 'full' checks.
function cases() {
  const captured = {};
  const keep = (key, value) => { captured[key] = value; return value; };
  const markedSpec = () => ({ schemaVersion: '2.0', [mark('key')]: 1, entities: [{ schemaName: mark('table name') }] });
  const list = [
    {
      op: 'spec.validate',
      sources: ['errors', 'warnings'],
      request: { op: 'spec.validate', input: { spec: markedSpec() } },
      ports: () => ({}),
      // The engine runs the validator itself; the producer's answer is the Node validator's on the same spec, as the command line has it.
      planted: () => JSON.stringify(keep('spec.validate', validateAppSpec(migrateAppSpec(markedSpec()), { profile: 'plan' }))).includes(MARK),
    },
    {
      op: 'spec.lint',
      sources: ['errors', 'warnings'],
      request: { op: 'spec.lint', input: { spec: markedSpec() } },
      ports: () => ({}),
      planted: () => JSON.stringify(keep('spec.lint', lintSpec(markedSpec(), { profile: 'plan' }))).includes(MARK),
    },
    {
      op: 'spec.render',
      label: 'an unreadable read',
      sources: [],
      request: { op: 'spec.render', input: { view: 'doc', spec: membershipSpec(), envUrl: ENV } },
      ports: () => ({
        environment: { readAppAccess: async (url, spec) => ({ state: 'unreadable', appUnique: appUniqueName(spec), reason: `${mark('reason')} the service said no` }) },
      }),
      // The raw document the renderer draws from the read as it came: the marker is in it, so the projection before rendering is what
      // keeps it out of the safe one.
      planted: () => renderAppSpecDoc(membershipSpec(), { envUrl: ENV, appAccess: { state: 'unreadable', appUnique: '', reason: mark('reason') } }).includes(MARK),
    },
    {
      op: 'spec.render',
      label: 'a read naming roles and an app the spec does not',
      sources: [],
      request: { op: 'spec.render', input: { view: 'doc', spec: membershipSpec(), envUrl: ENV } },
      ports: () => ({
        environment: {
          readAppAccess: async () => ({
            state: 'read', appUnique: mark('app'), appId: mark('appid'),
            roles: [{ roleId: mark('roleid'), name: mark('role'), managed: false }, { roleId: '00000000-0000-0000-0000-000000000001', name: 'System Administrator', managed: true }],
          }),
        },
      }),
      planted: () => renderAppSpecDoc(membershipSpec(), { envUrl: ENV, appAccess: { state: 'read', appUnique: 'x', roles: [{ roleId: mark('roleid'), name: mark('role'), managed: false }] } }).includes(MARK),
    },
    {
      op: 'app.plan',
      label: 'a live dry run whose reads fail, through the real build',
      sources: ['payload.planItems[].stateWhy'],
      request: { op: 'app.plan', input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: {} } },
      ports: () => ({
        legacy: {
          planBuild: async ({ spec }) => keep('app.plan', { ok: true, payload: await runSdkBuild(spec, { sdk: failingSdk(), apply: false, phases: ['data-model', 'app-shell'], emit: () => {}, warn: () => {} }) }),
        },
        files: {},
        environment: {},
      }),
      planted: () => captured['app.plan'].payload.planItems.some((p) => typeof p.stateWhy === 'string' && p.stateWhy.includes(MARK)),
    },
    {
      op: 'app.plan',
      label: 'a dry run with a push preview, a command-state plan and a configuration-create note',
      sources: [
        'payload.pushPreview.previews', 'payload.pushPreview.notPrepared', 'payload.pushPreview.requiresSchema', 'payload.pushPreview.notEvaluated',
        'payload.pushPreview.error', 'payload.commandStatePlan.reason', 'payload.commandStatePlan.rows', 'payload.commandStatePlan.tables',
        'payload.configurationCreate.unitId', 'payload.configurationCreate.nextStep', 'payload.errors', 'payload.warnings',
      ],
      request: { op: 'app.plan', input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: {} } },
      ports: () => ({
        legacy: {
          planBuild: () => keep('app.plan', {
            ok: true,
            payload: {
              ok: true, dryRun: true, livePlan: true, plan: ['table contoso_task ("Task") [reuse]'],
              planItems: [{ phase: 'data-model', label: 'table contoso_task ("Task")', state: 'reuse' }],
              pushPreview: {
                ok: false, allEvaluated: false,
                previews: [{ id: mark('preview id'), caption: mark('caption') }], notPrepared: [mark('not prepared')], requiresSchema: [mark('schema')], notEvaluated: [mark('not evaluated')],
                summary: { ready: 1, refused: 0, unknown: 0, noChange: 0, requiresSchema: 1, notPrepared: 1, notEvaluated: 1 },
                gets: 3, sharedRequests: 1, writeAttempts: 0, error: { code: 'PREVIEW_FAILED', message: mark('preview error') },
              },
              commandStatePlan: { status: 'planned', reason: mark('reason'), rows: [{ caption: mark('caption'), rowId: mark('row') }], tables: [{ entity: mark('table'), token: mark('token') }] },
              configurationCreate: { code: 'configuration-create-pending', unitId: mark('unit'), nextStep: mark('next step') },
              errors: [mark('error')], warnings: [mark('warning')],
            },
          }),
        },
        files: {},
        environment: {},
      }),
      planted: () => true,
    },
    {
      op: 'app.verify',
      sources: [
        'report.checks[].detail', 'report.checks[].note', 'report.checks[].name', 'report.missing', 'report.unableToRun', 'report.environmentSkipped',
        'report.phaseSkipped', 'report.unverified', 'report.errors', 'components.problems', 'components.note',
      ],
      request: { op: 'app.verify', input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } },
      ports: () => ({
        files: {},
        environment: {
          verifyDeployment: () => keep('app.verify', {
            report: {
              ok: false,
              checks: [
                { kind: 'entity', name: 'contoso_task', present: false, detail: mark('detail') },
                { kind: 'view', name: 'Active Tasks', present: true, detail: '', note: mark('note') },
                { kind: 'page-extra', name: mark('page id'), present: false, detail: 'a sitemap page not declared in the spec' },
                { kind: 'managed-form', name: `${mark('key')} (${mark('id')})`, present: false, detail: mark('managed detail') },
              ],
              missing: [{ kind: 'entity', name: 'contoso_task', present: false, detail: mark('detail') }],
              unableToRun: true,
              environmentSkipped: [mark('environment skipped')], phaseSkipped: [mark('phase skipped')], unverified: [mark('unverified')],
              errors: [mark('error')],
            },
            components: { ok: false, summary: { pass: 1, fail: 1, unverified: 0 }, problems: [mark('problem')], note: mark('components note') },
          }),
        },
      }),
      planted: () => true,
    },
    {
      // solution.provision: what the environment answered — the new solution's id and the publisher it was made under — is planted;
      // the names the caller gave are authored and stay.
      op: 'solution.provision',
      sources: ['solutionId', 'publisherUniqueName', 'publisherPrefix'],
      request: { op: 'solution.provision', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' } },
      ports: () => ({
        environment: {
          queryRecords: async (table) => (table === 'publisher' ? [{ publisherid: 'p1', uniquename: mark('publisher'), customizationprefix: mark('prefix') }] : []),
          createSolution: async () => ({ id: mark('solution id') }),
        },
      }),
      planted: () => true,
    },
    {
      // app.list: every listed app is what the environment holds, so the list is planted; the search the caller gave stays.
      op: 'app.list',
      sources: ['apps'],
      request: { op: 'app.list', input: { search: 'zq' } },
      ports: () => ({
        environment: {
          apiUrl: (p) => `${ENV}/api/data/v9.2${p}`,
          get: async (p) => ({ status: 200, body: { value: p.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')
            ? [{ appmoduleid: '11111111-1111-4111-8111-111111111111', name: mark('app name'), uniquename: mark('unique'), description: mark('description'), componentstate: 1 }]
            : [] } }),
          getAbsolute: async () => ({ status: 500 }),
        },
      }),
      planted: () => true,
    },
    {
      // app.read is NATIVE: its producer is the engine's own read over the host's invocation ports, so the markers are planted in
      // the environment the command line downloads from — a table's display name (the views not round-tripped are named from it) and
      // a field security profile's name — and the registered operation is replayed the download's answers (helpers/app-read-replay.js).
      op: 'app.read',
      label: 'a read of an app whose environment names carry markers',
      sources: ['notRoundTripped', 'fieldSecurityProfiles'],
      run: (diagnostics) => readMarked(diagnostics),
      planted: () => true,
    },
    {
      // The read's other diagnostic fields come from shapes of app no fake environment here builds (a page bound to a table, a page
      // predating directEntry, a navigation id left as authored, an app in several solutions). They are planted in a fixture of the
      // answer's documented shape and projected by the engine's own safe projector (safe-envelope.js) — the one every safe
      // envelope's result goes through — with the operations the engine registers.
      op: 'app.read',
      label: "a read answer of the producer's documented shape, each diagnostic field planted",
      sources: ['directEntryDefaulted', 'navIdsLeft', 'pageBindings', 'solutionCandidates', 'notRoundTripped', 'fieldSecurityProfiles'],
      run: async (diagnostics) => {
        const raw = {
          spec: 'app-spec.json', pages: 2, entities: 1, webResources: 0, droppedSubareas: 0,
          notRoundTripped: { classes: [{ kind: 'views', count: 1, label: 'view' }], total: 1, entities: [{ entity: 'contoso_item', views: [mark('view')] }] },
          directEntryDefaulted: [mark('page')], navIdsLeft: [mark('nav id')],
          pageBindings: { bound: [{ pageId: mark('page id'), entity: mark('table') }] },
          solutionCandidates: [{ uniqueName: mark('solution') }],
          fieldSecurityProfiles: { omitted: [{ id: mark('profile id'), name: mark('profile') }] },
          publication: { state: 'published', baseline: 'written' },
        };
        if (diagnostics === 'full') return { ok: true, op: 'app.read', result: raw };
        const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services, operations: OPERATIONS });
        return { ok: true, op: 'app.read', result: projector.result('app.read', raw) };
      },
      planted: () => true,
    },
    {
      // app.teardown.plan is NATIVE: the command line's plan of the kitchen-sink app (helpers/teardown-plan-replay.js), its spec's
      // view names marked, so the plan's labels — its `plan` and each line's — carry them, replayed to the registered operation.
      op: 'app.teardown.plan',
      label: 'a preview whose spec names carry markers',
      sources: ['plan', 'lines[].label'],
      run: (diagnostics) => planMarked(diagnostics),
      planted: () => true,
    },
    {
      // A preview's failed steps and the survivors a refused plan names come from the environment and the workspace, which this
      // fake does not mark: planted in a fixture of the answer's shape and projected by the engine's own safe projector.
      op: 'app.teardown.plan',
      label: "a preview answer of the producer's documented shape, each diagnostic field planted",
      sources: ['plan', 'errors', 'survivors', 'lines[].label'],
      run: async (diagnostics) => {
        const raw = {
          ok: true, dryRun: true, plan: [mark('label')], errors: [{ step: mark('step'), message: mark('message') }], survivors: [mark('survivor')],
          lines: [{ phase: 'pages', n: 1, total: 1, label: mark('line') }],
        };
        if (diagnostics === 'full') return { ok: true, op: 'app.teardown.plan', result: raw };
        const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services, operations: OPERATIONS });
        return { ok: true, op: 'app.teardown.plan', result: projector.result('app.teardown.plan', raw) };
      },
      planted: () => true,
    },
    {
      // dataverse.request answers the data and the headers the caller asked for (the `requested` text class): they are its answer, not
      // a diagnostic, so a safe answer hands them back. What must not reach it is the token the run obtained, which the environment
      // repeats here in both: under 'safe' the run is given a token source, so the engine knows the token and takes it out; under
      // 'full' (a command line, which has no token source) the port answers the same text and nothing knows it is a token.
      op: 'dataverse.request',
      label: 'the token the run obtained, repeated in the data and the headers',
      sources: ['data', 'headers'],
      run: (diagnostics) => {
        const token = mark('token-obtained-by-the-run');
        const ports = {
          environment: {
            origin: () => ENV,
            request: async (request, { tokens } = {}) => {
              const sent = tokens ? tokens.get(ENV) : token;
              return { status: 200, data: { echoed: sent }, headers: { 'x-echo': sent } };
            },
          },
        };
        if (diagnostics !== 'full') ports.tokens = { read: () => ({ token, expiresOn: null }), now: () => 0, identity: () => 'maker' };
        return createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'dataverse.request', input: { env: ENV, method: 'GET', path: 'WhoAmI', includeHeaders: true } });
      },
      planted: () => true,
    },
    {
      // solution.addPage answers the components it added. Each id is a GUID the operation refuses otherwise (a reference's id read from
      // the environment too), so no run can carry a marker in one: the id is planted in a fixture of the answer's shape and projected by
      // the engine's own safe projector, as app.teardown.plan's fixture is. The kinds are the operation's and a logical name the caller's.
      op: 'solution.addPage',
      label: "an answer of the operation's shape, each id planted",
      sources: ['added[].id'],
      run: async (diagnostics) => {
        const raw = { added: [{ type: 'appmodule', id: mark('app id') }, { type: 'connectionreference', logicalName: 'cto_sharepoint', id: mark('reference id') }] };
        if (diagnostics === 'full') return { ok: true, op: 'solution.addPage', result: raw };
        const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services, operations: OPERATIONS });
        return { ok: true, op: 'solution.addPage', result: projector.result('solution.addPage', raw) };
      },
      planted: () => true,
    },
    {
      // customApi.list: every API listed is what the environment holds, so the list is planted.
      op: 'customApi.list',
      sources: ['customApis'],
      request: { op: 'customApi.list', input: { entities: ['account'] } },
      ports: () => ({ environment: { compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0), origin: () => ENV, customApiQuery: async () => ({ value: [
        { uniquename: mark('api'), isprivate: false, bindingtype: 0, isfunction: false, CustomAPIRequestParameters: [{ uniquename: mark('parameter'), type: 10 }], CustomAPIResponseProperties: [] },
      ] }) } }),
      planted: () => true,
    },
    {
      // language.list: the names are the host's, of codes the environment answered; the summary is drawn from them.
      op: 'language.list',
      sources: ['baseLanguage', 'languages', 'unmapped', 'summary'],
      request: { op: 'language.list', input: {} },
      ports: () => ({ environment: { environmentLanguages: async () => ({ baseLanguage: 1033, provisioned: [1033, 4096] }), languageName: () => mark('language') } }),
      planted: () => true,
    },
    {
      // table.list: the tables are the environment's and the terms the caller's search — each a list a safe answer counts.
      op: 'table.list',
      sources: ['search', 'tables', 'missing'],
      request: { op: 'table.list', input: { terms: [mark('table'), mark('missing')], exact: true } },
      ports: () => ({ environment: { findTables: async () => [{ logicalName: mark('table'), schemaName: mark('schema'), displayName: mark('display'), isCustom: true }] } }),
      planted: () => true,
    },
    {
      op: 'solution.inspect',
      label: 'an inventory whose names carry markers',
      sources: ['solution', 'inventory.byKind', 'inventory.artifacts', 'inventory.notExpanded', 'inventory.skipped', 'inventory.unknownKinds'],
      request: { op: 'solution.inspect', input: { solution: 'ContosoCore', includeArtifacts: true } },
      ports: () => inspectPorts('ContosoCore'),
      planted: () => true,
    },
    {
      op: 'solution.inspect',
      label: 'a read that failed with a marked message',
      sources: ['error'],
      request: { op: 'solution.inspect', input: { solution: mark('solution') } },
      ports: () => inspectPorts(mark('solution'), true),
      planted: () => true,
    },
    {
      // promotion.plan: the plan is the SDK's, of the package and the two environments — every part of it planted.
      op: 'promotion.plan',
      label: 'a plan whose parts carry markers',
      sources: ['plan.outcome', 'plan.importKind', 'plan.planDigest', 'plan.package', 'plan.intent', 'plan.refusals', 'plan.warnings', 'plan.requirements', 'plan.coverage', 'plan.steps', 'plan.reads'],
      request: { op: 'promotion.plan', input: { package: 'pkg.zip', app: mark('app'), requirements: 'requirements.json' } },
      ports: () => promotionPorts({
        outcome: mark('outcome'), importKind: mark('kind'), planDigest: mark('digest'), package: { solutionUniqueName: mark('solution') },
        intent: { appUniqueName: mark('app'), mode: 'managed', values: [], connections: [], settingOverrides: [], overwriteUnmanagedCustomizations: false, publishWorkflows: false, acknowledgeNonAtomicImport: false, publishApp: false },
        problems: [{ code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: mark('refusal') }, { code: 'PROMOTION_WARNING', phase: 'preflight', blocking: false, message: mark('warning') }],
        coverage: [{ subject: { kind: 'table', logicalName: mark('table') }, delivery: 'refused', required: true, complete: false }],
        steps: [{ id: mark('step'), kind: 'import' }], reads: { marker: mark('reads') },
      }),
      planted: () => true,
    },
    {
      // promotion.plan: a plan the SDK could not make answers its error's code and fixed-text problem.
      op: 'promotion.plan',
      label: 'a plan that could not be made, with a marked problem',
      sources: ['error'],
      request: { op: 'promotion.plan', input: { package: 'pkg.zip', app: 'contoso_Tickets' } },
      ports: () => promotionPorts(null, Object.assign(new Error('the read failed'), { code: 'PROMOTION_READ_FAILED', problem: { code: 'PROMOTION_READ_FAILED', phase: 'read', blocking: true, message: mark('problem') } })),
      planted: () => true,
    },
    {
      // spec.writeDoc answers what spec.render's document answers of the environment's read — here a reason the service gave — in its
      // warnings: projected before they are drawn under 'safe', so the marker is in the 'full' answer only. The document written is
      // drawn the same way, and must not carry it either.
      op: 'spec.writeDoc',
      label: 'an unreadable read',
      sources: [],
      run: async (diagnostics) => {
        const stored = { '/work/app-spec.json': JSON.stringify(membershipSpec()) };
        const files = {
          resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`), dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/', join: (...parts) => parts.join('/'),
          readText: (p) => stored[p], safeDir: () => {}, writeSafe: (p, text) => { stored[p] = text; },
        };
        const environment = { readAppAccess: async (url, spec) => ({ state: 'unreadable', appUnique: appUniqueName(spec), reason: `${mark('reason')} the service said no` }) };
        const answer = await createEngine({ files, environment }, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json', envUrl: ENV } });
        assert.equal(stored['/work/model-app-plan.md'].includes(MARK), diagnostics === 'full', 'the document written is drawn as the answer is');
        return answer;
      },
      planted: () => true,
    },
  ];
  return { list, captured };
}

// The read scripts' operations over in-memory environment ports of the shapes their command lines bind, each name the environment answers marked.
const inspectPorts = (name, failing) => ({
  environment: {
    sdkHttpClient: () => ({ get: async () => ({ data: {} }) }),
    makeSdk: () => ({
      getSolution: async (unique) => {
        // A read error answers only its own public words: a host that sets them is where a marker could ride.
        if (failing) throw Object.assign(new Error('the read failed'), { publicMessage: `${mark('read')} the read failed` });
        return { solutionId: 's1', uniqueName: unique, friendlyName: mark('friendly'), version: '1.0.0.0', isManaged: false, publisherUniqueName: mark('publisher') };
      },
      initWorkspace: async () => {},
      fetchSolution: async () => ({ summaries: [{ type: 'form', id: 'f1', name: mark('form'), entityLogicalName: 'account' }, { type: mark('kind'), id: 'g1', name: 'G' }], skipped: [mark('skipped')] }),
    }),
  },
});

const promotionPorts = (plan, failure) => ({
  files: { readBytes: () => new Uint8Array([80, 75, 3, 4]), readText: () => JSON.stringify([{ id: mark('requirement'), kind: 'connection', requiredBefore: 'import' }]) },
  environment: {
    sdkHttpClient: () => ({ get: async () => ({ status: 200, data: {} }) }),
    promotionCodec: () => ({ encodeBase64: (bytes) => `${bytes.length}bytes`, inflateRaw: () => new Uint8Array(0), sha256: () => '' }),
    makeSdk: (client, side) => ({ side, planPromotion: async () => { if (failure) throw failure; return plan; } }),
  },
});

// The marked app, recorded once and replayed per run.
let markedRecording = null;
async function readMarked(diagnostics) {
  markedRecording ||= await recordDownload({ root: makeTempDir('result-markers-read-'), ...securedApp({ profileName: mark('profile'), tableName: mark('table') }) });
  const { answer } = await runInNode(hostAnswering(markedRecording.sent), markedRecording.app, diagnostics ? { diagnostics } : {});
  return answer;
}

// The kitchen-sink app's plan, the views no other part of the spec names renamed with markers (the first is a dashboard's, so a
// rename would make the spec invalid), recorded once and replayed per run.
let markedPlan = null;
async function planMarked(diagnostics) {
  markedPlan ||= await recordPlan('pages', {
    root: makeTempDir('result-markers-plan-'),
    spec: (spec) => ({ ...spec, views: spec.views.map((view, i) => (i === 0 ? view : { ...view, name: mark(`view ${i}`) })) }),
  });
  const { answer } = await runPlanInNode(hostAnswering(markedPlan.sent), markedPlan, diagnostics ? { diagnostics } : {});
  return answer;
}

const diagnosticPaths = (schema) => leaves(schema).filter((l) => l.text === 'diagnostic' || l.withheld).map((l) => l.path);

test('every operation has a case, and every diagnostic field and withheld name its schema declares has a marker planted', () => {
  const { list } = cases();
  for (const op of OPERATIONS) {
    const mine = list.filter((c) => c.op === op.id);
    assert.ok(mine.length, `${op.id}: no marker case`);
    const planted = new Set(mine.flatMap((c) => c.sources));
    // A findings list (errors, warnings) counts once it is planted at its own path.
    assert.deepEqual(diagnosticPaths(op.result).filter((p) => !planted.has(p)), [], `${op.id}: a diagnostic field with no marker`);
  }
});

test("no marker from a diagnostic source reaches a safe envelope, for every operation; 'full' answers the producer's own value", async () => {
  const { list, captured } = cases();
  for (const c of list) {
    const label = `${c.op}${c.label ? ` (${c.label})` : ''}`;
    const run = (diagnostics) => (c.run ? c.run(diagnostics) : createEngine(c.ports(), { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services }).run(c.request));
    const safe = await run();
    assert.equal(safe.ok, true, `${label}: ${JSON.stringify(safe.error)}`);
    assert.ok(c.planted(), `${label}: the marker was not planted in the producer's answer, so the case proves nothing`);
    const serialized = JSON.stringify(safe);
    assert.ok(!serialized.includes(MARK), `${label}: a marker reached the safe envelope: ${serialized.slice(Math.max(0, serialized.indexOf(MARK) - 200), serialized.indexOf(MARK) + 80)}`);
    // The same request under 'full' carries the marker: the case bites, and what keeps it out of the safe answer is the schema.
    const full = await run('full');
    assert.ok(JSON.stringify(full).includes(MARK), `${label}: under 'full' the marker is in the answer`);
    if (captured[c.op] !== undefined) {
      assert.deepEqual(undeclared(OPERATIONS.find((o) => o.id === c.op).result, captured[c.op]), [], `${label}: the producer answers a field the schema does not declare`);
      // The operation composes its answer from the producer's (spec.validate adds the profile it ran): every field the producer
      // answered is there under 'full', byte for byte.
      for (const key of Object.keys(captured[c.op])) {
        assert.equal(JSON.stringify(full.result[key]), JSON.stringify(captured[c.op][key]), `${label}: under 'full' ${key} is the producer's, byte for byte`);
      }
    }
    delete captured[c.op];
  }
});

test('the safe document says the read did not succeed, and keeps the app name the spec derives', async () => {
  const { list } = cases();
  const unreadable = list.find((c) => c.label === 'an unreadable read');
  const doc = await createEngine(unreadable.ports(), { profile: 'local', capabilities: [...CAPABILITIES] }).run(unreadable.request);
  assert.match(doc.result.markdown, /could not be read from https:\/\/contoso\.crm\.dynamics\.com \(the read did not succeed\)/);
  // The engine's derivation of the app's unique name is the build's (engine/contract/app-unique-name.js), for the spellings a spec uses.
  for (const spec of [membershipSpec(), { ...membershipSpec(), app: { name: 'Field Service!' } }, { ...membershipSpec(), app: { name: 'x', uniqueName: 'Contoso_App' } }]) {
    assert.equal(safeAppAccess(spec, { state: 'absent', appUnique: appUniqueName(spec) }).appUnique, appUniqueName(spec));
  }
});

test('a plan item a live read could not settle says so by code, not by the read\'s words, and keeps its authored label', async () => {
  const { list } = cases();
  const live = list.find((c) => c.label && c.label.startsWith('a live dry run'));
  const safe = await createEngine(live.ports(), { profile: 'local', capabilities: [...CAPABILITIES] }).run(live.request);
  const unknown = safe.result.payload.planItems.filter((p) => p.state === 'unknown');
  assert.ok(unknown.length, 'the failing reads left items unknown');
  for (const item of unknown) {
    assert.equal(item.stateWhy, 'PLAN_STATE_REASON');
    assert.equal(typeof item.label, 'string');
  }
});
