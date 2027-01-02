'use strict'; // @test area=features layer=root kind=behaviour
// A grant on a table the build did not create in THIS run needs the maker's exact approval key (`--authorize grant:role:…`), for a
// persona role and a `roleGrants` role alike. Without every key it needs, an apply sends no write at all and leaves the workspace's files
// as they were (access the role already holds is not a new grant: role-grant-held.test.js): the admission that decides it only reads, and runs before the build opens the workspace (engine/build/apply-run.js,
// engine/build/grant-admission.js). These run the real vendored SDK over the stateful fake environment (helpers/fake-lifecycle-org.js),
// as a maker's apply runs it (helpers/lifecycle-harness.js), and one runs the writer directly, as a caller that skipped admission would.
// The rebuild with every key is role-grant-approval-keyed.test.js; a create this run could not confirm is role-grant-lost-create.test.js.
// The harness replays the apply's composition; the same refusals through the command's own entry (runApplyCommand), with the no-write
// oracle over the environment, the root's socket and the folder, are grant-apply-entry.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');
const { setRoleAccess } = require('../helpers/role-access.js');

const runSdkBuild = inOwnFolder(runSdkBuildInPlace);
const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const [PLANNER_PROJECT, PLANNER_TASK, BASIC_TAG] = KITCHEN_SINK_GRANT_KEYS;

// Every file under a folder with its bytes: what a later run trusts (manifest, snapshots, receipts, caches), compared whole, so a file
// created or removed fails as well as one rewritten.
function filesOf(dir) {
  const out = {};
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}

// A built kitchen-sink app: its first build created every table it grants on, so it needed no key (role-grant-approval-keyed.test.js
// holds that first build's grants too). An administrator has since taken from both roles what the build gave them, so a rebuild would
// grant all of it anew, on tables that now exist.
async function builtApp(prefix) {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir(prefix));
  const spec = kitchenSinkSpec();
  const first = await harness.build(spec);
  assert.equal(first.result.ok, true, `the first build creates its tables, so it needs no key: ${JSON.stringify(first.result.errors || first.result.error)}`);
  await setRoleAccess(org, 'Kitchen Planner');
  await setRoleAccess(org, 'Basic User');
  return { org, harness, spec };
}

// A rebuild, measured: what it answered, every request it sent, and the workspace's files before and after.
// The refusals below share one built app: each asserts it sent no write and changed no file, so the next starts from the app as built.
let shared;
const refusedApp = () => (shared ||= builtApp('grant-refused-'));

async function rebuild({ org, harness, spec }, authorize) {
  const before = filesOf(harness.appDir);
  const mark = org.mark();
  const { result } = await harness.build(spec, { authorize });
  const sent = org.since(mark);
  return { result, sent, writes: sent.filter((r) => r.method !== 'GET'), before, after: filesOf(harness.appDir) };
}

test('a rebuild without the keys it needs sends no write, changes no workspace file, and prints every key it needs verbatim', async () => {
  const run = await rebuild(await refusedApp(), []);
  assert.equal(run.result.ok, false);
  assert.equal(run.result.code, REFUSED);
  for (const key of KITCHEN_SINK_GRANT_KEYS) assert.ok(run.result.error.includes(`--authorize ${key}`), `the refusal names ${key}:\n${run.result.error}`);
  assert.match(run.result.error, /No Dataverse changes were sent; trusted workspace state was not changed/);
  assert.deepEqual(run.writes.map((r) => `${r.method} ${r.path}`), [], 'not one write of any kind');
  assert.ok(run.sent.some((r) => /^\/roles\?/.test(r.path)) && run.sent.some((r) => /^\/EntityDefinitions\(LogicalName='contoso_project'\)\?.*MetadataId/.test(r.path)), 'the admission read the roles and the tables it decides on');
  assert.deepEqual(run.after, run.before, 'no file of the app folder or its workspace was written, created or removed');
});

test('one key of three approves its grant only: the rebuild is still refused whole, with the other two keys printed', async () => {
  const run = await rebuild(await refusedApp(), [PLANNER_PROJECT]);
  assert.equal(run.result.code, REFUSED);
  assert.ok(run.result.error.includes(`--authorize ${PLANNER_TASK}`) && run.result.error.includes(`--authorize ${BASIC_TAG}`));
  assert.ok(!run.result.error.includes(`--authorize ${PLANNER_PROJECT}`), 'the approved key is not asked for again');
  assert.deepEqual(run.writes.map((r) => `${r.method} ${r.path}`), []);
  assert.deepEqual(run.after, run.before);
});

test('a key that differs from the one the grant needs in its depth, role or table approves nothing', async () => {
  const app = await refusedApp();
  for (const near of [
    PLANNER_TASK.replace('read=user', 'read=businessUnit'),
    PLANNER_TASK.replace('kitchen%20planner', 'kitchen%20cook'),
    BASIC_TAG.replace('contoso_tag', 'contoso_task'),
    BASIC_TAG.replace('@root', ''),
  ]) {
    const run = await rebuild(app, [PLANNER_PROJECT, near, ...(near.includes('contoso_tag') || near.includes('basic') ? [PLANNER_TASK] : [BASIC_TAG])].filter((k, i, a) => a.indexOf(k) === i));
    assert.equal(run.result.code, REFUSED, `${near} approves nothing`);
    assert.deepEqual(run.writes.map((r) => `${r.method} ${r.path}`), [], `${near}: no write`);
  }
});

test('a grant on a table declared existing:true needs its key before any create, even on the first build', async () => {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('grant-existing-'));
  const spec = kitchenSinkSpec();
  spec.entities = spec.entities.map((e) => (e.schemaName === 'contoso_tag' ? { ...e, existing: true } : e));
  const mark = org.mark();
  const { result } = await harness.build(spec);
  assert.equal(result.code, REFUSED);
  assert.ok(result.error.includes(`--authorize ${BASIC_TAG}`), result.error);
  assert.deepEqual(org.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), [], 'nothing is created first');
});

// The writer itself refuses an apply that grants when it is handed no verdict the admission minted: a caller that skipped the admission
// (or forged its verdict) is stopped at the writer's entry, before its attempt is set up and before any request.
function personaSpec() {
  return {
    solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
    app: { name: 'GA App', description: 'd' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' } }],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  };
}

// Every method the writer calls on the SDK, by name: an SDK call is how the writer sends, so none may happen before the refusal.
function countedSdk() {
  const { sdk } = makeSimpleMockSdk();
  const calls = [];
  const counted = new Proxy(sdk, { get: (target, key, receiver) => { const v = Reflect.get(target, key, receiver); return typeof v === 'function' ? (...a) => { calls.push(String(key)); return v.apply(target, a); } : v; } });
  return { sdk: counted, calls };
}

// The ambient entry belongs to no invocation that admitted anything, so it refuses such an apply before the body runs; the writer's own
// backstop is reached through the replay harness's body route (helpers/grant-admission-for-test.js replayBody), whose invocation admitted
// nothing either.
test('the writer refuses an apply that grants without an authentic verdict, before any SDK call; one that grants nothing is let through', async () => {
  const { replayBody } = require('../helpers/grant-admission-for-test.js');
  for (const grantAdmission of [undefined, { admitted: true }, Object.freeze({ ok: true, grants: [] })]) {
    const { sdk, calls } = countedSdk();
    const opts = { sdk, provisionSdk: sdk, apply: true, publish: false, ...(grantAdmission ? { grantAdmission } : {}) };
    await assert.rejects(runSdkBuild(personaSpec(), opts), (e) => e.code === REFUSED && /admitted only by the apply command or the native build/.test(e.message));
    await assert.rejects(inOwnFolder(replayBody())(personaSpec(), opts), (e) => e.code === REFUSED && /were not admitted/.test(e.message));
    assert.deepEqual(calls, [], 'no SDK call was made');
  }
  const { sdk, calls } = countedSdk();
  const { personas, ...free } = personaSpec();
  const res = await runSdkBuild(free, { sdk, provisionSdk: sdk, apply: true, publish: false, phases: ['solution'] }).catch((e) => e);
  assert.notEqual(res && res.code, REFUSED, 'a build that grants nothing needs no verdict');
  assert.ok(calls.length > 0, 'and it runs');
});

// --- every declared source of a persona's privileges needs its key, whatever its role and assignment ---------------------------------
// The writer over the real SDK and the stateful fake (helpers/direct-writer-route.js), admitted first as the apply admits it: a refused
// apply sends no write at all — no role create, privilege replacement, membership, solution or app association.

const SDK_MARK = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';
const TEAM = 'aaaaaaaa-0000-4000-8000-00000000000a';
const DISPATCHER = 'eeeeeeee-0000-4000-8000-00000000000e';
const tableOf = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
const baseSpec = (extra = {}) => ({
  solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
  app: { name: 'GA App', description: 'd' },
  entities: [tableOf('new_ticket', 'Ticket')],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  ...extra,
});
const seedRole = (org, roleid, name, extra = {}) => org.seedRow('roles', { roleid, name, description: SDK_MARK, _businessunitid_value: org.IDS.businessUnit, _parentrootroleid_value: roleid, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user, ...extra });
// new_ticket made by an earlier run; this run makes new_made and grants on both.
async function ticketBuilt(options) {
  const r = directWriterRoute(options);
  r.org.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  const made = await r.apply(baseSpec(), { phases: ['solution', 'data-model'] });
  assert.equal(made.result && made.result.ok, true, JSON.stringify(made.error || made.refusal || made.result));
  return r;
}
const SECURITY = ['solution', 'data-model', 'app-shell', 'security'];
const DISPATCHER_TICKET = 'grant:role:dispatcher@root/new_ticket/read=user';
const SOURCES = {
  // The job alone grants on the table this run did not create.
  'its job': () => ({ jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }),
  // The job grants only on the table this run makes; additionalPrivileges alone grants on the other.
  'its additionalPrivileges': () => ({ jobs: [{ name: 'Assign', privileges: [{ entity: 'new_made', access: ['read'] }] }], additionalPrivileges: [{ entity: 'new_ticket', access: ['read'] }] }),
};
for (const [source, privileges] of Object.entries(SOURCES)) {
  for (const reusable of [false, true]) {
    for (const assignTo of [undefined, { teams: [TEAM] }]) {
      const what = `a ${reusable ? 'reusable' : 'new'} persona role ${assignTo ? 'assigned to a team' : 'assigned to no one'} whose grant comes from ${source}`;
      test(`${what}: without its key the apply is refused with the key printed and sends no write; with it the replacement is sent`, async () => {
        const r = await ticketBuilt();
        if (reusable) seedRole(r.org, DISPATCHER, 'Dispatcher');
        const spec = baseSpec({ entities: [tableOf('new_ticket', 'Ticket'), tableOf('new_made', 'Made')], personas: [{ persona: 'Dispatcher', ...privileges(), ...(assignTo ? { assignTo } : {}) }] });
        const refused = await r.apply(spec, { phases: SECURITY, emit: () => {}, warn: () => {} });
        assert.ok(refused.refusal, JSON.stringify(refused.error || refused.result));
        assert.equal(refused.refusal.code, REFUSED);
        assert.ok(refused.refusal.message.includes(`--authorize ${DISPATCHER_TICKET}`), refused.refusal.message);
        assert.deepEqual(writesOf(refused.sent), [], 'not one write of any kind');
        const keyed = await r.apply(spec, { phases: SECURITY, authorize: [DISPATCHER_TICKET], emit: () => {}, warn: () => {} });
        assert.equal(keyed.result && keyed.result.ok, true, String((keyed.error && keyed.error.message) || (keyed.refusal && keyed.refusal.message) || JSON.stringify(keyed.result)));
        assert.equal(writesOf(keyed.sent).filter((w) => /ReplacePrivilegesRole$/.test(w)).length, 1);
        assert.equal(writesOf(keyed.sent).filter((w) => /teamroles_association/.test(w)).length, assignTo ? 1 : 0);
      });
    }
  }
}

// --- a grant the build can make, followed by one whose role it cannot: the guard refuses before any write ---------------------------
// The first grant is valid and keyed; a later target that is unresolved, ambiguous, unreadable, another persona's, in a business unit
// that does not exist, or a persona role this tooling did not make (another maker's, or managed) stops the apply before it sends anything.

const PM = '33333333-3333-3333-3333-333333333333';
const PM_TICKET = 'grant:role:pm@root/new_ticket/read=user';
const pmGrant = { role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'] }] };
const OTHER_USER = '99999999-0000-4000-8000-000000000001';
const ELSEWHERE = '99999999-0000-4000-8000-000000000002';
const SECOND = {
  'a role no one made': { grants: [{ role: 'Nobody', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], code: 'role-grant-unresolved' },
  'a name two roles share': { seed: (org) => { seedRole(org, '55555555-0000-4000-8000-000000000001', 'Twin', { description: null }); seedRole(org, '55555555-0000-4000-8000-000000000002', 'Twin', { description: null }); }, grants: [{ role: 'Twin', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], code: 'role-grant-unresolved' },
  'a role in a business unit that does not exist': { grants: [{ role: 'PM', businessUnitId: ELSEWHERE, privileges: [{ entity: 'new_ticket', access: ['read'] }] }], code: 'role-grant-unresolved' },
  'the role of a persona the spec also declares': { seed: (org) => seedRole(org, DISPATCHER, 'Dispatcher'), grants: [{ roleId: DISPATCHER, privileges: [{ entity: 'new_ticket', access: ['read'] }] }], personas: true, code: 'role-grant-persona-overlap' },
  'a persona role another maker made': { seed: (org) => seedRole(org, DISPATCHER, 'Dispatcher', { _createdby_value: OTHER_USER }), personas: true, code: 'security-role-failed' },
  'a persona role another maker last changed': { seed: (org) => seedRole(org, DISPATCHER, 'Dispatcher', { _modifiedby_value: OTHER_USER }), personas: true, code: 'security-role-failed' },
  // The role list answers one page and says more exist: "exactly one" is not proved by it.
  'a role whose lookup is incomplete': { transport: (request) => async (req) => (req.method === 'GET' && /\/roles\?/.test(req.url) && /Later/.test(decodeURIComponent(req.url))
    ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [], '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/roles?$skiptoken=1` }) }
    : request(req)), grants: [{ role: 'Later', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], code: 'role-grant-unresolved' },
  'a managed persona role': { seed: (org) => seedRole(org, DISPATCHER, 'Dispatcher', { ismanaged: true }), personas: true, code: 'security-role-failed' },
};
for (const [what, { seed, transport, grants = [], personas, code }] of Object.entries(SECOND)) {
  test(`a keyed grant followed by ${what}: refused with that guard before any write`, async () => {
    const r = await ticketBuilt(transport ? { transport } : undefined);
    seedRole(r.org, PM, 'PM', { description: null });
    if (seed) seed(r.org);
    const spec = baseSpec({ roleGrants: [pmGrant, ...grants], ...(personas ? { personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }] } : {}) });
    // The guards decide before any key is looked at, so the keys of the valid grants are enough to show that no key gets past them.
    const run = await r.apply(spec, { phases: ['security'], authorize: [PM_TICKET, DISPATCHER_TICKET], emit: () => {}, warn: () => {} });
    const halt = run.refusal || run.error || (run.result && !run.result.ok ? run.result : undefined);
    assert.ok(halt, 'the apply does not succeed');
    assert.equal(halt.code, code, String(halt.message || halt.error));
    assert.deepEqual(writesOf(run.sent), [], 'not one write of any kind, the keyed grant\'s included');
  });
}
