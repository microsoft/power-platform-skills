'use strict'; // @test area=features layer=root kind=behaviour
// Each grant call the security phase sends is matched, whole, against the record admission froze for it (engine/build/grant-admission.js
// `calls`): the persona role's name, business unit, assignments and app access, and every member table's admitted incarnation and
// privilege ids and depths. A spec object changed while the build runs, a table replaced after admission, or a table whose privileges
// changed after admission is not what was admitted: the call is withheld unsent and the run ends incomplete. A member whose table this
// run creates (deferred at admission) is compiled when it is sent, and does not stand in for the admitted privileges of the tables
// beside it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');

const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const TEAM = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PM = '33333333-3333-3333-3333-333333333333';
const SECURITY = ['solution', 'data-model', 'app-shell', 'security'];
const DISPATCHER_TICKET = 'grant:role:dispatcher@root/new_ticket/read=user';
const PLANNER_TICKET = 'grant:role:planner@root/new_ticket/read=user';
const PM_TICKET = 'grant:role:pm@root/new_ticket/read=user';

const tableOf = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } });
const specOf = (extra) => ({
  solution: { uniqueName: 'GC', displayName: 'GC', publisherPrefix: 'new' },
  app: { name: 'GC App', description: 'd' },
  entities: [tableOf('new_ticket', 'Ticket'), tableOf('new_made', 'Made')],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  ...extra,
});
const job = (...tables) => [{ name: 'Work', privileges: tables.map((entity) => ({ entity, access: ['read'] })) }];

// A fake environment where an earlier run made new_ticket, and `change(req, state)` runs on every request this run sends after its
// first write (admission sends only reads, so it never sees one), before the fake answers it.
async function routeWith(change) {
  const state = { armed: false, fired: 0, live: false }; // live from the run under test on: the earlier run that made new_ticket is not changed
  const r = directWriterRoute({ transport: (request) => async (req) => {
    if (state.live && state.armed && change) change(req, state, r);
    if (req.method !== 'GET') state.armed = true;
    return request(req);
  } });
  r.org.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  r.org.seedRow('roles', { roleid: PM, name: 'PM', description: null, _businessunitid_value: r.org.IDS.businessUnit, _parentrootroleid_value: PM, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: r.org.IDS.user, _modifiedby_value: r.org.IDS.user });
  state.armed = false;
  const made = await r.apply(specOf({ entities: [tableOf('new_ticket', 'Ticket')] }), { phases: ['solution', 'data-model'] });
  assert.equal(made.result && made.result.ok, true, JSON.stringify(made.error || made.refusal || made.result));
  state.armed = false;
  state.live = true;
  return { r, state };
}
const pathOf = (req) => decodeURIComponent(new URL(req.url).pathname);
const roleOf = (r, name) => r.org.find('roles', (x) => x.name === name)[0];
const privilegeWritesOn = (run, roleId) => writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w) && roleId && w.toLowerCase().includes(String(roleId).toLowerCase()));
const withheld = (run) => {
  assert.ok(run.error, `the run must not finish as if every grant were sent: ${JSON.stringify(run.result && run.result.ok)}`);
  assert.equal(run.error.code, REFUSED, run.error.message);
};

// --- the persona call is the one admitted: its role, its assignments and its privileges ---------------------------------------------

test('control: two personas, unchanged while the build runs, are each sent their replacement and the declared membership', async () => {
  const { r } = await routeWith();
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_made') }, { persona: 'Planner', jobs: job('new_made', 'new_ticket'), assignTo: { teams: [TEAM] } }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [PLANNER_TICKET], emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, String((run.error && run.error.message) || JSON.stringify(run.result)));
  assert.equal(privilegeWritesOn(run, roleOf(r, 'Planner').roleid).length, 1);
  assert.equal(writesOf(run.sent).filter((w) => w.includes(`teams(${TEAM})/teamroles_association`)).length, 1);
});

test('a persona given another team while the build runs: no membership the admission did not see is sent', async () => {
  const { r } = await routeWith((req, state) => {
    if (!state.fired && req.method === 'POST' && /ReplacePrivilegesRole$/.test(pathOf(req))) { state.fired += 1; spec.personas[1].assignTo = { teams: [TEAM] }; }
  });
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_made') }, { persona: 'Planner', jobs: job('new_made') }] });
  const run = await r.apply(spec, { phases: SECURITY, emit: () => {}, warn: () => {} });
  withheld(run);
  assert.deepEqual(writesOf(run.sent).filter((w) => /teamroles_association/.test(w)), [], 'no membership was sent');
});

test('a persona whose privileges are narrowed while the build runs: its replacement is withheld', async () => {
  const { r } = await routeWith((req, state) => {
    if (!state.fired && req.method === 'POST' && /ReplacePrivilegesRole$/.test(pathOf(req))) { state.fired += 1; spec.personas[1].jobs = job('new_made'); }
  });
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_made') }, { persona: 'Planner', jobs: job('new_made', 'new_ticket') }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [PLANNER_TICKET], emit: () => {}, warn: () => {} });
  withheld(run);
  const planner = roleOf(r, 'Planner');
  assert.deepEqual(privilegeWritesOn(run, planner && planner.roleid), [], 'no replacement reached the Planner role');
});

test('a persona whose app access is turned off while the build runs: its replacement is withheld', async () => {
  const { r } = await routeWith((req, state) => {
    if (!state.fired && req.method === 'POST' && /ReplacePrivilegesRole$/.test(pathOf(req))) { state.fired += 1; spec.personas[1].appAccess = false; }
  });
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_made') }, { persona: 'Planner', jobs: job('new_made') }] });
  const run = await r.apply(spec, { phases: SECURITY, emit: () => {}, warn: () => {} });
  withheld(run);
  const planner = roleOf(r, 'Planner');
  assert.deepEqual(privilegeWritesOn(run, planner && planner.roleid), [], 'no replacement reached the Planner role');
});

// --- each member table is the incarnation admission read, with the privileges admission compiled -----------------------------------

test('a table replaced after admission (its id changed): the grant on it is withheld', async () => {
  const { r } = await routeWith((req, state, route) => {
    if (!state.fired && req.method === 'POST' && pathOf(req).endsWith('/roles')) { state.fired += 1; route.org.metadata.tables.get('new_ticket').MetadataId = '99999999-0000-4000-8000-000000000097'; }
  });
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_ticket') }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [DISPATCHER_TICKET], emit: () => {}, warn: () => {} });
  withheld(run);
  const dispatcher = roleOf(r, 'Dispatcher');
  assert.deepEqual(privilegeWritesOn(run, dispatcher && dispatcher.roleid), [], 'no replacement reached the Dispatcher role');
});

test('a table this run creates does not stand in for the admitted privileges of the table beside it', async () => {
  // new_made is created by this run (its member is compiled when it is sent); new_ticket was admitted with its privilege ids. The read
  // privilege of new_ticket answers with another id from the run's first write on, so every later read agrees on the new id: the
  // replacement is withheld, not sent with an id admission never saw.
  const { r } = await routeWith((req, state, route) => {
    if (!state.fired) {
      state.fired += 1;
      const read = route.org.metadata.tables.get('new_ticket').Privileges.find((p) => p.PrivilegeType === 'Read');
      read.PrivilegeId = '99999999-0000-4000-8000-000000000096';
    }
  });
  const spec = specOf({ personas: [{ persona: 'Dispatcher', jobs: job('new_ticket', 'new_made') }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [DISPATCHER_TICKET], emit: () => {}, warn: () => {} });
  withheld(run);
  const dispatcher = roleOf(r, 'Dispatcher');
  assert.deepEqual(privilegeWritesOn(run, dispatcher && dispatcher.roleid), [], 'no replacement reached the Dispatcher role');
});

// --- the additive call is the one admitted ----------------------------------------------------------------------------------------

test('control: a role grant unchanged while the build runs is sent', async () => {
  const { r } = await routeWith();
  const spec = specOf({ roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'] }, { entity: 'new_made', access: ['read'] }] }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [PM_TICKET], emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, String((run.error && run.error.message) || JSON.stringify(run.result)));
  assert.equal(privilegeWritesOn(run, PM).length, 1);
});

test('a role grant narrowed while the build runs: its grant is withheld, not sent as a part of what was admitted', async () => {
  const { r } = await routeWith((req, state) => {
    if (!state.fired && req.method === 'GET' && /\/roles\?/.test(req.url) && /PM/.test(decodeURIComponent(req.url))) { state.fired += 1; spec.roleGrants[0].privileges = [spec.roleGrants[0].privileges[1]]; }
  });
  const spec = specOf({ roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'] }, { entity: 'new_made', access: ['read'] }] }] });
  const run = await r.apply(spec, { phases: SECURITY, authorize: [PM_TICKET], emit: () => {}, warn: () => {} });
  withheld(run);
  assert.deepEqual(privilegeWritesOn(run, PM), [], 'no grant reached the PM role');
});
