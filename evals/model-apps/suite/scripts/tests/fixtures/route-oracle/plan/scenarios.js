'use strict';
// The plan scenarios of the route oracle (record-route-oracle.js): the build command line's dry run (no --apply) and its
// --preview-push, run whole through the real command line against the stateful in-memory organisation
// (helpers/route-oracle-org.js). A dry run is what a maker reads and approves before an apply, so what it reads, prints, writes
// and how it ends are pinned here as the product runs it today; the stream holds stdout, stderr and the exit, so each recording
// is also the command line's golden for that case.
//
// Like every route-oracle recording, these are recorded and replayed on the product route with NOTHING injected into the command's
// host selection (`route: 'product'`; record-route-oracle.js buildRouteOf): the run takes whatever host the product chooses for a
// dry run, so a later change of that choice is held to the same bytes.
//
// A check replays from what a recording wrote into its fixture (inputs and completions), so this module runs only when a fixture
// is recorded.

const fs = require('fs');
const path = require('path');
const org = require('../../../helpers/route-oracle-org.js');
const { specs } = require('../build/scenarios.js');

const ENTRY = 'scripts/build-model-app.js';
const PLAN = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--non-interactive'];
const PREVIEW = [...PLAN, '--preview-push'];
// The cold apply and publish every scenario over an app that exists starts from (setupSpec `prior`; not itself recorded).
const BUILT = { argv: specs.PUBLISH };

// The representative app after a maker's edits: a column added, the view's columns, the form's fields and the app's description
// changed — drift on every layer a dry run compares.
const COLUMN = { schemaName: 'contoso_owner', displayName: 'Owner', type: 'Text' };
const drifted = () => {
  const s = specs.appSpec();
  s.entities[0].columns = [...s.entities[0].columns, COLUMN];
  s.views[0].columns = ['contoso_name', 'contoso_owner'];
  s.forms[0].tabs[0].sections[0].fields = ['contoso_name', 'contoso_owner'];
  return { ...s, app: { ...s.app, description: 'Projects and owners' } };
};
// What a preview can show (host/sdk-build.js previewTargetOf): the build's own edit of a view it reuses — the spec's columns the
// live view lacks and an explicit description (viewReconcileEdits only adds columns, so a column taken out of the spec changes
// nothing) — and a chart it would create. A form or the app is reconciled only while the build runs, so it is listed as
// `noTypedTarget`; preview-nothing shows that over the unchanged app.
// The app built with two of the view's three columns; the spec then has all three and a description of its own.
const viewNarrow = () => { const s = specs.appSpec(); s.views[0].columns = ['contoso_name', 'contoso_status']; return s; };
const viewWidened = () => { const s = specs.appSpec(); s.views[0] = { ...s.views[0], description: 'Open projects and when they are due' }; return s; };
// The built app, with a chart on its table added to the spec.
const charted = () => ({ ...specs.appSpec(), charts: [{ entity: 'contoso_project', name: 'Projects by Status', chartType: 'Pie', groupBy: 'contoso_status', measure: 'count' }] });

// Declared (managed whole) components together: a business rule, a main form and a dashboard on the rule's table.
const declared = () => ({ ...specs.ruleSpec(), createIdentity: 'stable-v1', forms: specs.declaredFormSpec().forms, dashboards: specs.declaredDashboardSpec().dashboards });

// The app folder's workspace, as a build bound it, rebound by hand to another environment (a folder copied from another
// environment's app): the dry run names the mismatch and still plans.
const OTHER_ENVIRONMENT = 'https://fabrikam.crm.dynamics.com';
function bindElsewhere({ app }) {
  const file = path.join(app, '.maker-workspace', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, `${JSON.stringify({ ...manifest, instanceUrl: OTHER_ENVIRONMENT }, null, 2)}\n`);
}

// The first probe a dry run sends: the table's metadata read.
const FIRST_READ = /^GET \/EntityDefinitions\(LogicalName='contoso_project'\)/;
// No route to the environment: every try of every read fails before an answer (a name that does not resolve).
const UNREACHABLE = [1, 2, 3, 4].flatMap((call) => [1, 2, 3, 4, 5, 6].map((attempt) => ({ op: /^GET /, call, attempt, answer: { lost: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', applied: false } })));
const EXPIRED = [{ op: FIRST_READ, answer: org.odataError(401, '0x80040220', 'the token has expired') }];
const THROTTLED = [{ op: FIRST_READ, answer: org.odataError(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' }) }];

// A large app: the representative app's table with 200 views and 200 main forms on it.
const large = () => {
  const s = specs.appSpec();
  const view = s.views[0], form = s.forms[0];
  return { ...s, views: Array.from({ length: 200 }, (_, i) => ({ ...view, name: `${view.name} ${i + 1}` })), forms: Array.from({ length: 200 }, (_, i) => ({ ...form, name: `${form.name} ${i + 1}` })) };
};
// The representative app with its view on a table the spec does not declare.
const unknownTable = () => { const s = specs.appSpec(); s.views[0].entity = 'contoso_nothere'; return s; };
// The representative app's spec file, rewritten as `shape` makes its text (a byte order mark, CRLF line ends).
const rawSpec = (shape) => async (context) => {
  await org.setupSpec(specs.appSpec())(context);
  const file = path.join(context.runDir, 'app', 'app-spec.json');
  fs.writeFileSync(file, shape(fs.readFileSync(file, 'utf8')));
};

const plan = (summary, extra) => ({ summary, argv: PLAN, cwd: '<run>/app', answer: org.answerWith({}), facts: [{ kind: 'end', status: 0 }], ...extra });

// A preview reads each written component's solution layers (msdyn_componentlayers), which the in-memory organisation does not
// model: answered here as the service answers for a component only an unmanaged solution touched — its one `Active` layer
// (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/msdyn_componentlayer). One rule per
// call, since a preview reads the layers of each artifact it previews.
const ACTIVE_LAYER = org.jsonAnswer(200, { value: [{ msdyn_order: 1, msdyn_solutionname: 'Active', msdyn_publishername: 'contoso', msdyn_overwritetime: '1900-01-01T00:00:00Z' }] });
const LAYERS = Array.from({ length: 16 }, (_, i) => ({ op: /^GET \/msdyn_componentlayers\?/, call: i + 1, answer: ACTIVE_LAYER }));
const preview = (summary, extra) => plan(summary, { argv: PREVIEW, answer: org.answerWith({ inject: LAYERS }), ...extra });

const scenarios = {
  'plan-cold': plan('a dry run of the representative app against an environment that has none of it: the live plan reads, the plan printed, nothing written to the environment', {
    setup: org.setupSpec(specs.appSpec()),
  }),
  'plan-unchanged': plan('a dry run over the app a cold apply and publish left, the spec unchanged: every step found present', {
    setup: org.setupSpec(specs.appSpec(), { prior: BUILT }),
  }),
  'plan-drift': plan('a dry run over the app a cold apply left, the spec since edited (a column added; the view, form and app description changed)', {
    setup: org.setupSpec(drifted(), { prior: { ...BUILT, spec: specs.appSpec() } }),
  }),
  'plan-declared': plan('a cold dry run of declared (managed whole) components: a business rule, a main form and a dashboard', {
    setup: org.setupSpec(declared()),
    answer: org.answerWith({ workflows: true }),
  }),
  'plan-configuration': plan('a cold dry run of protected configuration with its per-environment deployment settings file', {
    argv: [...PLAN, '--deployment-settings', 'deployment-settings.json'],
    setup: org.setupSpec(specs.protectedSpec(), { files: specs.SETTINGS }),
    answer: org.answerWith(specs.CONFIGURATION),
  }),
  'plan-pages': plan('a cold dry run of an app whose navigation is one generative page', {
    setup: org.setupSpec(specs.pageSpec(), { files: specs.PAGE_FILES }),
  }),
  'plan-stage-data': plan('a cold dry run of the data stage only (--stage data)', {
    argv: [...PLAN, '--stage', 'data'],
    setup: org.setupSpec(specs.appSpec()),
  }),
  'plan-changed-only': plan('a --changed-only dry run over the app a cold --changed-only apply left, the spec unchanged', {
    argv: [...PLAN, '--changed-only'],
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: [...specs.PUBLISH, '--changed-only'] } }),
  }),
  'preview-view-edit': preview('a --preview-push dry run over the built app, the spec\'s view given a column the live view lacks and a description', {
    setup: org.setupSpec(viewWidened(), { prior: { ...BUILT, spec: viewNarrow() } }),
  }),
  'preview-chart-create': preview('a --preview-push dry run over the built app, a chart on its table added to the spec', {
    setup: org.setupSpec(charted(), { prior: { ...BUILT, spec: specs.appSpec() } }),
  }),
  'plan-offline': plan('a dry run with --no-live-plan over the built app: the plan from the spec and the workspace alone, nothing sent', {
    argv: [...PLAN, '--no-live-plan'],
    setup: org.setupSpec(specs.appSpec(), { prior: BUILT }),
  }),
  'preview-nothing': preview('a --preview-push dry run over the built app, the spec unchanged: nothing to push', {
    setup: org.setupSpec(specs.appSpec(), { prior: BUILT }),
  }),
  'plan-folder-elsewhere': plan('a dry run over an app folder whose workspace is bound to another environment', {
    setup: org.setupSpec(specs.appSpec(), { prior: { ...BUILT, after: bindElsewhere } }),
  }),
  'plan-workspace-missing': plan('a dry run naming a workspace folder (--workspace) that does not exist', {
    argv: [...PLAN, '--workspace', 'no-such-workspace'],
    setup: org.setupSpec(specs.appSpec()),
  }),
  'plan-workspace-linked': plan('a dry run over the built app whose workspace lives outside the app folder (--workspace), as the apply that built it used', {
    argv: [...PLAN, '--workspace', '../linked-workspace'],
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: [...specs.PUBLISH, '--workspace', '../linked-workspace'] } }),
  }),
  'plan-unreachable': plan('a dry run whose environment cannot be reached: every try of every read fails before an answer', {
    setup: org.setupSpec(specs.appSpec()),
    answer: org.answerWith({ inject: UNREACHABLE }),
    facts: [{ kind: 'end', status: 0 }],
  }),
  'plan-expired': plan('a dry run whose first read is answered 401 (an expired token)', {
    setup: org.setupSpec(specs.appSpec()),
    answer: org.answerWith({ inject: EXPIRED }),
    facts: [{ kind: 'end', status: 0 }],
  }),
  'plan-throttled': plan('a dry run whose first read is answered 429 with Retry-After: the read waited for and sent again', {
    setup: org.setupSpec(specs.appSpec()),
    answer: org.answerWith({ inject: THROTTLED }),
    facts: [{ kind: 'end', status: 0 }],
  }),
  'plan-large': plan('a cold dry run of a large app: 200 views and 200 main forms on one table', {
    setup: org.setupSpec(large()),
  }),
  'plan-large-offline': plan('a dry run with --no-live-plan of a large app (200 views and 200 main forms): the plan from the spec alone', {
    argv: [...PLAN, '--no-live-plan'],
    setup: org.setupSpec(large()),
  }),
  'plan-pageless-offline': plan('a cold dry run with --no-live-plan of an app with no page', {
    argv: [...PLAN, '--no-live-plan'],
    setup: org.setupSpec(specs.appSpec()),
  }),
  'plan-changed-only-offline': plan('a --changed-only dry run with --no-live-plan over an app folder no apply has used', {
    argv: [...PLAN, '--changed-only', '--no-live-plan'],
    setup: org.setupSpec(specs.appSpec()),
  }),
  'plan-refused-spec': plan('a dry run of a spec the build refuses (a view on a table the spec does not declare): the findings, nothing sent', {
    setup: org.setupSpec(unknownTable()),
    facts: [{ kind: 'end', status: 1 }],
  }),
  'plan-spec-bom': plan('a dry run with --no-live-plan of a spec file that starts with a byte order mark', {
    argv: [...PLAN, '--no-live-plan'],
    setup: rawSpec((text) => `\uFEFF${text}`),
    facts: [{ kind: 'end', status: 1 }],
  }),
  'plan-spec-crlf': plan('a dry run with --no-live-plan of a spec file written with CRLF line ends', {
    argv: [...PLAN, '--no-live-plan'],
    setup: rawSpec((text) => text.replace(/\n/g, '\r\n')),
  }),
};

// A dry run reads what the whole build would touch, and a preview fetches each artifact whole; each request is recorded whole.
const maxBytes = 512 * 1024;
// The in-memory organisation answers asynchronously (helpers/route-oracle-org.js), so every answer is given on a turn of its
// own, in send order, in recording and replay alike.
const answerTurn = 'immediate';

module.exports = { operation: 'plan', entry: ENTRY, route: 'product', maxBytes, answerTurn, scenarios };
