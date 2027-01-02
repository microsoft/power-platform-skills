'use strict'; // @test area=engine-core layer=unit kind=behaviour
// Safe answers are assembled from each operation's declared result schema (engine/result-schema.js). This test plants a distinct
// marker in every DIAGNOSTIC source the producers have — what a service, the SDK, a reader, a port or an exception said — and asserts
// that no marker reaches the serialized safe envelope, while the authored parts of the answer stay. It runs the real producers where
// the diagnostic comes from them: the plan's `stateWhy` from a failed read through the real dry run (scripts/host/sdk-build.js), the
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

const { createEngine, CAPABILITIES } = require('../../../../../../plugins/model-apps/engine/index.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { leaves, undeclared } = require('../../../../../../plugins/model-apps/engine/contract/result-schema.js');
const { safeAppAccess } = require('../../../../../../plugins/model-apps/engine/operations/spec-render.js');
const { runSdkBuild, appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { validateAppSpec, migrateAppSpec, pluginVersion } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { lintSpec } = require('../../../../../../plugins/model-apps/scripts/lint-app-spec.js');
const { renderAppSpecDoc } = require('../../../../../../plugins/model-apps/engine/features/app/spec-doc.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { membershipSpec } = require('../helpers/app-membership-sdk.js');
const { planFiles } = require('../../../engine/tests/helpers/plan-files.js');
const { applyPorts } = require('../../../engine/tests/helpers/apply-files.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { securedApp, recordDownload, hostAnswering, runInNode } = require('../helpers/app-read-replay.js');
const { recordPlan, runPlanInNode } = require('../helpers/teardown-plan-replay.js');
const { teardownOpCase } = require('../../../engine/tests/helpers/teardown-op-vectors.js');
const { dataFixVerbCase } = require('../../../engine/tests/helpers/data-fix-op-vectors.js');
const { settingsWorld } = require('../../../engine/tests/helpers/solution-settings-vectors.js');
const { createSafeProjector, fallbackEnvelope } = require('../../../../../../plugins/model-apps/engine/safe-envelope.js');
const { withVerifyRun } = require('../../../engine/tests/helpers/verify-environment.js');

const MARK = 'zqdiag';
const mark = (where) => `${MARK}-${where}`;

const READ = require('../helpers/read-op-ports.js');
// A read operation's run over its marked ports; `planted` holds once a run has read an environment port (so a marker was answered).
function readCase(op, label, sources, make) {
  let read = false;
  const { input } = make(mark);
  const ports = () => {
    const { input: _, ...made } = make(mark);
    const environment = Object.fromEntries(Object.entries(made.environment).map(([name, fn]) => [name, (...args) => { read = true; return fn(...args); }]));
    return { ...made, environment };
  };
  return { op, label, sources, request: { op, input }, ports, planted: () => read };
}
// A fixture of the operation's answer shape, projected by the engine's own safe projector, for what a run cannot carry a marker in.
// A fixture is planted only when it holds the marker AND the safe projector reads it as the answer's shape: a fixture of
// another shape projects to null, so no marker could reach the safe envelope whatever the schema said, and the case would prove nothing.
// A value outside an engine field's registry breaks the answer's contract: the projector throws RESULT_CONTRACT, and the engine's
// boundary (create-with-profile.js run) answers the fixed fallback envelope in its place — what such a case's safe run answers here.
function projectedCase(op, sources, raw) {
  const project = () => createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services, operations: OPERATIONS }).result(op, raw);
  const projected = () => {
    try {
      return { ok: true, op, result: project() };
    } catch (error) {
      if (error && error.code === 'RESULT_CONTRACT') return fallbackEnvelope(op);
      throw error;
    }
  };
  return {
    op,
    label: "an answer of the operation's shape, the computed values planted",
    sources,
    run: async (diagnostics) => (diagnostics === 'full' ? { ok: true, op, result: raw } : projected()),
    planted: () => {
      const safe = projected();
      return JSON.stringify(raw).includes(MARK) && (safe.ok ? safe.result !== null && typeof safe.result === 'object' : true);
    },
  };
}

const ENV = 'https://contoso.crm.dynamics.com';
// The services the Node host gives the engine, so the authoring operations judge a spec as the command line's validator does.
const services = { url: createNodeUrl(), facts: { pluginVersion: pluginVersion() } };

// An SDK whose every read rejects with a marked message: what a failed environment read looks like to the dry run.
const failingSdk = () => new Proxy({}, {
  get(target, key) {
    // A double without the SDK's request port: the engine sends its requests through its `dataverse`, as a facade's raw client.
    if (key === 'then' || key === Symbol.for('power-platform-skills.model-apps.dataverse-request-port')) return undefined;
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
      // The plan runs in the engine; its build's phases answer the payload (engine/tests/helpers/plan-files.js), kept as the answer it makes.
      ports: () => ({
        files: planFiles({
          build: async ({ spec }) => keep('app.plan', { ok: true, payload: await runSdkBuild(spec, { sdk: failingSdk(), apply: false, phases: ['data-model', 'app-shell'], emit: () => {}, warn: () => {} }) }).payload,
        }),
        environment: {},
      }),
      planted: () => captured['app.plan'].payload.planItems.some((p) => typeof p.stateWhy === 'string' && p.stateWhy.includes(MARK)),
    },
    {
      // The build and the changed-only flow are the host's ports: what they answer is the environment's, marked.
      op: 'app.build',
      label: 'a changed-only apply whose build fails, with a failed verify',
      sources: ['payload.errors', 'payload.warnings', 'payload.verify.missing', 'payload.changedOnly'],
      request: { op: 'app.build', input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', changedOnly: true, options: { apply: true } } },
      ports: () => {
        const { files, environment } = applyPorts();
        const answer = { ok: false, errors: [mark('error')], warnings: [mark('warning')], verify: { ok: false, present: 0, total: 1, missing: [mark('missing')] }, changedOnly: { decision: 'full', reason: mark('reason') } };
        return { files, environment: { ...environment, runChangedOnlyApply: async () => keep('app.build', { ok: false, payload: answer }).payload } };
      },
      planted: () => true,
    },
    {
      op: 'app.build',
      label: 'an apply the sign-in check refuses',
      sources: ['payload.error'],
      request: { op: 'app.build', input: { spec: membershipSpec(), env: ENV, workspaceDir: 'w', options: { apply: true } } },
      ports: () => {
        const { files, environment } = applyPorts();
        return { files, environment: { ...environment, preflightAuth: async () => ({ ok: false, error: keep('auth', mark('identity')) }) } };
      },
      planted: () => captured.auth === mark('identity'),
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
        files: planFiles({
          build: () => keep('app.plan', {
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
          }).payload,
        }),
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
      // The run's answer is planted whole (engine/verify/verify-run.js stood in): an inspection's problems and note are its own fixed text,
      // which no memory environment can mark, so the engine's projection of the answer is what this case tests.
      run: (diagnostics) => withVerifyRun(() => keep('app.verify', {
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
          }), () => createEngine({ files: {}, environment: {} }, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
        .run({ op: 'app.verify', input: { spec: membershipSpec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } })),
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
      sources: ['plan', 'errors', 'survivors', 'offer', 'lines[].label'],
      run: async (diagnostics) => {
        const raw = {
          ok: true, dryRun: true, plan: [mark('label')], errors: [{ step: mark('step'), message: mark('message') }], survivors: [mark('survivor')],
          offer: { lines: [mark('offered')], digest: mark('digest'), ids: [mark('offered id')] },
          lines: [{ phase: 'pages', n: 1, total: 1, label: mark('line') }],
        };
        if (diagnostics === 'full') return { ok: true, op: 'app.teardown.plan', result: raw };
        const projector = createSafeProjector({ profile: 'local', capabilities: [...CAPABILITIES], services, operations: OPERATIONS });
        return { ok: true, op: 'app.teardown.plan', result: projector.result('app.teardown.plan', raw) };
      },
      planted: () => true,
    },
    // dataverse.request and dataverse.read answer the data and the headers the caller asked for (the `requested` text class): they are
    // the answer, not a diagnostic, so a safe answer hands them back. What must not reach it is the token the run obtained, which the
    // environment repeats here in both: under 'safe' the run is given a token source, so the engine knows the token and takes it out;
    // under 'full' (a command line, which has no token source) the port answers the same text and nothing knows it is a token.
    ...[['dataverse.request', { method: 'GET' }], ['dataverse.read', {}]].map(([op, method]) => ({
      op,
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
          .run({ op, input: { env: ENV, ...method, path: op === 'dataverse.read' ? 'appmodules?$select=name' : 'WhoAmI', includeHeaders: true } });
      },
      planted: () => true,
    })),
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
      // app.teardown, through the engine over an SDK whose second delete fails with a marked message (engine/tests/helpers/
      // teardown-op-vectors.js): the run's error carries what the service said, so a safe answer counts it and never says it.
      op: 'app.teardown',
      label: 'a delete that fails in the middle, the service\'s words marked',
      sources: ['errors'],
      run: (diagnostics) => {
        const { input, ports } = teardownOpCase(services.url, { failAt: 2, failMessage: `HTTP 503: ${mark('service')}` });
        return createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'app.teardown', input });
      },
      planted: () => true,
    },
    // data.fix, through the engine over an in-memory folder whose name is marked (engine/tests/helpers/data-fix-op-vectors.js): the
    // files it answers are the host's own, so a safe answer says only that there is one. Its other fields are counts, digests and ids.
    ...[['a plan', 'plan', [], ['folder', 'review']], ['an approved plan applied', 'apply', ['plan'], ['resultFile']]].map(([label, verb, before, sources]) => ({
      op: 'data.fix',
      label: `${label}, its app folder marked`,
      sources,
      run: (diagnostics) => {
        const { input, ports } = dataFixVerbCase(verb, before, { appDir: `/work/${mark('app')}` });
        return createEngine(ports(), { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services }).run({ op: 'data.fix', input });
      },
      planted: () => true,
    })),
    // data.plan and data.add answer plan lines, table names and counts with no diagnostic field (their run over a stand-in environment
    // is engine/tests/helpers/sample-data-op-vectors.js, and result-schema-answers.test.js's): the values they compute — a step's phase,
    // a table's row count — are planted in a fixture of the answer's shape and projected by the engine's own safe projector.
    projectedCase('data.plan', ['steps[].phase'], { steps: [{ phase: mark('phase'), label: '2 sample record(s) -> contoso_customer' }] }),
    projectedCase('data.add', ['tables[].rows'], { tables: [{ table: 'contoso_customer', rows: mark('rows') }] }),
    // solution.settings, through the engine over its two ports held in memory (engine/tests/helpers/solution-settings-vectors.js),
    // every text the environment says marked: the SDK's warning that a staged copy stayed, and the refusal that sent an import to pac.
    {
      op: 'solution.settings',
      label: "a template whose staged copy stayed, the SDK's words marked",
      sources: ['warnings'],
      run: (diagnostics) => {
        const { input, ports } = settingsWorld('template-warned', mark);
        return createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'solution.settings', input });
      },
      planted: () => true,
    },
    {
      op: 'solution.settings',
      label: 'an import after a fallback to pac, the refusal marked',
      sources: ['fallback'],
      run: (diagnostics) => {
        const { input, ports } = settingsWorld('import-pac', mark);
        return createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'solution.settings', input });
      },
      planted: () => true,
    },
    // Its other fields are values the run computes (a route, a count, a job id it made, what was applied, a resend's status and wait)
    // or the path it was given: a fixture of the answer's shape plants each.
    projectedCase('solution.settings', ['source', 'out', 'environmentVariables', 'connectionReferences', 'importJobId', 'applied', 'importAttempts', 'importRefusals'], {
      source: mark('source'), out: mark('out'), environmentVariables: mark('variables'), connectionReferences: mark('references'),
      importJobId: mark('job'), applied: { environmentVariables: [mark('variable')] }, importAttempts: mark('attempts'),
      importRefusals: [{ importJobId: mark('refused job'), status: 429, code: mark('code'), waitedMs: 1000 }],
    }),
    // The read operations, through the engine's own features over in-memory ports in the shapes the command line's bindings answer
    // (helpers/read-op-ports.js), every text the environment or the maker's files say marked.
    readCase('ai.preflight', 'a gate off, its environment value indeterminate', ['features[].setting', 'features[].effectiveValue', 'adminActions'], READ.aiPreflight),
    readCase('ai.preflight', 'an app that could not be read', ['appError'], (say) => READ.aiPreflight(say, { appUnreadable: true })),
    readCase('page.sharedCheck', 'shared with an app the user has not confirmed', ['apps', 'unconfirmed', 'message'], READ.pageShared),
    readCase('page.baseCheck', 'the deployed page differs', ['deployedText', 'deployedCopyPath'], READ.pageBase),
    readCase('page.baseCheck', 'the deployed page could not be read', ['downloadError'], (say) => READ.pageBase(say, { pageUnreadable: true })),
    readCase('table.lookupMetadata', 'one table, one lookup', ['tables'], READ.lookupMetadata),
    readCase('app.commandStates', 'one button, its label', ['commands'], READ.commandStates),
    readCase('connector.describe', 'operations', ['operations'], (say) => READ.connector(say, 'operations')),
    readCase('connector.describe', 'one operation, after a fallback', ['operation', 'parameters', 'response', 'fallback'], (say) => READ.connector(say, 'operation')),
    readCase('connector.describe', 'a table', ['table', 'columns'], (say) => READ.connector(say, 'table')),
    readCase('connection.list', 'a connection after a fallback, and its reference', ['connections', 'connectionReferences', 'connectionsFallback'], READ.connections),
    readCase('customApi.list', 'a global API and one bound to a table', ['customApis'], READ.customApis),
    readCase('language.list', 'the base language and one without a culture', ['baseLanguage', 'languages', 'unmapped', 'summary'], READ.languages),
    readCase('table.list', 'an exact search with a missing term', ['search', 'tables', 'missing'], READ.tables),
    readCase('solution.inspect', 'an inventory whose names carry markers', ['solution', 'inventory.byKind', 'inventory.artifacts', 'inventory.notExpanded', 'inventory.skipped', 'inventory.unknownKinds'], READ.solutionInspect),
    readCase('solution.inspect', 'a read that failed with a marked message', ['error'], (say) => READ.solutionInspect(say, { failing: true })),
    readCase('promotion.plan', 'a plan whose parts carry markers', ['plan.outcome', 'plan.importKind', 'plan.planDigest', 'plan.package', 'plan.intent', 'plan.refusals', 'plan.warnings', 'plan.requirements', 'plan.coverage', 'plan.steps', 'plan.reads'], READ.promotionPlan),
    readCase('promotion.plan', 'a plan that could not be made, with a marked problem', ['error'], (say) => READ.promotionPlan(say, { failing: true })),
    {
      // spec.writeDoc answers what spec.render's document answers of the environment's read — here a reason the service gave — in its
      // warnings: projected before they are drawn under 'safe', so the marker is in the 'full' answer only. The document written is
      // drawn the same way, and must not carry it either.
      op: 'spec.writeDoc',
      label: 'an unreadable read',
      sources: [],
      run: async (diagnostics) => {
        const stored = {};
        const { input, ...ports } = READ.specDoc(mark, { stored });
        const answer = await createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], ...(diagnostics ? { diagnostics } : {}), services })
          .run({ op: 'spec.writeDoc', input });
        assert.equal(stored['/work/model-app-plan.md'].includes(MARK), diagnostics === 'full', 'the document written is drawn as the answer is');
        return answer;
      },
      planted: () => true,
    },
    // What a run cannot carry a marker in — a value the feature computes (a setting's scope, a SHA-256) or a GUID the environment
    // answers and the reader requires — is planted in a fixture of the answer's shape and projected by the engine's own safe projector.
    projectedCase('ai.preflight', ['features[].effectiveScope'], {
      features: [{ feature: 'formFill', enabled: false, setting: 'FormFillBarUXEnabled', effectiveValue: '0', effectiveScope: mark('scope'), effectiveIndeterminate: false }],
      adminActions: [],
    }),
    projectedCase('page.baseCheck', ['deployedSha256', 'localSha256'], {
      comparison: { marker: 'absent', deployed: 'unknown', local: 'no-base' }, deployedSha256: mark('deployed'), localSha256: mark('local'), contentSame: false,
    }),
    // app.teardown's other answers name what the environment and the workspace hold (a deleted artifact, a survivor, a refusal's unit):
    // a fixture of each of its shapes, every field planted.
    projectedCase('app.teardown', ['plan', 'deleted', 'skipped', 'stays', 'warnings', 'survivors', 'offer', 'settled', 'code', 'retry', 'unitId', 'nextStep', 'snapshotKept'], {
      ok: false, dryRun: false, plan: [mark('step')], deleted: { [mark('kind')]: [mark('name')] }, skipped: [mark('skipped')], stays: [mark('stays')], warnings: [mark('warning')],
      survivors: [mark('survivor')], offer: { lines: [mark('offered')], digest: mark('digest'), ids: [mark('offered id')] }, settled: [mark('settled')], code: mark('code'), retry: mark('retry'), unitId: mark('unit'), nextStep: mark('next'),
      snapshotKept: mark('snapshot kept'),
    }),
    projectedCase('app.commandStates', ['app.uniqueName', 'app.appId', 'tables'], {
      app: { uniqueName: mark('app'), appId: mark('app id') }, optimisticConcurrency: true,
      tables: [{ entity: 'contoso_note', metadataId: mark('table id'), inApp: true }], count: 0, candidates: 0, commands: [],
    }),
    // dataverseOperation.list reads nothing from the environment or the maker's files — every value it answers is the reviewed
    // catalogue's own — so it declares no diagnostic field. A fixture of its answer's shape with a field it does not declare, planted,
    // shows the safe projector keeps to the schema.
    projectedCase('dataverseOperation.list', [], {
      ok: true, catalogueVersion: 1, verification: { mode: 'catalog', environment: 'not-checked', runtime: 'not-checked', privileges: 'not-checked' },
      operations: [], undeclared: mark('undeclared'),
    }),
    // connectionReference.create answers the id the environment holds the reference at (a presence field) beside the logical name
    // the maker gave it.
    projectedCase('connectionReference.create', ['connectionReferenceId'], { ok: true, connectionReferenceId: mark('id'), logicalName: 'contoso_ref' }),
    // entities.provision answers the names it was asked for beside what the environment answered for each (presence fields): the
    // logical names, entity set names and metadata ids, a relationship's lookup, and the sample rows made.
    projectedCase('entities.provision', ['entities[].logicalName', 'entities[].entitySetName', 'entities[].metadataId', 'columns[].logicalName', 'columns[].metadataId', 'relationships[].metadataId', 'relationships[].lookupLogicalName', 'records'], {
      ok: true,
      solution: 'ContosoSolution',
      entities: [{ schemaName: 'cto_ticket', logicalName: mark('logical'), entitySetName: mark('set'), metadataId: mark('table') }],
      columns: [{ table: 'cto_ticket', schemaName: 'cto_code', logicalName: mark('column'), metadataId: mark('column-id') }],
      relationships: [{ kind: '1n', schemaName: 'cto_ticket_parent', metadataId: mark('relationship'), lookupLogicalName: mark('lookup') }],
      records: { cto_ticket: [mark('row')] },
    }),
    // app.create answers the name it was asked for beside what the environment answered, or the run chose, for each (presence
    // fields): the ids, the unique name, the solution's spelling, the language, the pages' titles, the tables, views and warnings.
    projectedCase('app.create', ['appId', 'uniqueName', 'solution', 'sitemapId', 'languageCode', 'navigation.pages[].pageId', 'navigation.pages[].title', 'dataSources', 'pinnedViews', 'warnings'], {
      ok: true,
      appId: mark('app'),
      uniqueName: mark('unique'),
      name: 'Account Metrics',
      published: false,
      unpublishedChanges: true,
      solution: mark('solution'),
      addedToSolution: true,
      inSolution: ['app', 'sitemap', 'pages'],
      sitemapId: mark('sitemap'),
      languageCode: mark('language'),
      navigation: { area: 'Main', group: 'Pages', pages: [{ pageId: mark('page'), title: mark('title') }] },
      dataSources: [mark('table')],
      pinnedViews: [mark('view')],
      warnings: [mark('warning')],
    }),
    // page.upload answers the page's and the app's ids, a draft's state, the solution's spelling and the turn as the backend gave them
    // (presence fields), and its warnings.
    projectedCase('page.upload', ['pageId', 'appId', 'publish', 'pendingPublish', 'draftFingerprint', 'placementState', 'solution', 'turn', 'warnings'], {
      ok: true,
      pageId: mark('page'),
      appId: mark('app'),
      updated: false,
      addedToSitemap: true,
      draft: true,
      publish: mark('publish'),
      saved: true,
      pendingPublish: mark('pending'),
      draftFingerprint: mark('fingerprint'),
      placementState: mark('placement'),
      solution: mark('solution'),
      addedToSolution: true,
      turn: mark('turn'),
      warnings: [mark('warning')],
    }),
    // page.command answers, whichever command ran, the ids, names, folders, files and the backend's facts as present or not, and its
    // lists counted: one answer plants every field any command answers.
    projectedCase('page.command', ['pages', 'appId', 'pageId', 'outputDirectory', 'outputFile', 'dataSources', 'detail', 'title', 'pendingPublish', 'placementState', 'pinnedViews', 'languageCode', 'deleted', 'historyRemoved', 'verified', 'action', 'warnings'], {
      ok: true,
      scope: 'app',
      layer: 'saved',
      count: 1,
      pages: [mark('listed page')],
      appId: mark('app'),
      pageId: mark('page'),
      outputDirectory: mark('folder'),
      outputFile: mark('file'),
      dataSources: mark('table'),
      detail: mark('detail'),
      bytes: 10,
      added: true,
      alreadyPlaced: false,
      title: mark('title'),
      appEdited: true,
      published: false,
      pendingPublish: mark('pending'),
      placementState: mark('placement'),
      pinnedViews: mark('view'),
      languageCode: mark('language'),
      deleted: mark('deleted'),
      historyRemoved: mark('history'),
      verified: mark('verified'),
      action: mark('action'),
      warnings: [mark('warning')],
    }),
    // configuration.recover answers where the workspace is, what its receipt and quarantines hold, and inspect's or prepare's next
    // steps, a unit's id and a one-use approval token: a fixture of inspect's and of prepare's shape, every field planted.
    projectedCase('configuration.recover', ['workspaceDir', 'receiptReason', 'revision', 'quarantines', 'orphanArchives', 'units', 'manualCompletionNote', 'nextSteps'], {
      ok: true, command: 'inspect', workspaceDir: mark('workspace'), receipt: 'invalid', receiptReason: mark('reason'), revision: mark('revision'),
      quarantines: [{ quarantineId: mark('quarantine') }], orphanArchives: [mark('archive')], unknownEntries: 0, units: [{ unitId: mark('unit') }],
      serviceReads: 2, manualCompletionNote: mark('note'), clear: false, nextSteps: [mark('step')],
    }),
    projectedCase('configuration.recover', ['unitId', 'approvalToken', 'observation', 'nextStep'], {
      ok: true, command: 'prepare', unitId: mark('unit'), resolution: 'accept-current', approvalToken: mark('token'), revision: mark('revision'),
      privateAcknowledgmentRequired: false, observation: { outcome: mark('outcome') }, serviceReads: 3, nextStep: mark('next'),
    }),
  ];
  return { list, captured };
}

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
    // A marked value outside an engine field's registry is a broken contract: the engine answers its fixed envelope (projectedCase).
    if (!(safe.ok === false && c.run && JSON.stringify(safe) === JSON.stringify(fallbackEnvelope(c.op)))) assert.equal(safe.ok, true, `${label}: ${JSON.stringify(safe.error)}`);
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
  const safe = await createEngine(live.ports(), { profile: 'local', capabilities: [...CAPABILITIES], services }).run(live.request);
  const unknown = safe.result.payload.planItems.filter((p) => p.state === 'unknown');
  assert.ok(unknown.length, 'the failing reads left items unknown');
  for (const item of unknown) {
    assert.equal(item.stateWhy, 'PLAN_STATE_REASON');
    assert.equal(typeof item.label, 'string');
  }
});
