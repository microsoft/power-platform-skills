'use strict'; // @test area=build layer=entry kind=behaviour
// A run left owing something on one route is resumed on the other, the route switched, in the same app folder and against the same
// organisation. Today's route runs for real in this process (helpers/build-command-capture.js: the real command and SDK over the
// organisation, only the transport and the token replaced); the engine route from the real entry, main(), with the real body on the
// production root over an in-memory socket (helpers/engine-entry-route.js). Neither route is told about the other: what carries the
// debt is the workspace's binding store, its build records and the rows on the organisation.
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder } = require('../helpers/build-command-harness.js');
const entry = require('../helpers/engine-entry-route.js');
const { ENVIRONMENT, PUBLISH, RESUME_ARGV, todayRun, mainRun, bindingStore, workflowsOn, ruleSpec, PROJECT } = entry;
const { plainDashboardSpec, dashboardJournal, CONNECTION, SHAREPOINT, INVENTORY, inventorySpec, platformOn, processesStarted } = entry;
const { connectionRow } = require('../helpers/fake-power-platform.js');
const org = require('../helpers/route-oracle-org.js');
const lostDashboard = require('../helpers/dashboard-lost-create.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { runRecoveryCommand } = require('../../../../../../plugins/model-apps/scripts/configuration-recovery.js');
const createPlan = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
const createState = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');

// `roots`: how many roots the run makes: none where its spec is refused, which is before anything is opened.
async function engineRun(t, spec, { folder, orgOf, answer, argv = RESUME_ARGV, roots = 1 }) {
  const r = await mainRun(t, spec, { folder, orgOf, argv, answer: answer ? (req, text) => answer(req, text, 'engine') : null });
  assert.strictEqual(r.fixture.log.roots.length, roots, 'the run went through the production root');
  return { exit: r.settled.exitCode === undefined ? 1 : r.settled.exitCode, stderr: r.run.cli.stderrText(), wire: r.route.wire, payload: r.run.printed.payload };
}
const ROUTES = { engine: engineRun, today: (t, spec, o) => todayRun(spec, o.inventory ? { ...o, t } : o) };
const DIRECTIONS = [['engine', 'today'], ['today', 'engine']];

test('a data-stage apply warns about rows it will not load, but refuses them before any write when asked to load them, on both routes', async (t) => {
  const app = org.spec({ entities: [PROJECT], sampleData: { contoso_project: [{ contoso_name: 'Acme' }, { contoso_name: 'ACME' }] } });
  for (const [name, run] of Object.entries(ROUTES)) {
    for (const load of [false, true]) {
      const r = await run(t, app, { folder: appFolder(app), orgOf: org.makeOrg(), argv: ['--stage', 'data', ...(load ? ['--sample-data'] : [])], roots: load ? 0 : 1 });
      assert.strictEqual(r.exit, load ? 1 : 0, name + ': ' + r.stderr);
      assert.match((load ? r.payload.errors : r.payload.warnings).join('\n'), /one value to Dataverse/);
      if (load) assert.ok(r.wire.every(({ method }) => method === 'GET'), name + ': no write before refusal');
      else {
        assert.match(r.stderr, /Sample rows were not checked for loading\. A full build that loads these rows would stop:/);
        assert.ok(r.wire.some(({ method }) => method !== 'GET'), name + ': the data-model step ran');
        assert.ok(!r.wire.some(({ body }) => /Acme|ACME/.test(String(body))), name + ': no sample row was sent');
      }
    }
  }
});
const tablePublishes = (wire, table) => wire.filter((w) => /\/PublishXml$/.test(w.url) && String(w.body || '').includes(`<entity>${table}</entity>`)).length;

test('a business rule left with its activation refused (412, the row unchanged) on one route is activated once on the other, the route switched: one create, no replay, nothing left behind', async (t) => {
  for (const [first, second] of DIRECTIONS) {
    const spec = ruleSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const wf = createWorkflowWire();
    const rules = workflowsOn(wf);
    wf.script((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path), { statusCode: 412, unapplied: true, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } });
    const left = await ROUTES[first](t, spec, { folder, orgOf, answer: rules });
    assert.match(left.stderr, /managed-settlement-pending/, `${first}: the run stops with the activation owed`);
    const owed = bindingStore(folder);
    assert.deepStrictEqual(owed.workflowEffects.map((e) => [e.effect, e.state]), [['create', 'confirmed'], ['state', 'definitely-unsent']], `${first}: the store owes the activation`);
    const resumed = await ROUTES[second](t, spec, { folder, orgOf, answer: rules });
    assert.strictEqual(resumed.exit, 0, `${first} → ${second}: the resume succeeds: ${resumed.stderr.slice(-600)}`);
    const sends = wf.writes().map((w) => `${w.method} ${w.path.replace(/\(.*$/, '')}${/CreateProcess/.test(w.path) ? ' create' : ''}`);
    assert.deepStrictEqual(sends, ['POST workflows create', 'PATCH workflows', 'PATCH workflows'], `${first} → ${second}: one create, the refused activation, then the one that lands`);
    assert.strictEqual(wf.rows.size, 1, `${first} → ${second}: one rule on the organisation`);
    assert.strictEqual([...wf.rows.values()][0].statecode, 1, `${first} → ${second}: and it is Active`);
    const after = bindingStore(folder);
    assert.deepStrictEqual([after.attempts, after.workflowEffects], [[], []], `${first} → ${second}: no attempt or effect is left owed`);
  }
});

test('a declared view whose create answer was lost on one route is adopted on the other, the route switched, and the publish withheld for its table is made: no second create, one row', async (t) => {
  const TABLE = 'contoso_project';
  const VIEW = 'view:contoso_project/Open Projects';
  const spec = () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
    views: [{ entity: TABLE, name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] }] });
  for (const [first, second] of DIRECTIONS) {
    const app = spec();
    const folder = appFolder(app);
    const orgOf = org.makeOrg();
    // The view's first create reaches the organisation and its answer is lost: the connection is reset, as Node reports it on either
    // route (the engine socket destroyed; today's transport answering { error, code } as host/dataverse-auth.js makeRequest does).
    let cut = false;
    const loseFirstCreate = async (req, text, route) => {
      if (cut || req.method !== 'POST' || !/\/savedqueries\?/.test(req.url)) return null;
      cut = true;
      await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
      return route === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' };
    };
    const left = await ROUTES[first](t, app, { folder, orgOf, answer: loseFirstCreate });
    assert.notStrictEqual(left.exit, 0, `${first}: the run stops at the view`);
    assert.strictEqual(tablePublishes(left.wire, TABLE), 0, `${first}: its table is not published`);
    const creates = left.wire.filter((w) => w.method === 'POST' && /\/savedqueries\?/.test(w.url)).map((w) => JSON.parse(w.body).savedqueryid);
    assert.strictEqual(creates.length, 1, `${first}: the create whose answer was lost is not sent again`);
    assert.deepStrictEqual(bindingStore(folder).attempts.map((a) => [a.family, a.phase]), [['view', 'sending']], `${first}: the store keeps its create unproved`);
    // The maker discards the workspace copy the stopped create left, as the run's stop tells them; the organisation is not touched.
    fs.rmSync(path.join(folder.workspaceDir, 'views', `${creates[0]}.json`), { force: true });
    const resumed = await ROUTES[second](t, app, { folder, orgOf, argv: [...RESUME_ARGV, '--authorize', `adopt:${VIEW}`] });
    assert.strictEqual(resumed.exit, 0, `${first} → ${second}: the resume succeeds: ${resumed.stderr.slice(-600)}`);
    assert.strictEqual(resumed.wire.filter((w) => w.method === 'POST' && /\/savedqueries\?/.test(w.url)).length, 0, `${first} → ${second}: the view is not created again`);
    assert.ok(tablePublishes(resumed.wire, TABLE) >= 1, `${first} → ${second}: the withheld table is published`);
    const after = bindingStore(folder);
    assert.deepStrictEqual(after.attempts, [], `${first} → ${second}: no attempt is left owed`);
    assert.deepStrictEqual(after.groups.filter((g) => g.family === 'view').map((g) => g.root && g.root.id), [creates[0]], `${first} → ${second}: bound at the row the first route reserved`);
  }
});

const dashboardsOn = async (orgOf) => JSON.parse((await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/systemforms?$select=formid,name&$filter=type%20eq%200`, headers: {} })).body).value;
// Each build here is an OS process of its own (helpers/dashboard-lost-create.js), as a maker's runs are: the second run reaches the
// first one's stopped create only through the folder on disk and the organisation.
test('a declared dashboard whose create answer was lost is adopted by the next build, on either route after either, with the workspace copy kept as it is: no second create, one row, bound where the first run reserved it', async () => {
  for (const [first, second] of [...DIRECTIONS, ['engine', 'engine'], ['today', 'today']]) {
    const { app, folder, orgOf, left, id, creates } = await lostDashboard.lostCreate(first);
    assert.notStrictEqual(left.exit, 0, `${first}: the run stops at the dashboard`);
    assert.strictEqual(creates.length, 1, `${first}: the create whose answer was lost is not sent again`);
    assert.deepStrictEqual(lostDashboard.owed(folder), [['dashboard', 'sending']], `${first}: the store keeps its create unproved`);
    const before = lostDashboard.localState(folder, id);
    assert.ok(before.copy && before.entry.length === 1, `${first}: the stopped create left its workspace copy`);
    // The maker keeps the workspace copy and adopts the row the create may have made; the organisation is not touched.
    const resumed = await lostDashboard.build(second, { app, folder, orgOf, argv: lostDashboard.ADOPT });
    assert.notStrictEqual(resumed.pid, left.pid, `${first} → ${second}: two processes`);
    assert.strictEqual(resumed.exit, 0, `${first} → ${second}: the resume succeeds: ${resumed.stderr.slice(-600)}`);
    assert.deepStrictEqual(lostDashboard.systemformWrites(resumed.wire), [], `${first} → ${second}: the dashboard is not created, edited or deleted`);
    assert.deepStrictEqual(lostDashboard.localState(folder, id), before, `${first} → ${second}: the workspace copy and its metadata are as the first run left them`);
    assert.deepStrictEqual((await dashboardsOn(orgOf)).map((d) => [d.formid, d.name]), [[id, 'Status board']], `${first} → ${second}: one row`);
    assert.deepStrictEqual(lostDashboard.owed(folder), [], `${first} → ${second}: no attempt is left owed`);
    assert.deepStrictEqual(lostDashboard.bound(folder).map(([root, origin]) => [root, origin]), [[id, 'adopted']], `${first} → ${second}: bound, adopted, at the row the first run reserved`);
  }
});

test('a plain build journal left open on one route is closed on the other, the route switched: no second create, no second publish, the record kept in its own format', async (t) => {
  for (const [first, second] of DIRECTIONS) {
    const spec = plainDashboardSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    // The dashboard's publish reaches the organisation and its answer is lost, as Node reports a reset connection on either route.
    let cut = false;
    const losePublish = async (req, text, route) => {
      if (cut || !/\/PublishXml$/.test(req.url) || !/<dashboard>/.test(text || '')) return null;
      cut = true;
      await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
      return route === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' };
    };
    const left = await ROUTES[first](t, spec, { folder, orgOf, answer: losePublish, argv: PUBLISH });
    assert.notStrictEqual(left.exit, 0, `${first}: the run stops with the publish unconfirmed`);
    const open = dashboardJournal(folder);
    assert.deepStrictEqual(open.map((j) => [j.schemaVersion, Object.values(j.entries).map((e) => [e.name, e.state, e.pub, e.mem])]),
      [[2, [['Status board', 'created', 'may-have-been-applied', 'done']]]], `${first}: the journal holds the dashboard made, its publish possibly applied`);
    const id = Object.values(open[0].entries)[0].id;
    const before = fs.readdirSync(folder.workspaceDir).filter((n) => !n.startsWith('dashboard-publication.'));
    const resumed = await ROUTES[second](t, spec, { folder, orgOf });
    assert.strictEqual(resumed.exit, 0, `${first} → ${second}: the resume succeeds: ${resumed.stderr.slice(-600)}`);
    assert.strictEqual(resumed.wire.filter((w) => w.method === 'POST' && /\/systemforms(\?|$)/.test(w.url)).length, 0, `${first} → ${second}: the dashboard is not created again`);
    assert.strictEqual(resumed.wire.filter((w) => /\/PublishXml$/.test(w.url) && /<dashboard>/.test(w.body || '')).length, 0, `${first} → ${second}: nor published again`);
    assert.deepStrictEqual((await dashboardsOn(orgOf)).map((d) => [d.formid, d.name]), [[id, 'Status board']], `${first} → ${second}: one row`);
    assert.deepStrictEqual(dashboardJournal(folder), [], `${first} → ${second}: the journal is closed`);
    assert.deepStrictEqual(fs.readdirSync(folder.workspaceDir).filter((n) => !before.includes(n)), ['last-applied.json'],
      `${first} → ${second}: no record in another format is written beside it`);
  }
});

const referenceCreates = (wire) => wire.filter((w) => w.method === 'POST' && /\/connectionreferences$/.test(w.url)).length;
const openUnits = (folder) => createState.readConfigurationCreateState(folder.workspaceDir, { kindTable: createPlan.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE }).units;
// The reference's create reaches the organisation and its answer is lost, as Node reports a reset connection on either route; the build's
// read of the reference at its own id, which would find it landed and adopt it, is refused (403), so nothing tells whether it landed
// and the run stops with the item's receipt owed.
function referenceCreateLost(orgOf, platform) {
  let cut = false;
  return async (req, text, route) => {
    if (!cut && req.method === 'POST' && /\/connectionreferences$/.test(req.url)) {
      cut = true;
      await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
      return route === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' };
    }
    if (cut && req.method === 'GET' && /\/connectionreferences\([0-9a-f-]{36}\)/i.test(req.url)) {
      return { statusCode: 403, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing prvReadConnectionReference privilege' } }) };
    }
    return platform(req, text, route);
  };
}
// configuration-recovery.js, as a maker runs it between the two builds: inspect, prepare the acceptance of what the organisation holds,
// resolve with the approval it hands back. It reads the organisation only.
async function acceptCurrent(folder, orgOf, settings) {
  const read = (req) => { assert.strictEqual(req.method, 'GET', `the settlement writes nothing: ${req.method} ${req.url}`); return orgOf.request(req); };
  const io = { warn: () => {}, httpClient: (origin) => createAzHttpClient(origin, { getToken: () => 'recovery', request: read, sleep: async () => {} }) };
  const where = ['--app-dir', folder.appDir, '--env', ENVIRONMENT, '--deployment-settings', settings];
  const { units } = (await runRecoveryCommand(['inspect', '--app-dir', folder.appDir, '--env', ENVIRONMENT], io)).payload;
  assert.deepStrictEqual(units.map((u) => [u.root.kind, u.outcome]), [['connection-reference', 'match']], 'the organisation holds the item as it was sent');
  const unit = ['--unit', units[0].unitId, '--resolution', 'accept-current'];
  const prepared = (await runRecoveryCommand(['prepare', ...where, ...unit], io)).payload;
  const resolve = ['resolve', ...where, ...unit, '--approval-token', prepared.approvalToken, ...(prepared.privateAcknowledgmentRequired ? ['--accept-current-private-state'] : [])];
  return (await runRecoveryCommand(resolve, io)).payload;
}
test('a configuration item whose receipt is owed on one route is settled on the other, the route switched, with no second create', async (t) => {
  for (const [first, second] of DIRECTIONS) {
    const reference = { logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' };
    const app = inventorySpec([reference]);
    const folder = appFolder(app);
    const settings = path.join(folder.appDir, 'deployment-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ EnvironmentVariables: [], ConnectionReferences: [{ LogicalName: reference.logicalName, ConnectionId: CONNECTION, ConnectorId: SHAREPOINT }] }));
    const orgOf = org.makeOrg({ org: { configuration: true } });
    const platform = platformOn([connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]);
    const loseReferenceCreate = referenceCreateLost(orgOf, platform);
    const argv = [...RESUME_ARGV, '--deployment-settings', settings];
    const started = processesStarted(t);
    const left = await ROUTES[first](t, app, { folder, orgOf, argv, answer: loseReferenceCreate, inventory: true });
    assert.match(left.stderr, /configuration-create-pending/, `${first}: the run stops with the item's receipt owed`);
    assert.strictEqual(referenceCreates(left.wire), 1, `${first}: the create was sent once`);
    assert.strictEqual(openUnits(folder).length, 1, `${first}: the receipt holds the item`);
    // The receipt is settled by the maker, the way the run's next step tells them: inspect, then accept what the organisation holds. Neither
    // route is involved, and nothing is written.
    const settlement = await acceptCurrent(folder, orgOf, settings);
    assert.strictEqual(settlement.code, 'configuration-create-reconciled', `${first}: ${JSON.stringify(settlement)}`);
    assert.strictEqual(openUnits(folder).length, 0, `${first}: the receipt is settled`);
    const resumed = await ROUTES[second](t, app, { folder, orgOf, argv, answer: platform, inventory: true });
    assert.strictEqual(resumed.exit, 0, `${first} → ${second}: the resume succeeds: ${resumed.stderr.slice(-600)}`);
    assert.strictEqual(referenceCreates(resumed.wire), 0, `${first} → ${second}: no second create`);
    assert.deepStrictEqual(resumed.wire.filter((w) => INVENTORY.test(w.url)).map((w) => new URL(w.url).host), [new URL(ENVIRONMENT).host, 'api.bap.microsoft.com', 'unitedstates.api.powerapps.com'],
      `${first} → ${second}: the binding is proven again with the inventory's three reads`);
    const rows = JSON.parse((await orgOf.request({ method: 'GET', url: `${ENVIRONMENT}/api/data/v9.2/connectionreferences?$select=connectionreferencelogicalname,connectionid`, headers: {} })).body).value;
    assert.deepStrictEqual(rows.map((r) => [r.connectionreferencelogicalname, r.connectionid]), [['contoso_sp', CONNECTION]], `${first} → ${second}: one reference, bound`);
    assert.strictEqual(openUnits(folder).length, 0, `${first} → ${second}: nothing left owed`);
    assert.deepStrictEqual(started, [], `${first} → ${second}: no process was started`);
  }
});


// The receipt left unsettled: the guard that refuses a build with an item's receipt owed (build-model-app.js, after the route is chosen
// and before the engine's root is made) is shared, so neither route may skip it. Both routes, each after either route left the receipt,
// stop with the receipt owed, write nothing and leave the receipt as it was for the maker to settle; the engine route makes no root.
async function stopsOwed(t, route, app, o) {
  if (route === 'today') {
    const r = await todayRun(app, { ...o, t });
    return { exit: r.exit, owed: /configuration-create-pending/.test(r.stderr), wire: r.wire, roots: 0 };
  }
  const r = await mainRun(t, app, { ...o, answer: (req, text) => o.answer(req, text, 'engine') });
  const thrown = r.settled.thrown || {};
  return { exit: r.settled.exitCode === undefined ? 1 : r.settled.exitCode, owed: thrown.code === 'configuration-create-pending', wire: r.route.wire, roots: r.fixture.log.roots.length };
}
test('a configuration item whose receipt is owed and not settled stops the next build on either route, the route switched, with nothing written', async (t) => {
  for (const [first, second] of DIRECTIONS) {
    const reference = { logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' };
    const app = inventorySpec([reference]);
    const folder = appFolder(app);
    const settings = path.join(folder.appDir, 'deployment-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ EnvironmentVariables: [], ConnectionReferences: [{ LogicalName: reference.logicalName, ConnectionId: CONNECTION, ConnectorId: SHAREPOINT }] }));
    const orgOf = org.makeOrg({ org: { configuration: true } });
    const platform = platformOn([connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]);
    const loseReferenceCreate = referenceCreateLost(orgOf, platform);
    const argv = [...RESUME_ARGV, '--deployment-settings', settings];
    const left = await ROUTES[first](t, app, { folder, orgOf, argv, answer: loseReferenceCreate, inventory: true });
    assert.match(left.stderr, /configuration-create-pending/, `${first}: the run stops with the item's receipt owed`);
    const owed = JSON.stringify(openUnits(folder));
    assert.strictEqual(JSON.parse(owed).length, 1, `${first}: the receipt holds the item`);
    for (const next of [second, first]) {
      const again = await stopsOwed(t, next, app, { folder, orgOf, argv, answer: platform });
      assert.deepStrictEqual([again.exit !== 0, again.owed, again.roots], [true, true, 0], `${first} → ${next}: the build stops with the receipt owed, no root made`);
      assert.deepStrictEqual(again.wire.filter((w) => w.method !== 'GET').map((w) => `${w.method} ${w.url}`), [], `${first} → ${next}: nothing is written`);
      assert.strictEqual(JSON.stringify(openUnits(folder)), owed, `${first} → ${next}: the receipt is left as it was`);
    }
  }
});

// The pages gate's own read, from main() on the engine route: a page naming a connection reference, built by a run that does not apply
// configuration (a changed-only build of an edited page, the fast page build), so the gate (configuration-build.js beforePages) proves
// the binding itself, with fresh reads, before the page is written. Each route in its own world. The gate's reads are those sent before
// the build's first write; the engine route's go through its root and must be today's, in today's order, and the page then written.
const { TOKEN } = require('../helpers/reach-cli.js');
const sdkHttp = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const makeClient = sdkHttp.createAzHttpClient;
const GATE_READS = /RetrieveCurrentOrganization|\/connectionreferences(\?\$select=connectionreferenceid|\()/;
test('on the engine route a page naming a connection reference is written once the pages gate\'s own reads prove the binding, as on today\'s route', async (t) => {
  const reference = { logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' };
  const seen = {};
  for (const route of ['today', 'engine']) {
    const app = inventorySpec([reference]);
    app.pages = [{ key: 'orders', name: 'Orders', purpose: 'Orders.', source: { kind: 'tsx', codeFile: 'orders.tsx' }, connectorBindings: [{ logicalName: reference.logicalName }] }];
    app.appShell.areas[0].groups[0].subAreas.push({ page: 'orders', title: 'Orders' });
    const folder = appFolder(app);
    fs.writeFileSync(path.join(folder.appDir, 'orders.tsx'), 'export default function Orders() { return null; }\n');
    const settings = path.join(folder.appDir, 'deployment-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ EnvironmentVariables: [], ConnectionReferences: [{ LogicalName: reference.logicalName, ConnectionId: CONNECTION, ConnectorId: SHAREPOINT }] }));
    const orgOf = org.makeOrg({ org: { configuration: true } });
    const platform = platformOn([connectionRow({ id: CONNECTION, apiId: SHAREPOINT, displayName: 'SharePoint' })]);
    const run = async (argv) => {
      const decided = (r, payload) => ({ ...r, decision: ((payload || {}).changedOnly || {}).decision });
      if (route === 'engine') {
        const r = await mainRun(t, app, { folder, orgOf, argv, answer: (req, text) => platform(req, text, 'engine') });
        assert.strictEqual(r.fixture.log.roots.length, 1, 'the run went through the production root');
        return decided({ exit: r.settled.exitCode, stderr: r.run.cli.stderrText(), wire: r.route.wire }, r.run.printed.payload);
      }
      // Today's page backend makes an HTTP client of its own (host/genpage-sdk.js), whose token is the Azure CLI's: answered for this run only.
      const client = t.mock.method(sdkHttp, 'createAzHttpClient', (env, opts = {}) => makeClient(env, { ...opts, getToken: () => TOKEN, sleep: async () => {} }));
      try { const r = await ROUTES.today(t, app, { folder, orgOf, argv, answer: platform, inventory: true }); return decided(r, r.payload); } finally { client.mock.restore(); }
    };
    const argv = [...RESUME_ARGV, '--changed-only', '--deployment-settings', settings];
    const full = await run(argv);
    assert.strictEqual(full.exit, 0, `${route} full: ${full.stderr.slice(-600)}`);
    fs.writeFileSync(path.join(folder.appDir, 'orders.tsx'), 'export default function Orders() { return 1; }\n');
    const fast = await run(argv);
    assert.strictEqual(fast.exit, 0, `${route} fast: ${fast.stderr.slice(-600)}`);
    const firstWrite = fast.wire.findIndex((w) => w.method !== 'GET');
    seen[route] = {
      decisions: [full.decision, fast.decision],
      gate: fast.wire.slice(0, firstWrite).filter((w) => GATE_READS.test(w.url)).map((w) => `${w.method} ${new URL(w.url).pathname.replace(/\([0-9a-f-]{36}\)/, '(<id>)').replace(/\(AccessType=.*/, '')}`),
      page: /✓ page "Orders"/.test(fast.stderr),
    };
  }
  assert.deepStrictEqual(seen.engine, seen.today, 'the engine route\'s pages gate reads as today\'s, and the page is written');
  assert.deepStrictEqual(seen.today, { decisions: ['full', 'fast'], page: true,
    gate: ['GET /api/data/v9.0/RetrieveCurrentOrganization', 'GET /api/data/v9.0/connectionreferences', 'GET /api/data/v9.0/connectionreferences(<id>)'] },
  'a fast page build: the gate read the environment and the reference before the page was written');
});

// A business rule or process-flow create the RELEASED plugin left marked sending with no send window: it sent unobserved, so its
// record can never prove it unsent. The engine route reads its reserved root absent, plans it again identically and claims it
// once, against the file as read before that read; the claim opens the window possibly sent, and the create and its activation
// leave under it once each. A write between that read and the claim refuses the claim, and nothing is sent.
const { RELEASES, requireRelease, skipWithoutRelease } = require('../helpers/downgrade-release.js');
const FLOW = { name: 'Project process', entity: 'contoso_project', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'status', name: 'Status', field: 'contoso_status', required: true }] }] };
const UNWINDOWED = { rule: ruleSpec, bpf: () => org.spec({ minimumPluginVersion: '2.21.0', entities: ruleSpec().entities, businessProcessFlows: [FLOW] }) };
const storePath = (folder) => path.join(folder.workspaceDir, fs.readdirSync(folder.workspaceDir).find((n) => /^managed-bindings\..+\.json$/.test(n)));
const releasedStore = (release, folder, left) => requireRelease(release, 'managed-bindings.js').openManagedBindings({ workspaceDir: folder.workspaceDir, environment: ENVIRONMENT, appUniqueName: left.appUniqueName, solutionUniqueName: left.solutionUniqueName });
// The attempt as the released plugin's own store writes it: its prepare, then its mark with no observer. Its arguments are the
// ones this release plans (taken from a run cut at its create, the POST refused unapplied), so only the writer differs.
async function releasedSending(release, t, spec, folder, orgOf) {
  const wf = createWorkflowWire();
  wf.script((e) => e.method === 'POST', { statusCode: 503, unapplied: true, body: { error: { code: '0x80040216', message: 'Service unavailable.' } } });
  await mainRun(t, spec, { folder, orgOf, answer: workflowsOn(wf) });
  const left = bindingStore(folder);
  const [a] = left.attempts;
  fs.rmSync(storePath(folder));
  const old = releasedStore(release, folder, left);
  const token = old.prepareAttempt({ family: a.family, key: a.key, root: a.root, knownScopes: a.knownScopes, declarationSha256: a.declarationSha256, declaration: a.declaration, completionBytes: a.completionReserve.bytes });
  assert.deepStrictEqual(old.markSending(token, a.expected), { epoch: null }, 'the release marks it sending with no window');
  return { token, left, expected: a.expected };
}
const isCreate = (req) => req.method === 'POST' && /\/workflows/i.test(req.url);

for (const release of RELEASES) for (const [family, specOf] of Object.entries(UNWINDOWED)) {
  test(`model-apps ${release.version}: a ${family} create the released plugin left sending with no window is resumed from main(): claimed once possibly sent, then created and activated once`, { skip: skipWithoutRelease(release) }, async (t) => {
    const spec = specOf();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const { token } = await releasedSending(release, t, spec, folder, orgOf);
    assert.strictEqual(bindingStore(folder).attempts[0].sendWindow, undefined);
    const wf = createWorkflowWire();
    const pass = workflowsOn(wf);
    let atCreate = null;
    const r = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV, answer: async (req, text) => {
      if (isCreate(req) && !atCreate) atCreate = bindingStore(folder).attempts[0];
      return pass(req, text);
    } });
    assert.strictEqual(r.settled.exitCode, 0, `the resume succeeds: ${r.run.cli.stderrText().slice(-900)}`);
    assert.strictEqual(atCreate && atCreate.token, token, 'the released attempt is the one sent');
    assert.deepStrictEqual(atCreate.sendWindow, { possible: 2, notStarted: 0, epoch: 1 }, 'claimed possibly sent at the first epoch, then its create counted');
    assert.strictEqual(wf.writes().filter((w) => w.method === 'POST').length, 1, 'one create');
    assert.strictEqual(wf.rows.size, 1);
    assert.strictEqual([...wf.rows.values()][0].statecode, 1, 'and it is Active');
    const after = bindingStore(folder);
    assert.deepStrictEqual([after.attempts, after.workflowEffects, after.groups.length], [[], [], 1], 'committed, nothing left owed');
  });
}

for (const release of RELEASES) test(`model-apps ${release.version}: the claim of a released unwindowed rule create is refused when the store is written between its absence read and the claim: no create sent, the store as the rival left it`, { skip: skipWithoutRelease(release) }, async (t) => {
  const spec = ruleSpec();
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  const { token, left, expected } = await releasedSending(release, t, spec, folder, orgOf);
  const wf = createWorkflowWire();
  const pass = workflowsOn(wf);
  let rivalBytes = null;
  const r = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV, answer: async (req, text) => {
    // The absence read of the reserved root: a rival marks the attempt sending again (the release's own mark) as it is answered.
    if (req.method === 'GET' && rivalBytes === null && /\/workflows\?/i.test(req.url) && /workflowid eq/i.test(decodeURIComponent(req.url))) {
      releasedStore(release, folder, left).markSending(token, expected);
      rivalBytes = fs.readFileSync(storePath(folder));
    }
    return pass(req, text);
  } });
  assert.ok(rivalBytes, 'the rival wrote at the absence read');
  assert.notStrictEqual(r.settled.exitCode, 0);
  assert.match(r.run.cli.stderrText(), /managed-binding-generation-conflict/, 'the claim is refused as changed since it was read');
  assert.strictEqual(wf.writes().length, 0, 'nothing sent');
  assert.ok(fs.readFileSync(storePath(folder)).equals(rivalBytes), 'the store is exactly as the rival left it');
});
// The app folder's files but the binding store, which the cut is meant to write: the maker's declaration and the workspace's draft.
const draftFiles = (folder) => {
  const out = {};
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (full !== storePath(folder)) out[path.relative(folder.appDir, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(folder.appDir);
  return out;
};
for (const release of RELEASES) test(`model-apps ${release.version}: a released unwindowed rule create claimed, then cut at its lost create answer: the released reader neither retires nor continues it and keeps its hold, and the next run does not bind the row it finds without the adoption approval`, { skip: skipWithoutRelease(release) }, async (t) => {
  const spec = ruleSpec();
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  const { token, left, expected } = await releasedSending(release, t, spec, folder, orgOf);
  const declared = fs.readFileSync(folder.specPath, 'utf8');
  const wf = createWorkflowWire();
  // The create lands; its answer is lost.
  wf.script((e) => e.method === 'POST', { statusCode: 503, body: { error: { code: '0x80040216', message: 'Service unavailable.' } } });
  const cutRun = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV, answer: workflowsOn(wf) });
  assert.notStrictEqual(cutRun.settled.exitCode, 0);
  const [claimed] = bindingStore(folder).attempts;
  assert.strictEqual(claimed.token, token);
  assert.strictEqual(claimed.sendWindow.epoch, 1, 'claimed once');
  assert.ok(claimed.sendWindow.possible >= 2 && claimed.sendWindow.notStarted === 0, 'possibly sent, the release\'s send and its own');

  const cut = fs.readFileSync(storePath(folder));
  // The rule's workspace draft as the claimed run wrote it before its create, which an absence resume replans from.
  const draft = draftFiles(folder);
  const ruleDraft = [path.join('.maker-workspace', 'business-rules', `${claimed.root.id}.json`), path.join('.maker-workspace', '.metadata', 'business-rules', `${claimed.root.id}.meta.json`)];
  assert.ok(ruleDraft.every((f) => draft[f] !== undefined) && draft[ruleDraft[0]].includes(claimed.root.id), 'the rule\'s draft is on disk at the cut');
  assert.strictEqual(draft['app-spec.json'], declared, 'beside the declaration as the maker wrote it');
  const M = requireRelease(release, 'managed-bindings.js');
  const old = releasedStore(release, folder, left);
  const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
  assert.strictEqual(codeOf(() => old.retireUnsentAttempt({ token, baseGeneration: null })), 'managed-settlement-pending', 'the release does not retire it as unsent');
  assert.strictEqual(codeOf(() => old.markSending(token, expected, { observed: true, claim: 'continue' })), 'managed-settlement-pending', 'nor continues it');
  assert.strictEqual(codeOf(() => old.markSending(token, expected, { observed: true, claim: 'resume' })), 'managed-settlement-pending', 'nor resumes it on its own absence word');
  const at = { workspaceDir: folder.workspaceDir, environment: ENVIRONMENT, appUniqueName: left.appUniqueName, solutionUniqueName: left.solutionUniqueName };
  assert.deepStrictEqual(M.discoverManagedStore(at).debt.map((d) => [d.kind, d.token]), [['hold', token]], 'and keeps its hold');
  assert.ok(fs.readFileSync(storePath(folder)).equals(cut), 'writing nothing');
  assert.deepStrictEqual(draftFiles(folder), draft, 'and leaving the workspace as the cut left it');

  const next = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV, answer: workflowsOn(wf) });
  assert.strictEqual(next.settled.thrown && next.settled.thrown.code, 'managed-adoption-required', 'the row it finds is not bound without the approval');
  assert.strictEqual(bindingStore(folder).groups.length, 0);
  assert.strictEqual(wf.writes().length, 1, 'the one create, and nothing after it');
  // The refused rerun reads the row it found into the workspace (a fresh projection, its own ids and fetch time); the maker's
  // declaration is not touched, and the draft is still the one rule's.
  const after = draftFiles(folder);
  assert.strictEqual(after['app-spec.json'], declared, 'the declaration kept across the refused rerun');
  assert.ok(ruleDraft.every((f) => after[f] !== undefined) && JSON.parse(after[ruleDraft[0]]).id === claimed.root.id);
});
// A view's table publish whose answer was lost, then the next run on either route after either. Each run is an OS process of its own
// (helpers/ordinary-view-processes.js): the run that inherits the uncertain dispatch knows it only from the folder on disk. The route
// oracle's organisation answers a view's published layer as its saved one at once; an environment does not until a publish of its table
// lands. Here the plain read of the declared view answers its earlier layout until a publish naming the table reaches the organisation,
// so the lost publish leaves a layer a read can tell apart when it was applied, and cannot when it was not.
const { inProcess } = require('../helpers/ordinary-view-processes.js');
const LOST_TABLE = 'contoso_project';
const lostPublishSpec = () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
  views: [{ entity: LOST_TABLE, name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] }] });
const PLAIN_VIEW_READ = /\/savedqueries\([0-9a-f-]{36}\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/;
const LAYER_READ = /\/savedqueries\([0-9a-f-]{36}\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/;
const namesTable = (req, text) => req.method === 'POST' && /\/PublishXml$/.test(req.url) && String(text || '').includes(`<entity>${LOST_TABLE}</entity>`);
function lostTablePublish(orgOf, { applied }) {
  let live = false;
  let cut = false;
  return async (req, text, from) => {
    if (namesTable(req, text)) {
      if (cut) { live = true; return null; }
      cut = true;
      if (applied) { await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text }); live = true; }
      return from === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' };
    }
    if (live || req.method !== 'GET' || !PLAIN_VIEW_READ.test(req.url)) return null;
    const res = await orgOf.request({ url: req.url, method: 'GET', headers: req.headers });
    const row = res.statusCode === 200 ? JSON.parse(String(res.body)) : null;
    if (!row || row.name !== 'Open Projects') return null;
    return { ...res, body: JSON.stringify({ ...row, layoutxml: row.layoutxml.replace(/<cell name="contoso_status"[^>]*\/>/, '') }) };
  };
}
const bound = (folder) => `(${bindingStore(folder).groups.find((g) => g.family === 'view').root.id})`;
const viewPublication = (folder) => bindingStore(folder).groups.find((g) => g.family === 'view').publication;
const run = (route, spec, folder, orgOf, answer, argv = RESUME_ARGV) => inProcess({ kind: 'build', route, spec, folder, argv }, { orgOf, answer });

test('a view\'s table publish whose answer was lost after the service applied it is proved by the next run on either route after either, with one read-only pass, and that run goes on: never sent again, and nothing to accept', async () => {
  for (const [first, second] of DIRECTIONS) {
    const spec = lostPublishSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const answer = lostTablePublish(orgOf, { applied: true });
    const left = await run(first, spec, folder, orgOf, answer);
    assert.strictEqual(left.exit, 1, `${first}: the run stops on the lost publish`);
    assert.strictEqual(viewPublication(folder).state, 'unconfirmed', `${first}: the dispatch is uncertain`);
    const next = await run(second, spec, folder, orgOf, answer);
    assert.strictEqual(next.exit, 0, `${first} → ${second}: the run goes on and completes: ${next.stderr.slice(-1500)}`);
    assert.doesNotMatch(next.stderr, /publication-risk:|may still complete/, `${first} → ${second}: and offers nothing to accept`);
    const firstSend = next.wire.findIndex((w) => w.method !== 'GET');
    assert.deepStrictEqual((firstSend < 0 ? next.wire : next.wire.slice(0, firstSend)).filter((w) => LAYER_READ.test(w.url)).slice(0, 2).map((w) => w.url.includes(bound(folder))), [true, true], `${first} → ${second}: one read of each layer, at the bound id, before anything is sent`);
    assert.deepStrictEqual(next.wire.filter((w) => w.method !== 'GET' && (w.url.includes(bound(folder)) || (w.method === 'POST' && /savedquer/.test(w.url)))).map((w) => `${w.method} ${w.url}`), [], `${first} → ${second}: no write of the view, and no second one`);
    assert.strictEqual(viewPublication(folder).state, 'confirmed', `${first} → ${second}: the publication is settled`);
    const after = await run(first, spec, folder, orgOf, answer);
    assert.strictEqual(after.exit, 0, `${first} → ${second} → ${first}: the next run completes: ${after.stderr.slice(-1500)}`);
    const control = lostPublishSpec();
    const controlFolder = appFolder(control);
    const controlOrg = org.makeOrg();
    await run(first, control, controlFolder, controlOrg, null);
    const steady = await run(first, control, controlFolder, controlOrg, null);
    assert.ok(tablePublishes(after.wire, LOST_TABLE) <= tablePublishes(steady.wire, LOST_TABLE), `${first} → ${second} → ${first}: the proved publish is not replayed: no more publishes of the table than a settled rebuild sends`);
    assert.ok(tablePublishes(next.wire, LOST_TABLE) <= tablePublishes(steady.wire, LOST_TABLE), `${first} → ${second}: nor by the run that proved it`);
    const layerReads = (wire) => wire.filter((w) => w.method === 'GET' && LAYER_READ.test(w.url)).length;
    assert.ok(layerReads(next.wire) <= layerReads(steady.wire) + 2, `${first} → ${second}: one pass more than a settled rebuild reads`);
    assert.ok(layerReads(after.wire) <= layerReads(steady.wire), `${first} → ${second} → ${first}: a run with nothing uncertain left reads no layer a settled rebuild does not`);
    assert.strictEqual(viewPublication(folder).state, 'confirmed', `${first} → ${second} → ${first}: nothing left uncertain`);
  }
});

test('a view\'s table publish whose answer was lost before the service applied it stays unproved in the next run on either route after either: it says no publish was sent, offers that dispatch\'s own approval, and only that approval releases it', async () => {
  for (const [first, second] of DIRECTIONS) {
    const spec = lostPublishSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const answer = lostTablePublish(orgOf, { applied: false });
    const left = await run(first, spec, folder, orgOf, answer);
    assert.strictEqual(left.exit, 1, `${first}: the run stops on the lost publish`);
    const token = viewPublication(folder).dispatchToken;
    const next = await run(second, spec, folder, orgOf, answer);
    assert.strictEqual(next.exit, 1, `${first} → ${second}: the run stops`);
    assert.ok(next.stderr.includes(`an earlier publish may still complete (dispatch ${token}); no publish was sent by this attempt`), `${first} → ${second}: says what was sent: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(`run the build again with --authorize publication-risk:table:${LOST_TABLE}/${token}`), `${first} → ${second}: offers that dispatch's own approval`);
    assert.ok(next.stderr.includes(`a managed publish of table ${LOST_TABLE} was sent and could not be confirmed (dispatch ${token})`), `${first} → ${second}: a send whose answer was lost is said sent`);
    assert.strictEqual(next.wire.filter((w) => w.method === 'GET' && LAYER_READ.test(w.url)).length, 2, `${first} → ${second}: one read-only pass`);
    assert.deepStrictEqual(next.wire.filter((w) => w.method === 'POST' || (w.method !== 'GET' && w.url.includes(bound(folder)))).map((w) => `${w.method} ${w.url}`), [], `${first} → ${second}: no POST, and no write of the view`);
    assert.deepStrictEqual([viewPublication(folder).state, viewPublication(folder).dispatchToken], ['unconfirmed', token]);
    const wrong = await run(first, spec, folder, orgOf, answer, [...RESUME_ARGV, '--authorize', `publication-risk:table:${LOST_TABLE}/00000000-0000-4000-8000-000000000000`]);
    assert.strictEqual(wrong.exit, 1, `${first} → ${second} → ${first}: another dispatch's key releases nothing`);
    assert.deepStrictEqual([viewPublication(folder).state, viewPublication(folder).dispatchToken], ['unconfirmed', token]);
    assert.strictEqual(tablePublishes(wrong.wire, LOST_TABLE), 0);
    const accepted = await run(second, spec, folder, orgOf, answer, [...RESUME_ARGV, '--authorize', `publication-risk:table:${LOST_TABLE}/${token}`]);
    assert.strictEqual(accepted.exit, 1, `${first} → ${second}: the accepting run stays stopped`);
    assert.match(accepted.stderr, new RegExp(`accepted the risk of dispatch ${token}`));
    assert.deepStrictEqual(accepted.wire.filter((w) => w.method !== 'GET' || LAYER_READ.test(w.url)).map((w) => `${w.method} ${w.url}`), [], `${first} → ${second}: accepting sends and reads nothing of the view`);
    const after = await run(first, spec, folder, orgOf, answer);
    assert.strictEqual(after.exit, 0, `${first} → ${second} → ${first}: the next run publishes: ${after.stderr.slice(-1500)}`);
    assert.strictEqual(tablePublishes(after.wire, LOST_TABLE), 1);
  }
});

test('a changed view in the next run over its unproved lost table publish is read once on either route after either: the change is not made over it, nothing is sent, and the stop offers that dispatch\'s own approval', async () => {
  for (const [first, second] of DIRECTIONS) {
    const spec = lostPublishSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const answer = lostTablePublish(orgOf, { applied: false });
    await run(first, spec, folder, orgOf, answer);
    const token = viewPublication(folder).dispatchToken;
    const changed = org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT], views: [{ entity: LOST_TABLE, name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name'] }] });
    const next = await run(second, changed, folder, orgOf, answer);
    assert.strictEqual(next.exit, 1, `${first} → ${second}: the run stops`);
    assert.deepStrictEqual(next.wire.filter((w) => w.method === 'GET' && LAYER_READ.test(w.url)).map((w) => w.url.includes(bound(folder))), [true, true], `${first} → ${second}: one read-only pass, at the bound id`);
    assert.deepStrictEqual(next.wire.filter((w) => w.method === 'POST' || (w.method !== 'GET' && w.url.includes(bound(folder)))).map((w) => `${w.method} ${w.url}`), [], `${first} → ${second}: no POST, and no write of the view`);
    assert.deepStrictEqual([viewPublication(folder).state, viewPublication(folder).dispatchToken], ['unconfirmed', token]);
    assert.ok(next.stderr.includes(`run the build again with --authorize publication-risk:table:${LOST_TABLE}/${token}`), `${first} → ${second}: offers that dispatch's own approval: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(`a managed publish of table ${LOST_TABLE} was sent and could not be confirmed (dispatch ${token})`), `${first} → ${second}: a send whose answer was lost is said sent when the view changes too`);
    assert.doesNotMatch(next.stderr, /may have been sent and could not be confirmed/, `${first} → ${second}: never that it only may have been`);
  }
});

// A run that selects no phase from views onward has no view publish to make, so it neither reads a layer for the uncertain one nor
// loads the code that would.
test('a run of the data stage on either route after either leaves a view\'s unconfirmed table publish as it was: no layer read, and the confirmation pass is never loaded', async () => {
  for (const [first, second] of DIRECTIONS) {
    const spec = lostPublishSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const answer = lostTablePublish(orgOf, { applied: true });
    await run(first, spec, folder, orgOf, answer);
    const { state, dispatchToken: token } = viewPublication(folder);
    assert.strictEqual(state, 'unconfirmed', `${first}: the dispatch is uncertain`);
    const data = await run(second, spec, folder, orgOf, answer, [...RESUME_ARGV, '--stage', 'data']);
    assert.strictEqual(data.wire.filter((w) => w.method === 'GET' && LAYER_READ.test(w.url)).length, 0, `${first} → ${second}: no layer read: ${data.stderr.slice(-1500)}`);
    assert.deepStrictEqual([viewPublication(folder).state, viewPublication(folder).dispatchToken], ['unconfirmed', token], `${first} → ${second}: the dispatch stays as it was`);
    assert.ok(data.loaded.includes('sdk-build.js') && !data.loaded.includes('view-publication-recovery.js'), `${first} → ${second}: the confirmation pass is not loaded`);
  }
});

// The run ends (its process killed) as its table publish goes out, after the store recorded the dispatch and before any answer: the
// publish is `dispatching`, and nothing shows it was ever sent. The next run must not say it was.
test('a view\'s table publish whose run was killed as it went out is said to have maybe been sent by the next run on either route after either, whether that run leaves the view as it was, changes it or adds another, never sent, with that dispatch\'s own approval', async () => {
  for (const [first, second, changes] of DIRECTIONS.flatMap((d) => ['as it was', 'changed', 'added'].map((c) => [...d, c]))) {
    const spec = lostPublishSpec();
    const folder = appFolder(spec);
    const orgOf = org.makeOrg();
    const killed = new Error('killed at the send');
    await assert.rejects(run(first, spec, folder, orgOf, async (req, text) => { if (namesTable(req, text)) throw killed; return null; }), (e) => e === killed);
    const { state, dispatchToken: token } = viewPublication(folder);
    assert.strictEqual(state, 'dispatching', `${first}: the dispatch is recorded and its send unknown`);
    const changed = lostPublishSpec();
    if (changes === 'changed') changed.views[0].columns = ['contoso_name'];
    if (changes === 'added') changed.views.push({ entity: LOST_TABLE, name: 'Closed Projects', reconcile: 'declared', columns: ['contoso_name'] });
    const next = await run(second, changed, folder, orgOf, lostTablePublish(orgOf, { applied: false }));
    assert.strictEqual(next.exit, 1, `${first} → ${second}: the run stops`);
    assert.ok(next.stderr.includes(`a managed publish of table ${LOST_TABLE} may have been sent and could not be confirmed (dispatch ${token})`), `${first} → ${second} (${changes}): says it may have been sent: ${next.stderr.slice(-1500)}`);
    assert.doesNotMatch(next.stderr, /was sent and could not be confirmed/, `${first} → ${second}: never that it was sent`);
    assert.ok(next.stderr.includes(`run the build again with --authorize publication-risk:table:${LOST_TABLE}/${token}`), `${first} → ${second}: offers that dispatch's own approval`);
    assert.strictEqual(tablePublishes(next.wire, LOST_TABLE), 0, `${first} → ${second}: nothing is sent`);
  }
});

// The run ends (its process killed) as a declared dashboard's publish goes out; the next run's spec no longer declares the dashboard.
// That run stops before any app write and must not say the publish was sent.
test('a declared dashboard whose run was killed as its publish went out, and that the next spec drops, is said to have maybe been sent by the next run on either route after either, never sent', async () => {
  for (const [first, second] of DIRECTIONS) {
    const app = lostDashboard.spec();
    const folder = appFolder(app);
    const orgOf = org.makeOrg();
    const own = lostDashboard.answers(orgOf);
    const killed = new Error('killed at the send');
    const atPublish = async (req, text, from) => { if (req.method === 'POST' && /\/PublishXml$/.test(req.url) && String(text || '').includes('<dashboard>')) throw killed; return own(req, text, from); };
    await assert.rejects(lostDashboard.build(first, { app, folder, orgOf, answer: atPublish }), (e) => e === killed);
    const { state, dispatchToken: token } = bindingStore(folder).groups.find((g) => g.family === 'dashboard').publication;
    assert.strictEqual(state, 'dispatching', `${first}: the dispatch is recorded and its send unknown`);
    const dropped = { ...app, dashboards: [] };
    const next = await lostDashboard.build(second, { app: dropped, folder, orgOf });
    assert.strictEqual(next.exit, 1, `${first} → ${second}: the run stops`);
    assert.ok(next.stderr.includes(`may have been sent and could not be confirmed (dispatch ${token})`), `${first} → ${second}: says it may have been sent: ${next.stderr.slice(-1500)}`);
    assert.doesNotMatch(next.stderr, /was sent and could not be confirmed/, `${first} → ${second}: never that it was sent`);
  }
});