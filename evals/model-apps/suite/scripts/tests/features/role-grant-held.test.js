'use strict'; // @test area=features layer=root kind=behaviour
// Access a role already holds is not a new grant. A rebuild whose roles still hold what the spec declares needs no approval key and sends
// no privilege request; what is new or wider on a table that was there before needs its key, and only a role read whole, by its own id,
// counts as holding anything. The decision is made from reads (engine/build/grant-standing.js grantStanding), and the write boundary reads
// the role again immediately before the request (engine/build/writer/grant-boundary.js), so a role changed in between is not granted
// anything on the strength of the first reading. The real vendored SDK runs over the stateful fake environment
// (helpers/direct-writer-route.js); the same through the command's own entry is grant-apply-entry.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');
const { setRoleAccess, roleAccess, privilegeIdOf } = require('../helpers/role-access.js');
const { SERVICE_ROLE_PRIVILEGES } = require('../helpers/fake-lifecycle-org.js');
const { holdsExactly } = require('../../../../../../plugins/model-apps/engine/build/grant-standing.js');

const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const TEAM = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PM = '33333333-3333-3333-3333-333333333333';
const BUILD = ['solution', 'data-model', 'app-shell', 'security'];
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });

// A persona on both tables, assigned to a team, and a grant on a role someone else made.
function appSpec(change = () => {}) {
  const spec = {
    solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
    app: { name: 'GA App', description: 'd' },
    entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'write'], scope: 'businessUnit' }, { entity: 'new_note', access: ['read'] }] }], assignTo: { teams: [TEAM] } }],
    roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'businessUnit' }] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  };
  change(spec);
  return spec;
}
const TICKET_KEY = 'grant:role:dispatcher@root/new_ticket/read=businessUnit,write=businessUnit';
const NOTE_KEY = 'grant:role:dispatcher@root/new_note/read=user';
const PM_KEY = 'grant:role:pm@root/new_ticket/read=businessUnit';
const DISPATCHER_HOLDS = [['new_ticket', 'read', 'Local'], ['new_ticket', 'write', 'Local'], ['new_note', 'read', 'Basic'], ['appmodule', 'read', 'Global']];

const seedRole = (org, roleid, name, bu = org.IDS.businessUnit) => org.seedRow('roles', { roleid, name, description: null, _businessunitid_value: bu, _parentrootroleid_value: roleid, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user });
// The app as its first build left it. `state.answer`, once set, may rewrite an answer of a later run.
async function built(spec = appSpec()) {
  const state = {};
  const r = directWriterRoute({ transport: (request) => async (req) => { const res = await request(req); return (state.answer && await state.answer(req, res)) || res; } });
  r.org.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  seedRole(r.org, PM, 'PM');
  const quiet = { emit: () => {}, warn: () => {} };
  const run = (s, options = {}) => r.apply(s, { phases: BUILD, ...quiet, ...options });
  const first = await run(spec);
  assert.equal(first.result && first.result.ok, true, said(first));
  return { org: r.org, run, state };
}
const said = (run) => String((run.refusal && run.refusal.message) || (run.error && run.error.message) || (run.result && JSON.stringify(run.result.errors || run.result.error)));
const privilegeWrites = (run) => run.sent.filter((r) => r.method === 'POST' && /PrivilegesRole$/.test(r.path));
const keysIn = (text) => [...new Set([...text.matchAll(/--authorize (\S+)/g)].map((m) => m[1]))];
function refusedWith(run, keys) {
  assert.ok(run.refusal, `the build was let through: ${said(run)}`);
  assert.equal(run.refusal.code, REFUSED);
  assert.deepEqual(keysIn(run.refusal.message), keys);
  assert.deepEqual(writesOf(run.sent), [], 'not one write of any kind');
}
const succeeded = (run) => assert.equal(run.result && run.result.ok, true, said(run));
// The read of what one role holds: GET roleprivilegescollection?$select=roleid,privilegeid,privilegedepthmask&$filter=roleid eq <id>
const isRoleRead = (req, roleid) => req.method === 'GET' && /\/roleprivilegescollection\?/.test(req.url) && decodeURIComponent(req.url).includes(roleid);
const dispatcherId = (org) => org.find('roles', (x) => x.name === 'Dispatcher')[0].roleid;
const serviceRow = (org, name) => [...org.rowsOf('roleprivilegescollection')].find(([, row]) => row.data.roleid === dispatcherId(org) && row.data.privilegeid === SERVICE_ROLE_PRIVILEGES.find((p) => p.name === name).id);

// The reads several tables, or several personas, share (engine/build/grant-tables.js readTablesFacts, grant-admission.js readSameNameRoles).
const SHARED_TABLES = /\/EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&/;
const SHARED_ROLES = /\/roles\?.*name eq 'Dispatcher'.*name eq 'Planner'/;
const rowsOf = (res, change) => { const body = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...body, value: change(body.value) }) }; };

test('an unchanged rebuild needs no key and sends no privilege request; the membership, the solution and the app association are as before', async () => {
  const { org, run } = await built();
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  const role = dispatcherId(org);
  assert.ok(again.sent.some((r) => r.method === 'GET' && r.path.startsWith(`/teams(${TEAM})/teamroles_association`)), 'the membership is still checked');
  assert.ok(again.sent.some((r) => r.method === 'POST' && /appmoduleroles_association\/\$ref$/.test(r.path) && JSON.stringify(r.body).includes(role)), 'the app is still made available to the role');
  // Nothing would reach further than it does, so which other tables each privilege applies to is not asked.
  assert.deepEqual(again.sent.filter((r) => /^\/EntityDefinitions\?\$select=LogicalName,Privileges$/.test(r.path)), []);
  assert.equal(again.sent.filter((r) => /^\/roleprivilegescollection\?/.test(r.path)).length, 4, 'each role is read at admission and again before its request');
});

// The platform keeps four privileges in every role, at organization depth, whatever a replacement names (helpers/fake-lifecycle-org.js
// SERVICE_ROLE_PRIVILEGES). Only exactly those, told by their names, are passed over when a role is compared with its persona's set. Admission asks for the names, to see whether a right would be
// taken out of the role (build/role-takeover.js), and the last check before the write asks again only for those it did not get.
const NAMES = /\/privileges\?/;
const seedHeld = (org, name, mask) => org.seedRow('roleprivilegescollection', { roleid: dispatcherId(org), privilegeid: SERVICE_ROLE_PRIVILEGES.find((p) => p.name === name).id, privilegedepthmask: mask });
for (const [what, before, answer, asked] of [
  ['holds one more that the platform does not keep', (org) => { org.rowsOf('roleprivilegescollection').delete(serviceRow(org, 'prvReadSharePointData')[0]); seedHeld(org, 'prvReadPluginType', 8); }, undefined, 1],
  ['holds five beside its set', (org) => seedHeld(org, 'prvReadPluginType', 8), undefined, 1],
  ['holds one of the four at another depth', (org) => { serviceRow(org, 'prvReadSharePointData')[1].data.privilegedepthmask = 1; }, undefined, 0],
  ['has names that cannot be read', () => {}, (req, res) => ({ ...res, statusCode: 403, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) }), 2],
  ['has a name left out of the answer', () => {}, (req, res) => rowsOf(res, (rows) => rows.slice(1)), 2],
]) {
  test(`a role that ${what} is replaced, as any role that holds something else`, async () => {
    const { org, run, state } = await built();
    before(org);
    let names = 0;
    state.answer = (req, res) => (NAMES.test(req.url) ? (names += 1, answer && answer(req, res)) : undefined);
    const again = await run(appSpec());
    succeeded(again);
    assert.deepEqual(privilegeWrites(again).map((w) => w.path), [`/roles(${dispatcherId(org)})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`]);
    assert.equal(names, asked);
    assert.ok(again.sent.some((r) => r.method === 'GET' && SHARED_TABLES.test(r.path)), 'the tables are read again before a replacement leaves');
  });
}

test('the names not read for one role are asked for once more for the next: only the first of two unchanged roles is replaced', async () => {
  const two = appSpec((s) => s.personas.push({ persona: 'Planner', jobs: [{ name: 'Plan', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }));
  const { org, run, state } = await built(two);
  let names = 0;
  state.answer = (req, res) => (NAMES.test(req.url) && (names += 1) <= 3 ? { ...res, statusCode: 403, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) } : undefined);
  const again = await run(two);
  succeeded(again);
  assert.deepEqual(privilegeWrites(again).map((w) => w.path), [`/roles(${dispatcherId(org)})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`]);
  assert.equal(names, 4, 'for each of the two at admission, and for each right before its request');
});

test('what the platform keeps in a role is compared as anything else once the set names it, and is never asked for of a role read in part', async () => {
  const [a, b] = SERVICE_ROLE_PRIVILEGES;
  const read = async () => ({ status: 200, data: { value: [a, b].map((p) => ({ privilegeid: p.id, name: p.name })) } });
  const live = new Map([['t', 'Basic'], [a.id, 'Global'], [b.id, 'Global']]);
  assert.equal(await holdsExactly(read, new Map([['t', 'Basic']]), live), true);
  const none = async () => { throw new Error('asked for names'); };
  assert.equal(await holdsExactly(none, new Map([['t', 'Basic'], [a.id, 'Basic']]), live), false, 'wanted at another depth than it is held at');
  assert.equal(await holdsExactly(none, new Map([['t', 'Basic']]), null), false);
  assert.equal(await holdsExactly(none, new Map([['t', 'Basic'], [a.id, 'Global'], [b.id, 'Global']]), live), true);
});

test('a rebuild still assigns the role to a team the spec now names, with no key: assigning is not a privilege grant', async () => {
  const other = 'bbbbbbbb-0000-4000-8000-00000000000b';
  const { org, run } = await built();
  org.seedRow('teams', { teamid: other, name: 'Team B', _businessunitid_value: org.IDS.businessUnit });
  const again = await run(appSpec((s) => s.personas[0].assignTo.teams.push(other)));
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  assert.ok(writesOf(again.sent).includes(`POST /teams(${other})/teamroles_association/$ref`));
});

for (const [what, change, now] of [
  ['drops an access', (s) => { s.personas[0].jobs[0].privileges[0].access = ['read']; }, { 'new_ticket/read': 2, 'new_note/read': 1 }],
  ['narrows a depth', (s) => { s.personas[0].jobs[0].privileges[0].scope = 'user'; }, { 'new_ticket/read': 1, 'new_ticket/write': 1, 'new_note/read': 1 }],
]) {
  test(`a persona that only ${what} needs no key: its role is replaced once, as declared`, async () => {
    const { org, run } = await built();
    const again = await run(appSpec(change));
    succeeded(again);
    assert.deepEqual(privilegeWrites(again).map((w) => w.path), [`/roles(${dispatcherId(org)})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`]);
    assert.deepEqual(roleAccess(org, 'Dispatcher', ['new_ticket', 'new_note']), now);
  });
}

test('a persona whose app access is turned on needs no key: the app read the build adds is not a declared grant', async () => {
  const without = (s) => { s.personas[0].appAccess = false; };
  const { org, run } = await built(appSpec(without));
  assert.deepEqual(roleAccess(org, 'Dispatcher', ['appmodule']), {});
  succeeded(await run(appSpec()));
  assert.deepEqual(roleAccess(org, 'Dispatcher', ['appmodule']), { 'appmodule/read': 8 });
});

for (const [what, change, key] of [
  ['a persona given one more access', (s) => { s.personas[0].jobs[0].privileges[1].access.push('delete'); }, 'grant:role:dispatcher@root/new_note/read=user,delete=user'],
  ['a persona given a deeper read', (s) => { s.personas[0].jobs[0].privileges[1].scope = 'organization'; }, 'grant:role:dispatcher@root/new_note/read=organization'],
  ['a role grant given a deeper read', (s) => { s.roleGrants[0].privileges[0].scope = 'organization'; }, 'grant:role:pm@root/new_ticket/read=organization'],
  ['a role grant on another table', (s) => { s.roleGrants[0].privileges.push({ entity: 'new_note', access: ['read'] }); }, 'grant:role:pm@root/new_note/read=user'],
]) {
  test(`${what}: refused with that key alone and no write; with it the build succeeds`, async () => {
    const { run } = await built();
    refusedWith(await run(appSpec(change)), [key]);
    const keyed = await run(appSpec(change), { authorize: [key] });
    succeeded(keyed);
    assert.equal(privilegeWrites(keyed).length, 1, 'only the role that gains something is written');
  });
}

test('a role that holds the access deeper than declared keeps its depth: nothing is sent', async () => {
  const { org, run } = await built();
  await setRoleAccess(org, 'PM', [['new_ticket', 'read', 'Global']]);
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  assert.deepEqual(roleAccess(org, 'PM', ['new_ticket']), { 'new_ticket/read': 8 });
});

test('of an approved role grant the role holds in part, only what it lacks is sent', async () => {
  const { org, run } = await built();
  await setRoleAccess(org, 'PM', [['new_ticket', 'read', 'Global']]);
  const wider = appSpec((s) => { s.roleGrants[0].privileges[0].access = ['read', 'write']; });
  const key = 'grant:role:pm@root/new_ticket/read=businessUnit,write=businessUnit';
  refusedWith(await run(wider), [key]);
  const keyed = await run(wider, { authorize: [key] });
  succeeded(keyed);
  assert.deepEqual(privilegeWrites(keyed).map((w) => w.body), [{ Privileges: [{ Depth: 'Local', PrivilegeId: privilegeIdOf(org, 'new_ticket', 'write') }] }]);
});

test('the same access held by a role of that name in another business unit is not this role\'s', async () => {
  const elsewhere = '99999999-0000-4000-8000-000000000002';
  const { org, run } = await built();
  await setRoleAccess(org, 'PM');
  seedRole(org, '44444444-4444-4444-4444-444444444444', 'PM', elsewhere);
  org.seedRow('roleprivilegescollection', { roleid: '44444444-4444-4444-4444-444444444444', privilegeid: privilegeIdOf(org, 'new_ticket', 'read'), privilegedepthmask: 8 });
  refusedWith(await run(appSpec()), [PM_KEY]);
});

// One Dataverse privilege can apply to two tables, as account's and customeraddress's do. A build that grants it anew is refused, since
// it would reach the table nobody approved; a role that holds it already reaches both tables today.
test('a held privilege that also applies to another table needs no key and is not refused', async () => {
  const { org, run } = await built();
  const t = org.metadata.tables;
  const ticketWrite = t.get('new_ticket').Privileges.find((p) => p.PrivilegeType === 'Write');
  t.get('new_note').Privileges = t.get('new_note').Privileges.map((p) => (p.PrivilegeType === 'Write' ? ticketWrite : p));
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  const narrowed = await run(appSpec((s) => { s.personas[0].jobs[0].privileges[1] = { entity: 'new_ticket', access: ['read'], scope: 'businessUnit' }; }));
  succeeded(narrowed);
  assert.equal(privilegeWrites(narrowed).length, 1, 'a removal on the same role is not refused for it either');
});

// --- a role that was not read whole holds nothing this build can rely on ------------------------------------------------------------

const json = (res, change) => ({ ...res, body: JSON.stringify(change(JSON.parse(res.body))) });
const isLater = (req) => /skiptoken/.test(req.url);
// The whole answer cut in two, the second page behind `link(req)` (a link that asks the same question, unless told otherwise), each page
// with what `first` and `last` add to it.
// The second page is served to whatever the link asks, with the rest of the role's own rows, so only the link or the counts are at fault.
const twoPages = ({ link = (req) => `${req.url}&$skiptoken=p2`, first = {}, last = {} } = {}) => {
  let all;
  return (req, res) => {
    if (isLater(req)) return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: all.slice(1), ...last }) };
    all = JSON.parse(res.body).value;
    return json(res, () => ({ value: all.slice(0, 1), ...first, '@odata.nextLink': link(req) }));
  };
};
// Ids that would be the wanted one with every brace or space taken out, and are not it.
const MALFORMED = {
  'with braces inside it': (id) => `${id.slice(0, 8)}{${id.slice(8)}}`,
  'with a pair of braces inside it': (id) => `${id.slice(0, 9)}{${id.slice(9, 13)}}${id.slice(13)}`,
  'in two pairs of braces': (id) => `{{${id}}}`,
  'with one brace': (id) => `{${id}`,
  'with a space before it': (id) => ` ${id}`,
};
const UNREADABLE = {
  'is refused': (req, res) => ({ ...res, statusCode: 403, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) }),
  'says more records exist': (req, res) => json(res, (b) => ({ ...b, '@Microsoft.Dynamics.CRM.morerecords': true })),
  'links to a page of something else': (req, res) => json(res, (b) => ({ ...b, '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/roles?$skiptoken=2` })),
  'links back to itself': (req, res) => json(res, (b) => ({ ...b, '@odata.nextLink': req.url })),
  'links to the same rows with another role in the filter': twoPages({ link: (req) => `${req.url.replace(/roleid%20eq%20[0-9a-f-]+/, `roleid%20eq%20${PM}`)}&$skiptoken=p2` }),
  'links to a page with no filter': twoPages({ link: (req) => `${req.url.replace(/&(\$|%24)filter=[^&]+/, '')}&$skiptoken=p2` }),
  'links to a page that asks one thing more': twoPages({ link: (req) => `${req.url}&$top=1&$skiptoken=p2` }),
  'counts more rows on its first page than the pages hold': twoPages({ first: { '@odata.count': 99 } }),
  'says on its first page that no more records exist, and links to more': twoPages({ first: { '@Microsoft.Dynamics.CRM.morerecords': false } }),
  'says on its first page both that more records exist and that none do': twoPages({ first: { '@Microsoft.Dynamics.CRM.morerecords': true, 'value@Microsoft.Dynamics.CRM.MoreRecords': false } }),
  'says so in the other order and another spelling': twoPages({ first: { 'microsoft.dynamics.crm.morerecords': false, '@Microsoft.Dynamics.CRM.MoreRecords': true } }),
  'has a row of another role': (req, res) => json(res, (b) => ({ ...b, value: b.value.map((row, i) => (i === 0 ? { ...row, roleid: PM } : row)) })),
  'has a row that names no role': (req, res) => json(res, (b) => ({ ...b, value: b.value.map(({ roleid, ...row }) => row) })),
  'lists one privilege twice': (req, res) => json(res, (b) => ({ ...b, value: [...b.value, b.value[0]] })),
  'has a row with no privilege id': (req, res) => json(res, (b) => ({ ...b, value: [...b.value, { roleid: b.value[0].roleid, privilegedepthmask: 8 }] })),
  ...Object.fromEntries(Object.entries(MALFORMED).map(([what, of]) => [`gives a privilege id ${what}`, (req, res) => json(res, (b) => ({ ...b, value: b.value.map((row, i) => (i === 0 ? { ...row, privilegeid: of(row.privilegeid) } : row)) }))])),
  'gives one privilege at two depths': (req, res) => json(res, (b) => ({ ...b, value: [...b.value, { ...b.value[0], privilegedepthmask: b.value[0].privilegedepthmask === 8 ? 1 : 8 }] })),
};
for (const [how, answer] of Object.entries(UNREADABLE)) {
  test(`a role whose privilege read ${how} matches nothing: its grants need their keys, and with them they are sent whole`, async () => {
    const { org, run, state } = await built();
    const role = dispatcherId(org);
    state.answer = (req, res) => (isRoleRead(req, role) || isLater(req) ? answer(req, res) : undefined);
    const refused = await run(appSpec());
    refusedWith(refused, [TICKET_KEY, NOTE_KEY]);
    assert.match(refused.refusal.message, /could not be read completely, so this build cannot tell whether the access is new: Persona role 'Dispatcher'\./);
    const keyed = await run(appSpec(), { authorize: [TICKET_KEY, NOTE_KEY] });
    succeeded(keyed);
    assert.deepEqual(privilegeWrites(keyed).map((w) => w.path), [`/roles(${role})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`]);
  });
}

test('a privilege id in one pair of braces around it is that id', async () => {
  const { org, run, state } = await built();
  const role = dispatcherId(org);
  state.answer = (req, res) => (isRoleRead(req, role) ? json(res, (b) => ({ ...b, value: b.value.map((row) => ({ ...row, privilegeid: `{${row.privilegeid.toUpperCase()}}` })) })) : undefined);
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
});

test('a table that lists a malformed privilege id is not taken as listing the one the role holds', async () => {
  const { run, state } = await built();
  state.answer = (req, res) => (/EntityDefinitions\(LogicalName='new_note'\)/.test(decodeURIComponent(req.url))
    ? json(res, (b) => ({ ...b, Privileges: (b.Privileges || []).map((p) => (p.PrivilegeType === 'Read' ? { ...p, PrivilegeId: MALFORMED['with braces inside it'](p.PrivilegeId) } : p)) })) : undefined);
  const refused = await run(appSpec());
  refusedWith(refused, [NOTE_KEY]);
  assert.match(refused.refusal.message, /^Could not be checked, .*: Persona role 'Dispatcher' \(new_note\)\. /m);
});

test('the same two pages, linked by the same question and counted alike, are the whole role: no key is needed', async () => {
  const { org, run, state } = await built();
  const role = dispatcherId(org);
  const count = org.find('roleprivilegescollection', (r) => r.roleid === role).length;
  const answer = twoPages({ first: { '@odata.count': count, '@Microsoft.Dynamics.CRM.morerecords': true }, last: { '@odata.count': count, '@Microsoft.Dynamics.CRM.morerecords': false } });
  state.answer = (req, res) => (isRoleRead(req, role) || isLater(req) ? answer(req, res) : undefined);
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
});

// The hole this closes: the first page is this role's, its link leads to a role that holds what this one lost.
test('access another role holds, reached through a page link, is not taken as this role\'s', async () => {
  const { org, run, state } = await built();
  const role = dispatcherId(org);
  const whole = org.find('roleprivilegescollection', (r) => r.roleid === role).map((r) => ({ ...r }));
  const note = privilegeIdOf(org, 'new_note', 'read').toLowerCase();
  await setRoleAccess(org, 'Dispatcher', DISPATCHER_HOLDS.filter(([t]) => t !== 'new_note'));
  state.answer = (req, res) => {
    if (isLater(req)) return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: whole.filter((r) => r.privilegeid.toLowerCase() === note).map(({ privilegeid, privilegedepthmask }) => ({ roleid: PM, privilegeid, privilegedepthmask })) }) };
    return isRoleRead(req, role) ? json(res, (b) => ({ ...b, '@odata.nextLink': `${req.url.replace(/roleid%20eq%20[0-9a-f-]+/, `roleid%20eq%20${PM}`)}&$skiptoken=p2` })) : undefined;
  };
  refusedWith(await run(appSpec()), [NOTE_KEY, TICKET_KEY].sort().reverse());
});

// The column is a bitmask of 1, 2, 4 and 8; 16 is another kind of depth, and 24 carries it beside organization depth.
for (const mask of [0, -1, 16, 24, 2.5, '8', null]) test(`a depth of ${JSON.stringify(mask)} holds nothing, for its own privilege alone`, async () => {
  const { org, run, state } = await built();
  const note = privilegeIdOf(org, 'new_note', 'read').toLowerCase();
  const role = dispatcherId(org);
  state.answer = (req, res) => (isRoleRead(req, role) ? json(res, (b) => ({ ...b, value: b.value.map((row) => (row.privilegeid.toLowerCase() === note ? { ...row, privilegedepthmask: mask } : row)) })) : undefined);
  const refused = await run(appSpec());
  refusedWith(refused, [NOTE_KEY]);
  assert.match(refused.refusal.message, /^Could not be checked, .*: Persona role 'Dispatcher' \(new_note\)\. /m);
  assert.doesNotMatch(refused.refusal.message, /Does not hold/);
});

test('a role whose privileges come in several pages is read to the last one', async () => {
  const { org, run, state } = await built();
  const role = dispatcherId(org);
  let pages = 0;
  state.answer = (req, res) => {
    if (!isRoleRead(req, role)) return undefined;
    pages += 1;
    const at = Number((/\$skiptoken=p(\d+)$/.exec(decodeURIComponent(req.url)) || [])[1] || 0);
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.count': rows.length, '@Microsoft.Dynamics.CRM.morerecords': at + 1 < rows.length, value: [rows[at]], ...(at + 1 < rows.length ? { '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.0/roleprivilegescollection?$select=roleid,privilegeid,privilegedepthmask&$filter=roleid eq ${role}&$skiptoken=p${at + 1}` } : {}) }) };
  };
  const rows = org.find('roleprivilegescollection', (x) => x.roleid === role).map(({ roleid, privilegeid, privilegedepthmask }) => ({ roleid, privilegeid, privilegedepthmask }));
  const again = await run(appSpec());
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  assert.equal(pages, rows.length * 2, 'every page, at admission and before the request');
});

// --- what a maker is told when an earlier build's access is asked for again -------------------------------------------------------------

const flagsIn = (text) => /run the same command again with these flags added: (.+)$/m.exec(text)[1].split(' ').filter((x) => x !== '--authorize');
const GONE = /^Not in this environment now, so it holds none of this access: Persona role 'Dispatcher' \(new_ticket, new_note\)\. /m;
for (const [what, before, says, keys] of [
  ['the persona\'s role was deleted', async ({ org }) => { await org.request({ url: `${org.origin}/api/data/v9.2/roles(${dispatcherId(org)})`, method: 'DELETE', headers: {} }); }, GONE, [TICKET_KEY, NOTE_KEY]],
  ['the persona\'s role was stripped', ({ org }) => setRoleAccess(org, 'Dispatcher'), /^Does not hold this access now, whatever an earlier build gave it: Persona role 'Dispatcher' \(new_ticket, new_note\)\.$/m, [TICKET_KEY, NOTE_KEY]],
  ['the role grant\'s role was stripped', ({ org }) => setRoleAccess(org, 'PM'), /^Does not hold this access now, whatever an earlier build gave it: Role 'PM' \(new_ticket\)\.$/m, [PM_KEY]],
]) {
  test(`${what}: the refusal says what the role holds now and gives the flags to add, and with exactly those the build succeeds`, async () => {
    const app = await built();
    await before(app);
    const refused = await app.run(appSpec());
    refusedWith(refused, keys);
    assert.match(refused.refusal.message, says);
    assert.deepEqual(flagsIn(refused.refusal.message), keys);
    succeeded(await app.run(appSpec(), { authorize: flagsIn(refused.refusal.message) }));
  });
}

test('a table that does not answer: its access is said to be unchecked, never missing, and what the role does lack is said beside it', async () => {
  const { org, run, state } = await built();
  // Its own definition does not answer, and the read several tables share answers without it.
  state.answer = (req, res) => {
    const url = decodeURIComponent(req.url);
    if (/EntityDefinitions\(LogicalName='new_note'\)/.test(url)) return { ...res, statusCode: 503, body: '' };
    return SHARED_TABLES.test(url) ? rowsOf(res, (rows) => rows.filter((row) => row.LogicalName !== 'new_note')) : undefined;
  };
  const refused = await run(appSpec());
  refusedWith(refused, [NOTE_KEY]);
  assert.match(refused.refusal.message, /^Could not be checked, so this build cannot tell whether the access is new: Persona role 'Dispatcher' \(new_note\)\. /m);
  assert.doesNotMatch(refused.refusal.message, /Does not hold/);
  await setRoleAccess(org, 'Dispatcher');
  const both = await run(appSpec());
  assert.match(both.refusal.message, /^Does not hold this access now, .*: Persona role 'Dispatcher' \(new_ticket\)\.$/m);
  assert.match(both.refusal.message, /^Could not be checked, .*: Persona role 'Dispatcher' \(new_note\)\. /m);
});

// What a role holds is compared with the privileges a table's definition lists, so a shared answer that does not show them whole may
// neither take a held access for a new one nor a new one for held: the table's own definition decides.
// Without a key the tables are read by name as soon as a role is there, so these runs give one, for access that is held as well (KEYED).
const KEYED = { authorize: [NOTE_KEY] };
const ticketRow = (change) => (rows) => rows.map((row) => (row.LogicalName === 'new_ticket' ? { ...row, ...change(row) } : row));
const SHORT = {
  'leaves the table out': (rows) => rows.filter((row) => row.LogicalName !== 'new_ticket'),
  'says its privileges go on elsewhere': ticketRow(() => ({ 'Privileges@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/next' })),
  'lists an entry that is no privilege': ticketRow((row) => ({ Privileges: [...row.Privileges, null] })),
  'gives a depth flag that is no boolean': ticketRow((row) => ({ Privileges: row.Privileges.map((p) => ({ ...p, CanBeLocal: 'true' })) })),
  // The role holds the note's read, so a ticket row that named it as its own would make the ticket's access look held.
  'lists another table\'s privileges, one of them twice': (rows) => { const note = rows.find((row) => row.LogicalName === 'new_note'); return ticketRow(() => ({ Privileges: [...note.Privileges, note.Privileges[0]] }))(rows); },
};
for (const [how, change] of Object.entries(SHORT)) {
  test(`a shared read of the tables that ${how}: held access still needs no key, and access the role lacks still needs its own`, async () => {
    const { org, run, state } = await built();
    let shared = 0;
    state.answer = (req, res) => (SHARED_TABLES.test(decodeURIComponent(req.url)) ? (shared += 1, rowsOf(res, change)) : undefined);
    const again = await run(appSpec(), KEYED);
    succeeded(again);
    assert.deepEqual(privilegeWrites(again), []);
    // A list that is not whole says nothing of any table: each is then read by name at admission, and a role that holds it all is not compared again.
    assert.ok(shared >= (how.includes('elsewhere') ? 1 : 2), 'read at admission and before the persona\'s request');
    await setRoleAccess(org, 'Dispatcher', DISPATCHER_HOLDS.filter(([t]) => t !== 'new_ticket'));
    refusedWith(await run(appSpec(), KEYED), [TICKET_KEY]);
  });
}

// Both tables read at one depth, so that the note's read, which the role holds, would do for the ticket's if it were taken for it.
const bothRead = (s) => { s.personas[0].jobs[0].privileges = [{ entity: 'new_ticket', access: ['read'] }, { entity: 'new_note', access: ['read'] }]; s.roleGrants = []; };
const TICKET_READ_KEY = 'grant:role:dispatcher@root/new_ticket/read=user';
const readOf = (rows, name) => rows.find((row) => row.LogicalName === name).Privileges.find((p) => p.PrivilegeType === 'Read');
const FOREIGN = '77777777-0000-4000-8000-000000000007'; // a privilege of a table no grant names, which the role holds
const TAKEN_FOR_HELD = {
  'lists two reads of the table, a held one of another table first': (rows) => ticketRow((row) => ({ Privileges: [{ ...readOf(rows, 'new_ticket'), PrivilegeId: FOREIGN }, ...row.Privileges] }))(rows),
  'lists a read that is named for another table': (rows) => ticketRow((row) => ({ Privileges: row.Privileges.map((p) => (p.PrivilegeType === 'Read' ? readOf(rows, 'new_note') : p)) }))(rows),
  'gives the table\'s read the id of another table\'s': (rows) => ticketRow((row) => ({ Privileges: row.Privileges.map((p) => (p.PrivilegeType === 'Read' ? { ...p, PrivilegeId: readOf(rows, 'new_note').PrivilegeId } : p)) }))(rows),
};
for (const [how, change] of Object.entries(TAKEN_FOR_HELD)) {
  test(`a shared read of the tables that ${how}: a table's read the role lost is not taken for held`, async () => {
    const { org, run, state } = await built(appSpec(bothRead));
    await setRoleAccess(org, 'Dispatcher', [['new_note', 'read', 'Basic'], ['appmodule', 'read', 'Global']]);
    org.seedRow('roleprivilegescollection', { roleid: dispatcherId(org), privilegeid: FOREIGN, privilegedepthmask: 8 });
    state.answer = (req, res) => (SHARED_TABLES.test(decodeURIComponent(req.url)) ? rowsOf(res, change) : undefined);
    refusedWith(await run(appSpec(bothRead), KEYED), [TICKET_READ_KEY]);
    succeeded(await run(appSpec(bothRead), { authorize: [TICKET_READ_KEY] }));
    assert.deepEqual(roleAccess(org, 'Dispatcher', ['new_ticket']), { 'new_ticket/read': 1 });
  });
}

// Each is refused by what the shared read says and allowed by what the table, or the role, says itself.
const PLANNER = (s) => s.personas.push({ persona: 'Planner', jobs: [{ name: 'Plan', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] });
const once = (change) => { let n = 0; return (rows) => ((n += 1) === 1 ? change(rows) : rows); };
for (const [how, shared, change] of [
  ['the tables, at admission alone, that gives two of them one id', SHARED_TABLES, once((rows) => ticketRow(() => ({ MetadataId: rows.find((row) => row.LogicalName === 'new_note').MetadataId }))(rows))],
  ['the tables that forbids a depth the table allows', SHARED_TABLES, ticketRow((row) => ({ Privileges: row.Privileges.map((p) => ({ ...p, CanBeLocal: false })) }))],
  ['the tables that gives a table\'s privileges ids nothing else has', SHARED_TABLES, ticketRow((row) => ({ Privileges: row.Privileges.map((p, i) => ({ ...p, PrivilegeId: `88888888-0000-4000-8000-${String(i).padStart(12, '0')}` })) }))],
  ['the personas\' roles that leaves one out', SHARED_ROLES, (rows) => rows.filter((row) => row.name !== 'Planner')],
  ['the personas\' roles that gives two of them one id', SHARED_ROLES, (rows) => rows.map((row) => ({ ...row, roleid: rows[0].roleid }))],
  ['the personas\' roles that says someone else made one', SHARED_ROLES, (rows) => rows.map((row) => (row.name === 'Planner' ? { ...row, _createdby_value: PM } : row))],
]) {
  test(`a shared read of ${how}: the rebuild needs no key and sends nothing`, async () => {
    const { run, state } = await built(appSpec(PLANNER));
    let hits = 0;
    state.answer = (req, res) => (shared.test(decodeURIComponent(req.url)) ? (hits += 1, rowsOf(res, change)) : undefined);
    const again = await run(appSpec(PLANNER), KEYED);
    succeeded(again);
    assert.deepEqual(privilegeWrites(again), []);
    assert.ok(hits > 0, 'the shared read was rewritten');
  });
}

test('a shared read of the personas\' roles that leaves one out, its key given: the role is still the one that is there', async () => {
  const { org, run, state } = await built(appSpec(PLANNER));
  await setRoleAccess(org, 'Planner');
  state.answer = (req, res) => (SHARED_ROLES.test(decodeURIComponent(req.url)) ? rowsOf(res, (rows) => rows.filter((row) => row.name !== 'Planner')) : undefined);
  succeeded(await run(appSpec(PLANNER), { authorize: ['grant:role:planner@root/new_ticket/read=user'] }));
  assert.deepEqual(roleAccess(org, 'Planner', ['new_ticket']), { 'new_ticket/read': 1 });
});

for (const [what, shared] of [['tables', SHARED_TABLES], ['personas\' roles', SHARED_ROLES]]) {
  test(`a shared read of the ${what} that gets no answer at all: the build goes on with the single reads`, async () => {
    const { run, state } = await built(appSpec(PLANNER));
    let lost = 0;
    state.answer = (req) => (shared.test(decodeURIComponent(req.url)) ? (lost += 1, { error: 'read ECONNRESET', code: 'ECONNRESET' }) : undefined);
    const again = await run(appSpec(PLANNER), KEYED);
    succeeded(again);
    assert.deepEqual(privilegeWrites(again), []);
    assert.ok(lost > 0);
  });
}

test('a shared read of the personas\' roles that is short of a field: each role is asked for alone, and what it holds needs no key', async () => {
  const two = appSpec((s) => s.personas.push({ persona: 'Planner', jobs: [{ name: 'Plan', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }));
  const { run, state } = await built(two);
  let alone = 0;
  state.answer = (req, res) => {
    const url = decodeURIComponent(req.url);
    if (SHARED_ROLES.test(url)) return rowsOf(res, (rows) => rows.map(({ roleid, ...row }) => row));
    if (/\/roles\?.*name eq '(Dispatcher|Planner)'/.test(url)) alone += 1;
    return undefined;
  };
  const again = await run(two);
  succeeded(again);
  assert.deepEqual(privilegeWrites(again), []);
  assert.ok(alone >= 2);
});

for (const [how, target] of [['by name', { role: 'PM' }], ['by id', { roleId: PM }]]) {
  test(`a role that roleGrants names ${how}, deleted while the build runs: the stop says to restore it or name another`, async () => {
    const named = appSpec((s) => { s.roleGrants[0] = { ...target, privileges: s.roleGrants[0].privileges }; });
    const { org, run, state } = await built(named);
    afterAdmission(state, PM, () => org.request({ url: `${org.origin}/api/data/v9.2/roles(${PM})`, method: 'DELETE', headers: {} }));
    const { error } = await run(named);
    assert.equal(error && error.code, 'role-grant-unresolved', String(error && error.message));
    assert.match(error.message, /If the role was deleted, restore it first or name another role/);
  });
}

test('a first build that stopped before it granted anything: the next one says the role is not there, and succeeds with the flags it gives', async () => {
  const r = directWriterRoute();
  r.org.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  seedRole(r.org, PM, 'PM');
  const run = (phases, authorize) => r.apply(appSpec(), { phases, authorize, emit: () => {}, warn: () => {} });
  succeeded(await run(['solution', 'data-model', 'app-shell']));
  const refused = await run(BUILD);
  refusedWith(refused, [TICKET_KEY, NOTE_KEY, PM_KEY]);
  assert.match(refused.refusal.message, GONE);
  succeeded(await run(BUILD, flagsIn(refused.refusal.message)));
});

for (const [how, target] of [['by name', { role: 'PM' }], ['by id', { roleId: PM }]]) {
  test(`a role that roleGrants names ${how} and someone deleted: the refusal says to restore it or name another, and offers no key`, async () => {
    const named = appSpec((s) => { s.roleGrants[0] = { ...target, privileges: s.roleGrants[0].privileges }; });
    const { org, run } = await built(named);
    await org.request({ url: `${org.origin}/api/data/v9.2/roles(${PM})`, method: 'DELETE', headers: {} });
    const { refusal, sent } = await run(named);
    assert.equal(refusal && refusal.code, 'role-grant-unresolved');
    assert.match(refusal.message, /If the role was deleted, restore it first or name another role/);
    assert.deepEqual(keysIn(refusal.message), []);
    assert.deepEqual(writesOf(sent), []);
  });
}

// --- a role changed after it was compared ---------------------------------------------------------------------------------------------

// Runs `change` once, after the admission's read of the role and before the boundary's.
function afterAdmission(state, roleid, change) {
  let reads = 0;
  state.answer = async (req, res) => {
    if (!isRoleRead(req, roleid)) return undefined;
    reads += 1;
    if (reads === 1) { await change(); return undefined; }
    return typeof change.then2 === 'function' ? change.then2(req, res) : undefined;
  };
}

for (const [who, roleName, holds, key] of [
  ['a persona\'s role', 'Dispatcher', DISPATCHER_HOLDS.filter(([t]) => t !== 'new_note'), NOTE_KEY],
  ['a role grant\'s role', 'PM', [], PM_KEY],
]) {
  test(`${who} that lost the access after it was compared is not granted it without its key: nothing is sent, and the run is incomplete with the key`, async () => {
    const { org, run, state } = await built();
    const role = org.find('roles', (x) => x.name === roleName)[0].roleid;
    afterAdmission(state, role, () => setRoleAccess(org, roleName, holds));
    const again = await run(appSpec());
    const halt = again.error;
    assert.equal(halt && halt.code, REFUSED, said(again));
    assert.equal(halt.retry, 'never');
    assert.deepEqual(keysIn(halt.message), [key]);
    assert.match(halt.message, /this role no longer holds the access to 'new_\w+' it held when this build checked it/);
    assert.deepEqual(privilegeWrites(again).filter((w) => !w.path.includes(role)), []);
    // The one write on the role is the administrator's own.
    assert.equal(privilegeWrites(again).length, 1);
  });
}

test('a role that cannot be read again before the request is not granted anything without its key', async () => {
  const { run, state } = await built();
  const nothing = Object.assign(async () => {}, { then2: UNREADABLE['is refused'] });
  afterAdmission(state, PM, nothing);
  const again = await run(appSpec());
  assert.equal(again.error && again.error.code, REFUSED, said(again));
  assert.match(again.error.message, /what this role holds now could not be read completely, so its access to 'new_ticket' needs approval/);
  assert.deepEqual(keysIn(again.error.message), [PM_KEY]);
  assert.deepEqual(privilegeWrites(again), []);
});
