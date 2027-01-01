'use strict';
// The data scenarios of the route oracle (record-route-oracle.js): the build command's data stage (`--apply --stage data`: the
// solution, data-model and sample-data phases) run whole, through its real command line, against the stateful in-memory
// organisation (helpers/route-oracle-org.js); and, to compare with it, the same phases inside a whole build. A check replays from
// what a recording wrote into its fixture (inputs and completions), so this module runs only when a fixture is recorded.

const org = require('../../../helpers/route-oracle-org.js');

const ENTRY = 'scripts/build-model-app.js';
const BASE = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive'];
// The stage, with its sample rows (`--sample-data`, the flag that turns the sample-data phase on) and without them.
const STAGE = [...BASE, '--stage', 'data', '--sample-data'];
const STAGE_NO_SAMPLES = [...BASE, '--stage', 'data'];
const ROWS = `POST ${org.ENVIRONMENT}/api/data/v9.0/contoso_projects/Microsoft.Dynamics.CRM.CreateMultiple`;

// One table with two columns and two sample rows.
const dataSpec = () => org.spec({
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_budget', displayName: 'Budget', type: 'Integer' }, { schemaName: 'contoso_due', displayName: 'Due', type: 'DateTime' }] }],
  sampleData: { contoso_project: [{ contoso_name: 'Bridge', contoso_budget: 1200, contoso_due: '2025-03-01' }, { contoso_name: 'Tunnel', contoso_budget: 800 }] },
});

// Protected configuration (`configurationIdentity: "stable-v1"`) beside the table: an environment variable whose value comes from
// the per-environment settings file. The data stage runs the configuration phase (engine/support/stages.js), so the stage creates the
// variable's definition and its value; it builds no theme, page or app, though the spec declares an app theme (the theme is
// applied only with the app-shell phase, host/sdk-build.js declaresTheme).
const protectedDataSpec = () => ({ ...dataSpec(), app: { ...dataSpec().app, theme: require('../build/scenarios.js').specs.THEME },
  minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }] });
const SETTINGS = { 'deployment-settings.json': `${JSON.stringify({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'https://value.contoso.example' }], ConnectionReferences: [] }, null, 2)}\n` };
const CONFIGURATION = { org: { configuration: true } };

// The service's refusal of a table create the caller holds no privilege for (the ids are placeholders).
const PRIVILEGE_REFUSAL = org.odataError(403, '0x80040220', "Principal user (Id=11111111-0000-4000-8000-000000000001, type=8, roleCount=1, privilegeCount=0, accessMode=0), is missing prvCreateEntity privilege (Id=22222222-0000-4000-8000-000000000002) on OTC=1 for entity 'entity'.");

// The sample rows over a table an earlier stage without rows made: the sample-data phase alone planned (`--only sample-data`, no
// --apply; an apply of one phase is refused, so the inserts run in the data stage), and the stage's inserts with the answers a maker's
// run can meet (lost, throttled), a keyless group (added to the empty table), a rerun after an interrupted insert and a column the spec secures.
const ONLY_SAMPLES = ['--env', org.ENVIRONMENT, '--spec', '@app-spec.json', '--non-interactive', '--only', 'sample-data', '--sample-data'];
const TABLE_MADE = { prior: { argv: STAGE_NO_SAMPLES } };
const ROWS_OP = /^POST \/contoso_projects\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
const THROTTLED = org.odataError(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' });
// The same table, its second row without a name: no key a later build could match every row by, so they are added only to an empty table.
const keylessSpec = () => ({ ...dataSpec(), sampleData: { contoso_project: [{ contoso_name: 'Bridge', contoso_budget: 1200 }, { contoso_budget: 800 }] } });
// The same table with a column the spec secures, which a sample row writes.
const securedSpec = () => {
  const s = dataSpec();
  s.entities[0].columns.push({ schemaName: 'contoso_cost', displayName: 'Cost', type: 'Integer', isSecured: true });
  s.sampleData.contoso_project[0].contoso_cost = 50;
  return s;
};
const scenarios = {
  'stage-cold': {
    summary: 'the data stage with sample rows, cold: the solution, the table and its columns, then the sample rows',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'stage-warm': {
    summary: 'the data stage with sample rows run again over what the cold stage left: the rows are found by name and none is sent again, and the solution and rows are reported found (reused), none created',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), { prior: { argv: STAGE } }),
    answer: org.answerWith({}),
    // The rows are found by name and none is sent again.
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'stage-cold-no-samples': {
    summary: 'the data stage without --sample-data, cold: the same solution and table, and no sample rows (the pair of stage-cold)',
    argv: STAGE_NO_SAMPLES,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'stage-refused': {
    summary: 'the data stage whose table create is refused 403 (a missing privilege): what the maker is told and how the stage ends',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec()),
    answer: org.answerWith({ inject: [{ op: /^POST \/EntityDefinitions$/, answer: PRIVILEGE_REFUSAL }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'stage-protected-configuration': {
    summary: 'the data stage of a spec that also declares an app theme and a protected environment variable with its value in the deployment settings: the stage creates the variable\'s definition and its value, and sends no theme, page, site map or app write',
    argv: [...STAGE_NO_SAMPLES, '--deployment-settings', 'deployment-settings.json'],
    cwd: '<run>/app',
    reach: org.REACH_WITNESS,
    setup: org.setupSpec(protectedDataSpec(), { files: SETTINGS, envOptions: CONFIGURATION }),
    answer: org.answerWith(CONFIGURATION),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'stage-verify': {
    // verify-spec.js holds every declared artifact whatever phases ran ("verify is spec-complete regardless of --phases"; only business
    // rules, commands and web resources are phase-skipped), so the stage's verify reports the app's site map entry and table component,
    // which only the whole build makes, as missing: by design, and a failing exit after a stage that applied. The answers are not
    // short of anything — the exit is the product's (host/verify-spec.js:208-219). Recorded as an OBSERVED LIMITATION, not as
    // behaviour a later route must keep: the same file phase-skips business rules (:220), commands (:1893) and web resources
    // (:1925) for a run that did not apply them, but not the app shell a data stage never builds.
    summary: 'the data stage with sample rows and its verify (--verify), cold: verify reads what the stage deployed and, spec-complete by design, reports the app shell the stage does not build as missing, and the run fails',
    argv: [...STAGE, '--verify'],
    cwd: '<run>/app',
    reach: {
      ...org.REACH_WITNESS,
      modules: [...org.REACH_WITNESS.modules, { file: 'engine/verify/setting-reads.js', exports: ['readVerifyColumns'] }],
    },
    setup: org.setupSpec(dataSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'build-embedded': {
    summary: 'a whole cold build with sample rows: its solution, data-model and sample-data phases are the data stage\'s, then the rest of the build',
    argv: [...BASE, '--sample-data'],
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec()),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'samples-plan': {
    summary: 'the sample-data phase alone, planned (no --apply) over the table an earlier stage made: what it says it would insert, and nothing sent',
    argv: ONLY_SAMPLES,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), TABLE_MADE),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'samples-apply': {
    summary: 'the data stage with sample rows over the table an earlier stage made: the rows are inserted in one bulk insert',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), TABLE_MADE),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'samples-keyless': {
    summary: 'the data stage over sample rows with no key every row has: the table is read as empty before any phase runs, and the rows are inserted once, with a warning',
    argv: STAGE,
    cwd: '<run>/app',
    // The table is made from the keyed spec, by a stage without rows.
    setup: org.setupSpec(keylessSpec(), { prior: { ...TABLE_MADE.prior, spec: dataSpec() } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'samples-unanswered': {
    summary: 'the data stage whose bulk insert loses its answer (not carried out): the insert is not sent again and the run stops saying what a later run does',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), TABLE_MADE),
    answer: org.answerWith({ inject: [{ op: ROWS_OP, answer: org.lost(false) }] }),
    facts: [{ kind: 'end', status: 1 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'samples-throttled': {
    summary: 'the data stage whose bulk insert is answered 429 with Retry-After: what the run waits and sends again',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), TABLE_MADE),
    answer: org.answerWith({ inject: [{ op: ROWS_OP, answer: THROTTLED }] }),
    facts: [{ kind: 'end', status: 0 }],
  },
  'samples-rerun-after-lost': {
    summary: 'the data stage run again after one whose bulk insert the environment carried out but whose answer was lost: the keyed rows are found and not inserted a second time',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(dataSpec(), { prior: { argv: STAGE, cut: { op: ROWS_OP }, fails: true } }),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
  'samples-secured-column': {
    summary: 'the data stage over sample rows that write a column the spec secures: the column is secured by the data-model phase before the rows',
    argv: STAGE,
    cwd: '<run>/app',
    setup: org.setupSpec(securedSpec(), TABLE_MADE),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 1 }],
  },
  'samples-secured-plan': {
    summary: 'the sample-data phase alone, planned, over rows that write a column the spec secures: the plan names the check that the column is secured before the first row',
    argv: ONLY_SAMPLES,
    cwd: '<run>/app',
    setup: org.setupSpec(securedSpec(), TABLE_MADE),
    answer: org.answerWith({}),
    facts: [{ kind: 'end', status: 0 }, { kind: 'sends', op: ROWS, count: 0 }],
  },
};
// A data stage sends a few dozen requests and a whole build about a hundred; each is recorded whole.
const maxBytes = 512 * 1024;
// The in-memory organisation answers asynchronously (helpers/route-oracle-org.js), so every answer is given on a turn of its
// own, in send order, in recording and replay alike.
const answerTurn = 'immediate';

// Recorded on the product route (`route: 'product'`): the build command line runs on the host the product selects for it, with no host
// named and no preload; the recorder answers its own Node requests and runs its backoffs on a logical clock (route-oracle-recorder.js runEntry).
module.exports = { operation: 'data', entry: ENTRY, route: 'product', maxBytes, answerTurn, scenarios };
