'use strict';
// Characterization cases for the scripts that read an environment: apps, list-tables, list-languages, list-custom-apis, list-connections,
// connector, solution-settings, create-connection-reference, check-auth, list-dataverse-operations, get-lookup-metadata, dataverse-request,
// ai-preflight, list-command-states and solutions. None of them reaches a service: each successful or refused run goes through a fake the
// plugin's own tests already use, loaded with `--require` ahead of the real script, and every other run has no `az` and no `pac` on PATH,
// which is the "sign-in missing" path.
const path = require('node:path');
const { write, contract } = require('./cli-case-kit.js');
const { connectionRow, swagger } = require('./fake-power-platform.js');

const ENV = 'https://contoso.crm.dynamics.com';
const HELPERS = __dirname;
const preload = (name) => path.join(HELPERS, name);

// A run over the fake Power Platform (helpers/fake-power-platform-preload.js): its configuration is written into the run's folder.
const platform = (script, id, argv, config = {}, extra = {}) => ({
  script,
  id,
  argv,
  preload: preload('fake-power-platform-preload.js'),
  setup: (ctx) => { write(ctx, 'platform.json', JSON.stringify(config)); if (extra.setup) extra.setup(ctx); },
  env: (ctx) => ({ FAKE_PLATFORM: path.join(ctx.run, 'platform.json'), ...(extra.env || {}) }),
  ...(extra.normalize ? { normalize: extra.normalize } : {}),
});

// The failures a Dataverse or Power Apps read meets, as fake-power-platform's `failures` rules: a refused sign-in, a missing resource, a
// throttled answer and a request that got no answer at all (the outcome is unknown).
const DV_FAILURES = {
  '401': { host: 'contoso.crm.dynamics.com', status: 401, body: { error: { code: '0x80072560', message: 'The user is not a member of the organization.' } } },
  '404': { host: 'contoso.crm.dynamics.com', status: 404, body: { error: { code: '0x80060888', message: 'Resource not found for the segment.' } } },
  '429': { host: 'contoso.crm.dynamics.com', status: 429, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } } },
  'no-answer': { host: 'contoso.crm.dynamics.com', error: 'socket hang up' },
};

// --- apps.js and list-tables.js over helpers/fake-apps-org-preload.js -------------------------------------------------------------
const appsOrg = (script, id, argv, org, extra = {}) => ({ script, id, argv, preload: preload('fake-apps-org-preload.js'), env: { FAKE_APPS_ORG: JSON.stringify(org) }, ...extra });
// An app create makes the app's and its sitemap's ids, and a unique name with a random suffix, fresh each run (the fake mints them with
// randomUUID as the platform would): those three tokens are replaced, the rest of the line is the script's.
const NEW_APP_IDS = [
  [/"(appId|sitemapId)":"[0-9a-f-]{36}"/g, '"$1":"<new id>"'],
  [/"uniqueName":"([a-z0-9_]+)_[0-9a-f]{8}"/g, '"uniqueName":"$1_<suffix>"'],
];
const appRow = (id, name, uniquename, componentstate, description = null) => ({ appmoduleid: id, name, uniquename, componentstate, description });
const APPS = [
  appRow('00000000-0000-4000-8000-000000000001', 'PCF Showcase \u2013 Org Explorer', 'pcfdemo_showcase', 0),
  appRow('00000000-0000-4000-8000-000000000002', 'Caf\u00e9', 'cafe', 1, 'A draft'),
];
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const t = (logicalName, schemaName, displayName, isCustom, entitySetName) => ({ logicalName, schemaName, displayName, isCustom, entitySetName });
const TABLES = [
  t('account', 'Account', 'Account', false, 'accounts'),
  t('contact', 'Contact', 'Contact', false, 'contacts'),
  t('cr_ticket', 'cr_Ticket', 'Support Ticket', true, 'cr_tickets'),
  t('cr_widget', 'cr_Widget', 'Widget', true, 'gadgets'),
  t('new_note', 'new_Note', 'Caf\u00e9 notes', true, 'new_notes'),
];
const REFUSALS = { '401': 'The user is not a member of the organization.', '404': 'Resource not found.', '429': 'Number of requests exceeded the limit.', '500': 'Internal error.' };

function apps() {
  const script = 'apps.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['remove', '--env', ENV]],
      ['list-without-env', ['list']],
      ['list-env-without-value', ['list', '--env']],
      ['list-bad-env', ['list', '--env', 'not a url']],
      ['list-http-env', ['list', '--env', 'http://contoso.crm.dynamics.com']],
      ['list-unknown-flag', ['list', '--env', ENV, '--bogus', 'x']],
      ['create-without-name', ['create', '--env', ENV, '--solution', 'ContosoCore', '--page-id', PAGE_A]],
      ['create-without-solution', ['create', '--env', ENV, '--name', 'A', '--page-id', PAGE_A]],
      ['create-bad-page-id', ['create', '--env', ENV, '--name', 'A', '--solution', 'S', '--page-id', 'not-a-guid']],
      ['create-publish-with-value', ['create', '--env', ENV, '--name', 'A', '--solution', 'S', '--page-id', PAGE_A, '--publish', 'yes']],
      ['list-no-az', ['list', '--env', ENV]],
    ]),
    appsOrg(script, 'fake/list', ['list', '--env', ENV], { apps: APPS }),
    appsOrg(script, 'fake/list-search', ['list', '--env', ENV, '--search', 'caf'], { apps: APPS }),
    appsOrg(script, 'fake/list-empty', ['list', '--env', ENV], { apps: [] }),
    appsOrg(script, 'fake/create', ['create', '--env', ENV, '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', PAGE_A, '--page-id', PAGE_B, '--publish'],
      { pages: [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }], baseLanguage: 1033 }, { normalize: NEW_APP_IDS }),
    appsOrg(script, 'fake/create-missing-page', ['create', '--env', ENV, '--name', 'A', '--solution', 'ContosoCore', '--page-id', '3f8fad5b-d9cb-469f-a165-70867728950e', '--publish'],
      { pages: [{ id: PAGE_A, name: 'Overview' }] }),
    appsOrg(script, 'fake/create-no-pages', ['create', '--env', ENV, '--name', 'A', '--solution', 'ContosoCore', '--publish'], {}),
    ...Object.entries(REFUSALS).map(([status, message]) => appsOrg(script, `fake/list-refused-${status}`, ['list', '--env', ENV], { refuse: { status: Number(status), message } })),
  ];
}

function listTables() {
  const script = 'list-tables.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['env-without-value', ['--env']],
      ['bad-env', ['--env', 'contoso']],
      ['unknown-flag', ['--env', ENV, '--bogus', 'x']],
      ['bad-type', ['--env', ENV, '--type', 'virtual']],
      ['search-without-value', ['--env', ENV, '--search']],
      ['no-az', ['--env', ENV]],
    ]),
    appsOrg(script, 'fake/all', ['--env', ENV], { tables: TABLES }),
    appsOrg(script, 'fake/custom', ['--env', ENV, '--type', 'custom'], { tables: TABLES }),
    appsOrg(script, 'fake/standard', ['--env', ENV, '--type', 'standard'], { tables: TABLES }),
    appsOrg(script, 'fake/search', ['--env', ENV, '--search', 'note, cr_ticket,widget'], { tables: TABLES }),
    appsOrg(script, 'fake/search-exact', ['--env', ENV, '--search', 'note, cr_ticket,cr_widget', '--exact'], { tables: TABLES }),
    appsOrg(script, 'fake/search-none', ['--env', ENV, '--search', 'zzz'], { tables: TABLES }),
    ...Object.entries(REFUSALS).map(([status, message]) => appsOrg(script, `fake/refused-${status}`, ['--env', ENV], { tables: TABLES, refuse: { status: Number(status), message } })),
  ];
}

// --- list-languages.js over helpers/fake-org-languages-preload.js -------------------------------------------------------------------
function listLanguages() {
  const script = 'list-languages.js';
  const org = (id, argv, world) => ({ script, id, argv, preload: preload('fake-org-languages-preload.js'), env: { FAKE_ORG_LANGUAGES: JSON.stringify(world) } });
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['env-typo', ['--envv', ENV]],
      ['env-without-value', ['--env']],
      ['bad-env', ['--env', 'ftp://contoso.crm.dynamics.com']],
      ['no-az', ['--env', ENV]],
    ]),
    org('fake/one-language', ['--env', ENV], { base: 1033, provisioned: [1033], available: [1033] }),
    org('fake/several', ['--env', 'https://Contoso.CRM.dynamics.com/'], { base: 1033, provisioned: [1033, 1025, 1036], available: [1033, 1025, 1036, 3082] }),
    org('fake/unknown-base', ['--env', ENV], { base: 4096, provisioned: [1033], available: [1033] }),
    ...Object.entries(REFUSALS).map(([status, message]) => org(`fake/refused-${status}`, ['--env', ENV], { base: 1033, provisioned: [1033], available: [1033], refuse: { status: Number(status), message } })),
  ];
}

// --- list-custom-apis.js over helpers/fake-custom-api-preload.js ----------------------------------------------------------------
function listCustomApis() {
  const script = 'list-custom-apis.js';
  const api = (uniquename, extra = {}) => ({
    customapiid: `00000000-0000-4000-8000-${String(uniquename.length).padStart(12, '0')}`,
    uniquename, name: uniquename, displayname: uniquename, isfunction: false, bindingtype: 0, isprivate: false,
    CustomAPIRequestParameters: [{ uniquename: 'Input', type: 10, isoptional: false }],
    CustomAPIResponseProperties: [{ type: 10 }],
    ...extra,
  });
  const org = (id, argv, fixture) => ({
    script, id, argv,
    preload: preload('fake-custom-api-preload.js'),
    setup: (ctx) => write(ctx, 'fixture.json', JSON.stringify(fixture)),
    // The preload writes the requests it was sent to FAKE_CUSTOM_API_LOG as the process exits; that file is part of the record.
    env: (ctx) => ({ FAKE_CUSTOM_API_FIXTURE: path.join(ctx.run, 'fixture.json'), FAKE_CUSTOM_API_LOG: path.join(ctx.run, 'requests.json') }),
  });
  const APIS = [
    api('contoso_Echo'),
    api('contoso_Private', { isprivate: true }),
    api('contoso_Bound', { bindingtype: 1, boundentitylogicalname: 'account' }),
    api('contoso_Function', { isfunction: true, CustomAPIRequestParameters: [] }),
  ];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['bad-env', ['not-a-url']],
      ['entities-without-value', [ENV, '--entities']],
      ['unknown-flag', [ENV, '--bogus', 'x']],
      ['no-az', [ENV]],
    ]),
    org('fake/unbound', [ENV], { apis: APIS }),
    org('fake/entities', [ENV, '--entities', 'account,contact'], { apis: APIS }),
    org('fake/none', [ENV], { apis: [] }),
    // A 404 only: the fake answers ONE request and fails its own assertion on a second, and the client sends a 401 or a 429 again.
    org('fake/refused-404', [ENV], { refuse: { status: 404, message: REFUSALS['404'] } }),
  ];
}

// --- list-connections.js, connector.js and solution-settings.js over the fake Power Platform --------------------------------------
const SQL = '/providers/Microsoft.PowerApps/apis/shared_sql';
const WEATHER = '/providers/Microsoft.PowerApps/apis/shared_msnweather';
const ID = (n) => String(n).padStart(32, '0');
const CONNECTIONS = [
  connectionRow({ id: ID(1), apiId: SQL, displayName: 'Contoso SQL' }),
  connectionRow({ id: ID(3), apiId: WEATHER, displayName: 'weather' }),
  connectionRow({ id: ID(4), apiId: WEATHER, displayName: 'broken weather', statuses: ['Error'] }),
];
const REFERENCES = [{ connectionreferencelogicalname: 'new_weather', connectorid: WEATHER, connectionid: ID(3) }];
const SWAGGERS = {
  shared_msnweather: {
    ...swagger([
      { id: 'CurrentWeather', summary: 'Get current weather', path: '/current', parameters: [{ name: 'Location', in: 'query', required: true, type: 'string' }], response: { $ref: '#/definitions/Weather' } },
      { id: 'Ping' },
    ]),
    definitions: { Weather: { type: 'object', properties: { temp: { type: 'number', description: 'Temperature' } } } },
  },
};
const BAP_401 = { host: 'api.bap.microsoft.com', status: 401, body: { error: { code: 'AuthorizationFailed', message: 'the caller may not read this' } } };
const BAP_404 = { host: 'api.bap.microsoft.com', status: 404, body: { error: { code: 'EnvironmentNotFound', message: 'The environment could not be found.' } } };
const BAP_NO_ANSWER = { host: 'api.bap.microsoft.com', error: 'socket hang up' };

function listConnections() {
  const script = 'list-connections.js';
  const world = { connections: CONNECTIONS, references: REFERENCES };
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['bad-env', ['contoso']],
      ['unknown-flag', [ENV, '--bogus', 'x']],
      ['no-az-no-pac', [ENV]],
    ]),
    platform(script, 'fake/connections', [ENV], world),
    platform(script, 'fake/empty', [ENV], { connections: [], references: [] }),
    platform(script, 'fake/no-power-apps-token', [ENV], { ...world, noPowerAppsToken: true }),
    platform(script, 'fake/bap-401', [ENV], { ...world, failures: [BAP_401] }),
    platform(script, 'fake/bap-404', [ENV], { ...world, failures: [BAP_404] }),
    platform(script, 'fake/bap-no-answer', [ENV], { ...world, failures: [BAP_NO_ANSWER] }),
  ];
}

function connector() {
  const script = 'connector.js';
  const ops = ['operations', '--env', ENV, '--connector-id', 'shared_msnweather', '--connection-id', ID(3)];
  const schema = ['schema', '--env', ENV, '--connector-id', 'shared_msnweather', '--connection-id', ID(3), '--operation', 'CurrentWeather'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['describe', '--env', ENV]],
      ['operations-without-env', ['operations', '--connector-id', 'shared_msnweather', '--connection-id', ID(3)]],
      ['operations-without-connector', ['operations', '--env', ENV, '--connection-id', ID(3)]],
      ['operations-without-connection', ['operations', '--env', ENV, '--connector-id', 'shared_msnweather']],
      ['operations-bad-env', ['operations', '--env', 'contoso', '--connector-id', 'shared_msnweather', '--connection-id', ID(3)]],
      ['operations-unknown-flag', [...ops, '--bogus', 'x']],
      ['schema-without-operation', ['schema', '--env', ENV, '--connector-id', 'shared_msnweather', '--connection-id', ID(3)]],
      ['operations-no-az-no-pac', ops],
    ]),
    platform(script, 'fake/operations', ops, { swaggers: SWAGGERS }),
    platform(script, 'fake/schema', schema, { swaggers: SWAGGERS }),
    platform(script, 'fake/schema-unknown-operation', [...schema.slice(0, -1), 'NoSuchOperation'], { swaggers: SWAGGERS }),
    platform(script, 'fake/unknown-connector', ['operations', '--env', ENV, '--connector-id', 'shared_nothing', '--connection-id', ID(3)], { swaggers: SWAGGERS }),
    platform(script, 'fake/bap-401', ops, { swaggers: SWAGGERS, failures: [BAP_401] }),
    platform(script, 'fake/bap-no-answer', ops, { swaggers: SWAGGERS, failures: [BAP_NO_ANSWER] }),
  ];
}

function solutionSettings() {
  const script = 'solution-settings.js';
  const template = ['template', '--env', ENV, '--solution', 'ContosoCore', '--out', 'out/settings.json'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['export', '--env', ENV]],
      ['template-without-env', ['template', '--solution', 'ContosoCore', '--out', 'out/settings.json']],
      ['template-without-solution', ['template', '--env', ENV, '--out', 'out/settings.json']],
      ['template-without-out', ['template', '--env', ENV, '--solution', 'ContosoCore']],
      ['template-bad-env', ['template', '--env', 'contoso', '--solution', 'ContosoCore', '--out', 'out/settings.json']],
      ['template-unknown-flag', [...template, '--bogus', 'x']],
      ['import-without-settings', ['import', '--env', ENV, '--package', 'missing.zip']],
      ['import-missing-package', ['import', '--env', ENV, '--package', 'missing.zip', '--settings', 'missing.json']],
      ['template-no-az', template],
    ]),
    // The fake's default solution: the export answers a stand-in package whose staging lists no variables and no references, so the
    // template is written with no entries (the export is answered 200; the 404 is the case below).
    platform(script, 'fake/template-no-entries', template, {}),
    platform(script, 'fake/template-export-404', template, { failures: [{ ...DV_FAILURES['404'], pathIncludes: 'ExportSolution', body: { error: { code: '0x80040217', message: 'The solution ContosoCore does not exist.' } } }] }),
    platform(script, 'fake/template-401', template, { failures: [DV_FAILURES['401']] }),
    platform(script, 'fake/template-no-dataverse-token', template, { noDataverseToken: true }),
    ...solutionSettingsRuns(script, template),
  ];
}

// Runs of solution-settings.js that reach the platform and finish: a template from an exported solution and from a package (the package's
// bytes are what StageSolution is sent, and the file written is pinned by its hash), an import, an import the platform refuses to start
// then takes, one whose answer is lost, one it fails, and the refusals of the files the run is handed. The import job id is minted at random
// (randomUUID), so every GUID is replaced in what is printed.
const SS_STAGE = {
  variables: [{ schemaName: 'new_Url', defaultValue: 'https://example.org/a' }, { schemaName: 'new_Secret', type: '100000005', defaultValue: '' }],
  references: [{ logicalName: 'new_Dataverse', connectorId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' }],
};
const SS_SETTINGS = JSON.stringify({
  EnvironmentVariables: [{ SchemaName: 'new_Url', Value: 'https://fabrikam.example.org/b' }, { SchemaName: 'new_Secret', Value: '' }],
  ConnectionReferences: [{ LogicalName: 'new_Dataverse', ConnectionId: ID(9), ConnectorId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' }],
}, null, 2);
const SS_GUIDS = [[/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, '<guid>']];
const SS_LOCK = { status: 429, code: '0x8004F064', message: 'Cannot start the requested operation [Import] because there is another [Publish] running at this moment. Use Solution History for more details.' };
const SS_DV = 'contoso.crm.dynamics.com';
function solutionSettingsRuns(script, template) {
  const files = (settings = SS_SETTINGS, pkg = 'PK\u0003\u0004 a solution package') => (ctx) => { write(ctx, 'pkg.zip', pkg); write(ctx, 'settings.json', settings); };
  const run = (id, argv, solution, extra = {}) => platform(script, id, argv, { solution, ...(extra.config || {}) }, { setup: extra.setup || files(), normalize: SS_GUIDS });
  const fromPackage = ['template', '--package', 'pkg.zip', '--out', 'out/settings.json', '--env', ENV];
  const imp = ['import', '--env', ENV, '--package', 'pkg.zip', '--settings', 'settings.json'];
  const old = (ctx) => { files()(ctx); write(ctx, 'out/settings.json', '{"EnvironmentVariables":[]}'); };
  return [
    run('fake/template-solution', template, { stage: SS_STAGE }),
    run('fake/template-package', fromPackage, { stage: SS_STAGE }),
    run('fake/template-out-exists', template, { stage: SS_STAGE }, { setup: old }),
    run('fake/template-force', [...template, '--force'], { stage: SS_STAGE }, { setup: old }),
    run('fake/template-staging-delete-fails', fromPackage, { stage: SS_STAGE, deleteStagingAnswer: { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) } }),
    run('fake/template-staging-failed', fromPackage, { stage: { ...SS_STAGE, status: 'Failed', missingDependencies: [{ RequiredComponentSchemaName: 'new_other' }] } }),
    run('fake/import', imp, { stage: SS_STAGE }),
    run('fake/import-throttled-then-taken', imp, { stage: SS_STAGE, importRefusals: [SS_LOCK] }, { config: { instantWaits: true } }),
    run('fake/import-throttled-out', imp, { stage: SS_STAGE, importRefusals: [SS_LOCK, SS_LOCK, SS_LOCK, SS_LOCK, SS_LOCK] }, { config: { instantWaits: true } }),
    run('fake/import-lost-answer', imp, { stage: SS_STAGE }, { config: { failures: [{ host: SS_DV, pathIncludes: 'ImportSolution', error: 'socket hang up' }] } }),
    run('fake/import-error', imp, { stage: SS_STAGE }, { config: { failures: [{ host: SS_DV, pathIncludes: 'ImportSolution', status: 400, body: { error: { code: '0x80048060', message: 'The import of new_Url failed.' } } }] } }),
    run('fake/import-unknown-entry', imp, { stage: SS_STAGE }, { setup: files(JSON.stringify({ EnvironmentVariables: [{ SchemaName: 'new_Missing', Value: 'x1234567' }] })) }),
    run('fake/import-pac-only-feature', imp, { stage: SS_STAGE }, { setup: files(JSON.stringify({ EnvironmentVariables: [], Workflows: [{ WorkflowId: 'w' }] })) }),
    run('fake/import-settings-not-json', imp, { stage: SS_STAGE }, { setup: files('{ not json') }),
    run('fake/import-not-a-zip', imp, { stage: SS_STAGE }, { setup: files(SS_SETTINGS, 'hello') }),
  ];
}

// --- create-connection-reference.js over helpers/fake-connection-reference-preload.js ---------------------------------------------
function createConnectionReference() {
  const script = 'create-connection-reference.js';
  const args = [ENV, 'contoso_weather', WEATHER];
  // The fake configuration org mints a fresh id for each row it creates (randomUUID, as Dataverse would): only that id is replaced.
  const NEW_ROW_ID = [[/("connectionReferenceId":"|connectionreferences\()[0-9a-f-]{36}/g, '$1<new id>']];
  const org = (id, argv, scenario = {}) => ({ script, id, argv, preload: preload('fake-connection-reference-preload.js'), env: { CCR_FAKE_SCENARIO: JSON.stringify(scenario) }, normalize: NEW_ROW_ID });
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['two-positionals', [ENV, 'contoso_weather']],
      ['bad-env', ['contoso', 'contoso_weather', 'shared_msnweather']],
      ['unknown-flag', [...args, '--bogus', 'x']],
      ['connection-id-without-value', [...args, '--connection-id']],
      ['short-connector-id', [ENV, 'contoso_weather', 'shared_msnweather']],
      ['no-az', args],
    ]),
    org('fake/create', args),
    org('fake/create-with-connection', [...args, '--connection-id', ID(3), '--display-name', 'Weather', '--solution', 'ContosoSol']),
    org('fake/exists', args, { seed: [{ connectionreferencelogicalname: 'contoso_weather', connectorid: WEATHER, connectionreferencedisplayname: 'contoso_weather' }] }),
    ...['403', '404', '429'].map((status) => org(`fake/refused-${status}`, args, { refuse: { status: Number(status), message: REFUSALS[status] || 'Principal user is missing prvCreateConnectionReference privilege.' } })),
  ];
}

// --- check-auth.js: no Azure CLI, and helpers/fake-auth-check-preload.js (signed in; WhoAmI refused with HTTP 500) -------------------
function checkAuth() {
  const script = 'check-auth.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['env-without-value', ['--env']],
      ['env-then-flag', ['--env', '--require-pac']],
      ['bad-env', ['--env', 'contoso']],
      ['unknown-flag', ['--env', ENV, '--bogus']],
      ['no-az', ['--env', ENV]],
      ['no-az-positional', [ENV, '--require-pac']],
    ]),
    { script, id: 'fake/whoami-refused', argv: ['--env', ENV], preload: preload('fake-auth-check-preload.js'), env: { FAKE_WHOAMI_DIAGNOSTIC_SIZE: '80' } },
    { script, id: 'fake/whoami-refused-require-pac', argv: ['--env', ENV, '--require-pac'], preload: preload('fake-auth-check-preload.js'), env: { FAKE_WHOAMI_DIAGNOSTIC_SIZE: '80' } },
    { script, id: 'fake/no-env', argv: [], preload: preload('fake-auth-check-preload.js'), env: { FAKE_WHOAMI_DIAGNOSTIC_SIZE: '0' } },
  ];
}

// --- list-dataverse-operations.js: the feature flag off and on, and the catalogue faults of helpers/fake-dataverse-operations-preload.js
function listDataverseOperations() {
  const script = 'list-dataverse-operations.js';
  const ON = { GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '1' };
  const modes = ['unloadable', 'throws', 'missing', 'widened', 'reordered', 'renamed', 'action', 'empty', 'not-an-object'];
  return [
    ...contract(script, [
      ['flag-off', []],
      ['flag-off-help', ['--help']],
      ['flag-zero', [], { env: { GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '0' } }],
      ['flag-on', [], { env: ON }],
      ['flag-on-help', ['--help'], { env: ON }],
      ['flag-on-unknown-flag', ['--bogus', 'x'], { env: ON }],
    ]),
    ...modes.map((mode) => ({ script, id: `fake/${mode}`, argv: [], preload: preload('fake-dataverse-operations-preload.js'), env: { ...ON, FAKE_DV_OPERATIONS: mode } })),
  ];
}

// --- Scripts that read Dataverse through dataverse-auth.js: the fake Power Platform answers through its `failures` rules -------------
// The fake platform answers no route these scripts read, so without a rule each read is its 404; a rule with status 200 is a canned answer.
const ok = (pathIncludes, body, method = 'GET') => ({ host: 'contoso.crm.dynamics.com', pathIncludes, method, status: 200, body });
const dv = (script, id, argv, failures = [], extra = {}) => platform(script, id, argv, { realDataverseRequest: true, failures }, extra);
const dvFailures = (script, argv, names = Object.keys(DV_FAILURES)) => names.map((name) => dv(script, `fake/${name}`, argv, [DV_FAILURES[name]]));

function getLookupMetadata() {
  const script = 'get-lookup-metadata.js';
  const argv = ['--env', ENV, '--tables', 'cr_ticket'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['without-tables', ['--env', ENV]],
      ['tables-without-value', ['--env', ENV, '--tables']],
      ['bad-env', ['--env', 'contoso', '--tables', 'account']],
      ['unknown-flag', [...argv, '--bogus', 'x']],
      ['no-az', argv],
    ]),
    dv(script, 'fake/unanswered', argv),
    dv(script, 'fake/table', argv, [
      ok('ManyToOneRelationships', { value: [{ SchemaName: 'cr_ticket_customer_account', ReferencingAttribute: 'cr_customer', ReferencedEntity: 'account', ReferencedAttribute: 'accountid', ReferencingEntityNavigationPropertyName: 'cr_customer_account' }] }),
      ok("EntityDefinitions(LogicalName='cr_ticket')", {
        LogicalName: 'cr_ticket', SchemaName: 'cr_Ticket', EntitySetName: 'cr_tickets', IsCustomEntity: true,
        PrimaryNameAttribute: 'cr_name', PrimaryIdAttribute: 'cr_ticketid', PrimaryImageAttribute: null,
        DisplayName: { UserLocalizedLabel: { Label: 'Ticket' } }, Description: { UserLocalizedLabel: null },
        Attributes: [
          { LogicalName: 'cr_name', AttributeType: 'String', AttributeTypeName: { Value: 'StringType' }, DisplayName: { UserLocalizedLabel: { Label: 'Name' } }, IsCustomAttribute: true, IsValidForRead: true, IsValidForUpdate: true, AttributeOf: null, IsSecured: false },
          { LogicalName: 'cr_customer', AttributeType: 'Customer', AttributeTypeName: { Value: 'CustomerType' }, DisplayName: { UserLocalizedLabel: { Label: 'Customer' } }, IsCustomAttribute: true, IsValidForRead: true, IsValidForUpdate: true, AttributeOf: null, IsSecured: false },
        ],
      }),
    ]),
    ...dvFailures(script, argv),
  ];
}

function dataverseRequest() {
  const script = 'dataverse-request.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['two-positionals', [ENV, 'GET']],
      ['bad-env', ['contoso', 'GET', 'WhoAmI']],
      ['bad-method', [ENV, 'FETCH', 'WhoAmI']],
      ['body-not-json', [ENV, 'POST', 'accounts', '--body', '{not json']],
      ['body-file-missing', [ENV, 'POST', 'accounts', '--body', '@missing.json']],
      ['body-file-bom', [ENV, 'POST', 'accounts', '--body', '@body.json'], { setup: (ctx) => write(ctx, 'body.json', '\uFEFF{"name":"A"}') }],
      ['timeout-not-a-number', [ENV, 'GET', 'WhoAmI', '--timeout', 'soon']],
      ['unknown-flag', [ENV, 'GET', 'WhoAmI', '--bogus', 'x']],
      ['no-az', [ENV, 'GET', 'WhoAmI']],
    ]),
    dv(script, 'fake/whoami', [ENV, 'GET', 'WhoAmI'], [ok('WhoAmI', { UserId: '00000000-0000-4000-8000-0000000000aa', OrganizationId: '22222222-2222-4222-8222-222222222222' })]),
    dv(script, 'fake/whoami-headers', [ENV, 'GET', 'WhoAmI', '--include-headers'], [ok('WhoAmI', { UserId: '00000000-0000-4000-8000-0000000000aa' })]),
    dv(script, 'fake/post-body-file', [ENV, 'POST', 'accounts', '--body', '@body.json'], [ok('accounts', { accountid: '00000000-0000-4000-8000-0000000000bb' }, 'POST')],
      { setup: (ctx) => write(ctx, 'body.json', '{"name":"A"}') }),
    ...dvFailures(script, [ENV, 'GET', 'WhoAmI']),
  ];
}

function aiPreflight() {
  const script = 'ai-preflight.js';
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['env-without-value', ['--env']],
      ['bad-env', ['--env', 'contoso']],
      ['app-without-value', ['--env', ENV, '--app']],
      ['unknown-flag', ['--env', ENV, '--bogus', 'x']],
      ['no-az', ['--env', ENV]],
    ]),
    dv(script, 'fake/unanswered', ['--env', ENV]),
    dv(script, 'fake/unanswered-app', ['--env', ENV, '--app', 'contoso_app']),
    ...dvFailures(script, ['--env', ENV]),
  ];
}

function listCommandStates() {
  const script = 'list-command-states.js';
  const argv = ['--env', ENV, '--app', 'contoso_app'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['without-app', ['--env', ENV]],
      ['bad-env', ['--env', 'contoso', '--app', 'contoso_app']],
      ['bad-location', [...argv, '--location', 'Ribbon']],
      ['entity-without-value', [...argv, '--entity']],
      ['unknown-flag', [...argv, '--bogus', 'x']],
      ['no-az', argv],
    ]),
    dv(script, 'fake/unanswered', argv),
    ...dvFailures(script, argv),
  ];
}

function solutions() {
  const script = 'solutions.js';
  const argv = ['inspect', '--env', ENV, '--solution', 'ContosoCore'];
  return [
    ...contract(script, [
      ['no-args', []],
      ['help', ['--help']],
      ['unknown-command', ['delete', '--env', ENV, '--solution', 'ContosoCore']],
      ['inspect-without-solution', ['inspect', '--env', ENV]],
      ['inspect-without-env', ['inspect', '--solution', 'ContosoCore']],
      ['inspect-bad-env', ['inspect', '--env', 'contoso', '--solution', 'ContosoCore']],
      ['inspect-unknown-flag', [...argv, '--bogus', 'x']],
      ['inspect-no-az', argv],
    ]),
    dv(script, 'fake/unanswered', argv),
    dv(script, 'fake/unanswered-artifacts', [...argv, '--include-artifacts']),
    ...dvFailures(script, argv),
  ];
}

module.exports = {
  apps, listTables, listLanguages, listCustomApis, listConnections, connector, solutionSettings, createConnectionReference, checkAuth,
  listDataverseOperations, getLookupMetadata, dataverseRequest, aiPreflight, listCommandStates, solutions,
  all: () => [
    apps, listTables, listLanguages, listCustomApis, listConnections, connector, solutionSettings, createConnectionReference, checkAuth,
    listDataverseOperations, getLookupMetadata, dataverseRequest, aiPreflight, listCommandStates, solutions,
  ].flatMap((f) => f()),
  // The transport builders, for the case modules of the scripts that write an environment.
  ENV, DV_FAILURES, platform, ok, dv, dvFailures,
};
