'use strict';
// The verify scenarios of the route oracle (record-route-oracle.js): verify-model-app.js run whole, through its real command
// line, against the stateful in-memory organisation (helpers/route-oracle-org.js) after a prior build (run in the set-up) left
// the app there; and the build's own verify (`--verify`), which runs inside the build once it applied. A check replays from what
// a recording wrote into its fixture (inputs and completions), so this module runs only when a fixture is recorded.

const org = require('../../../helpers/route-oracle-org.js');
const { specs } = require('../build/scenarios.js');

const ENTRY = 'scripts/verify-model-app.js';
const VERIFY = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json'];
const themedSpec = () => org.spec({ app: { theme: specs.THEME } });
// The representative app without its view: what a build that never made the view leaves for verify to find missing.
const withoutView = () => ({ ...specs.appSpec(), views: [] });

// A one-form app whose tab and section captions are Spanish words, built in the base language (1033) and verified in Spanish (3082):
// the form's read carries 1033 only, so verify reads the captions from the solution's translation export, where the Spanish
// translations a maker imported are.
const SPANISH = [...VERIFY, '--language-code', '3082'];
const captionSpec = () => org.spec({ forms: [{ entity: 'contoso_project', name: 'Proyecto', layout: 'explicit', tabs: [{ label: 'Resumen', sections: [{ label: 'Detalles', fields: ['contoso_name'] }] }] }] });
const TRANSLATED = { translations: { 3082: { Resumen: 'Resumen', Detalles: 'Detalles' } } };
// An organisation with Spanish provisioned beside its base language: a build may write its labels in Spanish (`--language-code 3082`).
const SPANISH_PROVISIONED = { provisionedLanguages: [1033, 3082] };
const STALE_TRANSLATION = { translations: { 3082: { Resumen: 'Antiguo', Detalles: 'Detalles' } } };

// The same verification through the one-process dispatcher (modelapps.js app.verify): the engine's operation, run by another host.
const DISPATCH = 'scripts/modelapps.js';
const DISPATCHED = ['app.verify', ...VERIFY];
// The catalog scan, the first read every verify makes of the tables: a read fault there is a fault of the run's reads. Every
// attempt is answered with it, so a fault the client retries is still a fault when it gives up.
const CATALOG = /^GET \/EntityDefinitions\?\$select=LogicalName/;
const faultAll = (answer) => Array.from({ length: 8 }, (_, i) => ({ op: CATALOG, attempt: i + 1, answer }));
const CATALOG_READ = `GET ${org.ENVIRONMENT}/api/data/v9.0/EntityDefinitions?$select=LogicalName%2CSchemaName%2CEntitySetName%2CDisplayName%2CIsCustomEntity`;
const LANGUAGE_READ = `GET ${org.ENVIRONMENT}/api/data/v9.0/organizations?$select=languagecode&$top=1`;
// What each fault is expected to do: the run fails; a fault the client retries (all but a 404) is read again first; and the
// dispatcher answers it as a failed operation.
const faultFacts = (status, entry) => [
  { kind: 'end', status: 1 },
  ...(status === '404' ? [] : [{ kind: 'retried', op: CATALOG_READ }]),
  ...(entry ? [{ kind: 'stdout-json', match: { ok: false, error: { code: 'OPERATION_FAILED' } } }] : []),
];
const FAULTS = {
  401: org.odataError(401, '0x80040220', 'the token has expired'),
  404: org.odataError(404, '0x80060888', 'Resource not found for the segment \'EntityDefinitions\'.'),
  429: org.odataError(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' }),
  500: org.odataError(500, '0x80040216', 'An unexpected error occurred.'),
};
// A spec whose app folder holds text that is not JSON; and one the verification refuses (no app to verify).
const writeSpecText = (text) => async (ctx) => {
  await org.setupSpec(org.spec())(ctx);
  require('node:fs').writeFileSync(require('node:path').join(ctx.runDir, 'app', 'app-spec.json'), text);
};
const withoutApp = () => { const s = org.spec(); delete s.app; return s; };
const withoutSolution = () => { const s = org.spec(); delete s.solution; return s; };
// A verify of an environment where nothing was built: every read answered, and everything declared missing.
const unbuilt = (extra = {}) => ({ cwd: '<run>/app', setup: org.setupSpec(org.spec()), answer: org.answerWith({}), ...extra });
const faultScenarios = (prefix, entry, argv) => Object.fromEntries([
  ...Object.entries(FAULTS).map(([status, answer]) => [`${prefix}read-${status}`, {
    summary: `verify${entry ? ' through the dispatcher' : ''} whose catalog read is answered ${status} on every attempt`,
    ...(entry ? { entry } : {}), argv, ...unbuilt({ answer: org.answerWith({ inject: faultAll(answer) }) }),
    facts: faultFacts(status, entry),
  }]),
  [`${prefix}read-reset`, {
    summary: `verify${entry ? ' through the dispatcher' : ''} whose catalog read loses its answer (connection reset) on every attempt`,
    ...(entry ? { entry } : {}), argv, ...unbuilt({ answer: org.answerWith({ inject: faultAll(org.lost(false)) }) }),
    facts: faultFacts('reset', entry),
  }],
]);

const scenarios = {
  ...faultScenarios('', null, VERIFY),
  ...faultScenarios('dispatch-', DISPATCH, DISPATCHED),
  'unbuilt-app': {
    summary: 'verify of an app that was never built: every declared artifact reported missing, and a failing exit',
    argv: VERIFY,
    ...unbuilt(),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false } }],
  },
  'no-solution': {
    summary: 'verify of a spec that names no solution, in an environment where nothing was built',
    argv: VERIFY,
    ...unbuilt({ setup: org.setupSpec(withoutSolution()) }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false, errors: ['solution.uniqueName is required', 'solution.publisherPrefix is required'] } }],
  },
  'refused-spec': {
    summary: 'verify of a spec with no app: refused by the verification\'s validation before anything is read',
    argv: VERIFY,
    ...unbuilt({ setup: org.setupSpec(withoutApp()) }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false, errors: ['app.name is required'] } }],
  },
  'malformed-spec': {
    summary: 'verify of an app folder whose app-spec.json is not JSON',
    argv: VERIFY,
    ...unbuilt({ setup: writeSpecText('{ "schemaVersion": 2, "app":') }),
    facts: [{ kind: 'end', status: 1 }],
  },
  'inspect-components': {
    summary: 'verify --inspect-components of the representative app right after a published build of it',
    argv: [...VERIFY, '--inspect-components'],
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: specs.PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, missing: [] } }],
  },
  'unverified-language': {
    summary: 'verify of the representative app whose organisation language cannot be read: the form labels listed as unverified beside a pass',
    argv: VERIFY,
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: specs.PUBLISH } }),
    // A refusal the client does not retry: one read, so its answer cannot land on either side of a concurrent read by timing alone.
    answer: org.answerWith({ inject: [{ op: /^GET \/organizations\?\$select=languagecode/, attempt: 1, answer: org.odataError(403, '0x80040220', 'Principal user is missing prvReadOrganization privilege.') }] }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: LANGUAGE_READ, count: 1 }, { kind: 'stdout-json', match: { ok: true, missing: [] } }],
  },
  'dispatch-built-app': {
    summary: 'the dispatcher\'s app.verify of the representative app right after a published build of it',
    entry: DISPATCH,
    argv: DISPATCHED,
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: specs.PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, op: 'app.verify', result: { report: { ok: true } } } }],
  },
  'dispatch-missing-view': {
    summary: 'the dispatcher\'s app.verify of the representative app after a build of it without its view',
    entry: DISPATCH,
    argv: DISPATCHED,
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { spec: withoutView(), argv: specs.PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, op: 'app.verify', result: { report: { ok: false } } } }],
  },
  'dispatch-themed-app': {
    summary: 'the dispatcher\'s app.verify of a one-table app that declares an app theme, right after a published build of it',
    entry: DISPATCH,
    argv: DISPATCHED,
    cwd: '<run>/app',
    setup: org.setupSpec(themedSpec(), { prior: { argv: specs.PUBLISH }, envOptions: { themeDefinitions: true } }),
    answer: org.answerWith({ themeDefinitions: true }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, op: 'app.verify', result: { report: { ok: true } } } }],
  },
  'dispatch-inspect-components': {
    summary: 'the dispatcher\'s app.verify --inspect-components of an app that was never built',
    entry: DISPATCH,
    argv: [...DISPATCHED, '--inspect-components'],
    ...unbuilt(),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, op: 'app.verify', result: { report: { ok: false } } } }],
  },
  'dispatch-refused-spec': {
    summary: 'the dispatcher\'s app.verify of a spec with no app: the refusal envelope',
    entry: DISPATCH,
    argv: DISPATCHED,
    ...unbuilt({ setup: org.setupSpec(withoutApp()) }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false, error: { code: 'SPEC_INVALID' } } }],
  },
  'dispatch-malformed-spec': {
    summary: 'the dispatcher\'s app.verify of an app folder whose app-spec.json is not JSON',
    entry: DISPATCH,
    argv: DISPATCHED,
    ...unbuilt({ setup: writeSpecText('{ "schemaVersion": 2, "app":') }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false, error: { code: 'INVALID_INPUT' } } }],
  },
  'captions-exported': {
    summary: 'verify in Spanish of a form built in English with Spanish translations imported: the captions read from one translation export, and a pass',
    argv: SPANISH,
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(captionSpec(), { prior: { argv: specs.PUBLISH } }),
    answer: org.answerWith(TRANSLATED),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/solutions/Microsoft.Dynamics.CRM.ExportTranslation`, count: 1, bodyIncludes: ['"SolutionName":"ContosoOracleBuild"'] }],
  },
  'captions-exported-stale': {
    summary: 'the same verify where the imported Spanish caption of the tab differs from the spec: reported, and a failing exit',
    argv: SPANISH,
    cwd: '<run>/app',
    setup: org.setupSpec(captionSpec(), { prior: { argv: specs.PUBLISH } }),
    answer: org.answerWith(STALE_TRANSLATION),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: `POST ${org.ENVIRONMENT}/api/data/v9.0/solutions/Microsoft.Dynamics.CRM.ExportTranslation`, count: 1 }, { kind: 'stdout-json', match: { ok: false, present: 8, total: 9 } }],
  },
  'build-captions-inline': {
    summary: 'a published rebuild in Spanish (--language-code 3082, provisioned beside the base language) with the build\'s own verify (--verify), of the one-form app a first build made in the base language with Spanish translations imported: the captions the inline verify reads',
    entry: 'scripts/build-model-app.js',
    argv: ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--publish', '--verify', '--language-code', '3082'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(captionSpec(), { prior: { argv: specs.PUBLISH }, envOptions: SPANISH_PROVISIONED }),
    answer: org.answerWith({ ...TRANSLATED, ...SPANISH_PROVISIONED }),
    facts: [{ kind: 'end', status: 0 }],
  },
  'built-app': {
    summary: 'verify of the representative app (a table, a view, a form, a dashboard, the sitemap) right after a published build of it: every read, and a pass',
    argv: VERIFY,
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { argv: specs.PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, missing: [] } }],
  },
  'themed-app': {
    summary: 'verify of a one-table app that declares an app theme, right after a published build of it',
    argv: VERIFY,
    cwd: '<run>/app',
    setup: org.setupSpec(themedSpec(), { prior: { argv: specs.PUBLISH }, envOptions: { themeDefinitions: true } }),
    answer: org.answerWith({ themeDefinitions: true }),
    facts: [{ kind: 'end', status: 0 }, { kind: 'stdout-json', match: { ok: true, missing: [] } }],
  },
  'missing-view': {
    summary: 'verify of the representative app after a build of it without its view: the view reported missing and a failing exit',
    argv: VERIFY,
    cwd: '<run>/app',
    setup: org.setupSpec(specs.appSpec(), { prior: { spec: withoutView(), argv: specs.PUBLISH } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 1 }, { kind: 'stdout-json', match: { ok: false, missing: ['view:contoso_project.Open Projects'] } }],
  },
  'build-themed-inline': {
    summary: 'a cold published build of a one-table app that declares an app theme, with the build\'s own verify (--verify) once it applied',
    entry: 'scripts/build-model-app.js',
    argv: ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive', '--publish', '--verify'],
    cwd: '<run>/app',
    setup: org.setupSpec(themedSpec()),
    answer: org.answerWith({ themeDefinitions: true }),
    facts: [{ kind: 'end', status: 0 }],
  },
};

// Verify only reads, a few dozen requests; the inline scenario is a whole build.
const maxBytes = 768 * 1024;
// Verify makes its page backend's throwaway workspace (a dozen folders) while its first reads are out, so which folder is made
// before which answer is the thread pool's choice: every answer is given in send order once the fs calls in flight completed
// (the recorder's "settled" turn), in recording and replay alike.
const answerTurn = 'settled';

// Recorded on the product route (`route: 'product'`): each command line runs on the route the product takes, with no host named and no
// preload; the recorder answers its own Node requests and runs its backoffs on a logical clock (route-oracle-recorder.js runEntry).
module.exports = { operation: 'verify', entry: ENTRY, route: 'product', maxBytes, answerTurn, scenarios };
