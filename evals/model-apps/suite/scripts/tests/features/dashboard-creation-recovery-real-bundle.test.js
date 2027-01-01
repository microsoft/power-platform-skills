'use strict'; // @test area=features layer=root kind=behaviour
// A dashboard the build CREATES joins the app's solution in a second request (AddSolutionComponent, component type 60), and the solution is
// the only later proof that the dashboard is the app's: a name is neither unique nor compared exactly. When the run stops between the two —
// the process is killed, the answer to the create is lost, or the membership add and the undo of the create both fail — the row is left
// outside the solution. A name lookup can find it even before it is published but cannot prove the interrupted build made it.
// Without a record, a lone match is reused without adding it to the solution; teardown keeps it, and a solution export leaves it out.
//
// The bundled SDK sends the workspace's own id as `systemform.formid` on the create, so the build knows the id before the request. A build
// records it in the workspace before the push — today in its dashboard record (host/dashboard-create-journal.js); a released build wrote the
// older record of host/dashboard-creation-records.js, which a build still reads and clears, and never writes for a new create. A later build
// reads that exact id in the SAVED layer before it looks anything up by name, and adds that row to the solution — never another row, never on
// a name alone — and deletes nothing on either record's word.
//
// Over the REAL vendored SDK, the plugin's own HTTP client and the strict stateful fake of helpers/fake-lifecycle-org.js: a new type-0
// dashboard is visible in plain and unpublished identity reads, and a missing id answers 404 0x80040217. Faults affect only this test's
// requests, so the fake holds what the service would after the fault. A process that dies is a build whose request never answers, left
// unsettled — nothing of it runs after that moment — and the next build is a new SDK on the same workspace, as a new process is.
//
//   1. the record itself (host/dashboard-creation-records.js)
//   2. a build stopped between the create and the membership add — killed, or (a released build's record) the id reported back changed —
//      and the next build
//   3. what the record never does: adopt a namesake, add a row that is no longer the one it recorded, delete anything, decide a teardown
//   4. a record the build cannot read or write: the build is the one it was before there was a record, and says so once
//   5. what is unchanged: an ordinary first build and an unchanged rebuild send exactly what they sent before
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir, withoutPath } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { isTransientHalt } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { dashboardNameKey } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { leaveLocksOfKilledBuild } = require('../helpers/killed-build-locks.js');

// Loaded where it is used, so that every test below fails on its own assertion when the module is not there.
const records = () => require('../../../../../../plugins/model-apps/scripts/host/dashboard-creation-records.js');
const { applyDashboardDecision, parseDashboardDecision } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');

const keyIn = (text, action) => { const m = new RegExp(`${action}:dashboard-create:[0-9a-f-]{36}/[0-9a-f]{32}`).exec(text); assert.ok(m, `a ${action} key in: ${text}`); return m[0]; };
const decide = (env, token) => applyDashboardDecision({ workspaceDir: env.harness.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION, leaseOk: () => true }, parseDashboardDecision([token]));

const ENV = 'https://contoso.crm.dynamics.com';
const ID_A = '11111111-aaaa-4aaa-8aaa-111111111111';
const ID_B = '22222222-bbbb-4bbb-8bbb-222222222222';
const BOARD = 'Ops Overview';
const SOLUTION = 'ContosoBoards';
const APP = 'contoso_boards';

// The smallest app that holds a dashboard the way a maker's does: built by the build, in its solution, in its navigation.
const spec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: APP },
  entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' }, columns: [] }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Boards', subAreas: [{ dashboard: BOARD, title: 'Overview' }] }] }] },
});

// --- 1. the record -----------------------------------------------------------------------------------------------------------------------------------------

const scratch = (prefix = 'dash-record-') => makeTempDir(prefix);
const open = (dir, extra = {}) => records().openDashboardCreations({ workspaceDir: dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOLUTION, ...extra });

test('the record: an id noted before the push is read back under any spelling Dataverse treats as the same name, by the next run too; a reported id is kept beside it; cleared, the file goes with its last entry', () => {
  const dir = scratch();
  const run = open(dir);
  assert.equal(run.idsOf(BOARD), undefined, 'nothing recorded yet, and no file');
  assert.equal(run.note(BOARD, ID_A.toUpperCase()), true, 'on disk');
  assert.deepEqual(run.idsOf('OPS OVERVIEW '), [ID_A], 'a name is compared as Dataverse compares dashboard names; the id is kept in lower case');
  assert.equal(run.observe(BOARD, ID_B), true, 'the id the push reported, when it is another one');
  assert.deepEqual(open(dir).idsOf(BOARD), [ID_A, ID_B], 'the next run reads both observations, the one the build sent first');
  const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
  assert.match(path.basename(file), /^dashboard-creation\.[0-9a-f]{64}\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).dashboards, { [BOARD]: { id: ID_A, reportedId: ID_B } });
  assert.equal(run.clear(BOARD), true);
  assert.equal(open(dir).idsOf(BOARD), undefined);
  assert.equal(fs.existsSync(file), false, 'an empty record is no file');
});

test('the record is one file per environment, app and solution: another app, solution or environment in the same folder does not see it, the same origin written another way does', () => {
  const dir = scratch();
  open(dir).note(BOARD, ID_A);
  assert.equal(open(dir, { appUniqueName: 'contoso_other' }).idsOf(BOARD), undefined, 'another app');
  assert.equal(open(dir, { solutionUniqueName: 'ContosoOther' }).idsOf(BOARD), undefined, 'another solution');
  assert.equal(open(dir, { environment: 'https://fabrikam.crm.dynamics.com' }).idsOf(BOARD), undefined, 'another environment');
  assert.deepEqual(open(dir, { environment: `${ENV}/`, appUniqueName: APP.toUpperCase(), solutionUniqueName: SOLUTION.toLowerCase() }).idsOf(BOARD), [ID_A], 'the same origin, app and solution, spelt another way');
});

test('the record is the same bytes for the same dashboards, whatever order they were noted in', () => {
  const [one, two] = [scratch(), scratch()];
  const a = open(one);
  a.note('Zeta', ID_A); a.note('alpha', ID_B);
  const b = open(two);
  b.note('alpha', ID_B); b.note('Zeta', ID_A);
  const bytes = (dir) => fs.readFileSync(records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION));
  assert.deepEqual(bytes(one), bytes(two));
  assert.deepEqual(Object.keys(JSON.parse(bytes(one)).dashboards), ['alpha', 'Zeta'], 'sorted as Dataverse compares names');
});

// The exact bytes an ordinary record is written as — names that look like an index included, which JSON lists first in any object — so a change to
// how the names are serialized cannot move one byte of a record the build already writes.
test('ordinary names are written byte for byte as they always were', () => {
  const dir = scratch();
  const run = open(dir);
  const ID_D = '44444444-dddd-4ddd-8ddd-444444444444';
  assert.equal(run.note('Zeta', ID_A), true);
  assert.equal(run.note('alpha', ID_B), true);
  assert.equal(run.observe('alpha', ID_C), true);
  assert.equal(run.note('2026', ID_D), true);
  const expected = `{"schemaVersion":1,"environmentFingerprint":"${environmentFingerprint(ENV)}","appUniqueName":"${APP}","solutionUniqueName":"${SOLUTION.toLowerCase()}",`
    + `"dashboards":{"2026":{"id":"${ID_D}"},"alpha":{"id":"${ID_B}","reportedId":"${ID_C}"},"Zeta":{"id":"${ID_A}"}}}\n`;
  assert.equal(fs.readFileSync(records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION), 'utf8'), expected);
});

// `__proto__` is a legal dashboard name. Assigned to a plain object, it calls the inherited prototype setter instead of adding an entry, so the
// record's JSON left the dashboard out — with no warning, since the write itself succeeded — and the next build could not find a create that
// was interrupted before it joined the solution.
test('a dashboard named __proto__ is recorded like any other name: written as an own key, read back by a fresh open, kept when another entry is cleared', () => {
  const dir = scratch();
  const run = open(dir);
  assert.equal(run.note('__proto__', ID_A), true);
  assert.equal(run.note(BOARD, ID_B), true);
  const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
  const written = JSON.parse(fs.readFileSync(file, 'utf8')).dashboards;
  assert.deepEqual(Object.keys(written), ['__proto__', BOARD], 'an own key of the file, sorted as Dataverse compares names');
  assert.deepEqual(Object.getOwnPropertyDescriptor(written, '__proto__').value, { id: ID_A }, 'holding its id');
  assert.deepEqual(open(dir).idsOf('__proto__'), [ID_A], 'a fresh open reads it back');
  assert.deepEqual(open(dir).idsOf(BOARD), [ID_B]);
  const next = open(dir);
  assert.equal(next.observe('__proto__', ID_C), true, 'a reported id is kept beside it');
  assert.equal(next.clear(BOARD), true);
  assert.deepEqual(open(dir).idsOf('__proto__'), [ID_A, ID_C], 'clearing another entry keeps it');
  assert.equal(open(dir).clear('__proto__'), true);
  assert.equal(fs.existsSync(file), false, 'and clearing it is what removes the file');
});

// The reader takes what JSON.parse makes, and JSON.parse makes a `__proto__` key an OWN key (CreateDataProperty, never the setter); the reader
// only lists those keys (Object.entries) into a Map, so nothing it reads is ever taken as a prototype.
test('the reader takes a __proto__ key of the file as an ordinary entry: an own key, and no prototype changed', () => {
  const dir = scratch();
  const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
  const text = `{"schemaVersion":1,"environmentFingerprint":"${environmentFingerprint(ENV)}","appUniqueName":"${APP}","solutionUniqueName":"${SOLUTION.toLowerCase()}",`
    + `"dashboards":{"__proto__":{"id":"${ID_A}"},"${BOARD}":{"id":"${ID_B}"}}}\n`;
  fs.writeFileSync(file, text);
  const parsed = JSON.parse(text).dashboards;
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), true, 'JSON.parse makes it an own key');
  assert.equal(Object.getPrototypeOf(parsed), Object.prototype, 'and changes no prototype');
  const read = records().readDashboardCreations(dir, ENV, APP, SOLUTION);
  assert.deepEqual([...read.entries()], [['__proto__', { name: '__proto__', id: ID_A }], ['ops overview', { name: BOARD, id: ID_B }]]);
  assert.deepEqual(open(dir).idsOf('__proto__'), [ID_A]);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'id'), false, 'no object gained an id through a prototype');
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'and the file is as it was');
});

test('the record never stops a build: one it cannot read is "nothing recorded", said once, and is left exactly as it was — never overwritten; with no workspace or environment, or an id that is no id, nothing is recorded', () => {
  const dir = scratch();
  const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
  fs.writeFileSync(file, '{ not json');
  const warnings = [];
  const run = open(dir, { warn: (w) => warnings.push(w) });
  assert.equal(run.idsOf(BOARD), undefined);
  assert.equal(run.note(BOARD, ID_A), false, 'a file this build cannot read is not replaced by one that would lose what it held');
  assert.equal(run.clear(BOARD), false);
  assert.equal(warnings.length, 1, JSON.stringify(warnings));
  assert.match(warnings[0], /could not be read .*so this build finds dashboards by name, as before, and records none of its own/);
  assert.ok(warnings[0].includes(file), 'the warning names the file');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', 'left exactly as it was');
  for (const options of [{ workspaceDir: undefined }, { environment: undefined }, { solutionUniqueName: undefined }]) {
    const none = open(dir, options);
    assert.equal(none.note(BOARD, ID_A), false, JSON.stringify(options));
    assert.equal(none.idsOf(BOARD), undefined);
  }
  assert.equal(open(scratch()).note(BOARD, 'not-a-guid'), false, 'an id that is no id is not recorded');
});

// An entry the build never writes — an id or a reported id that is no id, or two names Dataverse compares as one — is not skipped: what it
// held may be the only trace of a dashboard outside its solution, and a record that went on being written would lose it (a note() replaced
// the file, a clear() of the last good entry deleted it). The whole record is unreadable for the run, as a damaged file is.
const ID_C = '33333333-cccc-4ccc-8ccc-333333333333';
const MALFORMED_ENTRIES = [
  ['a reported id that is no id', (dashboards) => { dashboards[BOARD].reportedId = 'damaged'; }],
  ['an id that is no id', (dashboards) => { dashboards[BOARD].id = 'damaged'; }],
  ['two names Dataverse compares as one', (dashboards) => { dashboards['OPS OVERVIEW '] = { id: ID_C }; }],
];

for (const [what, damage] of MALFORMED_ENTRIES) {
  test(`an entry this build never writes — ${what} — makes the whole record unreadable: said once, nothing is read from it, not even a good sibling, and neither note() nor clear() writes or deletes it`, () => {
    const dir = scratch();
    const first = open(dir);
    assert.equal(first.note(BOARD, ID_A), true);
    assert.equal(first.note('Sibling', ID_B), true, 'a good sibling');
    const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    damage(record.dashboards);
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
    fs.writeFileSync(file, bytes);
    const warnings = [];
    const run = open(dir, { warn: (w) => warnings.push(w) });
    assert.equal(run.idsOf(BOARD), undefined, 'nothing is read from it');
    assert.equal(run.idsOf('Sibling'), undefined, 'not even the good sibling');
    assert.equal(run.note('Another', ID_C), false, 'note() does not write over it');
    assert.equal(run.observe('Sibling', ID_C), false, 'observe() does not either');
    assert.equal(run.clear('Sibling'), false, 'clear() does not delete it');
    assert.deepEqual(fs.readFileSync(file), bytes, 'its bytes are left intact');
    assert.equal(warnings.length, 1, `said once: ${JSON.stringify(warnings)}`);
    assert.match(warnings[0], /could not be read .*so this build finds dashboards by name, as before, and records none of its own/);
  });
}

// --- the environment ---------------------------------------------------------------------------------------------------------------------------------------

// A fake environment, and a seam in front of its transport that answers what a test's faults name instead of the fake. A refused request
// only reaches the fake if the fault forwards it, as when the service committed but the response failed. A Dataverse refusal is an OData error:
//   { "error": { "code": "0x80040216", "message": "An unexpected error occurred." } }
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#parse-errors-from-the-response
function environment() {
  const org = createLifecycleOrg();
  const faults = [];
  const request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, '');
    let body = {};
    try { body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : {}; } catch { /* a $batch or bytes: no JSON to match on */ }
    const fault = faults.find((f) => f.method === req.method && f.matches(where, body));
    if (!fault) return org.request(req);
    fault.hits += 1;
    return fault.answer(req, body);
  };
  const add = (method, matches, answer) => {
    const fault = { method, matches, answer, hits: 0 };
    faults.push(fault);
    return { lift: () => { faults.splice(faults.indexOf(fault), 1); return fault.hits; } };
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('dash-recovery-'));
  return { org, harness, add };
}

const refusedWith = (statusCode, code, message) => () => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify({ error: { code, message } }) });

const isDashboardMembership = (where, body) => where === '/AddSolutionComponent' && Number(body.ComponentType) === 60;
const isDashboardCreate = (where, body) => /^\/systemforms(\?|$)/.test(where) && String(body.type) === '0';
// GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,type — the build's read of a recorded id.
const isRecordRead = (id) => (where) => where === `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,type`;

// What a maker does in Maker, sent to the fake as the Web API call Maker makes — around the seam, which only the build's requests pass.
async function inMaker(org, method, where, body) {
  const res = await org.request({ url: `${org.API}${where}`, method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(res.statusCode < 300, `${method} ${where} answered ${res.statusCode}: ${res.body}`);
}
const publishDashboard = (org, id) => inMaker(org, 'POST', '/PublishXml', { ParameterXml: `<importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>` });

// The dashboards named BOARD the environment holds, saved layer (published or not), and the ones the app's solution holds.
const boards = (org) => org.find('systemforms', (f) => Number(f.type) === 0 && f.name === BOARD).map((f) => String(f.formid).toLowerCase());
const allDashboards = (org) => org.find('systemforms', (f) => Number(f.type) === 0).map((f) => String(f.formid).toLowerCase());
function members(org) {
  const [solution] = org.find('solutions', (s) => s.uniquename === SOLUTION);
  if (!solution) return [];
  return org.solutionComponents().filter((c) => Number(c.componenttype) === 60 && String(c._solutionid_value).toLowerCase() === String(solution.solutionid).toLowerCase()).map((c) => String(c.objectid).toLowerCase());
}
// What a step sent, from the fake's own record of the requests that reached it.
const creates = (org, mark) => org.since(mark).filter((r) => r.method === 'POST' && isDashboardCreate(r.path, r.body || {})).map((r) => String(r.body.formid).toLowerCase());
const memberships = (org, mark, id) => org.since(mark).filter((r) => r.method === 'POST' && isDashboardMembership(r.path, r.body || {}) && (!id || String(r.body.ComponentId).toLowerCase() === id));
const formDeletes = (org, mark) => org.since(mark).filter((r) => r.method === 'DELETE' && /^\/systemforms\(/.test(r.path)).map((r) => r.path);
const recordReads = (org, mark, id) => org.since(mark).filter((r) => r.method === 'GET' && isRecordRead(id)(r.path));

// The record, as the file the build keeps for this app's dashboards in this environment:
//   dashboard-creation.<sha256 of [environment fingerprint, app unique name, solution unique name]>.json
// computed here and not by the module, so a test fails on what the build did when the module is missing.
const recordFile = (env) => path.join(env.harness.workspaceDir, `dashboard-creation.${sha256(JSON.stringify([environmentFingerprint(env.org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
function recorded(env) {
  try { return JSON.parse(fs.readFileSync(recordFile(env), 'utf8')).dashboards; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
// A record of the shape the build writes, for this environment, app and solution, holding `dashboards` as given.
function plantRecord(file, env, dashboards) {
  fs.writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, environmentFingerprint: environmentFingerprint(env.org.origin), appUniqueName: APP, solutionUniqueName: SOLUTION.toLowerCase(), dashboards })}\n`);
}
const journalFile = (env) => path.join(env.harness.workspaceDir, `dashboard-publication.${sha256(JSON.stringify([environmentFingerprint(env.org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
function journal(env, name = BOARD) {
  try { return JSON.parse(fs.readFileSync(journalFile(env), 'utf8')).entries[dashboardNameKey(name)] || null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
const recordFiles = (env) => fs.readdirSync(env.harness.workspaceDir).filter((name) => name.startsWith('dashboard-creation.'));

// A measured step ran: it did not throw, and every request it sent is one the fake models.
function ran(step, label) {
  assert.ok(step, `${label} ran`);
  if (step.error) throw step.error;
  assert.deepEqual(step.unexpected, [], `every request ${label} sent is one the fake models`);
  return step;
}

// The build is killed the moment it sends the new dashboard's membership add: that request never answers, and nothing of the run happens after
// it — no undo, no record cleared, no app. Answers the id the add named, which is the row the create committed. `buildSpec` is the spec it builds.
// A kill also ends the process, which leaves the build's lock in the workspace under a pid that is gone, for the next build to take over
// (helpers/killed-build-locks.js): the unsettled build here is in this process, so its lock is handed to such a pid.
// `released`: the state a released build left instead — its older record naming the id, and none of today's (helpers below).
async function dieAtMembership(env, buildSpec = spec, { released = false } = {}) {
  let named;
  const reached = new Promise((resolve) => { named = resolve; });
  const fault = env.add('POST', isDashboardMembership, (req, body) => { named(String(body.ComponentId).toLowerCase()); return new Promise(() => {}); });
  let settled = false;
  env.harness.build(buildSpec()).then(() => { settled = true; }, () => { settled = true; });
  const id = await reached;
  fault.lift();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'the killed build never finishes');
  leaveLocksOfKilledBuild(env.harness.workspaceDir);
  if (released) asReleased(env, { [BOARD]: { id } });
  return id;
}
// What a released build leaves where today's leaves its dashboard record: the older record of host/dashboard-creation-records.js.
function asReleased(env, dashboards) {
  for (const name of fs.readdirSync(env.harness.workspaceDir)) if (name.startsWith('dashboard-publication.')) fs.rmSync(path.join(env.harness.workspaceDir, name));
  plantRecord(recordFile(env), env, dashboards);
}
// A released build's re-keyed create, killed before its add: the row under the id the service reported, and both ids in its record.
async function releasedRekey(env, reported) {
  await inMaker(env.org, 'POST', '/systemforms', { formid: reported, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  asReleased(env, { [BOARD]: { id: '0c0c0c0c-0000-4000-8000-00000000000c', reportedId: reported } });
  return recorded(env);
}

// --- 2. a build stopped between the create and the membership add, and the next build -----------------------------------------------------------------------

// What a maker may do in Maker between the killed build and the next one: nothing, publish the already visible dashboard, or add it to the
// solution by hand (the add the next build makes is then a no-op: the solution never holds a component twice).
const IN_BETWEEN = [
  ['', async () => {}],
  [' (a maker published it in between)', (env, id) => publishDashboard(env.org, id)],
  [' (a maker added it to the solution in between)', (env, id) => inMaker(env.org, 'POST', '/AddSolutionComponent', { ComponentId: id, ComponentType: 60, SolutionUniqueName: SOLUTION, AddRequiredComponents: false })],
];
for (const [inBetween, makerDoes] of IN_BETWEEN) {
  test(`a build killed between creating a dashboard and adding it to the solution: the next build — a new process on the same workspace — adds that same dashboard to the solution and reuses it, creates none, and teardown then removes it${inBetween}`, async () => {
    const env = environment();
    const id = await dieAtMembership(env);
    assert.deepEqual(boards(env.org), [id], 'the create committed: one dashboard, under the id the build sent');
    assert.deepEqual(members(env.org), [], 'outside the solution');
    const left = journal(env);
    await makerDoes(env, id);

    const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the next build');
    assert.equal(rerun.value.result.ok, true, JSON.stringify(rerun.value.result.errors));
    assert.deepEqual(creates(env.org, rerun.mark), [], 'no second dashboard is created');
    assert.equal(memberships(env.org, rerun.mark, id).length, inBetween.includes('added') ? 0 : 1, 'added once: the solution is asked first, so an add a maker made is not repeated');
    assert.deepEqual(boards(env.org), [id], 'exactly one dashboard of that name');
    assert.deepEqual(members(env.org), [id], 'and the solution holds it');
    assert.equal(rerun.value.result.created.dashboards[BOARD], id, 'reused: the navigation points at it');
    assert.deepEqual(env.org.since(rerun.mark).filter((r) => ['PATCH', 'PUT'].includes(r.method) && r.path.startsWith(`/systemforms(${id})`)).map((r) => `${r.method} ${r.path}`), [], 'its tiles are not rewritten: it is reused as the killed build pushed it');
    assert.ok(!rerun.value.warnings.some((w) => /not in this app's solution/.test(w)), `no namesake warning: it is in the solution now. ${JSON.stringify(rerun.value.warnings)}`);

    assert.deepEqual([left.id, left.state, left.mem], [id, 'created', 'uncertain'], 'the killed build had recorded the id before it pushed, and its add as possibly sent');
    assert.equal(recorded(env), null, 'no older record is written');
    assert.equal(journal(env), null, 'the entry is retired once the row is in the solution');

    const teardown = ran(await env.harness.measure(() => env.harness.teardown(spec())), 'the teardown');
    assert.equal(teardown.value.result.ok, true, JSON.stringify(teardown.value.result.errors));
    assert.deepEqual(allDashboards(env.org), [], 'ALL ABSENT: teardown deletes it as a member of the solution — no orphan is left');
  });
}

// An older record naming the same id beside the entry (as a released build leaves one): the entry is retired only after that record is
// cleared and read back, so no later build finds the older record alone and adds a row under that id on its word — here a same-name row
// re-made under the id with other contents, outside the solution.
test('an older record beside the entry is cleared before the entry leaves: a same-name row re-made under the id later is never added', async () => {
  const env = environment();
  const id = await dieAtMembership(env);
  plantRecord(recordFile(env), env, { [BOARD]: { id } });
  const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the next build');
  assert.equal(rerun.value.result.ok, true, JSON.stringify(rerun.value.result.errors));
  assert.deepEqual([memberships(env.org, rerun.mark, id).length, recorded(env), journal(env)], [1, null, null], 'added once; neither record is left');

  await inMaker(env.org, 'DELETE', `/systemforms(${id})`);
  await inMaker(env.org, 'POST', '/systemforms', { formid: id, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const later = ran(await env.harness.measure(() => env.harness.build(spec())), 'a later build');
  assert.deepEqual([memberships(env.org, later.mark, id).length, formDeletes(env.org, later.mark)], [0, []], 'nothing added or deleted on an older word');
});

// A legal name that a plain JavaScript object cannot hold as a key: `__proto__`. The dashboard is built beside ordinary navigation (a table), as a
// spec can declare a dashboard its sitemap does not open.
const PROTO = '__proto__';
const protoSpec = () => ({
  ...spec(),
  dashboards: [{ name: PROTO, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contact', title: 'Contacts' }] }] }] },
});
const named = (org, name) => org.find('systemforms', (f) => Number(f.type) === 0 && f.name === name).map((f) => String(f.formid).toLowerCase());

test('a build killed before adding a dashboard named __proto__ to the solution: the record keeps its id as it keeps any name, and the next build adds that same dashboard and creates none', async () => {
  const env = environment();
  const id = await dieAtMembership(env, protoSpec);
  assert.deepEqual(named(env.org, PROTO), [id], 'the create committed');
  assert.deepEqual(members(env.org), [], 'outside the solution');
  const left = journal(env, PROTO);
  const rerun = ran(await env.harness.measure(() => env.harness.build(protoSpec())), 'the next build');
  assert.equal(rerun.value.result.ok, true, JSON.stringify(rerun.value.result.errors));
  assert.deepEqual(creates(env.org, rerun.mark), [], 'no second dashboard is created');
  assert.equal(memberships(env.org, rerun.mark, id).length, 1, 'the dashboard the killed build created is added to the solution');
  assert.deepEqual(named(env.org, PROTO), [id]);
  assert.deepEqual(members(env.org), [id]);
  assert.deepEqual([left.name, left.id], [PROTO, id], 'the killed build had recorded it, under its own name');
  assert.equal(journal(env, PROTO), null, 'the entry is retired once the row is in the solution');
});

const isDashboardDelete = (where) => /^\/systemforms\([0-9a-f-]{36}\)$/.test(where);
const isUndoProbe = (where) => /^\/systemforms\?\$select=formid&\$filter=formid eq [0-9a-f-]{36}&\$top=1$/.test(where);
const membershipLocked = refusedWith(400, '0x80071151', 'Cannot start the requested operation [AddSolutionComponent] because there is another [Import] running at this moment.');

// Following a halt's workspace reset: everything goes but the files the advice names — read from the advice itself, so a record the
// advice forgets is deleted here as an operator would delete it.
function followResetAdvice(dir, advice) {
  assert.match(advice, /then delete everything in it except /);
  const keep = [...advice.matchAll(/\b[a-z][a-z0-9-]*(?:\.[a-z0-9*-]+)*\.json\b/g)].map(([name]) => new RegExp(`^${name.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  for (const name of fs.readdirSync(dir)) if (!keep.some((pattern) => pattern.test(name))) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
}

// Two builds that share the workspace, one of them creating the dashboard. A has noted the id it sends its create with; B reads that entry and, settling
// it, reads the id in the saved layer — and no row has it, because the service gave A's create another id. Before B's read is answered, A's push is,
// and A records the id the service reported. B's conclusion "absent" is about the older entry only: its clear must leave the newer one, and B must not
// create a second dashboard on that older word.
test('a build settling an entry that another build changed after it read it — recording the id its push reported — holds the id it read: nothing created, added or deleted, the older record keeps both ids, and only the maker frees the name', async () => {
  const env = environment();
  const sent = '0a0a0a0a-1111-4111-8111-00000000000a';
  const reported = '0b0b0b0b-1111-4111-8111-00000000000b';
  const A = records().openDashboardCreations({ workspaceDir: env.harness.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION });
  assert.equal(A.note(BOARD, sent), true, 'A notes the id it sends its create with');
  // The row A's create made, under the id the service gave it: never published, outside the solution.
  await inMaker(env.org, 'POST', '/systemforms', { formid: reported, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const answered = env.add('GET', isRecordRead(sent), (req) => {
    assert.equal(A.observe(BOARD, reported), true, 'A records the id its push reported');
    return env.org.request(req);
  });
  const halted = await env.harness.measure(() => env.harness.build(spec()));
  assert.equal(answered.lift(), 1, 'B read the id it read from the record');
  assert.deepEqual(creates(env.org, halted.mark), [], 'no second dashboard is created');
  assert.deepEqual(memberships(env.org, halted.mark), [], 'nothing is added to the solution');
  assert.deepEqual(formDeletes(env.org, halted.mark), [], 'nothing is deleted');
  assert.ok(halted.error, 'B stops');
  assert.match(halted.error.message, new RegExp(`dashboard "${BOARD}": an earlier build recorded a create of it as ${sent} that may have been sent, and did not see it join solution '${SOLUTION}'; that record keeps no copy of what was sent, and no dashboard had that id when it was read\\. It is not created, published or added until you decide`));
  assert.match(halted.error.message, /Its older record \(.*dashboard-creation\.[0-9a-f]{64}\.json\) could not be cleared; this build's record guards that id now\. An earlier create or publish of it may still take effect\.$/);
  assert.doesNotMatch(withoutPath(halted.error.message, env.harness.workspaceDir), /(?<!not )\bdelete\b|keep:dashboard-create/i, 'it asks for no delete, and offers no keep of a row it never read');
  assert.deepEqual(recorded(env), { [BOARD]: { id: sent, reportedId: reported } }, 'the older record keeps both ids');
  assert.deepEqual({ id: journal(env).id, held: journal(env).held }, { id: sent, held: { reason: 'older', detail: 'absent' } }, 'the build\'s record holds the id it read');
  assert.deepEqual(boards(env.org), [reported]);
  assert.deepEqual(halted.unexpected, []);
  // Once A has stopped, the next build still holds: the older record alone never frees the name.
  const again = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(again.error, 'the next build holds too');
  assert.deepEqual([...creates(env.org, again.mark), ...memberships(env.org, again.mark)], [], 'nothing is created or added on the older word');
  // The maker gives the id up; the next build then reads the older record's other id, the row A's create made, and adds it.
  assert.equal(decide(env, keyIn(again.error.message, 'relinquish')).ok, true);
  const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build after the choice');
  assert.deepEqual(creates(env.org, rerun.mark), [], 'still no dashboard is created');
  assert.equal(memberships(env.org, rerun.mark, reported).length, 1, 'the row A\'s create made is added');
  assert.deepEqual(members(env.org), [reported]);
  assert.equal(recorded(env), null);
});

// --- 3. what the record never does ---------------------------------------------------------------------------------------------------------------------------

// Another maker's dashboard of the same name, made and published in Maker, in no solution of this app.
async function foreignDashboard(env) {
  const other = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('dash-foreign-')), instanceUrl: env.org.origin, httpClient: env.harness.client });
  await other.initWorkspace();
  const art = await other.createArtifact('dashboard', { name: BOARD });
  const pushed = await other.pushArtifact('dashboard', art.id);
  await publishDashboard(env.org, pushed.id);
  return String(pushed.id).toLowerCase();
}

test('the record names a dashboard deleted since, and another maker has made one of that name: the record is cleared, the other one is NOT added to the solution, and it is reused with the warning it always had', async () => {
  const env = environment();
  const id = await dieAtMembership(env);
  await inMaker(env.org, 'DELETE', `/systemforms(${id})`);
  const foreign = await foreignDashboard(env);
  const before = env.org.contents()[`row systemforms ${foreign}`];

  const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the next build');
  assert.equal(rerun.value.result.ok, true, JSON.stringify(rerun.value.result.errors));
  assert.deepEqual(memberships(env.org, rerun.mark, foreign), [], 'another maker\'s dashboard is never added to this app\'s solution');
  assert.deepEqual(members(env.org), []);
  assert.deepEqual(creates(env.org, rerun.mark), [], 'a lone namesake is reused, as before');
  assert.equal(rerun.value.result.created.dashboards[BOARD], foreign);
  assert.ok(rerun.value.warnings.some((w) => w.includes(`dashboard "${BOARD}": the one dashboard with this name is not in this app's solution '${SOLUTION}', so nothing proves it is this app's`)), JSON.stringify(rerun.value.warnings));
  assert.deepEqual(formDeletes(env.org, rerun.mark), [], 'nothing is deleted');
  assert.deepEqual(env.org.contents()[`row systemforms ${foreign}`].content.saved.formxml, before.content.saved.formxml, 'and the other dashboard is as it was');
  assert.equal(recorded(env), null, 'the record of a row that is gone is cleared');
});

// An older record keeps no copy of what its create sent: no row it names is ever proven to be that create's, and a create it names that no
// row has may still land. Its absent id holds the name exactly as an unconfirmed create of today's record does.
test('an older record whose id no row has holds the name: nothing created; the late original is still not adopted; only relinquish frees the name, and the id stays given up', async () => {
  const env = environment();
  const X = '0d0d0d0d-1111-4111-8111-00000000000d';
  plantRecord(recordFile(env), env, { [BOARD]: { id: X } });
  const first = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(first.error, 'the build holds');
  assert.match(first.error.message, new RegExp(`an earlier build recorded a create of it as ${X} that may have been sent.*no dashboard had that id when it was read.*An earlier create or publish of it may still take effect\\.$`));
  assert.doesNotMatch(first.error.message, /keep:dashboard-create|create (of it )?was sent/, 'no keep of a row never read, and no claim that the create was sent');
  assert.deepEqual([...creates(env.org, first.mark), ...memberships(env.org, first.mark)], [], 'nothing is created or added');
  assert.equal(recorded(env), null, 'the older entry is cleared once the build\'s own record guards it');
  // The original lands late, by name and type the dashboard the spec declares.
  await inMaker(env.org, 'POST', '/systemforms', { formid: X, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const late = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(late.error, 'still held');
  assert.match(late.error.message, /a dashboard has that id, but nothing proves it is the one that create made/);
  assert.deepEqual([...creates(env.org, late.mark), ...memberships(env.org, late.mark)], [], 'the late original is neither added nor shadowed');
  assert.doesNotMatch(late.error.message, new RegExp(first.error.message.match(/dashboard-create:[^ ]+\/([0-9a-f]{32})/)[1]), 'the choice is asked afresh');
  assert.equal(decide(env, keyIn(first.error.message, 'relinquish')).ok, false, 'a key printed before the row appeared authorizes nothing');
  assert.equal(decide(env, keyIn(late.error.message, 'relinquish')).ok, true);
  const freed = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build after the choice');
  const [made] = creates(env.org, freed.mark);
  assert.ok(made && made !== X, 'a new dashboard is created');
  assert.deepEqual(memberships(env.org, freed.mark, X), [], 'the id given up is never added');
});

test('an older record whose id names a row by name and type, after the build\'s own record was set aside: the next build holds — no add, adoption or publish without proof', async () => {
  const env = environment();
  const X = '0e0e0e0e-1111-4111-8111-00000000000e';
  await inMaker(env.org, 'POST', '/systemforms', { formid: X, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  plantRecord(recordFile(env), env, { [BOARD]: { id: X } });
  fs.writeFileSync(journalFile(env), 'not a record\n');
  const first = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(first.error, 'an unreadable record holds');
  assert.deepEqual([...creates(env.org, first.mark), ...memberships(env.org, first.mark)], [], 'the unreadable record holds the namesake the older entry names too');
  const token = (/relinquish:dashboard-record:[0-9a-f]{64}/.exec(first.error.message) || [])[0];
  assert.ok(token, first.error.message);
  assert.equal(decide(env, token).ok, true, 'the maker sets it aside');
  const next = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(next.error, 'the next build holds on the older entry');
  assert.match(next.error.message, new RegExp(`recorded a create of it as ${X}.*a dashboard has that id, but nothing proves it is the one that create made.*keep:dashboard-create`));
  assert.deepEqual([...creates(env.org, next.mark), ...memberships(env.org, next.mark), ...formDeletes(env.org, next.mark)], [], 'nothing created, added or deleted');
  assert.equal(env.org.since(next.mark).filter((r) => r.method === 'POST' && r.path === '/PublishXml' && String((r.body || {}).ParameterXml).includes(X)).length, 0, 'nor published');
  const again = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(again.error, 'and holds on every later build until the maker decides');
  assert.deepEqual(memberships(env.org, again.mark), []);
});

test('a choice on a record touches only this environment\'s, app\'s and solution\'s file: another app\'s or environment\'s file of the same bytes is refused and left where it is', async () => {
  const env = environment();
  const dir = env.harness.workspaceDir;
  const bytes = 'not a record\n';
  const other = (fp, app) => path.join(dir, `dashboard-publication.${sha256(JSON.stringify([fp, app, SOLUTION.toLowerCase()]))}.json`);
  const files = [other(environmentFingerprint(env.org.origin), 'contoso_other'), other(environmentFingerprint('https://fabrikam.crm.dynamics.com'), APP)];
  for (const file of files) fs.writeFileSync(file, bytes);
  const token = `relinquish:dashboard-record:${sha256(bytes)}`;
  const answer = decide(env, token);
  assert.equal(answer.ok, false);
  assert.match(answer.message, /no record of this app in the workspace has those bytes/);
  for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), bytes, `${path.basename(file)} is left as it was`);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.set-aside-')), [], 'nothing is set aside');
});

// What a later build does when the recorded id answers, but not as the dashboard the killed build created: nothing is added or deleted, no
// second dashboard is made, the record stays, and the build stops with what a maker can do.
const DISAGREEMENTS = [
  {
    what: 'renamed in Maker since',
    change: (env, id) => inMaker(env.org, 'PATCH', `/systemforms(${id})`, { name: 'Ops Overview (old)' }),
    message: (id) => new RegExp(`dashboard "${BOARD}": an earlier build created it as ${id} and stopped before adding it to solution '${SOLUTION}', and that dashboard is now named 'Ops Overview \\(old\\)'\\. Nothing was added to the solution or deleted\\. If it is this app's, rename it back to '${BOARD}' in Maker and run the build again: it is then added to the solution and reused\\. If it is not wanted, delete it in Maker and run the build again: that build holds '${BOARD}' and prints a --authorize relinquish:dashboard-create:… key that gives ${id} up; run the build with that key \\(it records the choice and stops\\), and the build after it creates '${BOARD}' afresh\\.`),
    restore: (env, id) => inMaker(env.org, 'PATCH', `/systemforms(${id})`, { name: BOARD }),
  },
  {
    what: 'no longer a dashboard (the id names a Main form now)',
    change: async (env, id) => {
      await inMaker(env.org, 'DELETE', `/systemforms(${id})`);
      await inMaker(env.org, 'POST', '/systemforms', { formid: id, name: BOARD, type: 2, objecttypecode: 'contact', formxml: '<form><tabs /></form>' });
    },
    message: (id) => new RegExp(`dashboard "${BOARD}": an earlier build recorded ${id} for it before it stopped, and that id now names a systemform of type 2, not a dashboard of the kind the build creates \\(type 0\\)\\. Nothing was added to the solution or deleted\\. Check the id, then remove the entry '${BOARD}' from .*dashboard-creation\\.[0-9a-f]{64}\\.json and run the build again\\.`),
  },
  {
    what: 'unreadable (the read of the id is refused)',
    change: (env, id) => { env.unreadable = env.add('GET', isRecordRead(id), refusedWith(403, '0x80040220', 'Principal user is missing prvReadSystemForm privilege.')); },
    message: (id) => new RegExp(`dashboard "${BOARD}": an earlier build created it as ${id} and stopped before adding it to solution '${SOLUTION}', and whether it still exists could not be read \\(.*prvReadSystemForm.*\\)\\. Nothing was added to the solution or deleted, and no second dashboard was created; run the build again\\.`),
    restore: (env) => env.unreadable.lift(),
  },
];

for (const { what, change, message, restore } of DISAGREEMENTS) {
  test(`the record names a dashboard ${what}: the next build adds nothing, deletes nothing, creates no second dashboard, keeps the record and stops with what to do${restore ? ' — and once that is done, it adds the dashboard' : ''}`, async () => {
    const env = environment();
    const id = await dieAtMembership(env, spec, { released: true });
    await change(env, id);
    const halted = await env.harness.measure(() => env.harness.build(spec()));
    assert.deepEqual(creates(env.org, halted.mark), [], 'no second dashboard is created');
    assert.deepEqual(memberships(env.org, halted.mark), [], 'nothing is added to the solution');
    assert.deepEqual(formDeletes(env.org, halted.mark), [], 'nothing is deleted');
    assert.ok(halted.error, 'the build stops');
    assert.match(halted.error.message, message(id));
    assert.deepEqual(recorded(env), { [BOARD]: { id } }, 'the record is kept');
    assert.deepEqual(halted.unexpected, []);
    assert.equal(isTransientHalt(halted.error), false, 'a person decides; the build does not run again on its own');
    if (!restore) return;
    await restore(env, id);
    const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build once it is settled');
    assert.equal(memberships(env.org, rerun.mark, id).length, 1);
    assert.deepEqual(boards(env.org), [id]);
    assert.deepEqual(members(env.org), [id]);
    assert.equal(recorded(env), null);
  });
}

// The renamed-row refusal's way out for an unwanted dashboard, followed: the delete leaves an id that create may still bring back, so the
// next build holds and asks for it to be given up, and only the build after that choice creates the dashboard afresh.
test('the renamed-row refusal says what deleting the row leads to: a hold that asks for the id to be given up, then a fresh create', async () => {
  const env = environment();
  const id = await dieAtMembership(env, spec, { released: true });
  await inMaker(env.org, 'PATCH', `/systemforms(${id})`, { name: 'Ops Overview (old)' });
  const halted = await env.harness.measure(() => env.harness.build(spec()));
  assert.match(halted.error.message, /delete it in Maker and run the build again: that build holds .* relinquish:dashboard-create:… key that gives (\S+) up/);
  await inMaker(env.org, 'DELETE', `/systemforms(${id})`);
  const held = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(held.error, 'the build after the delete holds');
  assert.deepEqual([...creates(env.org, held.mark), ...memberships(env.org, held.mark)], []);
  assert.ok(keyIn(held.error.message, 'relinquish').startsWith(`relinquish:dashboard-create:${id}/`), 'the key it prints gives that id up');
  assert.equal(decide(env, keyIn(held.error.message, 'relinquish')).ok, true);
  const fresh = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build after the choice');
  const [made] = creates(env.org, fresh.mark);
  assert.ok(made && made !== id, `'${BOARD}' is created afresh`);
});
test('the record names a dashboard the service still answers to, but its add to the solution is refused now: the build stops, deletes nothing, keeps the record — and the next run adds it', async () => {
  const env = environment();
  const id = await dieAtMembership(env, spec, { released: true });
  const refuse = env.add('POST', isDashboardMembership, refusedWith(403, '0x80040220', 'Principal user is missing prvWriteSolution privilege.'));
  const halted = await env.harness.measure(() => env.harness.build(spec()));
  refuse.lift();
  assert.ok(halted.error, 'the build stops');
  assert.deepEqual(creates(env.org, halted.mark), [], 'no second dashboard is created');
  assert.deepEqual(formDeletes(env.org, halted.mark), [], 'nothing is deleted: not on the record\'s word');
  assert.match(halted.error.message, new RegExp(`dashboard "${BOARD}" \\(${id}\\), which an earlier build created and stopped before adding to solution '${SOLUTION}', could not be added to it now \\(.*prvWriteSolution.*\\)\\. Nothing was deleted, and the record of it is kept: run the build again to add it\\.`));
  assert.equal(isTransientHalt(halted.error), false, 'a 403 is final: the build does not run again on its own');
  assert.deepEqual(boards(env.org), [id]);
  assert.deepEqual(recorded(env), { [BOARD]: { id } });
  const rerun = ran(await env.harness.measure(() => env.harness.build(spec())), 'the next build');
  assert.equal(memberships(env.org, rerun.mark, id).length, 1);
  assert.deepEqual(members(env.org), [id]);
  assert.equal(recorded(env), null);
});

test('both ids the record holds answer — the one the build sent and the one the service reported: the build cannot tell which it created, adds neither, deletes neither, and stops with a way out that deletes nothing', async () => {
  const env = environment();
  const reported = '0e0e0e0e-0000-4000-8000-00000000000e';
  const left = await releasedRekey(env, reported);
  assert.ok(left && left[BOARD] && left[BOARD].reportedId === reported, JSON.stringify(left));
  const sent = left[BOARD].id;
  // A dashboard of that name under the id the build sent, made in Maker since.
  await inMaker(env.org, 'POST', '/systemforms', { formid: sent, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  const halted = await env.harness.measure(() => env.harness.build(spec()));
  assert.ok(halted.error, 'the build stops');
  assert.deepEqual(creates(env.org, halted.mark), []);
  assert.deepEqual(memberships(env.org, halted.mark), []);
  assert.deepEqual(formDeletes(env.org, halted.mark), []);
  assert.match(halted.error.message, new RegExp(`dashboard "${BOARD}": an earlier build stopped after creating it, and both ids it recorded for it name a row now — ${sent}, the id its create was sent with, and ${reported}, the id the service reported for the dashboard it made — so it cannot tell on its own which one is this app's\\. Nothing was added to the solution or deleted\\. Do not delete either dashboard to settle this: the other one may be another app's\\. Check in Maker which one this app's build made \\(the service reported ${reported}\\), add that one to solution '${SOLUTION}' and publish it there, then remove the entry '${BOARD}' from .*dashboard-creation\\.[0-9a-f]{64}\\.json and run the build again: it then reuses the dashboard the solution holds and leaves the other as it is\\.`));
  assert.doesNotMatch(withoutPath(halted.error.message, env.harness.workspaceDir), /(?<!not )\bdelete\b/i, 'the way out asks for no dashboard to be deleted');
  assert.equal(isTransientHalt(halted.error), false);
  assert.deepEqual(recorded(env), left, 'the record is kept');
  assert.deepEqual(boards(env.org).sort(), [sent, reported].sort(), 'both rows are left as they are');
});

// After a re-keyed create, the id the SERVICE reported is the row the create made; the id the build sent was never seen to make anything. When
// the reported row is gone and only the sent id answers, that row's being there is no evidence it is this app's — another maker can have made it
// since — and adding it to the solution would give teardown the authority to delete it.
test('after a re-keyed create, only the id the service reported is the row the create made: when that row is gone and only the id the build sent answers, the next build adds nothing, deletes nothing, creates nothing, keeps the record and stops', async () => {
  const env = environment();
  const reported = '0f0f0f0f-0000-4000-8000-00000000000f';
  const left = await releasedRekey(env, reported);
  assert.ok(left && left[BOARD] && left[BOARD].reportedId === reported, JSON.stringify(left));
  const sent = left[BOARD].id;
  // Another maker's dashboard of the same name at the id the build sent, made in Maker since; and the dashboard the create made, deleted since.
  await inMaker(env.org, 'POST', '/systemforms', { formid: sent, name: BOARD, type: 0, formxml: '<form><tabs /></form>' });
  await inMaker(env.org, 'DELETE', `/systemforms(${reported})`);
  const before = env.org.contents()[`row systemforms ${sent}`];
  const halted = await env.harness.measure(() => env.harness.build(spec()));
  assert.deepEqual(memberships(env.org, halted.mark), [], 'the row at the id the build sent is never added to the solution');
  assert.deepEqual(creates(env.org, halted.mark), [], 'no dashboard is created');
  assert.deepEqual(formDeletes(env.org, halted.mark), [], 'nothing is deleted');
  assert.ok(halted.error, 'the build stops');
  assert.match(halted.error.message, new RegExp(`dashboard "${BOARD}": an earlier build stopped after creating it\\. Its create was sent as ${sent}, but the service reported the dashboard it made as ${reported}, which is gone now, and ${sent} names a row this build never saw its create make\\. Nothing was added to the solution or deleted, and no dashboard was created\\. That row is not known to be this app's: do not delete or change it on this build's account\\. Find out whose it is, then remove the entry '${BOARD}' from .*dashboard-creation\\.[0-9a-f]{64}\\.json and run the build again: it then finds the dashboard by name, as it does when nothing is recorded\\.`));
  assert.doesNotMatch(withoutPath(halted.error.message, env.harness.workspaceDir), /(?<!not )\bdelete\b/i, 'it asks for no dashboard to be deleted');
  assert.equal(isTransientHalt(halted.error), false, 'conflicting evidence is a person\'s to settle: the build does not run again on its own');
  assert.deepEqual(recorded(env), left, 'the record is kept');
  assert.deepEqual(members(env.org), []);
  assert.deepEqual(env.org.contents()[`row systemforms ${sent}`], before, 'the other row is as it was');
  assert.deepEqual(halted.unexpected, []);
});

test('the record is never teardown authority: a teardown while it names a dashboard outside the solution deletes only what the solution holds, and leaves the record as it was', async () => {
  const env = environment();
  const id = await dieAtMembership(env, spec, { released: true });
  const before = fs.readFileSync(recordFile(env));
  const teardown = ran(await env.harness.measure(() => env.harness.teardown(spec())), 'the teardown');
  assert.equal(teardown.value.result.ok, true, JSON.stringify(teardown.value.result.errors));
  assert.deepEqual(formDeletes(env.org, teardown.mark), [], 'the dashboard outside the solution is not deleted on the record\'s word');
  assert.deepEqual(boards(env.org), [id]);
  assert.deepEqual(fs.readFileSync(recordFile(env)), before, 'and the record is untouched');
});

// --- 4. a record the build cannot read or write ------------------------------------------------------------------------------------------------------------

// What an ordinary first build of the spec writes and reads (section 5 pins it): a build with a record it cannot use sends exactly this.
const FIRST_BUILD_WRITES = {
  'POST publishers': 1, 'POST solutions': 1,
  'POST systemforms': 1, // the dashboard
  'POST AddSolutionComponent': 4, // the dashboard, the app icon, the app and its site map
  'POST webresourceset': 2, // the generated app icon, and the solution's creation record, which a build that makes its app and no table writes once, whole
  // The dashboard's own publish (host/dashboard-plain-publication.js): its captions read blank in the window after the create, the
  // default model of the doubles; then the solution's, the app's and the site map's.
  'POST PublishXml': 4,
  'POST appmodules': 1, 'POST sitemaps': 1, 'POST AddAppComponents': 1, 'POST appmodules/appmoduleroles_association/$ref': 1, 'POST appsettings': 1,
};
// The retired SDK's 41, +4 for the dashboard's publication: its saved and published layers read before its publish and again after it.
// The compatibility layer remembers each table's EntitySetName for the SDK's lifetime, so none is asked twice (52 before it did).
// +2 over the bundled SDK that read 45: its dashboard fetch reads the row by id (`systemforms(<id>)?$select=formid`) before and after
// RetrieveUnpublished, so a row deleted between the two is told from one never made.
// -7: the collection names of platform tables are known, so none of them is asked (engine/transport/dataverse-shim.js KNOWN_SET_NAMES).
// +3 for the creation record: which organization this is, which these builds are not told, and that there is no record yet, before the app's create and at the end.
const FIRST_BUILD_READS = 43;
const UNCHANGED_REBUILD_WRITES = { 'PATCH sitemaps': 1, 'POST AddAppComponents': 1, 'POST PublishXml': 2 };
// The bundled SDK reads three more before an unchanged rebuild's app update re-adds the app's components (an unpublished update that
// adds components): the app row's token and, as it matches, the app's current layer and its components — then sends the action as
// before when every component is there. Writes are unchanged.
// Over the present SDK: -8 app and site map re-reads around the publish that it no longer makes (the app's and site map's token and current
// layer, and the site map component), from 95. Each EntitySetName is asked once for the SDK's lifetime (104 when it asked 17 again).
// +2 over the bundled SDK that read 87: the dashboard fetch's two reads of the row by id, as in a first build.
// -7 platform tables' collection names, as in a first build.
const UNCHANGED_REBUILD_READS = 82;

const BAD_RECORDS = [
  ['damaged', (file) => fs.writeFileSync(file, '{ "schemaVersion": 1, "dashboards": '), /could not be read/],
  ['a folder', (file) => fs.mkdirSync(file), /could not be read/],
  ['too large', (file) => fs.writeFileSync(file, JSON.stringify({ padding: 'x'.repeat((1 << 20) + 1) })), /could not be read/],
  ['linked from elsewhere (a hard link)', (file, env) => {
    const elsewhere = path.join(makeTempDir('dash-record-link-'), 'record.json');
    fs.writeFileSync(elsewhere, '{}');
    fs.linkSync(elsewhere, file);
  }, /could not be read/],
  // A record of the right shape, for this environment, app and solution, holding an entry the build never writes.
  ['holding an entry whose reported id is no id, beside a good one', (file, env) => plantRecord(file, env, { [BOARD]: { id: ID_A, reportedId: 'damaged' }, Sibling: { id: ID_B } }), /could not be read/],
  ['holding two entries Dataverse compares as one name', (file, env) => plantRecord(file, env, { [BOARD]: { id: ID_A }, 'OPS OVERVIEW ': { id: ID_B } }), /could not be read/],
];

for (const [what, plant, said] of BAD_RECORDS) {
  test(`a record that is ${what}: an ordinary first build is the one it was before there was a record, says so once, and leaves the file as it found it`, async (t) => {
    const env = environment();
    const file = recordFile(env);
    plant(file, env, t);
    const kind = fs.existsSync(file) ? (fs.lstatSync(file).isDirectory() ? 'folder' : fs.readFileSync(file)) : null;
    const built = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build');
    assert.equal(built.value.result.ok, true, JSON.stringify(built.value.result.errors));
    assert.deepEqual(built.writes, FIRST_BUILD_WRITES, 'what a first build always writes');
    assert.equal(built.reads, FIRST_BUILD_READS, 'and reads');
    const [only] = boards(env.org);
    assert.deepEqual(members(env.org), [only]);
    if (kind === 'folder') assert.ok(fs.lstatSync(file).isDirectory(), 'the folder is left where it was');
    else if (kind) {
      assert.equal(fs.existsSync(file), true, 'the file is left where it was');
      assert.deepEqual(fs.readFileSync(file), kind, 'the file is left exactly as it was');
    } else assert.equal(fs.existsSync(file), false, 'no record is left half-written');
    const about = built.value.warnings.filter((w) => /dashboard/i.test(w) && /record/i.test(w));
    assert.equal(about.length, 1, `one warning about the record: ${JSON.stringify(built.value.warnings)}`);
    assert.match(about[0], said);
    assert.ok(about[0].includes(file), 'it names the file');
  });
}

// The two shapes the writer never makes that look most like a record it does: a reported id equal to the id (observe() records only another
// id), and an entry with a key of its own (the writer writes `id` and `reportedId` only). Each makes the whole record unreadable, as a damaged
// file does: read directly, and under a first build over the real bundle, which is then the build it was with no record.
const UNWRITTEN_SHAPES = [
  ['a reported id equal to its id', (entry) => ({ ...entry, reportedId: entry.id })],
  ['a key the build does not write', (entry) => ({ ...entry, keptByHand: true })],
];

for (const [what, reshape] of UNWRITTEN_SHAPES) {
  test(`an entry with ${what} makes the whole record unreadable: said once, nothing read from it, note() and clear() leave its bytes intact, and a first build is the one it is with no record`, async () => {
    // Read directly, beside a good sibling.
    const dir = scratch();
    const first = open(dir);
    assert.equal(first.note(BOARD, ID_A), true);
    assert.equal(first.note('Sibling', ID_B), true, 'a good sibling');
    const file = records().dashboardCreationRecordPath(dir, ENV, APP, SOLUTION);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    record.dashboards[BOARD] = reshape(record.dashboards[BOARD]);
    const bytes = Buffer.from(`${JSON.stringify(record)}\n`);
    fs.writeFileSync(file, bytes);
    const warnings = [];
    const run = open(dir, { warn: (w) => warnings.push(w) });
    assert.equal(run.idsOf(BOARD), undefined, 'nothing is read from it');
    assert.equal(run.idsOf('Sibling'), undefined, 'not even the good sibling');
    assert.equal(run.note('Another', ID_C), false, 'note() does not write over it');
    assert.equal(run.observe('Sibling', ID_C), false, 'observe() does not either');
    assert.equal(run.clear('Sibling'), false, 'clear() does not delete it');
    assert.deepEqual(fs.readFileSync(file), bytes, 'its bytes are left intact');
    assert.equal(warnings.length, 1, `said once: ${JSON.stringify(warnings)}`);
    assert.match(warnings[0], /could not be read .*so this build finds dashboards by name, as before, and records none of its own/);

    // Under a first build: what a first build with no record sends — no read of a recorded id — one warning, and the file as it was.
    const env = environment();
    const planted = recordFile(env);
    plantRecord(planted, env, { [BOARD]: reshape({ id: ID_A }), Sibling: { id: ID_B } });
    const plantedBytes = fs.readFileSync(planted);
    const built = ran(await env.harness.measure(() => env.harness.build(spec())), 'the build');
    assert.equal(built.value.result.ok, true, JSON.stringify(built.value.result.errors));
    assert.deepEqual(built.writes, FIRST_BUILD_WRITES, 'what a first build always writes');
    assert.equal(built.reads, FIRST_BUILD_READS, 'and reads: no recorded id is read');
    assert.deepEqual(recordReads(env.org, built.mark, ID_A), [], 'the id the entry names is not read');
    const [only] = boards(env.org);
    assert.deepEqual(members(env.org), [only]);
    assert.equal(fs.existsSync(planted), true, 'the file is left where it was');
    assert.deepEqual(fs.readFileSync(planted), plantedBytes, 'the file is left exactly as it was');
    const about = built.value.warnings.filter((w) => /dashboard/i.test(w) && /record/i.test(w));
    assert.equal(about.length, 1, `one warning about the record: ${JSON.stringify(built.value.warnings)}`);
    assert.match(about[0], /could not be read/);
  });
}

// --- 5. what is unchanged --------------------------------------------------------------------------------------------------------------------------------------

test('an ordinary first build and an unchanged rebuild send exactly what they sent before, read no recorded id, and leave no record behind', async () => {
  const env = environment();
  const first = ran(await env.harness.measure(() => env.harness.build(spec())), 'the first build');
  assert.equal(first.value.result.ok, true, JSON.stringify(first.value.result.errors));
  assert.deepEqual(first.writes, FIRST_BUILD_WRITES);
  assert.equal(first.reads, FIRST_BUILD_READS);
  const [id] = boards(env.org);
  assert.deepEqual(members(env.org), [id]);
  assert.deepEqual(recordFiles(env), [], 'a dashboard proven in its solution leaves no record');
  const again = ran(await env.harness.measure(() => env.harness.build(spec())), 'the rebuild');
  assert.equal(again.value.result.ok, true, JSON.stringify(again.value.result.errors));
  assert.deepEqual(again.writes, UNCHANGED_REBUILD_WRITES);
  assert.equal(again.reads, UNCHANGED_REBUILD_READS);
  assert.deepEqual(recordReads(env.org, again.mark, id), [], 'no recorded id is read');
  assert.deepEqual(recordFiles(env), []);
});
