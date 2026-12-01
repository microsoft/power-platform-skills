'use strict';
// In-memory ports for the read operations (engine/operations/ai-preflight.js, page-shared-check.js, …), in the shapes the command line's
// bindings answer, for the two result-schema tests: every text the environment (or the maker's files) says goes through `say(where)`, so
// result-schema-answers.test.js runs each operation's real producer on plain words and result-schema-markers.test.js on a marker. One
// entry per operation: `input` is a request the operation admits, `ports` the ports it reads; `shows` (answers test) and `sources`
// (markers test) say what the run must answer and which schema paths the environment's words reach.
const { createAzHttpClient } = require('../../lib/sdk-http-client.js');
const { createCommandStateOrg, commandRow, ORIGIN, APP_ID } = require('./command-state-org.js');

const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const APP = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONNECTOR = '/providers/Microsoft.PowerApps/apis/shared_sql';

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

module.exports = { aiPreflight, pageShared, pageBase, lookupMetadata, commandStates, connector, connections };
