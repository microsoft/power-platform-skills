'use strict'; // @test area=features layer=root kind=behaviour
// What a build says of a role that was there before it: who holds a role it gives more rights to, a role no finished build of this app left, and the rights it takes out. Measured live
// before (2.32.0): none of it was said. Words alone: what is asked for approval, and what is written, is role-grant-held.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');
const { setRoleAccess, roleAccess, privilegeIdOf } = require('../helpers/role-access.js');
const { holdersPath, isHoldersPath, readHolders, approvalLine, givenLine } = require('../../../../../../plugins/model-apps/engine/features/security/role-holders.js');

const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');

const PM = '33333333-3333-3333-3333-333333333333';
const id = (n) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
const appSpec = (change = () => {}) => {
  const spec = {
    solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
    app: { name: 'GA App', description: 'd' },
    entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'write'], scope: 'businessUnit' }, { entity: 'new_note', access: ['read'] }] }] }],
    roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'businessUnit' }] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  };
  change(spec);
  return spec;
};
const WIDER = (s) => { s.personas[0].jobs[0].privileges[1].access.push('delete'); };
const WIDER_KEY = 'grant:role:dispatcher@root/new_note/read=user,delete=user';
const COUNTS = /\/(systemusers|teams)\?.*_association\/any\(/;

/** The app as its first build left it. `state.answer`, once set, may rewrite an answer of a later run. */
async function built(spec = appSpec()) {
  const state = {};
  const r = directWriterRoute({ transport: (request) => async (req) => { const res = await request(req); return (state.answer && await state.answer(req, res)) || res; } });
  r.org.seedRow('roles', { roleid: PM, name: 'PM', description: null, _businessunitid_value: r.org.IDS.businessUnit, _parentrootroleid_value: PM, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: r.org.IDS.user, _modifiedby_value: r.org.IDS.user });
  const run = async (s, options = {}) => {
    const said = [];
    const out = await r.apply(s, { phases: ['solution', 'data-model', 'app-shell', 'security'], emit: () => {}, warn: (line) => said.push(line), ...options });
    return { ...out, said };
  };
  const first = await run(spec);
  assert.equal(first.result && first.result.ok, true, String((first.error || {}).message));
  assert.deepEqual(first.said, [], 'a first build says nothing of this');
  return { org: r.org, run, state };
}
const roleOf = (org, name = 'Dispatcher') => org.find('roles', (x) => x.name === name)[0];
const counts = (run) => run.sent.filter((r) => COUNTS.test(decodeURIComponent(r.path))).map((r) => decodeURIComponent(r.path).split('?')[0]);
const succeeded = (run) => assert.equal(run.result && run.result.ok, true, String((run.error || run.refusal || {}).message));
/** People and teams given the role by hand. The service keeps a copy of it in each business unit below; `below` of the people hold that one. */
async function giveTo(org, roleid, { people = 0, teams = 0, below = 0 }) {
  const copy = id(900);
  if (below) org.seedRow('roles', { ...org.rowsOf('roles').get(roleid).data, roleid: copy, _businessunitid_value: id(901), _parentrootroleid_value: roleid, _parentroleid_value: roleid });
  const link = async (set, nav, holder, role) => {
    const res = await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/${set}(${holder})/${nav}/$ref`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.id': `${org.origin}/api/data/v9.2/roles(${role})` }) });
    assert.ok(res.statusCode < 300, res.body);
  };
  for (let n = 1; n <= people; n += 1) { org.seedRow('systemusers', { systemuserid: id(n), fullname: `User ${n}`, domainname: `user${n}@contoso.com`, _businessunitid_value: org.IDS.businessUnit }); await link('systemusers', 'systemuserroles_association', id(n), n <= below ? copy : roleid); }
  for (let n = 1; n <= teams; n += 1) { org.seedRow('teams', { teamid: id(100 + n), name: `Team ${n}`, _businessunitid_value: org.IDS.businessUnit }); await link('teams', 'teamroles_association', id(100 + n), roleid); }
}

test('a role that gets more rights: the approval and the build say how many people and teams hold it, those of a business unit below included', async () => {
  const { org, run } = await built();
  await giveTo(org, roleOf(org).roleid, { people: 3, teams: 1, below: 1 });
  const asked = await run(appSpec(WIDER));
  assert.deepEqual(writesOf(asked.sent), []);
  assert.match(asked.refusal.message, /\nPersona role 'Dispatcher' is there already, and 3 people and 1 team hold it: this gives them the access too, and everyone in such a team\.\n/);
  assert.match(asked.refusal.message.split('\n').pop(), /^Once you approve every grant above/, 'the keys stay last');
  assert.deepEqual(counts(asked), ['/systemusers', '/teams']);
  const keyed = await run(appSpec(WIDER), { authorize: [WIDER_KEY] });
  succeeded(keyed);
  assert.deepEqual(keyed.said, ["This build gives persona role 'Dispatcher' more rights: delete on new_note (user). Held by 3 people and 1 team, who get them too."]);
  const { heldBy, rightsAdded, rightsRemoved } = keyed.result.created.roles.Dispatcher;
  assert.deepEqual([heldBy, rightsAdded, rightsRemoved], [{ people: 3, teams: 1 }, ['delete on new_note (user)'], undefined]);
  assert.deepEqual(counts(keyed), ['/systemusers', '/teams']);
  const order = keyed.sent.map((r) => `${r.method} ${decodeURIComponent(r.path)}`);
  assert.ok(order.findIndex((r) => COUNTS.test(r)) < order.findIndex((r) => /ReplacePrivilegesRole$/.test(r)), 'asked before the rights are given');
});

test('an unchanged rebuild asks for no count and says nothing, whoever holds its roles', async () => {
  const { org, run } = await built();
  await giveTo(org, roleOf(org).roleid, { people: 2 });
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual([counts(again), again.said, again.sent.filter((r) => /^\/(privileges|solutioncomponents)\?/.test(r.path) && /20 and objectid|privilegeid eq/.test(decodeURIComponent(r.path)) && /objectid eq/.test(decodeURIComponent(r.path))).length], [[], [], 0]);
  assert.deepEqual(Object.keys(again.result.created.roles.Dispatcher).filter((key) => /rights|heldBy|takenOver/.test(key)), []);
});

test('a role of somebody else that is given more rights is counted in the same way; held by nobody, the build itself says nothing', async () => {
  const more = (s) => { s.roleGrants[0].privileges[0].scope = 'organization'; };
  const key = 'grant:role:pm@root/new_ticket/read=organization';
  const { org, run } = await built();
  assert.match((await run(appSpec(more))).refusal.message, /\nRole 'PM' is there already\. Nobody holds it now\.\n/);
  await giveTo(org, PM, { people: 1 });
  assert.match((await run(appSpec(more))).refusal.message, /\nRole 'PM' is there already, and 1 person holds it: this gives them the access too\.\n/);
  const keyed = await run(appSpec(more), { authorize: [key] });
  succeeded(keyed);
  assert.deepEqual(keyed.said, ["This build gives role 'PM' more rights: read on new_ticket (organization). Held by 1 person, who gets them too."]);
  assert.deepEqual(keyed.result.created.roleGrants[PM].heldBy, { people: 1, teams: 0 });
});

test('a count that cannot be read is said as that, and the build goes on', async () => {
  const { org, run, state } = await built();
  await giveTo(org, roleOf(org).roleid, { people: 2 });
  state.answer = (req, res) => (COUNTS.test(decodeURIComponent(req.url)) && req.url.includes('/teams?') ? { ...res, statusCode: 403, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) } : undefined);
  assert.match((await run(appSpec(WIDER))).refusal.message, /\nPersona role 'Dispatcher' is there already\. How many people and teams hold it could not be read\./);
  const keyed = await run(appSpec(WIDER), { authorize: [WIDER_KEY] });
  succeeded(keyed);
  assert.match(keyed.said.join('\n'), /^This build gives persona role 'Dispatcher' more rights: .* could not be read\. Whoever does gets them too\.$/);
  assert.deepEqual(keyed.result.created.roles.Dispatcher.heldBy, { people: 2, teams: null });
  assert.equal(roleAccess(org, 'Dispatcher', ['new_note'])['new_note/delete'], 1);
});

// A copy made in the maker portal by the same account: same name, same description, in no solution.
async function copied(org, held) {
  const { roleid, ...row } = roleOf(org);
  for (const [key, r] of [...org.rowsOf('roleprivilegescollection')]) if (r.data.roleid === roleid) org.rowsOf('roleprivilegescollection').delete(key);
  org.rowsOf('roles').delete(roleid);
  org.seedRow('roles', { ...row, roleid: id(500), _parentrootroleid_value: id(500) });
  await setRoleAccess(org, 'Dispatcher', held);
}
const WHOLE = [['new_ticket', 'read', 'Local'], ['new_ticket', 'write', 'Local'], ['new_note', 'read', 'Basic'], ['appmodule', 'read', 'Global']];
test('a role made another way, with the description and by this account, is named as taken over: in the approval, and in the build that does it', async () => {
  const { org, run } = await built();
  await copied(org, []);
  const asked = await run(appSpec());
  assert.match(asked.refusal.message, /\nPersona role 'Dispatcher' was there before this run\..* not in the solution 'GA'.*\. If you approve, the build takes it over: it gets the rights of the App Spec and loses all others\.\n/);
  const keyed = await run(appSpec(), { authorize: ['grant:role:dispatcher@root/new_ticket/read=businessUnit,write=businessUnit', 'grant:role:dispatcher@root/new_note/read=user'] });
  succeeded(keyed);
  assert.match(keyed.said.join('\n'), /Persona role 'Dispatcher' was there before this run\..* This build took it over/);
  assert.equal(keyed.result.created.roles.Dispatcher.takenOver, true);
  // Of the app's own from then on.
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(again.said, []);
});

test('such a role that holds everything already needs no approval and is named all the same, with no request for it', async () => {
  const { org, run } = await built();
  const unchanged = await run(appSpec());
  await copied(org, WHOLE);
  const taken = await run(appSpec());
  succeeded(taken);
  assert.equal(taken.said.length, 1);
  assert.match(taken.said[0], /This build took it over/);
  const reads = (one) => one.sent.filter((r) => r.method === 'GET').map((r) => r.path.split('?')[0].replace(/\([^)]*\)/, '()'));
  const known = reads(unchanged);
  assert.deepEqual(reads(taken).filter((path) => { const at = known.indexOf(path); if (at < 0) return true; known.splice(at, 1); return false; }), []);
});

test('a role that is there before the app\'s first build, with the description and by this account, is named as well', async () => {
  const r = directWriterRoute();
  r.org.seedRow('roles', { roleid: id(500), name: 'Dispatcher', description: SDK_ROLE_MARKER, _businessunitid_value: r.org.IDS.businessUnit, _parentrootroleid_value: id(500), _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: r.org.IDS.user, _modifiedby_value: r.org.IDS.user });
  const spec = appSpec((s) => { s.roleGrants = []; s.entities[1].existing = true; s.personas[0].jobs[0].privileges = [{ entity: 'contact', access: ['read'] }]; s.entities.push({ schemaName: 'contact', existing: true, primaryAttribute: { schemaName: 'fullname' } }); });
  const { refusal, error } = await r.apply(spec, { phases: ['solution', 'data-model', 'app-shell', 'security'], emit: () => {}, warn: () => {} });
  assert.match(String((refusal || error).message), /\nPersona role 'Dispatcher' was there before this run\..* not in the solution 'GA'/);
});

test('a role in a solution that could not be read is not called taken over', async () => {
  const { org, run, state } = await built();
  await copied(org, []);
  state.answer = (req, res) => (/\/solutioncomponents\?/.test(req.url) ? { ...res, statusCode: 403, body: '{}' } : undefined);
  const asked = await run(appSpec());
  assert.match(asked.refusal.message, /is there already/);
  assert.doesNotMatch(asked.refusal.message, /takes it over|not in the solution/);
});

test('rights added to the role by hand, which the build takes out, are named, those of other tables too', async () => {
  const { org, run } = await built();
  await setRoleAccess(org, 'Dispatcher', [...WHOLE, ['new_note', 'delete', 'Global'], ['contact', 'read', 'Global']].filter(([t]) => org.metadata.tables.has(t)));
  org.seedRow('roleprivilegescollection', { roleid: roleOf(org).roleid, privilegeid: org.metadata.tables.get('role') ? privilegeIdOf(org, 'role', 'read') : id(700), privilegedepthmask: 8 });
  const again = await run(appSpec());
  succeeded(again);
  assert.equal(again.said.length, 1, again.said.join('\n'));
  assert.match(again.said[0], /^This build took rights out of persona role 'Dispatcher' that the App Spec does not give it: .*prvDeletenew_note/i);
  assert.ok(again.result.created.roles.Dispatcher.rightsRemoved.some((name) => /prvDeletenew_note/i.test(name)));
  assert.deepEqual(roleAccess(org, 'Dispatcher', ['new_note']), { 'new_note/read': 1 });
  assert.deepEqual(counts(again), [], 'nothing was given, so nobody is counted');
});

test('names that cannot be read: no right is said to be gone that the service may have kept, and the others are counted', async () => {
  const { org, run, state } = await built();
  state.answer = (req, res) => (/\/privileges\?/.test(req.url) ? { ...res, statusCode: 403, body: '{}' } : undefined);
  const same = await run(appSpec());
  succeeded(same);
  assert.deepEqual(same.said, [], 'it holds its set and what the service keeps in every role');
  for (const n of [701, 702]) org.seedRow('roleprivilegescollection', { roleid: roleOf(org).roleid, privilegeid: id(n), privilegedepthmask: 1 });
  const more = await run(appSpec());
  succeeded(more);
  assert.match(more.said.join('\n'), /^This build took rights out of persona role 'Dispatcher' .*: at least \d+ whose names could not be read\./);
});

test('a right made narrower is named with both depths, from what the build read already', async () => {
  const { org, run } = await built();
  const again = await run(appSpec((s) => { s.personas[0].jobs[0].privileges[0].scope = 'user'; }));
  succeeded(again);
  assert.match(again.said.join(), /prvReadnew_ticket \(Local, now Basic\)/i);
  assert.ok(again.sent.filter((r) => /^\/privileges\?/.test(r.path)).every((r) => !decodeURIComponent(r.path).includes(privilegeIdOf(org, 'new_ticket', 'read'))), 'only what the service keeps in every role is asked for by name');
});

test('a role that is not there: deleted or renamed', async () => {
  const { org, run } = await built();
  org.rowsOf('roles').get(roleOf(org).roleid).data.name = 'Renamed';
  const { message } = (await run(appSpec())).refusal;
  assert.match(message, /If an earlier build made it, it was deleted or renamed since; .* A renamed role keeps its rights and the people who hold it\./);
  assert.deepEqual(counts(await run(appSpec())), [], 'a role to be made is held by nobody');
});

test('the count: its address, and what an answer says', async () => {
  const path = holdersPath('people', PM);
  assert.equal(decodeURIComponent(path), `systemusers?$select=systemuserid&$filter=systemuserroles_association/any(r:r/_parentrootroleid_value eq ${PM})&$count=true`);
  assert.ok(isHoldersPath(path) && isHoldersPath(holdersPath('teams', PM)) && !isHoldersPath('systemusers?$select=systemuserid'));
  const over = (data, status = 200) => readHolders(async () => ({ status, data }), PM);
  assert.deepEqual(await over({ '@odata.count': 5000, value: [{}] }), { people: 5000, teams: 5000 });
  for (const data of [{ value: [] }, { '@odata.count': '3', value: [] }, { '@odata.count': 0, value: [{}] }, null]) assert.deepEqual(await over(data), { people: null, teams: null });
  assert.match(approvalLine('Role X', { people: 5000, teams: 0 }), /5000 or more people hold it/);
  assert.match(givenLine('role X', null, { people: 2, teams: 0 }), /could not be read, so these may be more\. Held by 2 people/);
});
