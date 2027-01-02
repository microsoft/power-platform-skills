'use strict'; // @test area=features layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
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
const fs = require('node:fs');
const path = require('node:path');
const { directWriterRoute } = require('../helpers/direct-writer-route.js');
const { roleAccess, privilegeIdOf } = require('../helpers/role-access.js');
const { SERVICE_ROLE_PRIVILEGES } = require('../helpers/fake-lifecycle-org.js');
const { untrackedGrants } = require('../helpers/tracked-grants.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
const { firstBuildRecord } = require('../../../../../../plugins/model-apps/engine/build/grant-first-build.js');
const { grantPlanLines, linkTables } = require('../../../../../../plugins/model-apps/engine/features/security/grant-approval.js');
const { labelGrantPlan } = require('../../../../../../plugins/model-apps/engine/build/grant-plan.js');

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
const PM_KEY = 'grant:role:pm@root/new_ticket/read=user';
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

const seedPm = (org) => org.seedRow('roles', { roleid: PM, name: 'PM', description: null, _businessunitid_value: org.IDS.businessUnit, _parentrootroleid_value: PM, _parentroleid_value: null, _roletemplateid_value: null, ismanaged: false, iscustomizable: { Value: true }, _createdby_value: org.IDS.user, _modifiedby_value: org.IDS.user });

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
  seedPm(r.org);
  const tables = await r.apply({ ...spec, personas: [], roleGrants: [] }, { phases: ['solution', 'data-model', 'app-shell'], ...quiet });
  assert.ok(tables.result && tables.result.ok, said(tables));
  if (sharing) shareRead(r.org);
  const run = (options = {}) => r.apply(spec, { phases: ['solution', 'data-model', 'app-shell', 'security'], ...quiet, ...options });
  if (roles) { const first = await run({ authorize: [...KEYS, PM_KEY] }); assert.ok(first.result && first.result.ok, said(first)); }
  const when = (at, then, { after = false } = {}) => Object.assign(state, { at, after, then });
  return { org: r.org, run, state, when };
}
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

// The tables are not there yet when the grants are decided. A key given for them, or none, counts for the table this build makes and no other.
const ALL = ['solution', 'data-model', 'app-shell', 'security'];
const PM_GRANT = { personas: [], roleGrants: [{ role: 'PM', privileges: [{ entity: 'new_ticket', access: ['read'], scope: 'user' }] }] };
const isPrepare = isRead(/\/EntityDefinitions\(LogicalName='new_ticket'\)\?\$select=LogicalName,Privileges$/);
for (const [what, spec, role, keys, at] of [
  ['a new role', appSpec(), 'Dispatcher', KEYS, () => createOf('Dispatcher')],
  ['a role someone else made', appSpec(PM_GRANT), 'PM', [PM_KEY], () => isPrepare],
  ['a new role, settled already', appSpec(), 'Dispatcher', KEYS, () => isIds],
]) {
  for (const authorize of [keys, []]) {
    test(`a table this build made, then replaced, for ${what}, ${authorize.length ? 'its access approved before the table was there' : 'with no key'}: the run stops, asks for no key, and gives nothing on the new table`, async () => {
      const state = {};
      const r = directWriterRoute({ transport: (request) => async (req) => { if (state.at && state.at(req)) { state.at = undefined; await recreate(r.org, 'new_ticket'); } return request(req); } });
      seedPm(r.org);
      state.at = at();
      const again = await r.apply(spec, { phases: ALL, authorize, ...quiet });
      assert.equal(state.at, undefined, 'the table was replaced');
      stops(again, role);
      assert.doesNotMatch(again.error.message, /--authorize/);
      assert.deepEqual(onNewTable(r.org, role), [{}]);
    });
  }
}

test('a table whose create got no usable answer, its access approved: the build cannot tell that it made it, so the run stops, and the next one gives the access', async () => {
  const state = { lose: true };
  const r = directWriterRoute({ transport: (request) => async (req) => {
    const res = await request(req);
    if (state.lose && req.method === 'POST' && /\/EntityDefinitions$/.test(req.url) && /new_ticket/i.test(req.body)) { state.lose = false; return { statusCode: 503, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'Service unavailable' } }) }; }
    return res;
  } });
  const run = () => r.apply(appSpec(), { phases: ALL, authorize: KEYS, ...quiet });
  incomplete(await run(), /this build could not confirm it created 'new_ticket' in this run, and an approval counts only for a table it made or checked\. Run the same command again\./);
  assert.deepEqual(r.org.find('roles', (x) => x.name === 'Dispatcher'), []);
  succeeded(await run());
  exact(r.org);
});

// The table that holds the links of an N:N relationship exposes no privileges (measured; helpers/fake-lifecycle-metadata.js), so no approval and
// no further run gives a role access to it: the build says that, before it writes anything when the table is there, else in the run that makes it.
for (const [what, extra] of [['under its own name', { intersectEntityName: 'new_ticketnotes' }], ['under the relationship\'s name', {}]]) {
  const name = extra.intersectEntityName || 'new_ticket_new_note_nn';
  const linked = (more) => appSpec({ relationships: [{ type: 'ManyToMany', entity1: 'new_ticket', entity2: 'new_note', schemaName: 'new_ticket_new_note_nn', ...extra }], ...more });
  const privileges = [{ entity: name, access: ['read'], scope: 'user' }];
  const words = new RegExp(`Entity '${name}' exposes no privileges \\(unknown or non-securable entity\\)\\. No role can be given access to it, so take it out of the spec's grants\\.`);
  for (const [who, spec, key] of [
    ['a new persona role', linked({ personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Work', privileges }] }] }), `grant:role:dispatcher@root/${name}/read=user`],
    ['a role someone else made', linked({ personas: [], roleGrants: [{ role: 'PM', privileges }] }), `grant:role:pm@root/${name}/read=user`],
  ]) {
    const started = async (there) => {
      const r = directWriterRoute({});
      seedPm(r.org);
      if (there) succeeded(await r.apply({ ...spec, personas: [], roleGrants: [] }, { phases: ALL, ...quiet }));
      return r;
    };
    test(`access to the table of an N:N relationship that is there, ${what}, for ${who}: refused before anything is written, with its approval or without`, async () => {
      const r = await started(true);
      for (const authorize of [[], [key]]) {
        const run = await r.apply(spec, { phases: ALL, authorize, ...quiet });
        assert.match(said(run), words);
        assert.doesNotMatch(said(run), /same command again|--authorize/);
        assert.deepEqual(run.sent.filter((q) => q.method !== 'GET').map((q) => `${q.method} ${q.path}`), []);
      }
    });
    test(`access to the table of an N:N relationship the spec declares and nothing has made yet, ${what}, for ${who}: refused from the spec, before anything is asked or written`, async () => {
      const r = await started(false);
      for (const authorize of [[], [key]]) {
        const run = await r.apply(spec, { phases: ALL, authorize, ...quiet });
        assert.ok(run.refusal, said(run));
        assert.match(said(run), words);
        assert.doesNotMatch(said(run), /same command again|--authorize/i);
        assert.deepEqual(run.sent.filter((q) => q.method !== 'GET'), []);
      }
      const plan = grantPlanLines(spec).filter((l) => l.includes(name)).join('\n');
      assert.match(plan, words);
      assert.doesNotMatch(plan, /--authorize/, 'the offline plan offers no key for it either');
    });
  }
}

test('a table the spec declares as its own keeps its grant, though a relationship names it for its links', () => {
  const own = appSpec({ relationships: [{ type: 'ManyToMany', entity1: 'new_ticket', entity2: 'new_note', schemaName: 'new_x', intersectEntityName: 'new_ticket' }] });
  assert.deepEqual([...linkTables(own)], []);
  assert.match(grantPlanLines(own).join('\n'), /--authorize grant:role:dispatcher@root\/new_ticket\/read=user/);
});

// The data stage of a new app and then its full build, two invocations over one workspace: a persona's access to a table the first one made
// needs no key (engine/build/grant-first-build.js) while everything shows that it is still that table, in that first build, with nothing in it
// but what the build's own sample rows account for. grant-cli-handoff.test.js runs the same through the command line; here is each thing that,
// alone, makes the full build ask as it asks about an existing table.
const DATA = ['solution', 'data-model', 'sample-data'];
const SAMPLES = { new_ticket: [{ new_ticketname: 'One' }, { new_ticketname: 'Two' }] };
async function stagedBuild({ spec = appSpec({ sampleData: SAMPLES }), sampleData = true, config } = {}) {
  // This user's account of first builds, outside the workspace (scripts/host/first-build-account.js), one of its own for each case.
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = config || makeTempDir('account-');
  const hooks = {};
  const r = directWriterRoute({ transport: (request) => async (req) => (hooks.answer && await hooks.answer(req, request)) || request(req) });
  seedPm(r.org);
  const workspaceDir = makeTempDir('first-build-');
  const run = async (what, options) => {
    const { phases } = options;
    const answer = await r.apply(what, { env: r.org.origin, workspaceDir, sampleData: true, firstBuild: firstBuildRecord(nodeWriterPorts(), { spec: what, environment: r.org.origin, workspaceDir }), ...quiet, ...options });
    if (!answer.refusal) openJournal(workspaceDir, { apply: true, ...(phases === ALL ? {} : { phases }) }).close({ status: answer.result && answer.result.ok ? 'complete' : 'halt' });
    return answer;
  };
  succeeded(await run(spec, { phases: DATA, sampleData }));
  const folder = path.join(workspaceDir, 'first-build-tables');
  const file = fs.existsSync(folder) && path.join(folder, fs.readdirSync(folder).find((name) => name.endsWith('.json')));
  const account = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'first-build');
  // Changes this user's own record of `table`.
  const own = (table, change) => { for (const name of fs.readdirSync(account)) { const at = path.join(account, name); const d = JSON.parse(fs.readFileSync(at, 'utf8')); if (d.table === table) fs.writeFileSync(at, JSON.stringify(change(d))); } };
  const rewrite = (change) => fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8')))));
  return { org: r.org, spec, hooks, workspaceDir, folder, file, rewrite, account, own, run, full: (what = spec, options = {}) => run(what, { phases: ALL, ...options }) };
}
const SOMEBODY = '22222222-0000-4000-8000-0000000000aa';
const aTicket = (org) => [...org.rowsOf('new_tickets').values()][0];
const DISPATCHER_KEY = 'grant:role:dispatcher@root/new_ticket/read=user';
const refusing = (re) => ({ hooks }) => { hooks.answer = async (req) => (req.method === 'GET' && re.test(decodeURIComponent(req.url)) ? { statusCode: 403, headers: {}, body: '{}' } : null); };
const line = ({ workspaceDir }, text) => fs.appendFileSync(path.join(workspaceDir, 'build-log.jsonl'), `${text}\n`);

test('the data stage and then the full build: the personas have their access and nothing is asked, with the sample rows of the first in the table', async () => {
  const b = await stagedBuild();
  assert.equal(b.org.rowsOf('new_tickets').size, 2);
  line(b, JSON.stringify({ event: 'run-start', apply: true }));
  line(b, JSON.stringify({ event: 'run-end', status: 'halt' })); // a full build that stopped does not end the first build
  const items = [{ phase: 'security', label: '' }];
  await labelGrantPlan(items, b.spec, { provision: { dataverse: { get: async (where) => { const res = await web(b.org, 'GET', String(where).replace(/^\//, '')); return { status: res.statusCode, body: JSON.parse(res.body) }; } } }, firstBuild: firstBuildRecord(nodeWriterPorts(), { spec: b.spec, environment: b.org.origin, workspaceDir: b.workspaceDir }) });
  assert.equal(items.filter((i) => /Table made by this app's first build: no approval needed\.$/.test(i.label)).length, 4, items.map((i) => i.label).join('\n'));
  succeeded(await b.full());
  exact(b.org);
});

for (const [what, change] of [
  ['the workspace has no record of the tables', ({ folder }) => fs.rmSync(folder, { recursive: true })],
  ['the record is cut short', ({ file }) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, -9))],
  ['the record is of another environment', ({ rewrite }) => rewrite((d) => ({ ...d, environment: 'f'.repeat(64) }))],
  ['the record does not name the table', ({ rewrite }) => rewrite((d) => ({ ...d, tables: { new_note: d.tables.new_note } }))],
  ['this user has no account of it, as with somebody else\'s workspace', () => { process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('account-'); }],
  ['this user\'s own account names another table id', ({ own }) => own('new_ticket', (d) => ({ ...d, id: SOMEBODY }))],
  ['this user\'s own account does not read', ({ account }) => { for (const name of fs.readdirSync(account)) fs.writeFileSync(path.join(account, name), '{'); }],
  ['the record is of another solution', ({ rewrite }) => rewrite((d) => ({ ...d, solution: SOMEBODY }))],
  ['the records name another entity set than the table has, one with no row in it', (b) => { b.rewrite((d) => ({ ...d, tables: { ...d.tables, new_ticket: { ...d.tables.new_ticket, rows: 'new_notes' } } })); b.own('new_ticket', (d) => ({ ...d, rows: 'new_notes' })); }],
  ['somebody else owns one of its rows', ({ org }) => { aTicket(org).data._ownerid_value = SOMEBODY; }],
  ['the table was deleted and made again', ({ org }) => recreate(org, 'new_ticket')],
  ['somebody else has a row in it', ({ org }) => { const [id] = org.rowsOf('new_tickets').keys(); org.rowsOf('new_tickets').get(id).data._createdby_value = SOMEBODY; }],
  ['somebody else has changed one of its sample rows', ({ org }) => { Object.assign(aTicket(org).data, { new_ticketname: 'Actual order', _modifiedby_value: SOMEBODY, modifiedon: '2026-10-02T00:00:00Z' }); }],
  ['a sample row was changed since its create, by this account last', ({ org }) => { aTicket(org).data.modifiedon = '2026-10-02T00:00:00Z'; }],
  ['it holds more rows than the sample ones, all by this account', ({ org }) => { org.seedRow('new_tickets', { new_ticketname: 'Imported' }); }],
  // Two tables can have one collection name, which then leads to the one or to the other (live-verified). The read of the rows asks for the key column of this table, which
  // the other one does not have, so the other one's rows are never counted as this one's: it answers 400, and nothing is granted without a question.
  ['somebody else has a row in it, and its address leads to another table', (b) => {
    aTicket(b.org).data._createdby_value = SOMEBODY;
    b.hooks.answer = async (req) => (req.method === 'GET' && /\/new_tickets\?\$select=new_ticketid,_createdby_value/.test(decodeURIComponent(req.url))
      ? { statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80060888', message: "Could not find a property named 'new_ticketid' on type 'Microsoft.Dynamics.CRM.new_tickete'." } }) } : null);
  }],
  ['this account sees only its own rows in it', ({ org }) => { org.callerPrivileges.set('prvReadnew_ticket', [{ Depth: 'Basic' }]); }],
  ['this account sees it through a record filter', ({ org }) => { org.callerPrivileges.set('prvReadnew_ticket', [{ Depth: 'Global', RecordFilterId: SOMEBODY }]); }],
  ['what this account can see does not read', refusing(/RetrieveUserSetOfPrivilegesByNames/)],
  ['its rows do not read', refusing(/\/new_tickets\?/)],
  ['a build here has finished, by its baseline', ({ workspaceDir }) => fs.writeFileSync(path.join(workspaceDir, 'last-applied.json'), '{}')],
  ['a build here has finished, by its log', (b) => { line(b, JSON.stringify({ event: 'run-start', apply: true })); line(b, JSON.stringify({ event: 'run-end', status: 'complete' })); }],
  ['the build log does not read whole', (b) => line(b, '{"event":"run-')],
  ['there is no build log', ({ workspaceDir }) => fs.rmSync(path.join(workspaceDir, 'build-log.jsonl'))],
]) {
  test(`the full build after a data stage asks for the key when ${what}`, async () => {
    const b = await stagedBuild();
    await change(b);
    const run = await b.full();
    assert.ok(run.refusal, said(run));
    assert.match(run.refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
    assert.deepEqual(run.sent.filter((q) => q.method !== 'GET'), []);
  });
}

// A backdated sample row differs in its two times with nobody having changed it. Off (the times left out for its whole table): the edit of the
// ordinary row beside it is not seen.
for (const [what, extra, change, asks] of [
  ['both unchanged', {}, () => {}, false],
  ['the ordinary one changed since', {}, (backdated, ordinary) => { ordinary.modifiedon = '2026-10-02T00:00:00Z'; }, true],
  ['the ordinary one, which came with a state, changed since', { statecode: 0, statuscode: 1 }, (backdated, ordinary) => { ordinary.modifiedon = '2026-10-02T00:00:00Z'; }, true],
  ['the backdated one last changed by somebody else', {}, (backdated) => { backdated._modifiedby_value = SOMEBODY; }, true],
]) {
  test(`a backdated sample row beside an ordinary one, ${what}: the full build ${asks ? 'asks' : 'does not ask'}`, async () => {
    const b = await stagedBuild({ spec: appSpec({ sampleData: { new_ticket: [{ new_ticketname: 'One', overriddencreatedon: '2020-01-01T00:00:00Z' }, { new_ticketname: 'Two', ...extra }] } }) });
    const [backdated, ordinary] = ['One', 'Two'].map((name) => [...b.org.rowsOf('new_tickets').values()].find((row) => row.data.new_ticketname === name).data);
    backdated.createdon = '2020-01-01T00:00:00Z'; // as the platform stores it
    change(backdated, ordinary);
    const run = await b.full();
    if (asks) assert.match(run.refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
    else { succeeded(run); exact(b.org); }
  });
}

// The rows are looked at again right before the privilege write, many steps after the decision.
const atAppCreate = (b, then) => { b.hooks.answer = async (req) => { if (req.method === 'POST' && /\/appmodules(\?|$)/.test(req.url)) { b.hooks.answer = null; await then(); } return null; }; };
for (const [what, change] of [
  ['added a row to a first-build table', ({ org }) => org.seedRow('new_tickets', { new_ticketname: 'Payroll', _createdby_value: SOMEBODY, _modifiedby_value: SOMEBODY })],
  ['changed one of its sample rows', ({ org }) => Object.assign(aTicket(org).data, { _modifiedby_value: SOMEBODY })],
]) {
  test(`somebody else ${what} while the build ran: no role gets access to it, the stop says why, and the next run lists the key`, async () => {
    const b = await stagedBuild();
    atAppCreate(b, () => change(b));
    const run = await b.full();
    incomplete(run, /Persona role 'Dispatcher': rows were added to 'new_ticket' or changed in it since this build checked it, so access to it needs the maker's approval\. The next run lists the key to approve\./);
    assert.doesNotMatch(run.error.message, /--authorize/);
    assert.deepEqual(privilegeWrites(run), []);
    assert.deepEqual(onNewTable(b.org, 'Dispatcher', 'Planner'), [{}, {}]);
    assert.match((await b.full()).refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
  });
}

test('the rows of a first-build table do not read right before the grant: it is withheld, and the same command finishes', async () => {
  const b = await stagedBuild();
  atAppCreate(b, () => refusing(/\/new_tickets\?/)(b));
  const run = await b.full();
  incomplete(run, /the rows of 'new_ticket' could not be read again right before its access was granted\. Run the same command again\./);
  assert.deepEqual(privilegeWrites(run), []);
  b.hooks.answer = null;
  succeeded(await b.full());
  exact(b.org);
});

test('the sample rows this run adds are expected beside the rows this account had there by hand', async () => {
  const keyed = { ...table('new_ticket', 'Ticket'), alternateKeys: [{ schemaName: 'new_TicketKey', displayName: 'Ticket key', columns: ['new_ticketname'] }] };
  const b = await stagedBuild({ spec: appSpec({ sampleData: SAMPLES, entities: [keyed, table('new_note', 'Note')] }), sampleData: false });
  for (const name of ['Mine', 'Mine too']) b.org.seedRow('new_tickets', { new_ticketname: name });
  succeeded(await b.run(b.spec, { phases: ['solution', 'data-model', 'sample-data', 'app-shell', 'security'] }));
  assert.equal(b.org.rowsOf('new_tickets').size, 4);
  exact(b.org);
});

test('the full build after a data stage asks for a role somebody else made, and for a table the spec now calls existing', async () => {
  const b = await stagedBuild();
  const existing = { ...b.spec, entities: [{ ...table('new_ticket', 'Ticket'), existing: true }, table('new_note', 'Note')] };
  const asked = await b.full(existing);
  assert.match(asked.refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
  assert.doesNotMatch(asked.refusal.message, /new_note\/read/, 'the other table is still its own');
  const granted = await b.full({ ...b.spec, roleGrants: PM_GRANT.roleGrants });
  assert.match(granted.refusal.message, new RegExp(`--authorize ${PM_KEY}`));
  assert.doesNotMatch(granted.refusal.message, /--authorize grant:role:(dispatcher|planner)/);
});

test('a workspace edited to name an existing table as its own: the full build asks', async () => {
  const b = await stagedBuild({ sampleData: false });
  await recreate(b.org, 'new_ticket'); // a table no build made, with somebody else's data soon or not yet
  const { MetadataId } = b.org.metadata.tables.get('new_ticket');
  b.rewrite((d) => ({ ...d, ended: false, tables: { ...d.tables, new_ticket: { id: String(MetadataId).toLowerCase(), rows: 'new_tickets' } } }));
  fs.writeFileSync(path.join(b.workspaceDir, 'build-log.jsonl'), '');
  assert.match((await b.full()).refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
});

test('a first build that is over stays over when the workspace is put back as it was before', async () => {
  for (const without of [false, true]) { // with the workspace's own record there when the build finishes, or away
    const b = await stagedBuild();
    const saved = makeTempDir('saved-');
    fs.cpSync(b.workspaceDir, saved, { recursive: true });
    if (without) fs.rmSync(b.folder, { recursive: true });
    succeeded(await b.full(undefined, without ? { authorize: KEYS } : {}));
    fs.rmSync(b.workspaceDir, { recursive: true });
    fs.cpSync(saved, b.workspaceDir, { recursive: true });
    const wider = both('Dispatcher');
    wider.jobs[0].privileges[0] = { entity: 'new_ticket', access: ['read', 'write'] };
    const run = await b.full({ ...b.spec, personas: [wider, both('Planner')] });
    assert.match(String(run.refusal && run.refusal.message), /--authorize grant:role:dispatcher@root\/new_ticket\/read=user,write=user/);
  }
});

test('the same app built anew after its solution was removed has a first build of its own', async () => {
  const first = await stagedBuild();
  succeeded(await first.full());
  const config = process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
  const again = await stagedBuild({ config });
  assert.notEqual(first.org.find('solutions', (s) => s.uniquename === 'GA')[0].solutionid, again.org.find('solutions', (s) => s.uniquename === 'GA')[0].solutionid);
  succeeded(await again.full());
  exact(again.org);
});

test('a config folder that cannot be written: every build runs as it would, and the full one asks', async () => {
  const blocked = path.join(makeTempDir('account-'), 'a-file');
  fs.writeFileSync(blocked, '');
  const b = await stagedBuild({ config: blocked });
  assert.match((await b.full()).refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
  succeeded(await b.full(undefined, { authorize: KEYS }));
});

test('a table the organization owns has no owner to read: its rows are judged without one, and nothing is asked', async () => {
  const b = await stagedBuild();
  const ticket = b.org.metadata.tables.get('new_ticket');
  ticket.OwnershipType = 'OrganizationOwned';
  for (const name of ['ownerid', 'owninguser', 'owningteam', 'owningbusinessunit']) ticket.Attributes.delete(name);
  const run = await b.full();
  succeeded(run);
  assert.ok(run.sent.filter((q) => /^\/new_tickets\?/.test(q.path)).every((q) => !/_ownerid_value/.test(q.path)));
  exact(b.org);
});

test('a sample row whose spec names its owner is that owner\'s without a question, once', async () => {
  const spec = appSpec({ sampleData: { new_ticket: [{ new_ticketname: 'One', 'ownerid@odata.bind': `/systemusers(${SOMEBODY})` }, { new_ticketname: 'Two' }] } });
  const owned = (b, name) => { [...b.org.rowsOf('new_tickets').values()].find((row) => row.data.new_ticketname === name).data._ownerid_value = SOMEBODY; };
  const b = await stagedBuild({ spec, sampleData: false });
  for (const name of ['One', 'Two']) b.org.seedRow('new_tickets', { new_ticketname: name });
  owned(b, 'One');
  succeeded(await b.full(undefined, { sampleData: false }));
  const c = await stagedBuild({ spec, sampleData: false });
  for (const name of ['One', 'Two']) { c.org.seedRow('new_tickets', { new_ticketname: name }); owned(c, name); }
  assert.match((await c.full(undefined, { sampleData: false })).refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
});

test('a first-build table that shares its privilege with a table the persona is not given: refused before anything is sent, as with a key', async () => {
  const b = await stagedBuild();
  shareRead(b.org);
  const run = await b.full({ ...b.spec, personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Work', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }] });
  assert.match(said(run), /Granting read on 'new_ticket' would also grant it on 'new_note'/);
  assert.deepEqual(run.sent.filter((q) => q.method !== 'GET'), []);
});

test('once the roles have had their access, wider access asks, before the build has finished too', async () => {
  const b = await stagedBuild();
  succeeded(await b.run(b.spec, { phases: ALL }));
  fs.writeFileSync(path.join(b.workspaceDir, 'build-log.jsonl'), ''); // as if that build had stopped after its roles
  const wider = both('Dispatcher');
  wider.jobs[0].privileges[0] = { entity: 'new_ticket', access: ['read', 'write'] };
  const run = await b.full({ ...b.spec, personas: [wider, both('Planner')] });
  assert.match(run.refusal.message, /--authorize grant:role:dispatcher@root\/new_ticket\/read=user,write=user/);
});

test('a table of the first build made again after the decision and before its role: the run stops as for any other, and the next one asks', async () => {
  const b = await stagedBuild();
  const isCreate = createOf('Dispatcher');
  b.hooks.answer = async (req) => { if (isCreate(req)) { b.hooks.answer = null; await recreate(b.org, 'new_ticket'); } return null; };
  stops(await b.full());
  assert.deepEqual(onNewTable(b.org, 'Dispatcher'), [{}]);
  assert.match((await b.full()).refusal.message, new RegExp(`--authorize ${DISPATCHER_KEY}`));
});

// Every place that adds privileges to a role hands the id of their table to the last read. helpers/direct-writer-route.js holds every run that
// ends well to that (helpers/tracked-grants.js), in this file and in every other that uses it:
//   a persona's role: tables there before, tables this run makes    the tests above and role-grant-held.test.js
//   a role someone else made (`roleGrants`)                         above
//   a flow's own step; its access put into a replacement; a flow found by its name, or known by its recorded table    bpf-security-roles.test.js
// A place is reached only through one of these calls, so another call, or another writer of the platform's actions, has to be added here too.
test('the calls and requests that give a role privileges are these, in these files', () => {
  const root = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'vendor' || entry.name === 'node_modules') continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.[cm]?js$/.test(entry.name)) continue;
      const code = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/ .*$/, '')).join('\n');
      const calls = [...code.matchAll(/\.(createPersonaRole|addEntityPrivilegesToRole|createSecurityRole)\(|\b(ReplacePrivilegesRole|AddPrivilegesRole)\b/g)].map((m) => m[1] || m[2]);
      if (calls.length) found[path.relative(root, file).replace(/\\/g, '/')] = calls.sort();
    }
  };
  for (const dir of ['engine', 'scripts']) walk(path.join(root, dir));
  assert.deepEqual(found, {
    'engine/build/writer/grant-boundary.js': ['AddPrivilegesRole', 'ReplacePrivilegesRole'],
    'engine/build/writer/security.js': ['addEntityPrivilegesToRole', 'addEntityPrivilegesToRole', 'createPersonaRole'],
  });
});

test('control: access on a table the last read left out is found, sent or only held', async () => {
  const { org, run } = await route();
  succeeded(await run({ authorize: KEYS }));
  const role = roleId(org, 'Dispatcher');
  const get = (p) => ({ method: 'GET', url: `${org.origin}/api/data/v9.0/${p}` });
  const holds = get(`roleprivilegescollection?$select=roleid&$filter=roleid eq ${role}`);
  const ids = (...names) => get(`EntityDefinitions?$select=LogicalName,MetadataId&$filter=${names.map((n) => `LogicalName eq '${n}'`).join(' or ')}`);
  const send = { method: 'POST', url: `${org.origin}/api/data/v9.0/roles(${role})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, body: JSON.stringify({ Privileges: [{ PrivilegeId: privilegeIdOf(org, 'new_note', 'read'), Depth: 'Basic' }] }) };
  assert.deepEqual(untrackedGrants(org, appSpec(), [holds, holds, ids('new_ticket', 'new_note')]), []);
  assert.deepEqual(untrackedGrants(org, appSpec(), [holds, holds, ids('new_ticket')]), ['prvReadnew_note of new_note']);
  assert.deepEqual(untrackedGrants(org, appSpec({ personas: [] }), [send, ids('new_ticket')]), ['prvReadnew_note of new_note']);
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
