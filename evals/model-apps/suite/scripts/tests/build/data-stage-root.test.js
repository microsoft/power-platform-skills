'use strict'; // @test area=build layer=root kind=behaviour
// The data stage of the build command (`build-model-app.js --apply --stage data`: the solution, data-model and sample-data
// phases) through the real entry, main, with the SDK, the socket gates and the failure handler it wires itself — not a driver that
// hands the engine prepared SDKs or a client. helpers/reach-cli.js runEntry replaces only what reaches outside the process: the
// socket (answered by the strict configuration org, helpers/fake-config-org.js), the az token, the identity check, the language
// read, the changed-only flow's live identity, the page backend and telemetry. A run that rejects is handed to the entry's own
// `main().catch(reportMainFailure)` handler, so a halt is asserted as the command line prints it. One app folder carries the
// binding store from one run to the next, as it does between processes.
//
// Each case also asserts, whole: the ordered writes (method, path with its query, the headers the service acts on, body), the
// number of reads, stdout, stderr, the exit code, every row the environment holds afterwards (the sample rows included) and the
// binding store. Ids are named: the configuration ids are derived from the stable identity, so they are the same constants in
// every run; the solution's is named by its row.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createConfigOrg, CONFIG_SETS } = require('../helpers/fake-config-org.js');
const { runEntry, TOKEN } = require('../helpers/reach-cli.js');

// The engine gates this stage reaches, observed where the engine host asks them (this route runs on the engine host, so the
// library's view openers are not on it): the configuration write gate (engine/context/configuration-scope.js, asked by
// engine/gates/gate-run.js for every request it admits: the methods it answered send-once for) and the managed create set's
// screen (engine/gates/managed-create-set.js, asked by engine/gates/create-facets.js for every request admitted inside a set).
// gate-run.js takes configurationSendOnce when it loads, so it is wrapped before anything here loads the engine.
const engineReach = { configuration: [], managedCreate: 0 };
const configurationScope = require('../../../../../../plugins/model-apps/engine/context/configuration-scope.js');
const managedCreateSet = require('../../../../../../plugins/model-apps/engine/gates/managed-create-set.js');
{
  const sendOnce = configurationScope.configurationSendOnce;
  configurationScope.configurationSendOnce = (method, ...rest) => {
    const once = sendOnce(method, ...rest);
    if (once === true) engineReach.configuration.push(method);
    return once;
  };
  const screenSet = managedCreateSet.screenSet;
  managedCreateSet.screenSet = (...args) => {
    engineReach.managedCreate += 1;
    return screenSet(...args);
  };
}
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const APP = 'contoso_dataprobe';
const SOLUTION = 'ContosoSol';
const PROTECTED = {
  configurationIdentity: 'stable-v1',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', defaultValue: 'https://api.contoso.com' }],
  customApis: [{ uniqueName: 'contoso_Calc', isFunction: true,
    requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }],
};
// An existing table with one sample row, a solution version change and, when `protectedConfiguration`, two protected items.
function makeSpec({ protectedConfiguration = true, version = '1.2.0.0' } = {}) {
  return {
    minimumPluginVersion: '2.21.0',
    schemaVersion: 2,
    solution: { uniqueName: SOLUTION, displayName: 'Contoso Sol', publisherPrefix: 'contoso', ...(version ? { version } : {}) },
    app: { name: 'Data Probe', uniqueName: APP },
    entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' } }],
    sampleData: { contact: [{ fullname: 'Probe', lastname: 'Probe' }] },
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
    ...(protectedConfiguration ? PROTECTED : {}),
  };
}

// ---- The environment ---------------------------------------------------------------------------------------------------------------
// The org, every request the entry sent, in order, as the transport received it (path with its query), and the sample rows it
// stored. The fake answers the contact table's column read (the existing table is not modelled column by column), answers the
// sample phase's lookup of contacts by their key (`$filter=fullname eq '<value>'`) from the rows it stored, and stores each
// CreateMultiple target under the id it states. `lose` commits the first matching write and then answers it 503, as a
// gateway that dropped the answer does: 'customApi' the Custom API create, 'solutionVersion' the solution version PATCH.
// The row states the id it goes in under, which the build works out from its key, the table and the organization (a version 8 UUID).
const SAMPLE_ID = (env) => { const [id] = [...env.contacts.keys()]; assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); return id; };
function environment({ lose = null } = {}) {
  const log = [];
  const contacts = new Map();
  let losing = lose;
  let forwarding = false;
  let org = null;
  org = createConfigOrg({
    tables: [{ logicalName: 'contact', attributes: ['emailaddress1', 'fullname', 'lastname'] }],
    solution: { uniqueName: SOLUTION, version: '1.0.0.0', prefix: 'contoso' },
    intercept: async (req) => {
      if (forwarding) return undefined;
      const { method, path: where, body, headers } = req;
      log.push({ method, path: where, headers, body });
      if (/^\/EntityDefinitions\(LogicalName='contact'\)\/Attributes/.test(where)) return { statusCode: 200, body: { value: [] } };
      if (method === 'GET' && where.startsWith('/contacts?')) {
        const asked = decodeURIComponent(where);
        const value = [...contacts].filter(([, row]) => asked.includes(`'${row.fullname}'`)).map(([contactid, row]) => ({ contactid, fullname: row.fullname }));
        return { statusCode: 200, body: { value } };
      }
      if (method === 'POST' && where === '/contacts/Microsoft.Dynamics.CRM.CreateMultiple') {
        const ids = body.Targets.map((target) => {
          const id = target.contactid;
          contacts.set(id, target);
          return id;
        });
        return { statusCode: 200, body: { Ids: ids } };
      }
      const lost = (losing === 'customApi' && method === 'POST' && where.startsWith('/customapis?'))
        || (losing === 'solutionVersion' && method === 'PATCH' && where.startsWith('/solutions('));
      if (lost) {
        losing = null;
        forwarding = true;
        try {
          await org.request({ url: `${org.origin}/api/data/v9.0${where}`, method, headers, body: JSON.stringify(body) });
        } finally {
          forwarding = false;
        }
        return { statusCode: 503, body: { error: { code: '0x80040216', message: 'the answer was lost' } } };
      }
      return undefined;
    },
  });
  return { org, log, contacts, appDir: path.join(makeTempDir('data-stage-root-'), 'app') };
}

const STUBS = {
  // The changed-only flow's live identity (a WhoAmI and an app lookup the org does not model): none.
  './host/changed-only-flow.js': { ...require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js'), resolveLiveIdentity: async () => null },
  './host/entity-provision.js': { ...require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js'), resolveAuthoringLanguage: async () => 1033 },
  './host/genpage-sdk.js': { ...require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js'), makeGenpageSdk: () => ({ dispose: async () => ({ left: [] }) }) },
  './lib/telemetry/skill-completed.js': { ...require('../../../../../../plugins/model-apps/scripts/lib/telemetry/skill-completed.js'), emitSkillCompleted: async () => {} },
};

// `--allow-destructive` skips the read-only collision check, whose reads (app modules, forms) the strict org does not model.
async function build(env, spec) {
  fs.mkdirSync(env.appDir, { recursive: true });
  const specPath = path.join(env.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const mark = env.log.length;
  engineReach.configuration = [];
  engineReach.managedCreate = 0;
  const result = await runEntry('build-model-app.js', {
    argv: ['--env', env.org.origin, '--spec', `@${specPath}`, '--apply', '--non-interactive', '--stage', 'data', '--allow-destructive', '--sample-data'],
    request: (req) => env.org.request(req),
    // The sign-in check's own identity read, which the command always sends and the rows' ids take the organization from.
    auth: { preflightAuth: async (url, deps) => { await deps.request(url, 'GET', 'WhoAmI', null, { includeHeaders: true, token: TOKEN, ...(deps.transport || {}) }); return { ok: true }; } },
    requires: STUBS,
  });
  const requests = env.log.slice(mark);
  const workspace = path.join(env.appDir, '.maker-workspace');
  return {
    ...result,
    requests,
    reads: requests.filter((r) => r.method === 'GET' && !/^\/WhoAmI/.test(r.path)).length,
    signIns: requests.filter((r) => /^\/WhoAmI/.test(r.path)).length,
    reach: { configuration: [...engineReach.configuration], managedCreate: engineReach.managedCreate },
    writes: requests.filter((r) => r.method !== 'GET').map((r) => named(env, r)),
    // The temp folder, as `<workspace>/`, so the progress line compares whole.
    stderr: result.stderr.split(workspace + path.sep).join('<workspace>/'),
  };
}

// ---- Naming and the durable state --------------------------------------------------------------------------------------------------
// The protected items' ids, derived from the stable configuration identity (the same in every run of this file).
const ENV_VAR_ID = '78a46c15-7980-562d-b722-6e68b8333a0d';
const CUSTOM_API_ID = '3a1702cb-1136-59c6-96b3-52696e89c8a3';
const PARAMETER_ID = 'ecb446fc-19af-570d-b057-e23042d7655a';
const PROPERTY_ID = '4adc5098-fdaa-54bb-b604-135fe6ca698e';
const named = (env, value) => JSON.parse(JSON.stringify(value).split(env.org.solutionId).join('<solution>').split(env.org.publisherId).join('<publisher>'));

// Every row of every set the fake models, without the fake's own bookkeeping (its row version and a membership row's own id), and
// the sample rows; membership rows as `objectid componenttype solution`.
function inventory(env) {
  const out = {};
  for (const set of Object.keys(CONFIG_SETS)) {
    const rows = env.org.rows(set).map(({ versionnumber, solutioncomponentid, ...row }) => row);
    if (rows.length) out[set] = set === 'solutioncomponents' ? rows.map((r) => `${r.objectid} ${r.componenttype} ${r._solutionid_value}`) : rows;
  }
  if (env.contacts.size) out.contacts = Object.fromEntries(env.contacts);
  return named(env, out);
}
const typeOf = (env, table) => env.org.table(table).objectTypeCode;
const PRISTINE = () => ({
  solutions: [{ solutionid: '<solution>', uniquename: SOLUTION, friendlyname: SOLUTION, version: '1.0.0.0', ismanaged: false, _publisherid_value: '<publisher>', isvisible: true }],
  publishers: [{ publisherid: '<publisher>', uniquename: 'contoso', friendlyname: 'Contoso', customizationprefix: 'contoso', customizationoptionvalueprefix: 10000 }],
});

const bindingFile = (env) => {
  const dir = path.join(env.appDir, '.maker-workspace');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('managed-bindings.')) : [];
  assert.ok(files.length <= 1, `one binding store: ${files}`);
  return files.length ? fs.readFileSync(path.join(dir, files[0]), 'utf8') : null;
};
const bindingStore = (env) => openManagedBindings({ workspaceDir: path.join(env.appDir, '.maker-workspace'), environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION });
// What the binding store holds for the two protected items: each committed record (kind, key, id, origin) and the id of any
// attempt still pending.
function bindings(env) {
  const store = bindingStore(env);
  return Object.fromEntries([['environmentVariable', 'contoso_apibase'], ['customApi', 'contoso_calc']].map(([family, key]) => {
    const { committed, pending } = store.readGroup(family, key);
    return [family, {
      committed: committed && committed.records.map((r) => `${r.kind} ${r.key} ${r.id} ${r.origin}`),
      pending: pending && pending.root.id,
    }];
  }));
}
const COMMITTED = {
  environmentVariable: { committed: [`environmentVariable contoso_apibase ${ENV_VAR_ID} created`], pending: null },
  customApi: {
    committed: [`customApi contoso_calc ${CUSTOM_API_ID} created`, `customApiRequestParameter ["contoso_calc","request:a"] ${PARAMETER_ID} created`,
      `customApiResponseProperty ["contoso_calc","response:r"] ${PROPERTY_ID} created`],
    pending: null,
  },
};

// ---- The expected writes -----------------------------------------------------------------------------------------------------------
// The headers the service acts on (the token is checked apart; the fake records it as sent).
const HEADERS = { Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', 'MSCRM.SolutionUniqueName': SOLUTION, 'Content-Type': 'application/json; charset=utf-8' };
const CREATE_HEADERS = { ...HEADERS, Prefer: 'return=representation' };
const write = (method, where, headers, body) => ({ method, path: where, headers, body });
const VERSION_PATCH = write('PATCH', '/solutions(<solution>)', HEADERS, { version: '1.2.0.0' });
const ENV_VAR = { schemaname: 'contoso_ApiBase', type: 100000000, displayname: 'contoso_ApiBase', defaultvalue: 'https://api.contoso.com', isrequired: false, environmentvariabledefinitionid: ENV_VAR_ID };
const PARAMETER = { customapirequestparameterid: PARAMETER_ID, uniquename: 'A', name: 'contoso_Calc.A', displayname: 'A', description: 'A', type: 7, logicalentityname: null, isoptional: false };
const PROPERTY = { customapiresponsepropertyid: PROPERTY_ID, uniquename: 'R', name: 'contoso_Calc.R', displayname: 'R', description: 'R', type: 10, logicalentityname: null };
const CUSTOM_API = { customapiid: CUSTOM_API_ID, uniquename: 'contoso_Calc', name: 'contoso_Calc', displayname: 'contoso_Calc', description: 'contoso_Calc', bindingtype: 0,
  boundentitylogicalname: null, isfunction: true, isprivate: false, allowedcustomprocessingsteptype: 0, workflowsdkstepenabled: false, executeprivilegename: null };
const ENV_VAR_CREATE = write('POST', '/environmentvariabledefinitions?$select=environmentvariabledefinitionid', CREATE_HEADERS, ENV_VAR);
// One deep insert: the Custom API with its request parameter and response property, each at its derived id.
const CUSTOM_API_CREATE = write('POST', '/customapis?$select=customapiid&$expand=CustomAPIRequestParameters($select=customapirequestparameterid),CustomAPIResponseProperties($select=customapiresponsepropertyid)',
  CREATE_HEADERS, { ...CUSTOM_API, CustomAPIRequestParameters: [PARAMETER], CustomAPIResponseProperties: [PROPERTY] });
// The solution membership of each child (the deep insert's solution header adds only the root).
const MEMBER = (env, id, table) => write('POST', '/AddSolutionComponent', HEADERS, { ComponentId: id, ComponentType: typeOf(env, table), SolutionUniqueName: SOLUTION, AddRequiredComponents: false });
const SAMPLE_CREATE = (env) => write('POST', '/contacts/Microsoft.Dynamics.CRM.CreateMultiple', HEADERS, { Targets: [{ '@odata.type': 'Microsoft.Dynamics.CRM.contact', fullname: 'Probe', lastname: 'Probe', contactid: SAMPLE_ID(env) }] });
const SAMPLE_ROW = (env) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.contact', fullname: 'Probe', lastname: 'Probe', contactid: SAMPLE_ID(env) });

// The rows a cold protected run leaves: the solution at its new version, both items at their derived ids, all four in the solution.
const CONFIGURED = (env, { members = 'all' } = {}) => ({
  solutions: [{ ...PRISTINE().solutions[0], version: '1.2.0.0' }],
  publishers: PRISTINE().publishers,
  environmentvariabledefinitions: [{ ...ENV_VAR, ismanaged: false }],
  customapis: [{ ...CUSTOM_API, ismanaged: false }],
  customapirequestparameters: [{ ...PARAMETER, _customapiid_value: CUSTOM_API_ID, ismanaged: false }],
  customapiresponseproperties: [{ ...(({ isoptional, ...p }) => p)(PROPERTY), _customapiid_value: CUSTOM_API_ID, ismanaged: false }],
  solutioncomponents: [
    // 380: the environment variable definition's fixed solution component type; the others are the tables' type codes.
    `${ENV_VAR_ID} 380 <solution>`,
    `${CUSTOM_API_ID} ${typeOf(env, 'customapi')} <solution>`,
    ...(members === 'all' ? [`${PARAMETER_ID} ${typeOf(env, 'customapirequestparameter')} <solution>`, `${PROPERTY_ID} ${typeOf(env, 'customapiresponseproperty')} <solution>`] : []),
  ],
});

// ---- The expected streams ----------------------------------------------------------------------------------------------------------
const PROGRESS = '▸ live progress: read "<workspace>/build-status.json" for the current step (or tail "<workspace>/build-log.jsonl").\n';
const succeeded = (steps, lines, created, skipped = 2) => `${PROGRESS}${lines.join('')}\n✓ build complete — ${created} created, ${skipped} skipped, 0 failed (${steps} steps)\n`;
const SOLUTION_PHASE = (n, version = '✓') => `\n▶ solution\n  [1/${n}] ⊘ solution ContosoSol (exists — reuse)\n${version ? `  [2/${n}] ${version} solution version ContosoSol\n` : ''}`;
const TABLE = (n, i) => `\n▶ data-model\n  [${i}/${n}] ⊘ table contact (exists — reuse)\n`;
const SAMPLE = (n) => `\n▶ sample-data\n  [${n}/${n}] ✓ 1 record(s) -> contact\n`;

// The result document every successful data-stage build of this spec prints, around what differs per case.
const CREATED = (contactId, extra = {}) => ({
  entities: { contact: { logicalName: 'contact', entitySetName: 'contacts' } }, relationships: {}, records: { contact: [contactId] },
  webResources: {}, views: {}, charts: {}, forms: {}, formIds: {}, businessRules: {}, businessProcessFlows: {}, bpfBackingTables: {}, commands: {},
  dashboards: {}, pages: {}, pageDeployedShas: {}, pageSourceShas: {}, ai: { appFeatures: null, summaries: {} }, roles: {}, roleGrants: {}, bpfRoleGrants: {},
  app: null, ...extra,
});
const SKIPPED = { businessRules: [], aiSummaries: [], layout: [], unauthorizedRemovals: [] };
const outcome = (fields) => ({ saved: [], unchanged: [], pendingPublish: [], refused: [], unknown: [], managedBindings: [], ...fields });
const VERSION_SAVED = outcome({ saved: [{ kind: 'solutionVersion', key: SOLUTION, id: '<solution>', action: 'update', fields: ['/version'] }] });
const BLOCKING = [{ kind: 'customApi', key: 'contoso_Calc', code: 'CUSTOM_API_IMPLEMENTATION_UNPROVEN', blocksConsumers: true }];

// stdout is the one JSON document and nothing else; both stderr channels compare whole; the exit code is the command line's.
function assertPrinted(env, run, { exitCode, payload, stderr }) {
  if (payload) {
    assert.equal(run.thrown, null, run.thrown && run.thrown.stack);
    assert.equal(run.stdout, `${JSON.stringify(run.payload)}\n`);
    assert.deepEqual(named(env, run.payload), payload);
  } else {
    assert.equal(run.stdout, '');
  }
  assert.equal(run.stderr, stderr);
  assert.equal(run.processStderr, '');
  assert.equal(run.exitCode, exitCode);
}

function assertToken(run) {
  for (const r of run.requests) assert.equal(r.headers.Authorization, `Bearer ${TOKEN}`, `${r.method} ${r.path}`);
}
const writesWithoutToken = (run) => run.writes.map(({ headers: { Authorization, ...headers }, ...w }) => ({ ...w, headers }));

// ---- The cases ---------------------------------------------------------------------------------------------------------------------
test('data stage, cold, with protected configuration: the configuration scope and the managed-create gate are entered, and every create carries its bound id', async () => {
  const env = environment();
  const run = await build(env, makeSpec());
  assertPrinted(env, run, {
    exitCode: 0,
    stderr: succeeded(5, [SOLUTION_PHASE(5), TABLE(5, 3), '  [4/5] ✓ configuration\n', SAMPLE(5)], 3),
    payload: {
      ok: true,
      created: CREATED(SAMPLE_ID(env), { configuration: outcome({
        saved: [{ kind: 'environmentVariable', key: 'contoso_ApiBase', id: ENV_VAR_ID, action: 'create' }, { kind: 'customApi', key: 'contoso_Calc', id: CUSTOM_API_ID, action: 'create' }],
        managedBindings: [{ kind: 'environmentVariable', key: 'contoso_ApiBase', id: ENV_VAR_ID, origin: 'created' },
          { kind: 'customApi', key: 'contoso_Calc', id: CUSTOM_API_ID, childIds: { 'request:a': PARAMETER_ID, 'response:r': PROPERTY_ID }, origin: 'created' }],
      }) }),
      skipped: SKIPPED,
      configurationVersion: VERSION_SAVED,
      configurationBlocking: BLOCKING,
    },
  });
  assert.deepEqual(writesWithoutToken(run), [VERSION_PATCH, ENV_VAR_CREATE, CUSTOM_API_CREATE,
    MEMBER(env, PARAMETER_ID, 'customapirequestparameter'), MEMBER(env, PROPERTY_ID, 'customapiresponseproperty'), SAMPLE_CREATE(env)]);
  // 70 over the SDK before, +1: the custom API's create asks the environment's languages (`RetrieveProvisionedLanguages()`) for its labels,
  // +1: the sample phase looks the row up by its key (fullname) before it inserts,
  // -3: the collection names of platform tables are known and not asked for (engine/transport/dataverse-shim.js KNOWN_SET_NAMES).
  assert.equal(run.reads, 69);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  // Reach: the configuration write gate answered send-once for the version PATCH and the two creates; the managed create
  // set screened the 4 requests admitted inside its sets.
  assert.deepEqual(run.reach, { configuration: ['PATCH', 'POST', 'POST'], managedCreate: 4 });
  assert.deepEqual(inventory(env), { ...CONFIGURED(env), contacts: { [SAMPLE_ID(env)]: SAMPLE_ROW(env) } });
  assert.deepEqual(bindings(env), COMMITTED);
  assert.deepEqual(env.org.unexpected, []);
});

test('data stage, warm: a rerun in the same app folder writes nothing, finds the sample row by its key, reads every item back at its bound id and opens no create', async () => {
  const env = environment();
  const first = await build(env, makeSpec());
  assert.equal(first.exitCode, 0, first.stderr);
  const store = bindingFile(env);
  const run = await build(env, makeSpec());
  // The warm run reports "2 created" though it created nothing: the solution version and configuration steps count as created even
  // when every item is unchanged. The sample row is found by its key (fullname) and reused.
  assertPrinted(env, run, {
    exitCode: 0,
    stderr: succeeded(5, [SOLUTION_PHASE(5), TABLE(5, 3), '  [4/5] ✓ configuration\n', '\n▶ sample-data\n  [5/5] ⊘ 1 record(s) -> contact (exists — reuse)\n'], 2, 3),
    payload: {
      ok: true,
      created: CREATED(SAMPLE_ID(env), { configuration: outcome({
        unchanged: [{ kind: 'environmentVariable', key: 'contoso_ApiBase', id: ENV_VAR_ID }, { kind: 'customApi', key: 'contoso_Calc', id: CUSTOM_API_ID }],
      }) }),
      skipped: SKIPPED,
      configurationVersion: outcome({ unchanged: [{ kind: 'solutionVersion', key: SOLUTION, id: '<solution>' }] }),
      configurationBlocking: BLOCKING,
    },
  });
  // The sample row is keyed by its fullname, so the rerun finds it and sends no insert; the environment holds it once.
  assert.deepEqual(writesWithoutToken(run), []);
  // 52 over the SDK before, +1: the custom API's comparison asks the environment's languages, as the cold run's create does,
  // +1: the sample row's lookup by its key, -3: the platform tables' collection names, as in the cold run.
  assert.equal(run.reads, 51);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  // Reach: each item is compared by reads, which neither gate answers; with nothing to create no create set is screened.
  assert.deepEqual(run.reach, { configuration: [], managedCreate: 0 });
  assert.deepEqual(inventory(env), { ...CONFIGURED(env), contacts: { [SAMPLE_ID(env)]: SAMPLE_ROW(env) } });
  // The binding store is left byte for byte as the cold run wrote it.
  assert.equal(bindingFile(env), store);
  assert.deepEqual(env.org.unexpected, []);
});

test('data stage without protected configuration: the version write enters the configuration scope only, and no binding store is made', async () => {
  const env = environment();
  const run = await build(env, makeSpec({ protectedConfiguration: false }));
  assertPrinted(env, run, {
    exitCode: 0,
    stderr: succeeded(4, [SOLUTION_PHASE(4), TABLE(4, 3), SAMPLE(4)], 2),
    payload: { ok: true, created: CREATED(SAMPLE_ID(env)), skipped: SKIPPED, configurationVersion: VERSION_SAVED },
  });
  assert.deepEqual(writesWithoutToken(run), [VERSION_PATCH, SAMPLE_CREATE(env)]);
  assert.equal(run.reads, 9);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  assert.deepEqual(run.reach, { configuration: ['PATCH'], managedCreate: 0 });
  assert.deepEqual(inventory(env), { ...PRISTINE(), solutions: [{ ...PRISTINE().solutions[0], version: '1.2.0.0' }], contacts: { [SAMPLE_ID(env)]: SAMPLE_ROW(env) } });
  assert.equal(bindingFile(env), null);
  assert.deepEqual(env.org.unexpected, []);
});

test('data stage with no configuration at all (control): no gate is entered, and every request still reads the gates empty', async () => {
  const env = environment();
  const run = await build(env, makeSpec({ protectedConfiguration: false, version: null }));
  assertPrinted(env, run, {
    exitCode: 0,
    stderr: succeeded(3, [SOLUTION_PHASE(3, null), TABLE(3, 2), SAMPLE(3)], 1),
    payload: { ok: true, created: CREATED(SAMPLE_ID(env)), skipped: SKIPPED },
  });
  assert.deepEqual(writesWithoutToken(run), [SAMPLE_CREATE(env)]);
  assert.equal(run.reads, 7);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  assert.deepEqual(run.reach, { configuration: [], managedCreate: 0 });
  assert.deepEqual(inventory(env), { ...PRISTINE(), contacts: { [SAMPLE_ID(env)]: SAMPLE_ROW(env) } });
  assert.equal(bindingFile(env), null);
  assert.deepEqual(env.org.unexpected, []);
});

// A configuration write is sent once: the solution version PATCH whose answer was lost is not sent again, the item is reported
// unknown, and the build halts before the sample data, through the command line's failure handler.
test('data stage, a lost solution version answer: one PATCH, the build halts unknown before the sample data, exit 1', async () => {
  const env = environment({ lose: 'solutionVersion' });
  const run = await build(env, makeSpec({ protectedConfiguration: false }));
  assert.equal(run.thrown && run.thrown.code, 'configuration-incomplete');
  const why = '1 configuration item not completed: solutionVersion ContosoSol (CONFIGURATION_WRITE_UNKNOWN)';
  assertPrinted(env, run, { exitCode: 1, stderr: `${PROGRESS}\n▶ solution\n  [1/4] ⊘ solution ContosoSol (exists — reuse)\n  [2/4] ✗ solution version ContosoSol — ${why}\nsolution failed: ${why}\n` });
  assert.deepEqual(writesWithoutToken(run), [VERSION_PATCH]);
  assert.equal(run.reads, 4);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  assert.deepEqual(run.reach, { configuration: ['PATCH'], managedCreate: 0 });
  // The PATCH landed (the answer, not the write, was lost); nothing else was written.
  assert.deepEqual(inventory(env), { ...PRISTINE(), solutions: [{ ...PRISTINE().solutions[0], version: '1.2.0.0' }] });
  assert.equal(bindingFile(env), null);
  assert.deepEqual(env.org.unexpected, []);
});

test('data stage, a lost create answer: the run stops inside both gates before the sample data; the next run stops before any write on the incomplete item', async () => {
  const env = environment({ lose: 'customApi' });
  const run = await build(env, makeSpec());
  assert.equal(run.thrown && run.thrown.code, 'configuration-incomplete');
  const why = '1 configuration item not completed: customApi contoso_Calc (create-outcome-unknown)';
  assertPrinted(env, run, { exitCode: 1, stderr: `${PROGRESS}${SOLUTION_PHASE(5)}${TABLE(5, 3)}  [4/5] ✗ configuration — ${why}\ndata-model failed: ${why}\n` });
  // One Custom API create (the transport does not resend a create whose answer was lost); no membership, no sample data.
  assert.deepEqual(writesWithoutToken(run), [VERSION_PATCH, ENV_VAR_CREATE, CUSTOM_API_CREATE]);
  assert.equal(run.reads, 44);

  assert.equal(run.signIns, 1, 'the identity is asked for once, by the sign-in check');
  assertToken(run);
  // Both gates answered: the version PATCH and the two creates send-once; the create set screened the two creates it admitted.
  assert.deepEqual(run.reach, { configuration: ['PATCH', 'POST', 'POST'], managedCreate: 2 });
  // The deep insert landed whole — root and both children — but only the root is in the solution: the fake, like the service for a
  // deep insert sent with the solution header, adds the root alone, and the children's AddSolutionComponent never ran.
  const left = CONFIGURED(env, { members: 'root' });
  assert.deepEqual(inventory(env), left);
  const childMembers = inventory(env).solutioncomponents.filter((row) => row.startsWith(PARAMETER_ID) || row.startsWith(PROPERTY_ID));
  assert.deepEqual(childMembers, [], 'the gap: both children exist as rows but neither is a solution component');
  assert.equal(env.org.rows('customapirequestparameters').length + env.org.rows('customapiresponseproperties').length, 2);
  const held = bindings(env);
  assert.deepEqual(held, { environmentVariable: COMMITTED.environmentVariable, customApi: { committed: null, pending: CUSTOM_API_ID } });

  // Characterization of today's behaviour: the next run reads the item back, finds the children
  // outside the solution and stops in preflight with no write at all, naming the two ways on — complete it under the same ids, or
  // retire it — through the failure handler.
  const again = await build(env, makeSpec());
  assert.equal(again.thrown && again.thrown.code, 'create-completion-required');
  assert.equal(again.thrown.phase, 'preflight');
  const retire = /--authorize 'retire:customApi:contoso_calc@([0-9a-f-]{36})'/.exec(again.stderr);
  assert.ok(retire, again.stderr);
  assertPrinted(env, again, {
    exitCode: 1,
    stderr: `${PROGRESS}customApi contoso_calc: the managed customApi "contoso_calc" is not complete (missing rows, solution membership, rule state or a private input); `
      + 'complete it under the same ids, then run again. If it cannot be completed that way (a create an earlier plugin version left pending after the service refused it, say), '
      + 'stop tracking it instead: remove this item (and its deployment-settings entry) from the App Spec and run the build again with '
      + `--authorize 'retire:customApi:contoso_calc@${retire[1]}' (nothing is deleted or sent), then restore them and run again. `
      + 'If the attempt made a row at its derived id, that build stops with create-identity-conflict naming the row\n',
  });
  assert.deepEqual(again.writes, []);
  assert.equal(again.reads, 18);
  assertToken(again);
  // The rerun stops before any write: no request is admitted to either gate.
  assert.deepEqual(again.reach, { configuration: [], managedCreate: 0 });
  // Nothing moved: the same rows, the children still outside the solution, the attempt still pending at the same id.
  assert.deepEqual(inventory(env), left);
  assert.deepEqual(bindings(env), held);
  assert.deepEqual(env.org.unexpected, []);
});
