'use strict'; // @test area=features layer=root kind=behaviour
// What an admitted apply's security phase may still send. Admission (engine/build/grant-admission.js) decides from reads alone; the
// write boundary (engine/build/writer/grant-boundary.js) keeps every privilege and membership request that actually leaves to that
// decision: the persona call runs over its own view of the SDK's HTTP client, bound to the role this call created and was acknowledged
// with (or the reusable role admission checked), and a table's identity is read again immediately before each privilege request.
// These run the real vendored SDK over the stateful fake environment (helpers/direct-writer-route.js); what was physically sent is what
// reached the fake (`sent`), and a request the view refused never reaches it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { SERVICE_ROLE_PRIVILEGES } = require('../helpers/fake-lifecycle-org.js');

const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const { setRoleAccess } = require('../helpers/role-access.js');
const TEAM_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TEAM_B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const TEAM_C = 'cccccccc-0000-4000-8000-00000000000c';
const PHASES = ['solution', 'data-model', 'security'];
const PARTIAL = 'The refused request was not sent. An earlier role create, privilege replacement or individual membership add may already have succeeded. Remaining operations were withheld; the run is incomplete.';
const LOST_CREATE = 'The role create was sent but could not be confirmed; replacement and assignments were withheld.';
const SDK_MARK = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';

function table(schemaName, displayName) {
  return { schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } };
}
// One table the build makes in this run, and a persona that reads it and is given to two teams.
function personaSpec(extra = {}) {
  return {
    solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
    app: { name: 'GA App', description: 'd' },
    entities: [table('new_ticket', 'Ticket')],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], assignTo: { teams: [TEAM_A, TEAM_B] } }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    ...extra,
  };
}
function route(options) {
  const r = directWriterRoute(options);
  for (const id of [TEAM_A, TEAM_B, TEAM_C]) r.org.seedRow('teams', { teamid: id, name: `Team ${id[0]}`, _businessunitid_value: r.org.IDS.businessUnit });
  return r;
}
const seedRole = (org, roleid, name, extra = {}) => org.seedRow('roles', { roleid, name, description: SDK_MARK, _businessunitid_value: org.IDS.businessUnit, _parentrootroleid_value: roleid, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user, ...extra });
const isRoleCreate = (req) => req.method === 'POST' && /\/roles$/.test(new URL(req.url).pathname);
// The writes the security phase sends after admission: role privileges, memberships, and the role's place in the solution or the app.
const roleWrites = (sent) => writesOf(sent).filter((w) => /PrivilegesRole$|_association\/\$ref$|^POST \/AddSolutionComponent|^POST \/AddAppComponents|^POST \/roles$/.test(w));
const privilegeOrMembership = (sent) => writesOf(sent).filter((w) => /PrivilegesRole$|_association\/\$ref$/.test(w));
const downstream = (sent, roleIds) => sent.filter((r) => r.method === 'POST' && (r.path === '/AddSolutionComponent' || r.path === '/AddAppComponents') && roleIds.some((id) => JSON.stringify(r.body || '').toLowerCase().includes(id)));
const haltOf = (run) => run.error || (run.result && !run.result.ok ? run.result : undefined);
const messageOf = (run) => String((haltOf(run) && (haltOf(run).message || haltOf(run).error)) || (run.refusal && run.refusal.message) || '');
const idOfResponse = (res) => (/\(([0-9a-f-]{36})\)\s*$/i.exec(String((res.headers || {})['odata-entityid'] || '')) || [])[1];

// --- the persona call's role create: bound only by its own acknowledgment ---------------------------------------------------------

for (const [how, answer] of [
  ['its OData-EntityId header alone', (res) => ({ statusCode: 204, headers: { 'odata-entityid': res.headers['odata-entityid'] }, body: '' })],
  ['its body alone (roleid)', (res) => ({ statusCode: 201, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roleid: idOfResponse(res) }) })],
]) {
  test(`a role create acknowledged by ${how} binds that role: its privileges, then both memberships, are sent to it`, async () => {
    const r = route({ transport: (request) => async (req) => (isRoleCreate(req) ? answer(await request(req)) : request(req)) });
    const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    const roleId = r.org.find('roles', (x) => x.name === 'Dispatcher')[0].roleid;
    assert.deepEqual(roleWrites(run.sent), [
      'POST /roles',
      `POST /roles(${roleId})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`,
      `POST /teams(${TEAM_A})/teamroles_association/$ref`,
      `POST /teams(${TEAM_B})/teamroles_association/$ref`,
      'POST /AddSolutionComponent',
    ]);
  });
}

test('a role create answered 2xx with no acknowledgment binds nothing: no privilege, membership, solution or app write follows, and the run says the create could not be confirmed', async () => {
  const r = route({ transport: (request) => async (req) => (isRoleCreate(req) ? (await request(req), { statusCode: 204, headers: {}, body: '' }) : request(req)) });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(LOST_CREATE), messageOf(run));
  assert.deepEqual(privilegeOrMembership(run.sent), [], 'a same-name read never supplies the binding');
  const made = r.org.find('roles', (x) => x.name === 'Dispatcher').map((x) => x.roleid);
  assert.deepEqual(downstream(run.sent, made), []);
});

test('a failed role create after which the SDK selects a role of the same name that someone else made: nothing is granted to or assigned on any role', async () => {
  const OTHER = 'dddddddd-0000-4000-8000-00000000000d';
  let r;
  r = route({ transport: (request) => async (req) => {
    if (!isRoleCreate(req)) return request(req);
    // Someone else's role of the same name appears, and this create is refused as a duplicate.
    seedRole(r.org, OTHER, 'Dispatcher');
    return { statusCode: 412, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040237', message: 'A record with matching key values already exists.' } }) };
  } });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.ok(haltOf(run), 'the run does not succeed');
  assert.deepEqual(privilegeOrMembership(run.sent), [], 'no privilege replacement and no membership on any role');
  assert.deepEqual(downstream(run.sent, [OTHER]), []);
  assert.deepEqual(r.org.find('roleprivilegescollection', (x) => String(x.roleid).includes(OTHER)), []);
});

test('a reusable role whose name the SDK resolves to a different role at write time: the replacement on that other role is refused, not sent', async () => {
  const MINE = 'eeeeeeee-0000-4000-8000-00000000000e';
  const OTHER = 'ffffffff-0000-4000-8000-00000000000f';
  let writing = false;
  const r = route({
    // The security phase opens the persona call's view once admission is done.
    failing: { provision: { withTransport: (real) => (wrap) => { writing = true; return real(wrap); } } },
    transport: (request) => async (req) => {
    const res = await request(req);
    // Once the persona call runs, the role list answers the other role's id under the admitted name.
    if (writing && req.method === 'GET' && /\/roles\?/.test(req.url) && /Dispatcher/.test(decodeURIComponent(req.url))) {
      return { ...res, body: String(res.body).split(MINE).join(OTHER) };
    }
    return res;
  } });
  seedRole(r.org, MINE, 'Dispatcher');
  seedRole(r.org, OTHER, 'Dispatcher (other)');
  const first = await r.apply(personaSpec({ personas: [] }), { phases: ['solution', 'data-model'] });
  assert.equal(first.result && first.result.ok, true, messageOf(first));
  const run = await r.apply(personaSpec(), { phases: ['security'], authorize: ['grant:role:dispatcher@root/new_ticket/read=user'], emit: () => {}, warn: () => {} });
  assert.ok(haltOf(run) || run.refusal, `the run does not succeed: ${writesOf(run.sent).join('\n')}`);
  assert.deepEqual(privilegeOrMembership(run.sent).filter((w) => w.includes(OTHER)), [], 'nothing is sent to the other role');
  assert.deepEqual(downstream(run.sent, [OTHER]), []);
});

test('a membership the spec does not declare, after the replacement and one declared membership succeeded: refused unsent, the run says what may remain, nothing downstream', async () => {
  const r = route({ failing: { view: { createPersonaRole: (real) => (roleSpec, opts) => real({ ...roleSpec, assignTo: { teams: [TEAM_A, TEAM_C] } }, opts) } } });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(PARTIAL), messageOf(run));
  assert.doesNotMatch(messageOf(run), /persona was not changed|re-run will succeed/i);
  const roleId = r.org.find('roles', (x) => x.name === 'Dispatcher')[0].roleid;
  assert.deepEqual(privilegeOrMembership(run.sent), [
    `POST /roles(${roleId})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`,
    `POST /teams(${TEAM_A})/teamroles_association/$ref`,
  ], 'team C was never sent');
  assert.deepEqual(downstream(run.sent, [roleId]), []);
});

// The same two runs with the app built in them: the persona role is associated with the app only once its persona call has ended well.
const WITH_APP = ['solution', 'data-model', 'app-shell', 'security'];
// The app shell associates the roles it opens the app for itself; the persona role's own association names that role.
const appAssociation = (sent, roleId) => sent.filter((r) => r.method === 'POST' && /^\/appmodules\([^)]+\)\/appmoduleroles_association\/\$ref$/.test(r.path) && JSON.stringify(r.body || '').toLowerCase().includes(roleId));

test('with the app built in the same run, a persona call that ends well is followed by the role\'s association with the app', async () => {
  const r = route();
  const run = await r.apply(personaSpec(), { phases: WITH_APP, emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  const roleId = r.org.find('roles', (x) => x.name === 'Dispatcher')[0].roleid;
  assert.equal(appAssociation(run.sent, roleId).length, 1, writesOf(run.sent).join('\n'));
});

test('with the app built in the same run, a membership the spec does not declare stops the run before the role is associated with the app', async () => {
  const r = route({ failing: { view: { createPersonaRole: (real) => (roleSpec, opts) => real({ ...roleSpec, assignTo: { teams: [TEAM_A, TEAM_C] } }, opts) } } });
  const run = await r.apply(personaSpec(), { phases: WITH_APP, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(PARTIAL), messageOf(run));
  const roleId = r.org.find('roles', (x) => x.name === 'Dispatcher')[0].roleid;
  assert.deepEqual(appAssociation(run.sent, roleId), [], 'the app association is withheld');
  assert.deepEqual(downstream(run.sent, [roleId]), []);
});

// --- a write shape the persona call does not send --------------------------------------------------------------------------------

for (const [what, send] of [
  ['a bulk create (sent as one batch)', (sdk) => sdk.createRecordsBulk('new_ticket', [{ new_ticketname: 'a' }, { new_ticketname: 'b' }])],
  ['a record create', (sdk) => sdk.createRecord('new_ticket', { new_ticketname: 'a' })],
]) test(`${what} from inside the persona call is refused unsent and closes that call: its role create is refused too, even though the refusal was caught`, async () => {
  let caught;
  const r = route({ failing: { view: { createPersonaRole: (real) => async function (roleSpec, opts) {
    try { await send(this); } catch (e) { caught = e; }
    return real(roleSpec, opts);
  } } } });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.ok(caught, 'the batch was refused');
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  const firstRole = run.sent.findIndex((q) => q.method === 'POST' && q.path === '/roles');
  assert.equal(firstRole, -1, 'no role create after the refusal');
  assert.deepEqual(writesOf(run.sent).filter((w) => /\$batch|new_tickets|PrivilegesRole|_association/.test(w)), [], 'nothing of that call was sent');
});

// --- one Dataverse privilege that applies to two tables ---------------------------------------------------------------------------

const PM = '33333333-3333-3333-3333-333333333333';
const tablesSpec = (roleGrants) => ({ ...personaSpec({ personas: [] }), entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')], ...(roleGrants ? { roleGrants } : {}) });
// Both tables made by an earlier run, then the role PM, which this build did not make.
async function twoTablesBuilt(options) {
  const r = route(options);
  const made = await r.apply(tablesSpec(), { phases: ['solution', 'data-model'] });
  assert.equal(made.result && made.result.ok, true, messageOf(made));
  seedRole(r.org, PM, 'PM', { description: null });
  return r;
}
// new_note's read privilege becomes new_ticket's: the platform then lists that one privilege under both tables.
function shareReadPrivilege(org) {
  const read = (name) => org.metadata.tables.get(name).Privileges.findIndex((p) => /^prvRead/i.test(p.Name));
  const note = org.metadata.tables.get('new_note');
  note.Privileges = note.Privileges.map((p, i) => (i === read('new_note') ? org.metadata.tables.get('new_ticket').Privileges[read('new_ticket')] : p));
}
const pmKey = (accesses) => `grant:role:pm@root/${accesses}`;

test('a grant whose privilege also applies to a table it does not name is refused before any write, whatever its own key', async () => {
  const r = await twoTablesBuilt();
  shareReadPrivilege(r.org);
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')] });
  assert.ok(run.refusal, messageOf(run));
  assert.ok(run.refusal.message.includes("Granting read on 'new_ticket' would also grant it on 'new_note' (they share one Dataverse privilege), which this build will not do."), run.refusal.message);
  assert.deepEqual(writesOf(run.sent), []);
});

// The one privilege would be sent once, at the deeper depth, so the second table would get more than its approved depth.
test('a privilege two named tables share, each approved at its own different depth, is refused before any write', async () => {
  const r = await twoTablesBuilt();
  shareReadPrivilege(r.org);
  const privileges = [{ entity: 'new_ticket', access: ['read'], scope: 'organization' }, { entity: 'new_note', access: ['read'], scope: 'user' }];
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges }]), { phases: ['security'], authorize: [pmKey('new_note/read=user'), pmKey('new_ticket/read=organization')] });
  assert.ok(run.refusal, messageOf(run));
  assert.match(run.refusal.message, /share the privilege 'prvReadnew_ticket' at different scopes|also grant it on/);
  assert.deepEqual(writesOf(run.sent), []);
});

// Every table's privileges, the one read that says which tables each privilege applies to (decoded URL).
const ALL_TABLES = /\/EntityDefinitions\?\$select=LogicalName,Privileges$/;

test('a privilege whose tables cannot be read completely (the map answers a next page) is refused before any write', async () => {
  let armed = false;
  let hits = 0;
  const r = await twoTablesBuilt({ transport: (request) => async (req) => {
    const res = await request(req);
    if (!armed || req.method !== 'GET' || !ALL_TABLES.test(decodeURIComponent(req.url))) return res;
    hits += 1;
    const body = JSON.parse(res.body);
    return { ...res, body: JSON.stringify({ ...body, '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions?$skiptoken=1` }) };
  } });
  armed = true;
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')] });
  assert.ok(run.refusal, messageOf(run));
  assert.match(run.refusal.message, /The tables the privilege 'prvReadnew_ticket' applies to could not be read completely, so this build will not grant it\./);
  assert.equal(hits, 1, 'the map was read once, and its page was not followed');
  assert.deepEqual(writesOf(run.sent), []);
});

// The write boundary's own read is held to the same whole answer as admission's: each answer below is served only to the read made
// before the privilege action (admission read the map unchanged), and the action is refused unsent with the incomplete sentence; a
// terminal `morerecords: false` is a whole answer and the action is sent.
const otherRow = (b) => b.value.find((row) => !/^new_(ticket|note)$/.test(row.LogicalName)).LogicalName;
async function atTheBoundary(rewrite, roleGrant, keys) {
  let security = false;
  let hits = 0;
  const r = await twoTablesBuilt({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      const res = await request(req);
      if (!(security && req.method === 'GET' && ALL_TABLES.test(decodeURIComponent(req.url)))) return res;
      hits += 1;
      return { ...res, body: JSON.stringify(rewrite(JSON.parse(res.body), r.org, req)) };
    },
  });
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: roleGrant }]), { phases: ['security'], authorize: keys, emit: () => {}, warn: () => {} });
  return { run, hits };
}
const TICKET_READ = [{ entity: 'new_ticket', access: ['read'], scope: 'user' }];
for (const [what, rewrite] of [
  ['a next page of one unrelated row\'s privileges', (b, org, req) => { const other = otherRow(b); return { ...b, value: b.value.map((row) => (row.LogicalName === other ? { ...row, 'Privileges@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions(LogicalName='${other}')/Privileges?$skiptoken=1` } : row)) }; }],
  ['one unrelated row\'s privileges counted above what they list', (b) => { const other = otherRow(b); return { ...b, value: b.value.map((row) => (row.LogicalName === other ? { ...row, 'Privileges@odata.count': row.Privileges.length + 1 } : row)) }; }],
  ['a count above the rows it supplies', (b) => ({ ...b, '@odata.count': b.value.length + 1 })],
  ['a total record count above the rows it supplies', (b) => ({ ...b, '@Microsoft.Dynamics.CRM.totalrecordcount': b.value.length + 1 })],
  ['more records', (b) => ({ ...b, '@Microsoft.Dynamics.CRM.morerecords': true })],
  ['an unrelated privilege whose type is only spaces', (b) => ({ ...b, value: b.value.map((row) => (row.LogicalName === 'new_note' ? { ...row, Privileges: row.Privileges.map((p, i) => (i === 0 ? { ...p, PrivilegeType: '  ' } : p)) } : row)) })],
  ['a next page', (b, org, req) => ({ ...b, '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions?$skiptoken=2` })],
  ['a delta link', (b, org, req) => ({ ...b, '@odata.deltaLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions?$deltatoken=2` })],
  ['a paging cookie', (b) => ({ ...b, '@Microsoft.Dynamics.CRM.fetchxmlpagingcookie': '<cookie page="1"/>' })],
  ['a total record count not counted but over its limit', (b) => ({ ...b, '@Microsoft.Dynamics.CRM.totalrecordcount': -1, '@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded': true })],
  ['a next page under a key without the @', (b, org, req) => ({ ...b, 'odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions?$skiptoken=2` })],
  ['a next page of one unrelated row under another of its keys', (b, org, req) => { const other = otherRow(b); return { ...b, value: b.value.map((row) => (row.LogicalName === other ? { ...row, '@odata.nextLink': `${new URL(req.url).origin}/api/data/v9.2/EntityDefinitions(LogicalName='${other}')/Privileges?$skiptoken=1` } : row)) }; }],
  ['a row whose name is only spaces', (b) => { const other = otherRow(b); return { ...b, value: b.value.map((row) => (row.LogicalName === other ? { ...row, LogicalName: '   ' } : row)) }; }],
]) {
  test(`a map the write boundary reads with ${what}: the privilege action is refused unsent`, async () => {
    const { run, hits } = await atTheBoundary(rewrite, TICKET_READ, [pmKey('new_ticket/read=user')]);
    assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
    assert.ok(messageOf(run).includes("The tables the privilege 'prvReadnew_ticket' applies to could not be read completely, so this build will not grant it."), messageOf(run));
    assert.equal(hits, 1, 'the boundary read the map once, and followed nothing');
    assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
  });
}

test('a map the write boundary reads with a terminal more-records false is a whole answer: the privilege action is sent', async () => {
  const { run, hits } = await atTheBoundary((b) => ({ ...b, '@Microsoft.Dynamics.CRM.morerecords': false }), TICKET_READ, [pmKey('new_ticket/read=user')]);
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.equal(hits, 1);
  assert.equal(writesOf(run.sent).filter((w) => /AddPrivilegesRole$/.test(w)).length, 1, writesOf(run.sent).join('\n'));
});

// A missing row, different MetadataId, or different privilege ID/type mapping means the two reads do not agree.
// Refuse the affected grant without dropping the disagreeing table. Here new_note's row newly lists new_ticket's read privilege.
test('a map the write boundary reads whose row for one member disagrees with its definition: the privilege action is refused unsent', async () => {
  const { run, hits } = await atTheBoundary((b) => {
    const ticketRead = b.value.find((row) => row.LogicalName === 'new_ticket').Privileges.find((p) => /^prvRead/i.test(p.Name));
    return { ...b, value: b.value.map((row) => (row.LogicalName === 'new_note' ? { ...row, Privileges: [...row.Privileges, ticketRead] } : row)) };
  }, [...TICKET_READ, { entity: 'new_note', access: ['read'], scope: 'user' }], [pmKey('new_note/read=user'), pmKey('new_ticket/read=user')]);
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.match(messageOf(run), /The privilege 'prvReadnew_note' of 'new_note' does not read back as applying to 'new_note'|The tables the privilege 'prvReadnew_ticket' applies to could not be read completely/);
  assert.equal(hits, 1);
  assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
});

// The write boundary's reader (writer/grant-requests.js readOver) forwards one request header, on two reads: `Consistency: Strong` on the
// privilege map's own path and on a read of several tables' definitions. Headers handed with any other path, or beside that one, never reach the SDK's transport.
test('the write boundary\'s reader sends Consistency: Strong on the map read and the definitions read alone, and no other header it is handed', async () => {
  const { readOver } = require('../../../../../../plugins/model-apps/engine/build/writer/grant-requests.js');
  const ROOT = 'https://contoso.crm.dynamics.com/api/data/v9.2';
  const MAP = 'EntityDefinitions?$select=LogicalName%2CPrivileges';
  const DEFINITIONS = "EntityDefinitions?$select=LogicalName%2CMetadataId%2CPrivileges&$filter=LogicalName%20eq%20'new_ticket'%20or%20LogicalName%20eq%20'appmodule'";
  const got = [];
  const read = readOver({ get: async (url, options) => { got.push([url, options]); return { status: 200, body: {} }; } }, ROOT);
  await read(`roles(${PM})?$select=roleid`, { headers: { Consistency: 'Strong' } });
  await read(MAP, { headers: { Consistency: 'Strong', MSCRMCallerID: '12121212-0000-4000-8000-000000000012', Prefer: 'odata.maxpagesize=1' } });
  await read(MAP, { headers: { Consistency: 'Eventual' } });
  await read(DEFINITIONS, { headers: { Consistency: 'Strong', Prefer: 'odata.maxpagesize=1' } });
  assert.deepEqual(got, [
    [`${ROOT}/roles(${PM})?$select=roleid`, undefined],
    [`${ROOT}/${MAP}`, { headers: { Consistency: 'Strong' } }],
    [`${ROOT}/${MAP}`, undefined],
    [`${ROOT}/${DEFINITIONS}`, { headers: { Consistency: 'Strong' } }],
  ]);
});

// --- a table replaced while a call runs --------------------------------------------------------------------------------------------

const replaceTable = (org, name) => { org.metadata.tables.get(name).MetadataId = '99999999-0000-4000-8000-000000000099'; };

test('a table made in this run and replaced inside the persona call, after its role create: the privilege replacement is refused unsent, and the next step is to run again', async () => {
  let r;
  r = route({ transport: (request) => async (req) => {
    const res = await request(req);
    if (isRoleCreate(req)) replaceTable(r.org, 'new_ticket');
    return res;
  } });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.match(messageOf(run), /the table 'new_ticket' is not the one this build checked: it was deleted and made again since\. Run the same command again\./);
  assert.doesNotMatch(messageOf(run), /--authorize/, 'a key given now would be for a table nobody saw');
  assert.deepEqual(privilegeOrMembership(run.sent), []);
});

test('a table made in this run and replaced while the SDK compiles an additive grant: the AddPrivilegesRole is refused unsent', async () => {
  let r;
  let security = false;
  r = route({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      const res = await request(req);
      // The SDK's own read of the table's privileges, before it sends the grant.
      if (security && req.method === 'GET' && /EntityDefinitions\(LogicalName='new_ticket'\)/.test(decodeURIComponent(req.url))) replaceTable(r.org, 'new_ticket');
      return res;
    },
  });
  seedRole(r.org, PM, 'PM', { description: null });
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
});

test('a privilege replacement whose body the SDK changes after it was handed on: what reaches the environment is the body that was checked', async () => {
  let handed;
  let changed = false;
  const r = route({
    // Between the SDK and the boundary's view: keeps the very body object the SDK hands on, so the test can change it later.
    failing: { provision: { withTransport: (real) => (wrap) => real((transport) => {
      const view = wrap(transport);
      return Object.assign(Object.create(view), { post: (path, body, options) => {
        if (/ReplacePrivilegesRole$/.test(String(path))) handed = { body, copy: JSON.parse(JSON.stringify(body)) };
        return view.post(path, body, options);
      } });
    }) } },
    transport: (request) => async (req) => {
      // The boundary's own reads while it checks the replacement come after the body was handed on: the body is widened then.
      if (handed && !changed && req.method === 'GET') {
        changed = true;
        for (const p of handed.body.Privileges) p.Depth = typeof p.Depth === 'number' ? 3 : 'Global';
      }
      return request(req);
    },
  });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.ok(changed, 'the body was changed after it was handed on');
  const replaced = run.sent.filter((q) => q.method === 'POST' && /ReplacePrivilegesRole$/.test(q.path));
  assert.equal(replaced.length, 1);
  const physical = typeof replaced[0].body === 'string' ? JSON.parse(replaced[0].body) : replaced[0].body;
  assert.deepEqual(physical, handed.copy, 'the bytes that left are the ones the boundary checked');
});

// --- a screened grant write is sent once, and its outcome is said from what is known about it ----------------------------------------

const isAction = (name) => (req) => req.method === 'POST' && new RegExp(`/Microsoft\\.Dynamics\\.CRM\\.${name}$`).test(new URL(req.url).pathname);
const jsonAnswer = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
// Each failure is one the client would otherwise send again: a gateway's 503, a reset connection, the service protection limits' 429
// asking for a wait, and a 401 (which the client answers by refreshing its token).
const FAILURES = [
  ['a 503', () => jsonAnswer(503, { error: { code: '0x80040216', message: 'Service unavailable' } }), 'unconfirmed'],
  ['a reset connection', () => ({ error: 'read ECONNRESET', code: 'ECONNRESET' }), 'uncertain'],
  ['a service protection 429 with Retry-After', () => jsonAnswer(429, { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }, { 'retry-after': '1' }), 'rejected 429'],
  ['a 401', () => ({ statusCode: 401, headers: {}, body: '' }), 'rejected 401'],
];
const outcomeText = (kind, persona) => {
  const tail = persona ? 'Remaining operations were withheld; the run is incomplete.' : 'Earlier changes may remain; the run is incomplete.';
  if (kind === 'unconfirmed') return `The request was sent but its result could not be confirmed; it may have been applied. ${persona ? '' : ''}${tail}`;
  if (kind === 'uncertain') return `The request may have been sent; its result could not be confirmed. ${tail}`;
  const status = kind.split(' ')[1];
  return persona
    ? `The request was sent and the service rejected it (HTTP ${status}). Earlier changes may remain; remaining operations were withheld; the run is incomplete.`
    : `The request was sent and the service rejected it (HTTP ${status}). Earlier changes may remain; the run is incomplete.`;
};
// Every dispatch the client makes, counted where it is handed to the transport (the recorder), whether or not the fake answers it.
function counting(match, answer) {
  const sent = [];
  return { sent, transport: (request) => async (req) => {
    if (!match(req)) return request(req);
    sent.push(`${req.method} ${new URL(req.url).pathname}`);
    return answer(req);
  } };
}

for (const [what, answer, kind] of FAILURES) {
  test(`a persona's privilege replacement that fails with ${what} is sent once, nothing after it is sent, and the run is incomplete and not retried`, async () => {
    const c = counting(isAction('ReplacePrivilegesRole'), answer);
    const r = route({ transport: c.transport });
    const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
    assert.equal(c.sent.length, 1, `sent ${c.sent.length} times`);
    assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
    assert.ok(messageOf(run).includes(outcomeText(kind, true)), messageOf(run));
    assert.equal(haltOf(run).recoverable, false);
    assert.deepEqual(writesOf(run.sent).filter((w) => /_association\/\$ref$/.test(w)), [], 'no membership after it');
  });

  test(`an approved grant on an existing role whose AddPrivilegesRole fails with ${what} is sent once, and the run is incomplete and not retried`, async () => {
    const c = counting(isAction('AddPrivilegesRole'), answer);
    const r = await twoTablesBuilt({ transport: c.transport });
    const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')], emit: () => {}, warn: () => {} });
    assert.equal(c.sent.length, 1, `sent ${c.sent.length} times`);
    assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
    assert.ok(messageOf(run).includes(outcomeText(kind, false)), messageOf(run));
    assert.equal(haltOf(run).recoverable, false);
  });
}

test('a privilege that applies to a second table by the time the grant is sent, its table unchanged: the AddPrivilegesRole is refused unsent', async () => {
  let r;
  let security = false;
  r = await twoTablesBuilt({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      // The SDK's own read of the table's privileges, after admission: from here the read privilege is new_note's too.
      if (security && req.method === 'GET' && /EntityDefinitions\(LogicalName='new_ticket'\)/.test(decodeURIComponent(req.url))) shareReadPrivilege(r.org);
      return request(req);
    },
  });
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')], emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
});

test('an additive grant the SDK returns from without sending is not reported as granted', async () => {
  const r = await twoTablesBuilt({ failing: { view: { addEntityPrivilegesToRole: () => async () => undefined } } });
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')], emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
});

for (const [what, header] of [
  ['another origin', (id) => `https://other.example.com/api/data/v9.2/roles(${id})`],
  ['another collection', (id, origin) => `${origin}/api/data/v9.2/systemusers(${id})`],
]) {
  test(`a role create acknowledged only by an OData-EntityId of ${what} binds nothing: no privilege or membership follows`, async () => {
    const r = route({ transport: (request) => async (req) => {
      if (!isRoleCreate(req)) return request(req);
      const res = await request(req);
      return { statusCode: 204, headers: { 'odata-entityid': header(idOfResponse(res), new URL(req.url).origin) }, body: '' };
    } });
    const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
    assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
    assert.ok(messageOf(run).includes(LOST_CREATE), messageOf(run));
    assert.deepEqual(privilegeOrMembership(run.sent), []);
  });
}

test('a role create the service rejects keeps that outcome when the SDK then tries another role: rejected, and nothing granted', async () => {
  const OTHER = 'dddddddd-0000-4000-8000-00000000000d';
  let r;
  r = route({ transport: (request) => async (req) => {
    if (!isRoleCreate(req)) return request(req);
    seedRole(r.org, OTHER, 'Dispatcher');
    return jsonAnswer(412, { error: { code: '0x80040237', message: 'A record with matching key values already exists.' } });
  } });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes('The request was sent and the service rejected it (HTTP 412).'), messageOf(run));
  assert.doesNotMatch(messageOf(run), /The refused request was not sent/);
  assert.deepEqual(privilegeOrMembership(run.sent), []);
});

test('a withheld grant step ends as withheld: so it is shown, so its event is journalled, and the tally counts it apart from done steps', async () => {
  const { cliEmit } = require('../../../../../../plugins/model-apps/engine/build/build-console.js');
  const events = [];
  const lines = [];
  const counts = {};
  const shown = cliEmit((l) => lines.push(l), { apply: true, counts });
  const c = counting(isAction('ReplacePrivilegesRole'), FAILURES[0][1]);
  const r = route({ transport: c.transport });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: (e) => { events.push(e); shown(e); }, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  const step = events.find((e) => e.status !== 'start' && /security role "Dispatcher"/.test(e.label));
  assert.ok(step, 'the persona step ended');
  assert.equal(step.status, 'withheld');
  assert.ok(lines.some((l) => /⊘ security role "Dispatcher" \(withheld\)$/.test(l)), lines.join('\n'));
  assert.equal(counts.withheld, 1);
  assert.equal(counts.ok > 0 ? lines.filter((l) => /✓ security role "Dispatcher"/.test(l)).length : 0, 0, 'not shown as done');
});
// --- facts that do not prove what they claim refuse the build, whatever keys are given -------------------------------------------

const STOPPED = /This build stopped before it changed anything/;
// An answer rewritten on its way back once `armed` (after the setup run), for GETs whose decoded URL matches `when`.
function rewriting(when, rewrite) {
  const box = { armed: false, hits: 0, r: undefined };
  box.r = route({ transport: (request) => async (req) => {
    const res = await request(req);
    if (!box.armed || req.method !== 'GET' || !when.test(decodeURIComponent(req.url))) return res;
    box.hits += 1;
    return rewrite(res);
  } });
  return box;
}
const bodyMap = (fn) => (res) => ({ ...res, body: JSON.stringify(fn(JSON.parse(res.body))) });
const rowsMap = (fn) => bodyMap((b) => ({ ...b, value: b.value.map(fn) }));
async function builtTables(box) {
  const made = await box.r.apply(tablesSpec(), { phases: ['solution', 'data-model'] });
  assert.equal(made.result && made.result.ok, true, messageOf(made));
  seedRole(box.r.org, PM, 'PM', { description: null });
  box.armed = true;
}
const refusedUnsent = (run, box, code) => {
  assert.ok(run.refusal, `refused at admission: ${messageOf(run)}`);
  assert.equal(run.refusal.code, code);
  assert.match(run.refusal.message, STOPPED);
  assert.doesNotMatch(run.refusal.message, /--authorize/, 'the reason is not a key a maker could pass');
  assert.deepEqual(writesOf(run.sent), []);
  assert.ok(box.hits > 0, 'the rewritten answer was read');
};
const READ_TICKET = [{ entity: 'new_ticket', access: ['read'], scope: 'user' }];

test('a role pinned by id whose business unit does not read back as an id is refused, with its key given', async () => {
  const box = rewriting(new RegExp(`/roles\\(${PM}\\)`), bodyMap((b) => ({ ...b, _businessunitid_value: null })));
  await builtTables(box);
  const run = await box.r.apply(tablesSpec([{ roleId: PM, privileges: READ_TICKET }]), { phases: ['security'], authorize: [`grant:role:id:${PM}/new_ticket/read=user`] });
  refusedUnsent(run, box, 'role-grant-unresolved');
});

test('a named role that reads back in another business unit than the one asked for is refused, with its key given', async () => {
  const box = rewriting(/\/roles\?.*name eq 'PM'/, rowsMap((row) => ({ ...row, _businessunitid_value: 'dddddddd-0000-4000-8000-00000000000d' })));
  await builtTables(box);
  const run = await box.r.apply(tablesSpec([{ role: 'PM', privileges: READ_TICKET }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')] });
  refusedUnsent(run, box, 'role-grant-unresolved');
});

const ELSEWHERE = 'eeeeeeee-0000-4000-8000-00000000000e';
for (const [how, rewrite, says] of [
  ['does not exist', () => ({ statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'Does Not Exist' } }) }), /does not exist/],
  ['could not be read', () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Denied' } }) }), /could not be read/],
  ['reads back as another unit', bodyMap((b) => ({ ...b, businessunitid: 'ffffffff-0000-4000-8000-00000000000f' })), /could not be read/],
]) {
  test(`a new persona role in a named business unit that ${how} is refused before any write`, async () => {
    const box = rewriting(new RegExp(`/businessunits\\(${ELSEWHERE}`, 'i'), rewrite);
    box.r.org.seedRow('businessunits', { businessunitid: ELSEWHERE, name: 'Elsewhere', _parentbusinessunitid_value: box.r.org.IDS.businessUnit });
    box.armed = true;
    const spec = personaSpec();
    spec.personas[0].businessUnitId = ELSEWHERE;
    const run = await box.r.apply(spec, { phases: PHASES, authorize: [`grant:role:dispatcher@${ELSEWHERE}/new_ticket/read=user`] });
    assert.ok(run.refusal, messageOf(run));
    assert.equal(run.refusal.code, 'security-role-failed');
    assert.match(run.refusal.message, says);
    assert.deepEqual(writesOf(run.sent), []);
    assert.ok(box.hits > 0, 'the business unit was read');
  });
}

for (const [what, rewrite] of [
  ['another table\'s name', bodyMap((b) => ({ ...b, LogicalName: 'new_note' }))],
  ['a MetadataId that is not an id', bodyMap((b) => ({ ...b, MetadataId: 'not-an-id' }))],
  ['a success that carries no body', (res) => ({ ...res, statusCode: 200, body: '' })],
]) {
  test(`a table that reads back with ${what} is refused at admission, with its key given`, async () => {
    const box = rewriting(/EntityDefinitions\(LogicalName='new_ticket'\)/, rewrite);
    await builtTables(box);
    const run = await box.r.apply(tablesSpec([{ role: 'PM', privileges: READ_TICKET }]), { phases: ['security'], authorize: [pmKey('new_ticket/read=user')] });
    refusedUnsent(run, box, REFUSED);
    // Said as a table whose identity did not read back, never as one that merely could not be read yet.
    assert.match(run.refusal.message, /read back as a different table or without its id/);
  });
}

test('a persona with app access whose app-module table cannot be read is refused, not granted without that check', async () => {
  // Asked for with the granted table first, then by its own name: neither answers.
  const box = rewriting(/EntityDefinitions(\(LogicalName='appmodule'\)|\?.*LogicalName eq 'appmodule')/, () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Denied' } }) }));
  box.armed = true;
  const run = await box.r.apply(personaSpec(), { phases: PHASES });
  refusedUnsent(run, box, REFUSED);
  assert.match(run.refusal.message, /appmodule/);
});

// --- the complete request that leaves, and nothing beside it ---------------------------------------------------------------------

// The read privilege of `name`'s table, as the fake's metadata holds it.
const readPrivilegeOf = (org, name) => org.metadata.tables.get(name).Privileges.find((p) => /^prvRead/i.test(p.Name)).PrivilegeId.toLowerCase();
// Both tables read at user depth, each with its key: the role is to read new_ticket and new_note.
const BOTH_READ = [{ entity: 'new_ticket', access: ['read'], scope: 'user' }, { entity: 'new_note', access: ['read'], scope: 'user' }];
const BOTH_KEYS = [pmKey('new_note/read=user'), pmKey('new_ticket/read=user')];
// The all-tables answer moves new_ticket's read privilege from new_ticket's row to new_note's: a privilege that does not read back as
// applying to the table it was compiled from.
const ticketReadAsNote = (org) => (res) => {
  const id = readPrivilegeOf(org, 'new_ticket');
  return bodyMap((b) => {
    const moved = b.value.find((row) => row.LogicalName === 'new_ticket').Privileges.find((p) => String(p.PrivilegeId).toLowerCase() === id);
    return { ...b, value: b.value.map((row) => (row.LogicalName === 'new_ticket' ? { ...row, Privileges: row.Privileges.filter((p) => p !== moved) } : row.LogicalName === 'new_note' ? { ...row, Privileges: [...row.Privileges, moved] } : row)) };
  })(res);
};

test('a privilege the reverse lookup does not map to the table it was compiled from is refused before any write, though another named table covers it', async () => {
  const box = rewriting(ALL_TABLES, (res) => ticketReadAsNote(box.r.org)(res));
  await builtTables(box);
  const run = await box.r.apply(tablesSpec([{ role: 'PM', privileges: BOTH_READ }]), { phases: ['security'], authorize: BOTH_KEYS });
  assert.ok(run.refusal, messageOf(run));
  assert.ok(run.refusal.message.includes("The privilege 'prvReadnew_ticket' of 'new_ticket' does not read back as applying to 'new_ticket', so this build will not grant it."), run.refusal.message);
  assert.deepEqual(writesOf(run.sent), []);
  assert.ok(box.hits > 0, 'the rewritten answer was read');
});

test('a privilege that stops mapping to the table it was compiled from by the time the grant is sent: the AddPrivilegesRole is refused unsent', async () => {
  let r;
  let security = false;
  let hits = 0;
  r = await twoTablesBuilt({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      const res = await request(req);
      if (!(security && req.method === 'GET' && ALL_TABLES.test(decodeURIComponent(req.url)))) return res;
      hits += 1;
      return ticketReadAsNote(r.org)(res);
    },
  });
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: BOTH_READ }]), { phases: ['security'], authorize: BOTH_KEYS, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes("does not read back as applying to 'new_ticket'"), messageOf(run));
  assert.equal(hits, 1, 'the write boundary read the map afresh, once, for the one privilege action');
  assert.deepEqual(writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w)), []);
});

// The same shared privilege with every table it applies to granted at the same scope, each with its key: admitted, and the one privilege
// is sent once.
test('a privilege two named tables share, both approved at the same scope, is admitted and sent once', async () => {
  const r = await twoTablesBuilt();
  shareReadPrivilege(r.org);
  const shared = readPrivilegeOf(r.org, 'new_ticket');
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: BOTH_READ }]), { phases: ['security'], authorize: BOTH_KEYS, emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  const added = run.sent.filter((q) => q.method === 'POST' && /AddPrivilegesRole$/.test(q.path));
  assert.equal(added.length, 1, writesOf(run.sent).join('\n'));
  const body = typeof added[0].body === 'string' ? JSON.parse(added[0].body) : added[0].body;
  assert.deepEqual(body.Privileges.map((p) => String(p.PrivilegeId).toLowerCase()), [shared]);
});

// The map is read afresh before EACH privilege action, not once per phase: a table that starts sharing a privilege after the first
// persona's replacement was sent stops the second persona's replacement, and nothing of that persona's after it.
test('a privilege that starts applying to another table after the first persona\'s replacement: the second persona\'s replacement is refused unsent', async () => {
  let r;
  let replaced = false;
  r = route({ transport: (request) => async (req) => {
    const res = await request(req);
    if (req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname)) { replaced = true; return res; }
    if (!(replaced && req.method === 'GET' && ALL_TABLES.test(decodeURIComponent(req.url)))) return res;
    const ticketRead = r.org.metadata.tables.get('new_ticket').Privileges.find((p) => /^prvRead/i.test(p.Name));
    const extra = { LogicalName: 'new_extra', MetadataId: '77777777-0000-4000-8000-000000000077', Privileges: [{ ...ticketRead }] };
    return bodyMap((b) => ({ ...b, value: [...b.value, extra] }))(res);
  } });
  const spec = personaSpec();
  spec.personas.push({ persona: 'Planner', jobs: [{ name: 'Plan', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], assignTo: { teams: [TEAM_C] } });
  const run = await r.apply(spec, { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(PARTIAL), messageOf(run));
  assert.match(messageOf(run), /also grant it on 'new_extra'/);
  assert.equal(writesOf(run.sent).filter((w) => /ReplacePrivilegesRole$/.test(w)).length, 1, writesOf(run.sent).join('\n'));
  assert.deepEqual(writesOf(run.sent).filter((w) => w.includes(TEAM_C)), [], 'the second persona is given to no one');
});

// A layer between the SDK and the view the security phase hands it: what the SDK calls on its transport goes through `change(view)`.
const overView = (change) => ({ provision: { withTransport: (real) => (wrap) => real((transport) => change(wrap(transport), transport)) } });

test('a screened write handed options the build did not check (a header added on the way) is refused, not sent', async () => {
  const CALLER = '12121212-0000-4000-8000-000000000012';
  const r = route({ failing: overView((view) => new Proxy(view, { get: (o, k) => (k === 'post' ? (p, b, opts) => o.post(p, b, { ...(opts || {}), headers: { ...((opts && opts.headers) || {}), MSCRMCallerID: CALLER } }) : o[k]) })) });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.deepEqual(roleWrites(run.sent), [], 'no role create, privilege, membership or solution write left');
  assert.equal(run.sent.filter((q) => JSON.stringify(q.headers || {}).includes(CALLER)).length, 0, 'nothing carrying the added header reached the environment');
});

test('a member of the SDK\'s transport that the view does not list is not reachable through the view; reads pass through and every other write verb refuses', async () => {
  const seen = {};
  const r = route({ failing: overView((view, transport) => {
    // A member the client might carry beyond its verbs: through the view it must not be there to call.
    transport.sendUnchecked = async () => { throw new Error('reached'); };
    seen.extra = view.sendUnchecked;
    seen.get = typeof view.get;
    seen.verbs = ['postBatch', 'postRaw', 'patch', 'patchRaw', 'put', 'delete', 'send'].map((v) => typeof view[v]);
    seen.keys = Object.keys(view).sort();
    return view;
  }) });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.equal(seen.extra, undefined);
  assert.equal(seen.get, 'function');
  assert.deepEqual(seen.verbs, ['function', 'function', 'function', 'function', 'function', 'function', 'function']);
  assert.deepEqual(seen.keys, ['delete', 'get', 'patch', 'patchRaw', 'post', 'postBatch', 'postRaw', 'put', 'send']);
});

// --- a screened write carries exactly the fields of its shape ----------------------------------------------------------------------

// Each screened request, with one field its shape does not declare added on the way from the SDK to the view: a role create, a
// privilege replacement or addition (on the action and on one privilege entry), and a membership. Each is refused before it is sent,
// and nothing carrying the added field reaches the environment.
const EXTRA = 'parentroleid@odata.bind';
const withField = (match, add) => overView((view) => new Proxy(view, { get: (o, k) => (k === 'post' ? (path, body, opts) => o.post(path, match.test(String(path)) ? add(JSON.parse(JSON.stringify(body))) : body, opts) : o[k]) }));
const onEntry = (b) => ({ ...b, Privileges: b.Privileges.map((e, i) => (i === 0 ? { ...e, BusinessUnitId: '00000000-0000-4000-8000-000000000001' } : e)) });
const onTop = (b) => ({ ...b, [EXTRA]: '/roles(00000000-0000-4000-8000-000000000002)' });
for (const [what, match, add, additive] of [
  ['a role create', /\/roles$/, onTop, false],
  ['a privilege replacement', /ReplacePrivilegesRole$/, onTop, false],
  ['a privilege entry of a replacement', /ReplacePrivilegesRole$/, onEntry, false],
  ['a membership', /teamroles_association\/\$ref$/, onTop, false],
  ['a privilege addition', /AddPrivilegesRole$/, onTop, true],
  ['a privilege entry of an addition', /AddPrivilegesRole$/, onEntry, true],
]) {
  test(`${what} carrying a field its shape does not declare is refused, not sent`, async () => {
    const r = route({ failing: withField(match, add) });
    if (additive) seedRole(r.org, PM, 'PM', { description: null });
    const spec = additive ? tablesSpec([{ role: 'PM', privileges: READ_TICKET }]) : personaSpec();
    const run = await r.apply(spec, { phases: PHASES, emit: () => {}, warn: () => {} });
    assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
    assert.deepEqual(run.sent.filter((q) => q.method === 'POST' && match.test(q.path)), [], 'no request of that kind left');
    assert.equal(run.sent.filter((q) => /parentroleid|BusinessUnitId/.test(typeof q.body === 'string' ? q.body : JSON.stringify(q.body || ''))).length, 0, 'nothing carrying the added field reached the environment');
  });
}

// --- a screened failure is final for the whole invocation --------------------------------------------------------------------------

test('a persona replacement that fails with a 503, followed by a role lookup the service keeps answering 503: the build is not run again, and the replacement was sent once', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grant-latch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const org = createLifecycleOrg();
  let replaced = 0;
  let afterReplace = false;
  const request = org.request;
  const wrapped = { ...org, request: async (req) => {
    if (isAction('ReplacePrivilegesRole')(req)) { replaced += 1; afterReplace = true; return jsonAnswer(503, { error: { code: '0x80040216', message: 'Service unavailable' } }); }
    // The role grant's own lookup of its role, once the persona's replacement failed.
    if (afterReplace && req.method === 'GET' && /\/roles\?/.test(req.url) && /'PM'/.test(decodeURIComponent(req.url))) return jsonAnswer(503, { error: { code: '0x80040216', message: 'Service unavailable' } });
    return request(req);
  } };
  seedRole(org, PM, 'PM', { description: null });
  const waits = [];
  const harness = createLifecycleHarness(wrapped, root, { observer: { attempt: (ms) => waits.push(ms) } });
  const spec = { ...personaSpec(), personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }], roleGrants: [{ role: 'PM', privileges: READ_TICKET }] };
  // The build answers its halt, or throws it once its runs are spent: either is its outcome.
  let outcome;
  try {
    outcome = (await harness.build(spec, { publish: false, sampleData: false, verify: false })).result;
  } catch (err) {
    outcome = err;
  }
  assert.equal(replaced, 1, `the replacement was sent ${replaced} times`);
  assert.deepEqual(waits, [], 'no wait before another run of the build');
  assert.notEqual(outcome && outcome.ok, true);
  assert.equal(outcome.code, REFUSED, String(outcome.message || outcome.error));
  assert.ok(String(outcome.error || outcome.message).includes(outcomeText('unconfirmed', true)), String(outcome.message || outcome.error));
});

// --- a withheld call is recorded with its outcome and every grant it carried ------------------------------------------------------

const { stampAnswerEvidence } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
const PERSONA_KEY = /^grant:role:dispatcher@root\/new_ticket\/read=user$/;
const keyOfRecord = (run) => ((haltOf(run) || {}).withheld || []).flatMap((w) => w.keys);

test('a persona role create whose connection is reset before any answer is said to have maybe been sent, never to have been sent', async () => {
  const r = route({ transport: (request) => async (req) => (isRoleCreate(req) ? { error: 'read ECONNRESET', code: 'ECONNRESET' } : request(req)) });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes('The role create may have been sent; its result could not be confirmed; replacement and assignments were withheld.'), messageOf(run));
  assert.ok(!messageOf(run).includes(LOST_CREATE), messageOf(run));
  assert.deepEqual(privilegeOrMembership(run.sent), []);
  const [record] = haltOf(run).withheld;
  assert.equal(record.call, 'persona');
  assert.equal(record.name, 'Dispatcher');
  // Its public kind is one of the four a withheld call is said with; that it may never have left is kept beside it.
  assert.equal(record.kind, 'unconfirmed');
  assert.equal(record.dispatch, 'uncertain');
});

test('a persona privilege replacement the transport proves never left is said as not sent', async () => {
  const notSent = () => stampAnswerEvidence({ error: 'Hostname/IP does not match certificate\'s altnames', code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, { kind: 'not-sent', cause: 'tls', diagnosed: true });
  const c = counting(isAction('ReplacePrivilegesRole'), notSent);
  const r = route({ transport: c.transport });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(PARTIAL), messageOf(run));
  assert.doesNotMatch(messageOf(run), /may have been sent|was sent/);
  assert.equal(haltOf(run).withheld[0].kind, 'blocked');
  assert.deepEqual(writesOf(run.sent).filter((w) => /_association\/\$ref$/.test(w)), []);
});

test('a withheld persona call is recorded with its outcome and every grant it carried, and the run prints each of them', async () => {
  const c = counting(isAction('ReplacePrivilegesRole'), FAILURES[0][1]);
  const r = route({ transport: c.transport });
  const run = await r.apply(personaSpec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  const records = haltOf(run).withheld;
  assert.equal(records.length, 1, JSON.stringify(records));
  assert.equal(records[0].call, 'persona');
  assert.equal(records[0].name, 'Dispatcher');
  assert.equal(records[0].kind, 'unconfirmed');
  assert.equal(records[0].keys.length, 1);
  assert.match(records[0].keys[0], PERSONA_KEY);
  assert.ok(messageOf(run).includes(records[0].keys[0]), messageOf(run));
  assert.ok(Object.isFrozen(records) && Object.isFrozen(records[0]) && Object.isFrozen(records[0].keys), 'the record is not changed after it is made');
});

test('an additive call withheld for a reason other than an unconfirmed table prints the grant it carried', async () => {
  let r;
  let security = false;
  r = await twoTablesBuilt({
    failing: { provision: { withTransport: (real) => (wrap) => { security = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      if (security && req.method === 'GET' && /EntityDefinitions\(LogicalName='new_ticket'\)/.test(decodeURIComponent(req.url))) shareReadPrivilege(r.org);
      return request(req);
    },
  });
  const key = pmKey('new_ticket/read=user');
  const run = await r.apply(tablesSpec([{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }]), { phases: ['security'], authorize: [key], emit: () => {}, warn: () => {} });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.ok(messageOf(run).includes(key), messageOf(run));
  assert.deepEqual(keyOfRecord(run), [key]);
  assert.equal(haltOf(run).withheld[0].call, 'role-grant');
  assert.equal(haltOf(run).withheld[0].kind, 'blocked');
});

// --- what the grants read, and when -----------------------------------------------------------------------------------------------
//
// Reads whose answer the run already has are not sent again, and every privilege write still comes right after its own fresh read of the
// tables' definitions and of the privilege map. Each request about a grant is named here, in the order it reached the environment:
//   caller, root       who the build runs as; the root business unit
//   roles A+B          the same-name roles of the personas A and B, in one read
//   definitions a+b    the tables' own definitions (with MetadataId), in one read; `definition a` is one of them read by name
//   holds              what one existing role holds now
//   names              what the privileges beyond a role's declared set are called
//   map                every table's privileges
//   ids a+b            the ids of the tables the roles were given access to, once, when the grants end
//   prepare a          the SDK's own read of a table's privileges, from which it works out what to send
//   create, replace    the writes
// Switch-offs, each failing the exact lists below: `known` and the kept privileges in grant-requests.js preparationReads, readSameNameRoles
// in grant-admission.js answering nothing, and readTableDefinitions in privilege-map.js answering nothing.
// A table the build is still to make is not in the shared answer at admission, so it is read by name once more: only its own 404 says it is absent.
const namesIn = (path, re) => [...path.matchAll(re)].map((m) => m[1]).join('+');
function grantRequest({ method, path }) {
  if (method === 'POST') return path === '/roles' ? 'create' : /\/Microsoft\.Dynamics\.CRM\.ReplacePrivilegesRole$/.test(path) ? 'replace' : undefined;
  if (method !== 'GET') return undefined;
  if (/^\/WhoAmI(\(\))?$/.test(path)) return 'caller';
  if (/^\/businessunits\?.*_parentbusinessunitid_value eq null/.test(path)) return 'root';
  if (/^\/roleprivilegescollection\?/.test(path)) return 'holds';
  if (/^\/privileges\?/.test(path)) return 'names';
  if (/^\/roles\?.*name eq /.test(path)) return `roles ${namesIn(path, /\bname eq '([^']+)'/g)}`;
  if (/^\/EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&/.test(path)) return `definitions ${namesIn(path, /LogicalName eq '([^']+)'/g)}`;
  if (/^\/EntityDefinitions\?\$select=LogicalName,Privileges$/.test(path)) return 'map';
  if (/^\/EntityDefinitions\?\$select=LogicalName,MetadataId&/.test(path)) return `ids ${namesIn(path, /LogicalName eq '([^']+)'/g)}`;
  const one = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,(MetadataId,)?Privileges$/.exec(path);
  return one ? `${one[2] ? 'definition' : 'prepare'} ${one[1]}` : undefined;
}
// The solution's creation record asks who the caller is too, for the organization, right before its first read of itself (by an id that is a version 8 UUID), or before the solution's id in a run without a solution step.
const ofRecord = (q) => q !== undefined && /^\/webresourceset\([0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a/.test(q.path);
const grantRequests = (sent) => sent.filter((q, i) => !(q.path === '/WhoAmI()' && sent.slice(i + 1, i + 4).some(ofRecord))).map(grantRequest).filter(Boolean);
const PERSONAS = ['Dispatcher', 'Planner', 'Auditor', 'Clerk', 'Driver'];
const personasSpec = (names, extra = {}) => personaSpec({ personas: names.map((persona) => ({ persona, jobs: [{ name: 'Work', privileges: [{ entity: 'new_ticket', access: ['read'] }] }], ...(extra[persona] || {}) })) });
const keysOf = (names) => names.map((n) => `grant:role:${n.toLowerCase()}@root/new_ticket/read=user`);
const TABLES = 'new_ticket+appmodule';
const NEW_TABLE = [`definitions ${TABLES}`, 'definition new_ticket', 'map'];
const FRESH = [`definitions ${TABLES}`, 'map', 'replace'];
const PREPARED = ['prepare new_ticket', 'prepare appmodule'];
const quiet = { emit: () => {}, warn: () => {} };
// What a role holds beside what the platform itself puts into every role.
const SERVICE = new Set(SERVICE_ROLE_PRIVILEGES.map((p) => p.id));
const heldBy = (org, name) => {
  const [role] = org.find('roles', (x) => x.name === name);
  return org.find('roleprivilegescollection', (x) => String(x.roleid).toLowerCase() === role.roleid.toLowerCase() && !SERVICE.has(String(x.privilegeid).toLowerCase())).map((x) => String(x.privilegeid).toLowerCase()).sort();
};

for (const count of [1, 2, 5]) {
  test(`${count} new persona role(s): what is already known is not read again, each privilege write follows its own fresh reads, and every role ends with its privileges`, async () => {
    const names = PERSONAS.slice(0, count);
    const r = route();
    const run = await r.apply(personasSpec(names), { phases: PHASES, ...quiet });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    assert.deepEqual(grantRequests(run.sent), [
      'root', 'caller', `roles ${names.join('+')}`, ...NEW_TABLE,
      ...PREPARED,
      ...names.flatMap((name) => [`roles ${name}`, 'create', ...FRESH]), 'ids new_ticket',
    ]);
    const expected = [readPrivilegeOf(r.org, 'new_ticket'), readPrivilegeOf(r.org, 'appmodule')].sort();
    for (const name of names) assert.deepEqual(heldBy(r.org, name), expected, name);
    const unit = `/businessunits(${r.org.IDS.businessUnit})`;
    assert.deepEqual(run.sent.filter((q) => q.method === 'POST' && q.path === '/roles').map((q) => [q.body.name, q.body['businessunitid@odata.bind'].toLowerCase()]), names.map((n) => [n, unit]));
  });
}

test('a spec with no persona and no role grant reads nothing about grants', async () => {
  const run = await route().apply(personaSpec({ personas: [] }), { phases: PHASES, ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.deepEqual(grantRequests(run.sent), []);
});

test('personas in different business units are asked for in one read, and each role is made in its own unit', async () => {
  const r = route();
  r.org.seedRow('businessunits', { businessunitid: ELSEWHERE, name: 'Elsewhere', _parentbusinessunitid_value: r.org.IDS.businessUnit });
  const names = PERSONAS.slice(0, 2);
  const run = await r.apply(personasSpec(names, { Planner: { businessUnitId: ELSEWHERE } }), { phases: PHASES, ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.deepEqual(grantRequests(run.sent), ['root', 'caller', 'roles Dispatcher+Planner', ...NEW_TABLE, ...PREPARED, ...names.flatMap((name) => [`roles ${name}`, 'create', ...FRESH]), 'ids new_ticket']);
  assert.deepEqual(names.map((name) => r.org.find('roles', (x) => x.name === name)[0]._businessunitid_value.toLowerCase()), [r.org.IDS.businessUnit, ELSEWHERE]);
});

// A role that is there already is changed because it is the caller's own, so who the caller is now is asked before each one.
async function rolesBuilt(names, options) {
  const r = route(options);
  const made = await r.apply(personasSpec(names), { phases: PHASES, ...quiet });
  assert.equal(made.result && made.result.ok, true, messageOf(made));
  return r;
}
const REUSED = ['root', 'caller', 'roles Dispatcher+Planner', `definitions ${TABLES}`, 'holds', 'holds'];
test('reused persona roles: individual reads confirm held access at admission, with no privilege map or write', async () => {
  const names = PERSONAS.slice(0, 2);
  const run = await (await rolesBuilt(names)).apply(personasSpec(names), { phases: ['security'], ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  // Every table was read by its name at admission, so the SDK works out each role from those answers, and a role that holds just what they
  // say is not compared with the tables once more. What the platform keeps in every role is told by name, once for both.
  assert.deepEqual(grantRequests(run.sent), ['root', 'caller', 'roles Dispatcher+Planner', 'definition new_ticket', 'definition appmodule', 'holds', 'holds', ...names.map((name) => `roles ${name}`),
    'caller', 'roles Dispatcher', 'holds', 'names', 'caller', 'roles Planner', 'holds', 'ids new_ticket']);
});

test('reused persona roles that lost it: the caller is asked again before each, and the rest is shared as for new ones', async () => {
  const names = PERSONAS.slice(0, 2);
  const r = await rolesBuilt(names);
  for (const name of names) await setRoleAccess(r.org, name);
  const run = await r.apply(personasSpec(names), { phases: ['security'], authorize: keysOf(names), ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.deepEqual(grantRequests(run.sent), [...REUSED, 'map', ...PREPARED, ...names.flatMap((name) => ['caller', `roles ${name}`, `definitions ${TABLES}`, 'holds', 'map', 'replace']), 'ids new_ticket']);
});

test('a token that becomes another account\'s after admission: a reused role is not changed', async () => {
  let writing = false;
  let changed = false;
  const names = PERSONAS.slice(0, 1);
  const r = await rolesBuilt(names, {
    failing: { provision: { withTransport: (real) => (wrap) => { writing = true; return real(wrap); } } },
    transport: (request) => async (req) => {
      const res = await request(req);
      return changed && writing && /\/WhoAmI(\(\))?$/.test(req.url) ? bodyMap((b) => ({ ...b, UserId: '12121212-0000-4000-8000-000000000012' }))(res) : res;
    },
  });
  await setRoleAccess(r.org, names[0]);
  writing = false;
  changed = true;
  const run = await r.apply(personasSpec(names), { phases: ['security'], authorize: keysOf(names), ...quiet });
  assert.ok(haltOf(run), 'the run does not succeed');
  assert.deepEqual(privilegeOrMembership(run.sent), []);
});

// The service's own rules find a role under a name that differs in case: that row is nobody's by its exact name, so nothing is concluded
// from the read that carried it.
for (const [what, rewrite] of [
  ['a row whose name differs in case', (b) => ({ ...b, value: [{ roleid: PM, name: 'DISPATCHER', _businessunitid_value: '11111111-0000-4000-8000-000000000002', description: null, ismanaged: false }] })],
  ['a next page', (b) => ({ ...b, '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.0/roles?$skiptoken=2' })],
  ['that there are more rows, with no link to them', (b) => ({ ...b, '@Microsoft.Dynamics.CRM.morerecords': true })],
]) {
  test(`one read of several personas' roles that answers ${what} settles nothing: each persona is asked for alone`, async () => {
    const names = PERSONAS.slice(0, 2);
    const box = rewriting(/\/roles\?.*name eq 'Dispatcher'.*name eq 'Planner'/, bodyMap(rewrite));
    box.armed = true;
    const run = await box.r.apply(personasSpec(names), { phases: PHASES, ...quiet });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    assert.equal(box.hits, 1);
    assert.deepEqual(grantRequests(run.sent).slice(0, 6), ['root', 'caller', 'roles Dispatcher+Planner', 'roles Dispatcher', 'roles Planner', `definitions ${TABLES}`]);
  });
}

test('a persona name outside printable ASCII is never asked for together with another', async () => {
  const names = ['Dispatcher', 'Planl\u00e4gger'];
  const run = await route().apply(personasSpec(names), { phases: PHASES, ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.deepEqual(grantRequests(run.sent).slice(0, 5), ['root', 'caller', ...names.map((n) => `roles ${n}`), `definitions ${TABLES}`]);
});

for (const [what, rewrite] of [
  ['is refused', () => ({ statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060888', message: 'The query is not supported.' } }) })],
  ['answers a next page', bodyMap((b) => ({ ...b, '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions?$skiptoken=2' }))],
  ['names a table nobody asked for', bodyMap((b) => ({ ...b, value: [...b.value, { ...b.value[0], LogicalName: 'new_other' }] }))],
  ['answers no table at all', bodyMap((b) => ({ ...b, value: [] }))],
]) {
  test(`one read of several tables' definitions that ${what} settles nothing: each table is read by name, at admission and before the write`, async () => {
    const box = rewriting(/\/EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&/, rewrite);
    box.armed = true;
    const run = await box.r.apply(personasSpec(PERSONAS.slice(0, 1)), { phases: PHASES, ...quiet });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    assert.equal(box.hits, 2);
    const byName = [`definitions ${TABLES}`, 'definition new_ticket', 'definition appmodule', 'map'];
    // The app's table was read by its name at admission, which is what the SDK would read of it.
    assert.deepEqual(grantRequests(run.sent), ['root', 'caller', 'roles Dispatcher', ...byName, 'prepare new_ticket', 'roles Dispatcher', 'create', ...byName, 'replace', 'ids new_ticket']);
  });
}

test('a persona\'s own role read that says there are more rows, with no link to them, is not taken as "no such role": refused before any write', async () => {
  const box = rewriting(/\/roles\?.*name eq 'Dispatcher'/, bodyMap((b) => ({ ...b, '@Microsoft.Dynamics.CRM.morerecords': true })));
  box.armed = true;
  const run = await box.r.apply(personasSpec(PERSONAS.slice(0, 1)), { phases: PHASES, ...quiet });
  assert.ok(run.refusal, messageOf(run));
  assert.deepEqual(writesOf(run.sent), []);
});

// A row that is short of a field the decision reads shows less than there is: the role is asked for alone before anything is said of it.
for (const [what, field, given] of [...['roleid', 'description', 'ismanaged', '_createdby_value', '_modifiedby_value'].map((f) => [`without its ${f}`, f]), ['whose description is no text', 'description', false]]) {
  test(`one read of several personas' roles that answers a row ${what}: the roles are asked for alone, and the caller's own are reused`, async () => {
    const names = PERSONAS.slice(0, 2);
    const box = rewriting(/\/roles\?.*name eq 'Dispatcher'.*name eq 'Planner'/, rowsMap(({ [field]: dropped, ...row }) => (row.name === 'Planner' ? { ...row, [field]: given } : { [field]: dropped, ...row })));
    const made = await box.r.apply(personasSpec(names), { phases: PHASES, ...quiet });
    assert.equal(made.result && made.result.ok, true, messageOf(made));
    box.armed = true;
    const run = await box.r.apply(personasSpec(names), { phases: ['security'], authorize: keysOf(names), ...quiet });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    assert.equal(box.hits, 1);
    assert.deepEqual(grantRequests(run.sent).slice(0, 6), ['root', 'caller', 'roles Dispatcher+Planner', 'roles Dispatcher', 'roles Planner', `definitions ${TABLES}`]);
    assert.equal(grantRequests(run.sent).filter((q) => q === 'create').length, 0);
  });
}

for (const [what, rows] of [
  ['leaves out a table that is there', (value) => value.filter((row) => row.LogicalName !== 'new_ticket')],
  ['gives a depth flag that is no boolean', (value) => value.map((row) => (row.LogicalName === 'new_ticket' ? { ...row, Privileges: row.Privileges.map((p) => ({ ...p, CanBeBasic: 'false' })) } : row))],
  ['lists a privilege that is not one', (value) => value.map((row) => (row.LogicalName === 'new_ticket' ? { ...row, Privileges: [null] } : row))],
]) test(`one read of several tables' definitions that ${what}: it is read by name, and its approved grant is made`, async () => {
  const names = PERSONAS.slice(0, 1);
  const box = rewriting(/\/EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&/, bodyMap((b) => ({ ...b, value: rows(b.value) })));
  const made = await box.r.apply(personasSpec([]), { phases: ['solution', 'data-model'], ...quiet });
  assert.equal(made.result && made.result.ok, true, messageOf(made));
  box.armed = true;
  const run = await box.r.apply(personasSpec(names), { phases: ['security'], authorize: keysOf(names), ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.equal(box.hits, 2);
  const byName = [`definitions ${TABLES}`, 'definition new_ticket', 'map'];
  assert.deepEqual(grantRequests(run.sent), ['root', 'caller', 'roles Dispatcher', ...byName, 'prepare appmodule', 'roles Dispatcher', 'create', ...byName, 'replace', 'ids new_ticket']);
  assert.ok(heldBy(box.r.org, 'Dispatcher').includes(readPrivilegeOf(box.r.org, 'new_ticket')));
});

// --- the SDK's preparation, kept from one persona to the next ---------------------------------------------------------------------

const PREPARATION = /\/EntityDefinitions\(LogicalName='new_ticket'\)\?\$select=LogicalName,Privileges$/;
const withoutWrite = (privileges) => privileges.filter((p) => p.PrivilegeType !== 'Write');
const WRITER = { Planner: { jobs: [{ name: 'Work', privileges: [{ entity: 'new_ticket', access: ['write'] }] }] } };
for (const [what, first, spec, needs] of [
  ['does not list what the second persona needs', (b) => ({ ...b, Privileges: withoutWrite(b.Privileges) }), WRITER, 'Write'],
  ['says it is a part of the list, though it holds what both need', (b) => ({ ...b, 'Privileges@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/next' }), {}, 'Read'],
]) {
  test(`a first persona's read of a table's privileges that ${what}: the second persona's call asks once more and gets its role`, async () => {
    const names = PERSONAS.slice(0, 2);
    let reads = 0;
    const box = rewriting(PREPARATION, (res) => ((reads += 1) === 1 ? bodyMap(first)(res) : res));
    box.armed = true;
    const run = await box.r.apply(personasSpec(names, spec), { phases: PHASES, ...quiet });
    assert.equal(run.result && run.result.ok, true, messageOf(run));
    const requests = grantRequests(run.sent);
    assert.equal(requests.filter((q) => q === 'prepare new_ticket').length, 2, requests.join('\n'));
    assert.equal(requests.filter((q) => q === 'prepare appmodule').length, 1, 'the table whose answer was enough is not asked for again');
    const needed = box.r.org.metadata.tables.get('new_ticket').Privileges.find((p) => p.PrivilegeType === needs).PrivilegeId.toLowerCase();
    assert.ok(heldBy(box.r.org, 'Planner').includes(needed));
  });
}

// Two tables whose privileges, as the first persona's call read them, share one privilege: enough for each table on its own, but the second
// persona reads them at different depths, which the SDK refuses for a privilege two tables share. The service no longer says so.
test('kept privileges that fit table by table but not together: the second persona\'s call is prepared once more from fresh reads, before anything is created', async () => {
  const shared = '77777777-0000-4000-8000-000000000007';
  const seen = new Set();
  const box = rewriting(/\/EntityDefinitions\(LogicalName='new_(ticket|note)'\)\?\$select=LogicalName,Privileges$/, bodyMap((b) => {
    if (seen.has(b.LogicalName)) return b;
    seen.add(b.LogicalName);
    return { ...b, Privileges: b.Privileges.map((p) => (p.PrivilegeType === 'Read' ? { ...p, PrivilegeId: shared } : p)) };
  }));
  box.armed = true;
  const works = (privileges) => ({ jobs: [{ name: 'Work', privileges }] });
  const spec = personasSpec(PERSONAS.slice(0, 2), {
    Dispatcher: works([{ entity: 'new_ticket', access: ['create'] }, { entity: 'new_note', access: ['create'] }]),
    Planner: works([{ entity: 'new_ticket', access: ['read'], scope: 'user' }, { entity: 'new_note', access: ['read'], scope: 'organization' }]),
  });
  const run = await box.r.apply({ ...spec, entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')] }, { phases: PHASES, ...quiet });
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  const requests = grantRequests(run.sent);
  const [first, second] = requests.map((q, i) => (q === 'create' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(requests.slice(first, second).filter((q) => q.startsWith('prepare')), ['prepare new_ticket', 'prepare new_note', 'prepare appmodule']);
  assert.equal(requests.filter((q) => q === 'create').length, 2);
  assert.deepEqual(heldBy(box.r.org, 'Planner'), ['new_ticket', 'new_note', 'appmodule'].map((t) => readPrivilegeOf(box.r.org, t)).sort());
});

// The second persona's call is worked out from the table's privileges as the first one's read them. By the time it is sent the service gives
// them other ids: the access is the one that was checked, so it is granted under the ids the table has now, as when each call read it afresh.
const renumber = (org) => { const t = org.metadata.tables.get('new_ticket'); t.Privileges = t.Privileges.map((p, i) => ({ ...p, PrivilegeId: `88888888-0000-4000-8000-${String(i).padStart(12, '0')}` })); };
async function renumberedBetween(names, options) {
  let r;
  let replaced = 0;
  r = route({ ...options, transport: (request) => async (req) => {
    const res = await request(req);
    if (req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname) && (replaced += 1) === 1) renumber(r.org);
    return res;
  } });
  return { r, run: await r.apply(personasSpec(names), { phases: PHASES, ...quiet }) };
}
test('a table whose privilege ids change after the first persona\'s call: the second persona is granted the ids read right before its request', async () => {
  const names = PERSONAS.slice(0, 2);
  const { r, run } = await renumberedBetween(names);
  assert.equal(run.result && run.result.ok, true, messageOf(run));
  assert.deepEqual(heldBy(r.org, 'Planner'), [readPrivilegeOf(r.org, 'new_ticket'), readPrivilegeOf(r.org, 'appmodule')].sort());
});

test('the same change, with the SDK asking for a deeper level: that is not what the older ids explain, so it is refused', async () => {
  const deeper = (roleSpec) => ({ ...roleSpec, jobs: roleSpec.jobs.map((j) => ({ ...j, privileges: j.privileges.map((p) => ({ ...p, scope: 'organization' })) })) });
  const { r, run } = await renumberedBetween(PERSONAS.slice(0, 2), { failing: { view: { createPersonaRole: (real) => (roleSpec, opts) => real(JSON.stringify(roleSpec).includes('Planner') ? deeper(roleSpec) : roleSpec, opts) } } });
  assert.match(messageOf(run), /privileges other than the ones this build checked/);
  assert.deepEqual(heldBy(r.org, 'Planner'), []);
});

test('a privilege asked for at a deeper level than the one checked is refused, not sent', async () => {
  const deeper = (roleSpec) => ({ ...roleSpec, jobs: roleSpec.jobs.map((j) => ({ ...j, privileges: j.privileges.map((p) => ({ ...p, scope: 'organization' })) })) });
  const r = route({ failing: { view: { createPersonaRole: (real) => (roleSpec, opts) => real(deeper(roleSpec), opts) } } });
  const run = await r.apply(personaSpec(), { phases: PHASES, ...quiet });
  assert.equal((haltOf(run) || {}).code, REFUSED, messageOf(run));
  assert.match(messageOf(run), /privileges other than the ones this build checked/);
  assert.deepEqual(privilegeOrMembership(run.sent), []);
});

test('a build that is run again after the service was unavailable prepares its personas anew, and grants what the service says then', async (t) => {
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const org = createLifecycleOrg();
  const seen = [];
  let down = false;
  const wrapped = { ...org, request: async (req) => {
    const path = decodeURIComponent(req.url).replace(/^.*\/api\/data\/v[\d.]+/, '');
    const name = grantRequest({ method: req.method, path });
    if (name) seen.push(name);
    // The SDK's own role lookup, right before the create, comes after both tables were prepared.
    if (name === 'roles Dispatcher' && seen.includes('prepare appmodule') && !seen.includes('again')) down = true;
    if (down && name === 'roles Dispatcher') return jsonAnswer(503, { error: { code: '0x80040216', message: 'Service unavailable' } });
    return org.request(req);
  } };
  const harness = createLifecycleHarness(wrapped, makeTempDir('grant-again-'), { observer: { attempt: () => { down = false; seen.push('again'); } } });
  const { result } = await harness.build(personasSpec(PERSONAS.slice(0, 1)), { publish: false, sampleData: false, verify: false });
  assert.equal(result.ok, true, String(result.error || result.message));
  const again = seen.indexOf('again');
  assert.ok(again > 0, seen.join('\n'));
  assert.deepEqual(seen.slice(0, again).filter((n) => n.startsWith('prepare')), PREPARED);
  assert.deepEqual(seen.slice(again).filter((n) => n.startsWith('prepare')), PREPARED);
  assert.ok(heldBy(org, 'Dispatcher').includes(readPrivilegeOf(org, 'new_ticket')));
});

// What a shared answer must never do: let a write leave that the environment, as it is at that moment, does not allow.
for (const [what, change] of [
  ['the table is replaced by another of its name', (org) => replaceTable(org, 'new_ticket')],
  ['someone else makes a role of the second persona\'s name', (org) => seedRole(org, PM, 'Planner', { _createdby_value: '12121212-0000-4000-8000-000000000012' })],
]) {
  test(`after the first persona's replacement ${what}: nothing is granted for the second`, async () => {
    let r;
    let replaced = 0;
    r = route({ transport: (request) => async (req) => {
      const res = await request(req);
      if (req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname) && (replaced += 1) === 1) change(r.org);
      return res;
    } });
    const run = await r.apply(personasSpec(PERSONAS.slice(0, 2), { Planner: { assignTo: { teams: [TEAM_C] } } }), { phases: PHASES, ...quiet });
    assert.ok(haltOf(run), 'the run does not succeed');
    assert.equal(replaced, 1, writesOf(run.sent).join('\n'));
    assert.deepEqual(writesOf(run.sent).filter((w) => w.includes(TEAM_C)), []);
  });
}
