'use strict';
// In-memory ports for the read operations (engine/operations/ai-preflight.js, page-shared-check.js, …), in the shapes the command line's
// bindings answer, for the two result-schema tests: every text the environment (or the maker's files) says goes through `say(where)`, so
// result-schema-answers.test.js runs each operation's real producer on plain words and result-schema-markers.test.js on a marker. One
// entry per operation: `input` is a request the operation admits, `ports` the ports it reads; `shows` (answers test) and `sources`
// (markers test) say what the run must answer and which schema paths the environment's words reach.
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createCommandStateOrg, commandRow, ORIGIN, APP_ID } = require('./command-state-org.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { membershipSpec } = require('./app-membership-sdk.js');

const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const APP = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONNECTOR = '/providers/Microsoft.PowerApps/apis/shared_sql';
const ENV = 'https://contoso.crm.dynamics.com';

// ai.preflight: the readiness gates, then the settings through queryRecords. The form-fill toolbar's gate is named by the environment
// and reads off, and its environment value is the environment's text: a feature with a setting, an effective value and an admin action.
// `appUnreadable`: the app named could not be read, so the answer says why and no setting is read.
function aiPreflight(say, { appUnreadable = false } = {}) {
  return {
    environment: {
      getAiReadiness: async () => ({
        formFill: { enabled: false, setting: say('setting'), value: '0' },
        nlSearch: { enabled: true, setting: 'EnableNLGridSearch', value: 'true' },
      }),
      queryRecords: async (table, options) => {
        if (table === 'appmodule') throw new Error(say('app'));
        if (table === 'settingdefinition') return /FormFillBarUXEnabled/.test(options.filter) ? [{ settingdefinitionid: '5e770000-0000-4000-8000-000000000001', defaultvalue: '0' }] : [];
        if (table === 'organizationsetting') return [{ value: say('value') }];
        return [];
      },
    },
    input: appUnreadable ? { app: 'contoso_app' } : {},
  };
}

// page.sharedCheck: the page backend's scan finds one other app, which the user has not confirmed.
function pageShared(say) {
  const other = { uniqueName: say('app'), name: say('app name'), appId: '11111111-0000-4000-8000-000000000001', savedOnly: false };
  return {
    environment: { pageSharedWith: async (pageId, appId) => ({ pageId, appId, apps: [other] }) },
    input: { pageId: PAGE, appId: APP, confirmed: [] },
  };
}

// page.baseCheck: the maker's page file (its name is the maker's text) with no base marker beside it, through a POSIX in-memory files
// port with only the read and path methods, and the deployed page's text — or, `pageUnreadable`, the backend's reason it could not be read.
function pageBase(say, { pageUnreadable = false } = {}) {
  const file = `/work/${say('file')}.tsx`;
  const tree = { [file]: 'export default 1;\n' };
  const files = {
    resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`),
    join: (...parts) => parts.join('/'),
    dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '.',
    basename: (p) => p.slice(p.lastIndexOf('/') + 1),
    lstat: (p) => {
      if (!(p in tree)) throw Object.assign(new Error(`ENOENT: no such file, lstat '${p}'`), { code: 'ENOENT' });
      return { isFile: () => true, isSymbolicLink: () => false, nlink: 1 };
    },
    readText: (p) => tree[p],
  };
  const pageRead = async () => {
    if (pageUnreadable) throw new Error(say('download'));
    return { source: `export default ${JSON.stringify(say('page'))};\n` };
  };
  return { files, environment: { pageRead }, input: { pageId: PAGE, appId: APP, file } };
}

// table.lookupMetadata: the plugin's lookup reader answers one table with one lookup column the environment names.
function lookupMetadata(say) {
  return {
    environment: {
      lookupMetadata: async (tables) => ({
        ok: true,
        tables: tables.map((logicalName) => ({
          logicalName, primaryIdAttribute: `${logicalName}id`, primaryNameAttribute: 'name',
          lookups: [{ column: say('column'), readProperty: '_parentaccountid_value', attributeType: 'Lookup', targets: ['account'], paths: [], sharedPaths: [] }],
        })),
      }),
    },
    input: { tables: ['opportunity'] },
  };
}

// app.commandStates: the plugin's raw client over the fake environment the command line's tests read (command-state-org.js), one
// button whose label is the environment's text.
const NOTE = '44444444-4444-4444-8444-444444444444';
function commandStates(say) {
  const org = createCommandStateOrg({
    tables: { contoso_note: { metadataId: NOTE } },
    rows: [commandRow('55555555-5555-4555-8555-555555555555', 'contoso_note', NOTE, { _appmoduleid_value: APP_ID, buttonlabeltext: say('label') })],
  });
  const client = createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: org.request, sleep: async () => {} });
  return {
    environment: { apiUrl: async (p) => `${ORIGIN}/api/data/v9.2${p}`, commandStateGet: (target) => client.get(target) },
    input: { app: 'contoso_Support' },
  };
}

// connector.describe, one per form: the connector service's JSON (the SDK's, or pac's after the SDK's route refused, with the reason).
function connector(say, form) {
  const answers = {
    operations: { source: 'sdk', value: { operations: [{ name: say('operation') }] } },
    operation: {
      source: 'pac',
      fallback: { code: 'CONNECTIVITY_NOT_CONFIGURED', message: say('fallback') },
      value: { operation: say('operation id'), parameters: [{ name: say('parameter') }], response: { description: say('response') } },
    },
    table: { source: 'pac', value: { table: say('table'), columns: [{ name: say('column') }] } },
  };
  const question = { form, connector: 'shared_sql', connectionId: 'shared-sql-0f8fad5b' };
  if (form === 'operation') question.operation = 'GetItems';
  if (form === 'table') Object.assign(question, { dataset: 'default', table: 'items' });
  return { environment: { connectorAnswer: async () => answers[form] }, input: question };
}

// connection.list: one connection pac listed after the SDK's route refused, and the connection reference bound to it.
function connections(say) {
  const connectionId = say('connection');
  return {
    environment: {
      compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
      connections: async () => ({
        source: 'pac',
        fallback: { code: 'CONNECTIVITY_CLOUD_UNSUPPORTED', message: say('fallback') },
        value: [{ connectionId, connectorId: CONNECTOR, displayName: say('connection name') }],
      }),
      connectionReferences: async () => [{ connectionreferencelogicalname: say('reference'), connectorid: CONNECTOR, connectionid: connectionId }],
    },
    input: {},
  };
}

// customApi.list: one global API, its parameter named by the environment, and one bound to the table asked for.
function customApis(say) {
  return {
    environment: {
      compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
      origin: () => ENV,
      customApiQuery: async () => ({ value: [
        { uniquename: say('api'), isprivate: false, bindingtype: 0, isfunction: false, CustomAPIRequestParameters: [{ uniquename: say('parameter'), type: 10 }], CustomAPIResponseProperties: [] },
        { uniquename: say('bound api'), isprivate: false, bindingtype: 1, boundentitylogicalname: 'account', isfunction: true, CustomAPIRequestParameters: [], CustomAPIResponseProperties: [{ uniquename: say('property'), type: 10 }] },
      ] }),
    },
    input: { entities: ['account'] },
  };
}

// language.list: the base language, named by the host's culture table, and one code the table has no culture for.
function languages(say) {
  return {
    environment: {
      environmentLanguages: async () => ({ baseLanguage: 1033, provisioned: [1033, 4096] }),
      languageName: (code) => (code === 'en-US' ? say('language') : undefined),
    },
    input: {},
  };
}

// table.list: an exact search for two terms (the maker's text), the environment holding the first.
function tables(say) {
  return {
    environment: { findTables: async () => [{ logicalName: say('table'), schemaName: say('schema'), displayName: say('display'), isCustom: true }] },
    input: { terms: [say('table'), say('missing')], exact: true, type: 'all' },
  };
}

// solution.inspect: the solution's header and its component summaries, one of a kind the inventory does not know, one skipped —
// or, `failing`, a read error whose public words are where an environment's text could ride.
function solutionInspect(say, { failing = false } = {}) {
  return {
    environment: {
      sdkHttpClient: () => ({ get: async () => ({ data: {} }) }),
      makeSdk: () => ({
        getSolution: async (unique) => {
          if (failing) throw Object.assign(new Error('the read failed'), { publicMessage: `${say('read')} the read failed` });
          return { solutionId: 's1', uniqueName: unique, friendlyName: say('friendly'), version: '1.0.0.0', isManaged: false, publisherUniqueName: say('publisher') };
        },
        initWorkspace: async () => {},
        fetchSolution: async () => ({ summaries: [{ type: 'form', id: 'f1', name: say('form'), entityLogicalName: 'account' }, { type: say('kind'), id: 'g1', name: 'G' }], skipped: [say('skipped')] }),
      }),
    },
    input: failing ? { solution: say('solution') } : { solution: 'ContosoCore', includeArtifacts: true },
  };
}

// spec.writeDoc: a POSIX in-memory files port holding the spec at /work/app-spec.json (`stored` keeps what is written), and the app's
// access read unreadable, for a reason the service gave.
function specDoc(say, { stored = {} } = {}) {
  stored['/work/app-spec.json'] = JSON.stringify(membershipSpec());
  return {
    files: {
      resolve: (p) => (p.startsWith('/') ? p : `/work/${p}`), dirname: (p) => p.slice(0, p.lastIndexOf('/')) || '/', join: (...parts) => parts.join('/').replace(/\/+/g, '/'),
      readText: (p) => stored[p], safeDir: () => {}, writeSafe: (p, text) => { stored[p] = text; },
    },
    environment: { readAppAccess: async (url, spec) => ({ state: 'unreadable', appUnique: appUniqueName(spec), reason: `${say('reason')} the service said no` }) },
    input: { specFile: 'app-spec.json', envUrl: ENV },
  };
}

// promotion.plan: the package's bytes and the maker's requirements file, then the SDK's plan of both environments — a plan with a
// blocking refusal and a warning, every part of it the SDK's text; or, `failing`, a plan that could not be made, its problem's words.
function promotionPlan(say, { failing = false } = {}) {
  const plan = {
    outcome: say('outcome'), importKind: say('kind'), planDigest: say('digest'), package: { solutionUniqueName: say('solution') },
    intent: { appUniqueName: say('app'), mode: 'managed', values: [], connections: [], settingOverrides: [], overwriteUnmanagedCustomizations: false, publishWorkflows: false, acknowledgeNonAtomicImport: false, publishApp: false },
    problems: [{ code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: say('refusal') }, { code: 'PROMOTION_WARNING', phase: 'preflight', blocking: false, message: say('warning') }],
    coverage: [{ subject: { kind: 'table', logicalName: say('table') }, delivery: 'refused', required: true, complete: false }],
    steps: [{ id: say('step'), kind: 'import' }], reads: { marker: say('reads') },
  };
  const failure = Object.assign(new Error('the read failed'), { code: 'PROMOTION_READ_FAILED', problem: { code: 'PROMOTION_READ_FAILED', phase: 'read', blocking: true, message: say('problem') } });
  return {
    files: { readBytes: () => new Uint8Array([80, 75, 3, 4]), readText: () => JSON.stringify([{ id: say('requirement'), kind: 'connection', requiredBefore: 'import' }]) },
    environment: {
      sdkHttpClient: () => ({ get: async () => ({ status: 200, data: {} }) }),
      promotionCodec: () => ({ encodeBase64: (bytes) => `${bytes.length}bytes`, inflateRaw: () => new Uint8Array(0), sha256: () => '' }),
      makeSdk: (client, side) => ({ side, planPromotion: async () => { if (failing) throw failure; return plan; } }),
    },
    input: failing ? { package: 'pkg.zip', app: 'contoso_Tickets' } : { package: 'pkg.zip', app: say('app'), requirements: 'requirements.json' },
  };
}

module.exports = { aiPreflight, pageShared, pageBase, lookupMetadata, commandStates, connector, connections, customApis, languages, tables, solutionInspect, specDoc, promotionPlan };
