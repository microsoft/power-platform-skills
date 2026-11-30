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

const scenarios = {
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
