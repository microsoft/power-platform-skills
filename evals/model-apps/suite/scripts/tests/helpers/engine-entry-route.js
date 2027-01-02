'use strict';
// The build command on the engine route with its real body, end to end in this process: build-model-app.js runBuildCommand, the real
// sdk-build.js, the production root and its six production parts (host/engine-build-host.js loaded through helpers/engine-host-fixture.js),
// with only what a maker's machine supplies replaced:
//   - the socket the root's parts send on is an in-memory https agent (helpers/in-memory-https.js) whose server answers from a lifecycle
//     organisation (helpers/route-oracle-org.js makeOrg), so a ClientRequest, its framing, headers and the adapter's evidence are the
//     product's own; Node's global agent refuses every connection for the case, so a send that ignored the socket fails without leaving
//     the machine;
//   - the tokens: host/dataverse-auth.js getAuthToken, and getPowerAppsTokenAsync when the root's parts ask for it (with their own
//     abort signal), answer a token named for the audience it was asked for, so a request carrying another audience's token is visible
//     on the wire;
//   - the sign-in check sends its WhoAmI through the engine bootstrap's request, answered by the same organisation (as
//     host/dataverse-auth.js preflightAuth does over the command's own transport); the provisioned languages are [1033];
//   - an apply whose spec grants reads its grant admission's facts on the command's own transport too, before the root exists
//     (engine/build/grant-admission.js): those GETs alone are answered (by `answer`, then the organisation) and kept in `admissionReads`.
// What the command would make itself (its SDK, its HTTP client) stays the build-command harness's double, which notes or throws.
const { PLUGIN_ROOT } = require('./plugin-root.js');
// A build of a spec that grants keeps an account of its tables under the config folder (scripts/host/first-build-account.js): never the real home's.
if (!process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR) require('./temp-dirs.js').ownConfigDir();
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const https = require('node:https');
const realAuth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { inMemoryHttps } = require('./in-memory-https.js');
const { engineHostOver } = require('./engine-host-fixture.js');
const { appFolder, command, settle } = require('./build-command-harness.js');
const { makeOrg, spec: orgSpec, ENVIRONMENT } = require('./route-oracle-org.js');
const { createCloud } = require('./fake-power-platform.js');
const capture = require('./build-command-capture.js');
const { declareRoutes, firstResource } = require('./fake-routes.js');
const { loadCli } = require('./cli-harness.js');
const powerAppsClient = require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js');

const POWER_APPS = 'https://service.powerapps.com/';
const tokenFor = (audience) => `token-for-${String(audience).replace(/[^a-z0-9.]+/gi, '-')}`;

/**
 * @param {import('node:test').TestContext} t
 * @param {{ org?: object, answer?: (req: object, text: string|undefined) => (object|null|Promise<object|null>) }} [options]
 *   `answer`: answers a request before the organisation does (null to let it)
 */
function engineEntryOver(t, { org = makeOrg(), answer = null } = {}) {
  const wire = [];
  const bridge = inMemoryHttps(async (req) => {
    const text = req.body === undefined ? undefined : req.body.toString('utf8');
    wire.push({ method: req.method, url: req.url, headers: req.headers, body: text });
    const own = answer ? await answer(req, text) : null;
    if (own) return own;
    const res = await org.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    return { statusCode: res.statusCode, headers: res.headers || {}, body: Buffer.isBuffer(res.body) ? res.body : res.body === undefined ? '' : String(res.body) };
  });
  const socket = Object.freeze({ agents: Object.freeze({ https: bridge.agent }) });
  const ambientSockets = { attempts: 0 };
  const globalConnection = https.globalAgent.createConnection;
  https.globalAgent.createConnection = () => { ambientSockets.attempts += 1; throw new Error('the engine route opened a connection on Node\'s global agent'); };
  const tokens = [];
  const getAuthToken = realAuth.getAuthToken;
  realAuth.getAuthToken = (audience, options) => { tokens.push({ audience, fresh: Boolean(options && options.fresh) }); return tokenFor(audience); };
  // The Power Apps service's audience (host/dataverse-auth.js POWER_APPS_RESOURCE), read by the connectivity client the root's parts make.
  // Those reads pass the root's own abort signal (host/build-write-parts.js); a read with none — the ambient preflight's shape
  // (host/sdk-first.js) — goes on to whatever answered before, so this double never stands in for the ambient route. Restored only while
  // it is still the module's: todayInventory mocks the same property (t.mock.method), and whichever is put back last must not
  // reinstate a double that has ended — so an ended one passes every read on.
  const getPowerAppsTokenAsync = realAuth.getPowerAppsTokenAsync;
  let rootReads = true;
  const rootPowerAppsToken = function rootPowerAppsToken(options, ...rest) {
    if (!rootReads || !(options && options.signal)) return Reflect.apply(getPowerAppsTokenAsync, this, [options, ...rest]);
    tokens.push({ audience: POWER_APPS, fresh: Boolean(options.fresh) });
    return Promise.resolve(tokenFor(POWER_APPS));
  };
  realAuth.getPowerAppsTokenAsync = rootPowerAppsToken;
  t.after(() => {
    https.globalAgent.createConnection = globalConnection; realAuth.getAuthToken = getAuthToken; bridge.close();
    rootReads = false;
    if (realAuth.getPowerAppsTokenAsync === rootPowerAppsToken) realAuth.getPowerAppsTokenAsync = getPowerAppsTokenAsync;
  });
  const signIn = [];
  const languageReads = [];
  const admissionReads = [];
  const admissionRead = async (env, apiPath, options) => {
    admissionReads.push(apiPath);
    const req = { url: `${env}/api/data/v9.2/${apiPath}`, method: 'GET', headers: { ...((options && options.extraHeaders) || {}) } };
    const res = (answer ? await answer(req, undefined) : null) || await org.request(req);
    const text = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : res.body === undefined ? '' : String(res.body);
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.statusCode, data, headers: res.headers || {} };
  };
  const whoAmI = async (env) => {
    const res = await org.request({ url: `${env}/api/data/v9.2/WhoAmI`, method: 'GET', headers: {} });
    return { status: res.statusCode, data: JSON.parse(String(res.body)), headers: res.headers || {} };
  };
  const authModule = {
    ...realAuth,
    dataverseRequest: async (env, method, apiPath, body, options) => { if (method === 'GET' && isAdmissionRead(apiPath, org)) return admissionRead(env, apiPath, options); if (apiPath !== 'WhoAmI' || !ROUTES.admits(apiPath)) throw new Error(`${method} ${apiPath} is not the command's to send on the engine route`); signIn.push('WhoAmI'); return whoAmI(env); },
    preflightAuth: async (env, deps) => { signIn.push('auth'); await deps.request(env, 'GET', 'WhoAmI', null, { includeHeaders: true, ...(deps.transport || {}) }); return { ok: true }; },
    readProvisionedLanguages: async () => { languageReads.push('provisioned'); return [1033]; },
  };
  // The command over the real body, with the engine host's module answered by the fixture loaded over the socket. The result main() prints
  // is kept, and the process exit that follows it is thrown the way the harness's sandbox throws it (helpers/cli-harness.js): the real
  // emitResult would end this test process.
  const load = (folder, modules, commandOptions = {}) => {
    const fixture = engineHostOver(socket);
    const printed = { ok: null, payload: null };
    const emitResult = (ok, payload) => { printed.ok = ok; printed.payload = payload; throw Object.assign(new Error(`process.exit(${ok ? 0 : 1})`), { exitCode: ok ? 0 : 1 }); };
    // No host is named here: the selection is made from the invocation alone, as a maker's run has it (an apply takes the engine host).
    const run = command(folder, { ...commandOptions, modules: { './host/sdk-build.js': realSdkBuild, './host/dataverse-auth.js': { ...authModule, emitResult }, './host/engine-build-host.js': fixture.exports, ...modules } });
    return { run: Object.assign(run, { printed }), fixture };
  };
  return {
    org, wire, tokens, signIn, languageReads, admissionReads, ambientSockets, socket, connections: bridge.connections,
    /**
     * One apply of `spec` through runBuildCommand with the engine host; `opts` beside the command line's defaults for an apply.
     * @returns {{ run: object, fixture: object, folder: object, result: Promise<object> }}
     */
    apply(spec, { opts = {}, folder = appFolder(spec), modules = {} } = {}) {
      const { run, fixture } = load(folder, modules);
      const input = {
        env: ENVIRONMENT, spec: JSON.parse(JSON.stringify(spec)), languageCode: undefined, changedOnly: false, workspaceDir: folder.workspaceDir, host: fixture.host,
        opts: { apply: true, publish: true, nonInteractive: true, verify: false, livePlan: true, profile: 'deploy', maxRetries: 0, authorizedDestructive: new Set(), appDir: folder.appDir, env: ENVIRONMENT, workspaceDir: folder.workspaceDir, ...opts },
      };
      return { run, fixture, folder, result: run.cli.exports.runBuildCommand(input) };
    },
    /**
     * One run of `spec` from the real entry, main(), as a maker starts it: no host is named, so the route is the product's own
     * selection. `argv` goes beside `--env`, `--spec` and (unless `apply` is false) `--apply`.
     * @returns {{ run: object, fixture: object, folder: object, result: Promise<object> }} `result` as helpers/build-command-harness.js settle answers
     */
    main(spec, { apply = true, argv = [], folder = appFolder(spec), modules = {} } = {}) {
      const { run, fixture } = load(folder, modules, { apply, argv });
      return { run, fixture, folder, result: settle(run) };
    },
  };
}

// ---- What the entry's tests share: the named engine run, its specs and the organisation's answers -----------------------------------------
const PUBLISH = ['--publish', '--non-interactive'];

// One run from main() on the engine route, the product's own selection for an apply; `result` settled.
async function mainRun(t, spec, { argv = PUBLISH, folder, modules, orgOf = makeOrg(), answer = null } = {}) {
  const route = engineEntryOver(t, { org: orgOf, answer });
  const started = route.main(spec, { argv, ...(folder ? { folder } : {}), ...(modules ? { modules } : {}) });
  const settled = await started.result;
  return { route, ...started, settled };
}

// A table with the columns a declared business rule reads and sets, and the rule: created Draft under a stable id, then activated by
// a write conditional on the version the run read (as the route oracle's declared-rule scenarios have it).
const RULE_TABLE = { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] }, { schemaName: 'contoso_notes', displayName: 'Notes', type: 'Memo' }] };
const RULE = { entity: 'contoso_project', name: 'Hide notes when closed', reconcile: 'declared',
  conditions: [{ key: 'closed', field: 'contoso_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'contoso_notes', visible: false }] };
const ruleSpec = () => orgSpec({ minimumPluginVersion: '2.21.0', entities: [RULE_TABLE], businessRules: [RULE] });
// The grant admission's reads (engine/build/grant-admission.js readGrantFacts): the root business unit, roles and what they hold, a table's definition
// with its privileges (by name, or several in one filtered read), and every table's privileges (which tables each privilege applies to), sent with the headers the admission asks
// for; and where a build would take rights out of a role, the rights' names, and the apps and the solutions the role is in (role-takeover.js, role-owner.js). Nothing else is the command's to send on the engine route.
// The first resource is checked first (ROUTES, below): the pattern then holds the rest of the path, never the name.
const ADMISSION_READ = /^(?:businessunits\?|roles[?(]|roleprivilegescollection\?|EntityDefinitions\?\$select=LogicalName%2CPrivileges$|EntityDefinitions\?\$select=LogicalName%2CMetadataId%2CPrivileges(?:%2CEntitySetName%2COwnershipType)?&\$filter=LogicalName%20eq%20|EntityDefinitions\(LogicalName='[^']+'\)\?\$select=LogicalName%2CMetadataId%2CPrivileges(?:%2CEntitySetName%2COwnershipType)?$|systemusers\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.RetrieveUserSetOfPrivilegesByNames\(PrivilegeNames=@names\)\?@names=|privileges\?\$select=privilegeid%2Cname&\$filter=privilegeid%20eq%20|appmodules\?\$select=appmoduleid%2Cuniquename%2Cname&\$filter=appmoduleroles_association%2Fany\(x%3Ax%2Froleid%20eq%20|solutioncomponents\?\$select=objectid%2C_solutionid_value&\$filter=componenttype%20eq%2020%20and%20objectid%20eq%20|solutions\?\$select=solutionid%2Cuniquename%2Cfriendlyname&\$filter=solutionid%20eq%20)/;
// The first resources this route sends on (helpers/fake-routes.js): the grant admission's reads, the sign-in, and the workflow table's.
// Each forwarding below checks it before its pattern, so no pattern can choose or widen a first name.
const ROUTES = declareRoutes({ served: ['businessunits', 'roles', 'roleprivilegescollection', 'EntityDefinitions', 'WhoAmI', 'workflows', 'systemusers', 'privileges', 'appmodules', 'solutioncomponents', 'solutions'] });
const FIRST_BUILD_ROWS = /^\?\$select=([a-z][a-z0-9_]*id)%2C_createdby_value%2C_modifiedby_value(?:%2C_ownerid_value)?%2Ccreatedon%2Cmodifiedon(?:%2Coverriddencreatedon)?&\$top=[1-9][0-9]*$/;
function isAdmissionRead(apiPath, org) {
  if (ROUTES.admits(apiPath) && ADMISSION_READ.test(apiPath)) return true;
  // A first-build row proof is sent only to a real table of this fake, with that table's id in its exact projection.
  const set = firstResource(apiPath);
  const row = FIRST_BUILD_ROWS.exec(apiPath.slice(set.length));
  return !!(row && org && [...org.metadata.tables.values()].some((table) => table.EntitySetName === set && table.PrimaryIdAttribute === row[1]));
}
// The lifecycle organisation does not model `workflows`; the in-memory workflow table of the declared-rule tests does
// (helpers/workflow-wire.js: rules created Draft, If-Match enforced), so the entry's socket hands it those requests.
function workflowsOn(wf) {
  return async (req, text) => {
    const where = new URL(req.url).pathname.replace(/^\/api\/data\/v[\d.]+\//, '');
    if (firstResource(where) !== 'workflows' || !ROUTES.admits(where)) return null;
    if (!/\/api\/data\/v[\d.]+\/workflows(?:\(|\?|$)/i.test(req.url)) return null;
    const res = await wf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    return { statusCode: res.statusCode, headers: res.headers || {}, body: res.body || '' };
  };
}
// The workspace's binding store, as the build persists it (managed-bindings.<fingerprint>.json).
function bindingStore(folder) {
  const name = fs.readdirSync(folder.workspaceDir).find((n) => /^managed-bindings\..+\.json$/.test(n));
  return name ? JSON.parse(fs.readFileSync(path.join(folder.workspaceDir, name), 'utf8')) : null;
}

const ok = (run) => {
  assert.strictEqual(run.settled.exitCode, 0, `the run succeeded: ${JSON.stringify(run.run.printed.payload || run.run.cli.stderrText().slice(-600)).slice(0, 900)}`);
  assert.strictEqual(run.run.printed.ok, true);
  assert.deepStrictEqual(run.route.org.unexpected, [], 'the organisation was asked nothing it does not model');
  assert.strictEqual(run.route.ambientSockets.attempts, 0, 'nothing left on Node\'s global agent');
};

const PROJECT = { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] }] };

// A dashboard as most apps declare it: no reconcile mode, no stable identity.
const plainDashboardSpec = () => orgSpec({ dashboards: [{ name: 'Status board', tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] });

const dashboardCreates = (wire) => wire.filter((w) => w.method === 'POST' && /\/systemforms\?/.test(w.url));
// The plain dashboards' build journal as the run keeps it (dashboard-publication.<hash>.json), one record per file.
const dashboardJournal = (folder) => fs.readdirSync(folder.workspaceDir).filter((n) => n.startsWith('dashboard-publication.'))
  .map((n) => JSON.parse(fs.readFileSync(path.join(folder.workspaceDir, n), 'utf8')));

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const SHAREPOINT = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const CONNECTION = '0'.repeat(31) + '1';

const INVENTORY = /RetrieveCurrentOrganization|api\.bap\.microsoft\.com|api\.powerapps\.com/;

const inventorySpec = (connectionReferences) => orgSpec({ minimumPluginVersion: '2.21.0',
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }], connectionReferences });

// The organisation's identity and the platform's reads are answered by the fake Power Platform (helpers/fake-power-platform.js), which
// accepts only its own tokens: each audience's is mapped to it, so a read carrying another audience's token is refused (401).
function platformOn(connections) {
  const cloud = createCloud({ org: ENVIRONMENT, environmentId: ENVIRONMENT_ID, tokens: { dataverse: 'dataverse', powerApps: 'powerapps' }, connections });
  const as = { [`Bearer ${tokenFor(ENVIRONMENT)}`]: 'Bearer dataverse', [`Bearer ${tokenFor(POWER_APPS)}`]: 'Bearer powerapps' };
  return async (req, text, route) => {
    if (!INVENTORY.test(req.url)) return null;
    const token = route === 'today' ? (/\.crm\./.test(req.url) ? 'Bearer dataverse' : 'Bearer powerapps') : as[req.headers.Authorization] || 'none';
    const res = await cloud.request({ url: req.url, method: req.method, headers: { ...req.headers, Authorization: token }, body: text || null });
    return { statusCode: res.statusCode, headers: res.headers || {}, body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body) };
  };
}
// Every process the run starts (pac is one), counted where Node starts them. Windows' own whoami and icacls are let through: they set
// a private folder's access list (host/windows-folder-acl.js) and reach nothing but this machine.
function processesStarted(t) {
  const started = [];
  const cp = require('node:child_process');
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32').toLowerCase();
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const real = cp[name];
    t.mock.method(cp, name, function start(...args) {
      if (process.platform === 'win32' && path.dirname(String(args[0])).toLowerCase() === system) return Reflect.apply(real, this, args);
      started.push(`${name} ${args[0]}`);
      throw new Error(`${name} is not this test's to start`);
    });
  }
  return started;
}

const RESUME_ARGV = [...PUBLISH, '--allow-destructive'];
// Today's connection inventory (list-connections.js readConnections) opens its own sockets and reads its own Azure CLI tokens, so for a run
// that proves a binding they are replaced the same way: the real reader, the SDK's connectivity route and the Power Apps service client,
// with only the organisation's transport, the Power Apps transport and the two token reads swapped for the test's.
function todayInventory(t, orgOf, send) {
  for (const [name, audience] of [['getAuthTokenAsync', ENVIRONMENT], ['getPowerAppsTokenAsync', POWER_APPS]]) t.mock.method(realAuth, name, async () => tokenFor(audience));
  const create = powerAppsClient.createPowerAppsServiceClient;
  t.mock.method(powerAppsClient, 'createPowerAppsServiceClient', (deps = {}) => create({ ...deps, getToken: () => tokenFor(POWER_APPS), request: send }));
  const reader = loadCli(path.join(PLUGIN_ROOT, 'scripts', 'list-connections.js'), { requires: { './host/node-transport.js': { nodeTransport(env) {
    assert.strictEqual(env, orgOf.origin);
    return { request: send, getToken: () => tokenFor(ENVIRONMENT), sleep: async () => {} };
  } } } });
  return { './list-connections.js': reader.exports };
}
// `requires` replaces modules of the command as the engine run's `modules` do (a test's build body, say). The captured command
// (helpers/build-command-capture.js) runs on the product's own selection.
async function todayRun(spec, { folder, orgOf, answer, argv = RESUME_ARGV, t, requires = {} }) {
  const sent = [];
  const send = async (req) => {
    sent.push({ method: req.method, url: req.url, body: req.body });
    return (answer ? await answer({ ...req, headers: req.headers || {} }, req.body, 'today') : null) ?? orgOf.request(req);
  };
  const entry = capture.command('build-model-app.js', { org: orgOf, trace: [], argv: ['--env', orgOf.origin, '--spec', `@${folder.specPath}`, '--apply', ...argv],
    requires: { ...(t ? todayInventory(t, orgOf, send) : {}), ...requires },
    request: async (req) => { sent.push({ method: req.method, url: req.url, body: req.body }); return answer ? answer({ ...req, headers: req.headers || {} }, req.body, 'today') : null; } });
  const out = await entry.run();
  return { exit: out.exit, stderr: out.stderr, wire: sent, payload: out.payload, ...(out.thrown ? { failure: { code: out.thrown.code, message: out.thrown.message || String(out.thrown) } } : {}) };
}

module.exports = {
  ROUTES,
  isAdmissionRead,
  engineEntryOver, tokenFor, ENVIRONMENT, POWER_APPS, PUBLISH, RESUME_ARGV, mainRun, todayRun, ok, bindingStore, workflowsOn, ruleSpec, PROJECT,
  plainDashboardSpec, dashboardCreates, dashboardJournal, ENVIRONMENT_ID, SHAREPOINT, CONNECTION, INVENTORY, inventorySpec, platformOn, processesStarted,
};
