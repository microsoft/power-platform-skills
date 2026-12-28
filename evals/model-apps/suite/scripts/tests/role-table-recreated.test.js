'use strict'; // @test area=features layer=root kind=behaviour
// A table deleted and made again under the same name while a build gives roles access to it. It is another table, which nobody approved, so
// the build stops as incomplete and names the role, the table and what to do; it never reports success for a role settled on the old one.
// Where the old table shared privileges with another table a role keeps those, so it looks unchanged: only the table's id tells
// (engine/build/writer/grant-recreated.js).
//
// What the fake environment (helpers/fake-lifecycle-org.js) takes for granted here, none of it measured live: a table made again has
// another MetadataId and other ids for its own privileges; a privilege another table lists too stays in the roles when one table goes; and a
// grant of a privilege that no longer exists is refused.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute } = require('./helpers/direct-writer-route.js');
const { roleAccess, privilegeIdOf } = require('./helpers/role-access.js');
const { SERVICE_ROLE_PRIVILEGES } = require('./helpers/fake-lifecycle-org.js');

const PM = '33333333-3333-3333-3333-333333333333';
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
const both = (persona) => ({ persona, jobs: [{ name: 'Work', privileges: [{ entity: 'new_ticket', access: ['read'] }, { entity: 'new_note', access: ['read'] }] }] });
const appSpec = (extra = {}) => ({
  solution: { uniqueName: 'GA', displayName: 'GA', publisherPrefix: 'new' },
  app: { name: 'GA App', description: 'd' },
  entities: [table('new_ticket', 'Ticket'), table('new_note', 'Note')],
  personas: [both('Dispatcher'), both('Planner')],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  ...extra,
});
const keysOf = (names) => names.flatMap((n) => ['new_ticket', 'new_note'].map((t) => `grant:role:${n}@root/${t}/read=user`));
const KEYS = keysOf(['dispatcher', 'planner']);
const quiet = { emit: () => {}, warn: () => {} };

const web = (org, method, path, body) => org.request({ url: `${org.origin}/api/data/v9.2/${path}`, method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033 }] });
async function removeTable(org, name) {
  const res = await web(org, 'DELETE', `EntityDefinitions(LogicalName='${name}')`);
  assert.equal(res.statusCode, 204, res.body);
}
async function recreate(org, name, { sharing = false } = {}) {
  await removeTable(org, name);
  const res = await web(org, 'POST', 'EntityDefinitions', { '@odata.type': 'Microsoft.Dynamics.CRM.EntityMetadata', SchemaName: name, DisplayName: label(name), DisplayCollectionName: label(`${name}s`), OwnershipType: 'UserOwned', HasActivities: false, HasNotes: false, Attributes: [{ '@odata.type': 'Microsoft.Dynamics.CRM.StringAttributeMetadata', SchemaName: `${name}name`, IsPrimaryName: true, DisplayName: label('Name'), MaxLength: 100, FormatName: { Value: 'Text' }, RequiredLevel: { Value: 'None' } }] });
  assert.ok(res.statusCode < 300, res.body);
  if (sharing) shareRead(org);
}
// Ticket's read privilege becomes note's: the platform then lists that one privilege under both tables.
function shareRead(org) {
  const note = org.metadata.tables.get('new_note').Privileges.find((p) => p.PrivilegeType === 'Read');
  const ticket = org.metadata.tables.get('new_ticket');
  const own = ticket.Privileges.find((p) => p.PrivilegeType === 'Read').PrivilegeId;
  ticket.Privileges = ticket.Privileges.map((p) => (p.PrivilegeType === 'Read' ? note : p));
  org.rowsOf('privileges').delete(String(own).toLowerCase());
}

const isRead = (re) => (req) => req.method === 'GET' && re.test(decodeURIComponent(req.url));
const isIds = isRead(/\/EntityDefinitions\?\$select=LogicalName,MetadataId(&|$)/);
const isIdsPath = (r) => r.method === 'GET' && /^\/EntityDefinitions\?\$select=LogicalName,MetadataId(&|$)/.test(r.path);
const isReplace = (req) => req.method === 'POST' && /ReplacePrivilegesRole$/.test(req.url);
// The SDK's own look for a persona's role, right before it makes or changes it (admission looks for both, there, in one read, long before).
const lookFor = (name) => (req) => isRead(new RegExp(`/roles\\?.*name eq '${name}'`))(req) && !/ or /.test(decodeURIComponent(req.url));

const createOf = (name) => (req) => req.method === 'POST' && /\/roles$/.test(req.url) && JSON.parse(req.body).name === name;

// The app without its roles, or (`roles`) as a whole first build left it; then the moment the table is made again: `at(req)` picks the request
// of the next run before (or, `after`, right after) which it happens, once.
async function route({ roles = false, sharing = false, spec = appSpec() } = {}) {
  const state = {};
  const r = directWriterRoute({ transport: (request) => async (req) => {
    if (state.answer) { const given = await state.answer(req, request); if (given) return given; }
    const due = state.at && state.at(req);
    if (due && !state.after) { state.at = undefined; await state.then(); }
    const res = await request(req);
    if (due && state.after) { state.at = undefined; await state.then(); }
    return res;
  } });
  r.org.seedRow('roles', { roleid: PM, name: 'PM', description: null, _businessunitid_value: r.org.IDS.businessUnit, _parentrootroleid_value: PM, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: r.org.IDS.user, _modifiedby_value: r.org.IDS.user });
  const tables = await r.apply({ ...spec, personas: [], roleGrants: [] }, { phases: ['solution', 'data-model', 'app-shell'], ...quiet });
  assert.ok(tables.result && tables.result.ok, said(tables));
  if (sharing) shareRead(r.org);
  const run = (options = {}) => r.apply(spec, { phases: ['solution', 'data-model', 'app-shell', 'security'], ...quiet, ...options });
  if (roles) { const first = await run({ authorize: [...KEYS, PM_KEY] }); assert.ok(first.result && first.result.ok, said(first)); }
  const when = (at, then, { after = false } = {}) => Object.assign(state, { at, after, then });
  return { org: r.org, run, state, when };
}
const PM_KEY = 'grant:role:pm@root/new_ticket/read=user';
const said = (run) => String((run.refusal && run.refusal.message) || (run.error && run.error.message) || (run.result && JSON.stringify(run.result.errors || run.result.error)));
const succeeded = (run) => assert.equal(run.result && run.result.ok, true, said(run));
const privilegeWrites = (run) => run.sent.filter((q) => q.method === 'POST' && /PrivilegesRole$/.test(q.path));
const roleId = (org, name) => org.find('roles', (x) => x.name === name)[0].roleid;
const SERVICE = new Set(SERVICE_ROLE_PRIVILEGES.map((p) => p.id));
const heldIds = (org, name) => org.find('roleprivilegescollection', (x) => x.roleid === roleId(org, name) && !SERVICE.has(String(x.privilegeid).toLowerCase())).map((x) => String(x.privilegeid).toLowerCase()).sort();
// Exactly what the design declares, on the tables that are there now, and nothing beside it.
function exact(org, names = ['Dispatcher', 'Planner']) {
  const want = [...new Set(['new_ticket', 'new_note', 'appmodule'].map((t) => String(privilegeIdOf(org, t, 'read')).toLowerCase()))].sort();
  for (const name of names) {
    assert.deepEqual(heldIds(org, name), want, name);
    assert.deepEqual(roleAccess(org, name, ['new_ticket', 'new_note', 'appmodule']), { 'new_ticket/read': 1, 'new_note/read': 1, 'appmodule/read': 8 }, name);
  }
}
function incomplete(run, ...says) {
  assert.ok(run.error, 'the run must not end as if every role were settled');
  for (const re of says) assert.match(run.error.message, re);
}

// The run ends incomplete, and names the role, the table and what to do next.
function stops(run, role = 'Dispatcher') {
  assert.ok(run.error, 'the run must not end as if every role were settled');
  const line = run.error.message.split('\n').find((l) => new RegExp(`[Rr]ole '${role}'.*the table 'new_ticket' `).test(l));
  assert.ok(line, run.error.message);
  assert.match(line, /deleted and made again/);
  assert.match(line, /\bRun the same command again\./);
}
const onNewTable = (org, ...names) => names.map((name) => roleAccess(org, name, ['new_ticket']));

const MOMENTS = [
  ['before the first role is made', () => createOf('Dispatcher'), false, 'Dispatcher'],
  ['between two roles', () => createOf('Planner'), false, 'Planner'],
  ['after the last role was given its access', () => { let n = 0; return (req) => isReplace(req) && (n += 1) === 2; }, true, 'Dispatcher'],
];
for (const [what, at, after, role] of MOMENTS) {
  for (const sharing of [false, true]) {
    test(`new roles, ${sharing ? 'a table that shared its privilege' : 'a table with privileges of its own'} made again ${what}: the run stops, and the next one asks for approval of the new table`, async () => {
      const { org, run, when } = await route({ sharing });
      when(at(), () => recreate(org, 'new_ticket'), { after });
      stops(await run({ authorize: KEYS }), role);
      assert.deepEqual(onNewTable(org, role), [{}], 'an approval of the old table gives nothing on the new one');
      // The rerun reads the new table: its access is new, so it needs the key, and nothing is sent without it.
      const asked = await run();
      assert.ok(asked.refusal, said(asked));
      assert.match(asked.refusal.message, /--authorize grant:role:planner@root\/new_ticket\/read=user/);
      const again = await run({ authorize: KEYS });
      succeeded(again);
      exact(org);
    });
  }
}

// Where the old table shared its privilege with a table that is still there, the roles look unchanged throughout.
for (const sharing of [true, false]) {
  for (const [what, at] of [['before the first role is compared', () => lookFor('Dispatcher')], ['between two roles', () => lookFor('Planner')], ['once both roles were compared', () => isIds]]) {
    test(`unchanged roles that held the access through ${sharing ? 'a shared privilege' : 'the table\'s own privilege'}, the table made again ${what}: the run stops and sends no privilege, with the keys or without`, async () => {
      for (const authorize of [[], KEYS]) {
        const { org, run, when } = await route({ roles: true, sharing });
        when(at(), () => recreate(org, 'new_ticket'));
        const again = await run({ authorize });
        stops(again, 'Planner');
        assert.deepEqual(privilegeWrites(again), []);
        assert.deepEqual(onNewTable(org, 'Dispatcher', 'Planner'), [{}, {}]);
      }
    });
  }
}

test('a table made again that shares the same privilege as before is another table all the same: the run stops, and the next one ends well', async () => {
  const { org, run, when } = await route({ roles: true, sharing: true });
  when(isIds, () => recreate(org, 'new_ticket', { sharing: true }));
  const again = await run();
  stops(again);
  assert.deepEqual(privilegeWrites(again), []);
  succeeded(await run());
  exact(org);
});

test('a role someone else made, its table made again after the grant: the run stops, and nothing more is given', async () => {
  const { org, run, when } = await route({ spec: appSpec({ personas: [], roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }] }) });
  when(isIds, () => recreate(org, 'new_ticket'));
  const again = await run({ authorize: [PM_KEY] });
  stops(again, 'PM');
  assert.deepEqual(onNewTable(org, 'PM'), [{}]);
  assert.equal(privilegeWrites(again).length, 1);
});

test('a table this build made, then made again by someone else once its role was settled: the run stops and says so', async () => {
  const state = {};
  const r = directWriterRoute({ transport: (request) => async (req) => { if (isIds(req) && !state.done) { state.done = true; await recreate(r.org, 'new_ticket'); } return request(req); } });
  const again = await r.apply(appSpec(), { phases: ['solution', 'data-model', 'app-shell', 'security'], ...quiet });
  stops(again);
  assert.deepEqual(onNewTable(r.org, 'Dispatcher'), [{}]);
});

const REFUSED = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read access' } }) };
const json = (res, change) => ({ ...res, body: JSON.stringify(change(JSON.parse(res.body))) });
const isTicketByName = isRead(/\/EntityDefinitions\(LogicalName='new_ticket'\)\?\$select=LogicalName,MetadataId,Privileges$/);
const CHECKED_BY_NAME = /^\/EntityDefinitions\(LogicalName='new_(ticket|note)'\)\?\$select=LogicalName,MetadataId,Privileges$/;

for (const [what, answer] of [
  ['refused', () => REFUSED],
  ['cut short', async (req, request) => json(await request(req), (b) => ({ ...b, '@odata.nextLink': `${req.url}&$skiptoken=1` }))],
]) {
  test(`the read of the tables' ids ${what}: each table is asked for by name, and the build ends well`, async () => {
    const { org, run, state } = await route({ roles: true });
    const strong = [];
    let ended = false;
    state.answer = (req, request) => {
      if (isIds(req)) { ended = true; return answer(req, request); }
      if (ended && isRead(/\/EntityDefinitions\(LogicalName=/)(req)) strong.push(req.headers.Consistency);
      return undefined;
    };
    const again = await run();
    succeeded(again);
    assert.deepEqual(privilegeWrites(again), []);
    exact(org);
    assert.deepEqual(strong, ['Strong', 'Strong'], 'not a cached definition');
    assert.equal(again.sent.slice(-2).filter((q) => CHECKED_BY_NAME.test(q.path)).length, 2);
  });
}

// Two answers that disagree tell nothing, whichever of them is the newer: the service can still answer one of them from a cache.
for (const [what, listed, named] of [
  ['the table made again, the one by name still its old definition', undefined, 'old'],
  ['another id, the one by name the table as it was', (b) => ({ ...b, value: b.value.map((r) => (r.LogicalName === 'new_ticket' ? { ...r, MetadataId: '99999999-0000-4000-8000-000000000093' } : r)) }), undefined],
  ['no such table, the one by name the table as it was', (b) => ({ ...b, value: b.value.filter((r) => r.LogicalName !== 'new_ticket') }), undefined],
]) {
  test(`the read of the tables' ids shows ${what}: the run stops, names the table and says to run the same command again`, async () => {
    const { org, run, state } = await route({ roles: true, sharing: true });
    let old;
    state.answer = async (req, request) => {
      if (isTicketByName(req) && !old) { old = await request(req); return old; }
      if (isIds(req)) { if (named) await recreate(org, 'new_ticket'); return listed && json(await request(req), listed); }
      return named && isTicketByName(req) ? old : undefined;
    };
    const again = await run();
    incomplete(again, /Role 'Dispatcher': its access to 'new_ticket' is not confirmed: the table 'new_ticket' could not be read for sure when its access was checked\. .*Run the same command again\./);
    assert.doesNotMatch(again.error.message, /'new_note' could not/);
    assert.deepEqual(privilegeWrites(again), []);
  });
}

test('a table no read shows when the grants end: the run is incomplete, names it and says to run the same command again', async () => {
  const { org, run, state } = await route({ roles: true });
  let ended = false;
  state.answer = (req) => {
    if (isIds(req)) ended = true;
    return ended && isRead(/\/EntityDefinitions(\?|\(LogicalName='new_ticket')/)(req) ? REFUSED : undefined;
  };
  const again = await run();
  incomplete(again, /Role 'Dispatcher': its access to 'new_ticket' is not confirmed: the table 'new_ticket' could not be read for sure/, /Run the same command again\./);
  assert.doesNotMatch(again.error.message, /'new_note' could not/);
  assert.deepEqual(privilegeWrites(again), []);
  exact(org);
});

test('a table deleted after its roles were settled and not made again: the run is incomplete and says so', async () => {
  const { org, run, when } = await route({ roles: true });
  when(isIds, () => removeTable(org, 'new_ticket'));
  incomplete(await run(), /its access to 'new_ticket' is not confirmed: the table 'new_ticket' was deleted while this build ran\. .*Run the same command again\./);
});

test('a table made again between the last read and the privilege request: the service refuses the old privilege, and the run names the table', async () => {
  const { org, run, when } = await route();
  when(isReplace, () => recreate(org, 'new_ticket'));
  incomplete(await run({ authorize: KEYS }), /Persona role 'Dispatcher': the privilege replacement did not complete: .*; the table 'new_ticket' was deleted and made again while this build ran\. Run the same command again\./);
  assert.deepEqual(heldIds(org, 'Dispatcher'), []);
});

for (const [what, options, authorize] of [['new', {}, KEYS], ['unchanged', { roles: true }, []]]) {
  test(`${what} roles on tables nobody touches: one request more than without this check, for every role and table together, and the last about them`, async () => {
    const { org, run } = await route(options);
    const again = await run({ authorize });
    succeeded(again);
    exact(org);
    const ids = again.sent.filter(isIdsPath);
    assert.equal(ids.length, 1);
    assert.match(ids[0].path, /LogicalName eq 'new_ticket' or LogicalName eq 'new_note'$/);
    assert.equal(again.sent.filter((q) => /^\/EntityDefinitions/.test(q.path)).at(-1), ids[0]);
    assert.equal(privilegeWrites(again).length, what === 'new' ? 2 : 0);
  });
}

test('a build whose personas are given no table reads no ids', async () => {
  const { run } = await route({ spec: appSpec({ personas: [] }) });
  const again = await run();
  succeeded(again);
  assert.deepEqual(again.sent.filter(isIdsPath), []);
});
