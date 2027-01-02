'use strict'; // @test area=features layer=entry kind=behaviour
// A persona's role is found by its name in its business unit, and building it replaces its whole set of rights. So a second app whose persona has the name of a role another app's build made would take that role over, and the
// people of the other app would lose what they have (seen live: exit 0, no approval, no word). A build stops before its first write when it would take rights out of a role that nothing shows to be this app's.
// Whole builds over the REAL vendored SDK and the plugin's own HTTP client, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const LIMIT = { timeout: 240000 };
const spec = ({ app = 'Logs', solution = 'contoso', table = 'contoso_log', access = ['read', 'write'], role = 'Clerk', more = {} } = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: solution, displayName: `${solution} solution`, publisherPrefix: 'contoso' },
  app: { name: app },
  entities: [{ schemaName: table, displayName: table.slice(8), pluralName: `${table.slice(8)}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  personas: [{ persona: role, jobs: [{ name: 'Work', privileges: [{ entity: table, access, scope: 'organization' }] }], ...more }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: table, title: 'Records' }] }] }] },
});
const OTHER = { app: 'Visits', solution: 'visits', table: 'contoso_visit' };
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');
const OWNER_READS = /appmoduleroles_association\/any|^GET \/solutioncomponents\?\$select=objectid,_solutionid_value/;

function world(options) {
  const org = createLifecycleOrg(options);
  let on = () => null, sent = [];
  const request = async (req) => { sent.push(req); return (await on(req)) || org.request(req); };
  // Each app is built from a folder of its own; `maker()` is a folder nothing was built from yet.
  const maker = () => {
    const harness = createLifecycleHarness({ ...org, request }, makeTempDir('another-app-'));
    return async (s, { authorize = [], answer = () => null, ...rest } = {}) => {
      on = answer;
      sent = [];
      const { result, log = [] } = await harness.build(s, { authorize, verify: false, ...rest }).catch((stop) => ({ result: { ok: false, error: stop.message, code: stop.code } }));
      return { ok: result.ok, code: result.code, message: String(result.error || ((result.errors || [])[0] || {}).message || (result.errors || [])[0] || ''), log, result, sent: sent.map((r) => `${r.method} ${pathOf(r)}`), writes: sent.filter((r) => r.method !== 'GET').map(pathOf) };
    };
  };
  const role = (name = 'Clerk') => org.find('roles', (r) => r.name === name)[0];
  const rights = (name) => org.find('roleprivilegescollection', (p) => p.roleid === role(name).roleid).map((p) => p.privilegeid).sort();
  return { org, maker, role, rights };
}
const key = (id) => `replace:role:clerk@root/${id}`;

test('a second app whose persona has the name of another app\'s role stops before it writes: it names that app and what would go, and each way out it offers ends green', LIMIT, async () => {
  const { maker, role, rights } = world();
  const first = maker(), second = maker();
  assert.equal((await first(spec())).ok, true);
  const before = rights(), { roleid } = role();
  const r = await second(spec(OTHER));
  assert.deepEqual([r.ok, r.writes, rights()], [false, [], before], r.message);
  assert.match(r.message, /^This build stopped before it changed anything/);
  assert.ok(r.message.includes(`Persona role 'Clerk' in the root business unit is there already, and it is not this app's: it is used by the app 'Logs' and is in the solution 'contoso solution' (contoso). This build would replace its rights, and whoever holds it would lose: read, write on contoso_log (organization). Give this persona another name in the App Spec: it then gets a role of its own. Only if this role is to become this app's, run the same command again with: --authorize ${key(roleid)}`), r.message);
  const renamed = await second(spec({ ...OTHER, role: 'Visit Clerk' }));
  assert.deepEqual([renamed.ok, rights()], [true, before], renamed.message);
  const approved = await maker()(spec({ ...OTHER, app: 'Visits Two', solution: 'visitstwo', table: 'contoso_trip' }), { authorize: [key(roleid)] });
  assert.equal(approved.ok, true, approved.message);
  assert.notDeepEqual(rights(), before);
});

test('once approved, the next build takes nothing away and asks nothing; taking more away asks again while the other app still uses the role, and names it', LIMIT, async () => {
  const { maker, role, rights } = world();
  assert.equal((await maker()(spec())).ok, true);
  const second = maker();
  assert.equal((await second(spec(OTHER), { authorize: [key(role().roleid)] })).ok, true);
  const same = await second(spec(OTHER)), held = rights();
  assert.equal(same.ok, true, same.message);
  const fewer = await second(spec({ ...OTHER, access: ['read'] }));
  assert.deepEqual([fewer.ok, fewer.writes, rights()], [false, [], held], fewer.message);
  assert.ok(fewer.message.includes(`is there already, and it is not this app's alone: the app 'Logs' uses it too. This build would replace its rights, and whoever holds it would lose: write on contoso_visit (organization). Give this persona another name in the App Spec: it then gets a role of its own. Only if those rights may go, run the same command again with: --authorize ${key(role().roleid)}`), fewer.message);
  // And so the first app's own next build: its rights went with the approval, and giving them back takes the other app's.
  const first = await maker()(spec());
  assert.deepEqual([first.ok, first.writes, rights()], [false, [], held], first.message);
  assert.match(first.message, /the app 'Visits' uses it too/);
});

test('two apps in one solution: the role of the first is not the second\'s', LIMIT, async () => {
  const { maker, rights } = world();
  assert.equal((await maker()(spec())).ok, true);
  const before = rights();
  const r = await maker()(spec({ ...OTHER, solution: 'contoso' }));
  assert.deepEqual([r.ok, r.writes, rights()], [false, [], before], r.message);
  assert.match(r.message, /it is used by the app 'Logs'\. This build would replace/);
});

test('the app\'s own role is changed as before, also from a folder nothing was built from: rights the spec no longer gives go without an approval', LIMIT, async () => {
  for (const more of [{}, { appAccess: false }]) {
    const { maker, rights } = world();
    assert.equal((await maker()(spec({ more }))).ok, true);
    const before = rights();
    const r = await maker()(spec({ more, access: ['read'] }));
    assert.equal(r.ok, true, r.message);
    assert.equal(rights().length, before.length - 1);
  }
});

test('a rebuild that takes no right away asks nothing more: whose the role is, is not looked at', LIMIT, async () => {
  const { maker } = world();
  const build = maker();
  assert.equal((await build(spec())).ok, true);
  const same = await build(spec());
  assert.equal(same.ok, true, same.message);
  assert.deepEqual(same.sent.filter((line) => OWNER_READS.test(line)), []);
  assert.ok(same.sent.filter((line) => /^GET \/privileges\?/.test(line)).length <= 1, 'the names of what the service keeps in every role are asked for once');
});

test('what cannot be read does not count as this app\'s', LIMIT, async () => {
  const no = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no' } }) };
  const { maker, org, role } = world();
  const build = maker();
  assert.equal((await build(spec())).ok, true);
  const unread = await build(spec({ access: ['read'] }), { answer: (req) => (req.method === 'GET' && OWNER_READS.test(`GET ${pathOf(req)}`) ? no : null) });
  assert.deepEqual([unread.ok, unread.writes], [false, []]);
  assert.match(unread.message, /is there already, and whether it is this app's could not be read\. This build would replace its rights, and whoever holds it would lose: write on contoso_log \(organization\)\. Run the same command again once it can be read\./);
});

// What a build leaves that stopped right after making its role: our description, this identity, no app, no solution.
const MARKER = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';
const BELOW = '22222222-0000-4000-8000-00000000000b', ROOT = '11111111-0000-4000-8000-000000000002';
async function leftBehind(unit = ROOT) {
  const w = world();
  const call = (method, at, body) => w.org.request({ method, url: `${w.org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const build = w.maker();
  assert.equal((await build({ ...spec(), personas: [] })).ok, true);
  if (unit === BELOW) assert.equal((await call('POST', 'businessunits', { businessunitid: BELOW, name: 'Field', 'parentbusinessunitid@odata.bind': `/businessunits(${ROOT})` })).statusCode, 204);
  assert.equal((await call('POST', 'roles', { name: 'Clerk', description: MARKER, 'businessunitid@odata.bind': `/businessunits(${unit})` })).statusCode, 204);
  const { roleid } = w.role();
  // It got a right that this App Spec does not give.
  w.org.seedRow('roleprivilegescollection', { roleid, privilegeid: w.org.metadata.tables.get('contoso_log').Privileges.find((p) => p.PrivilegeType === 'Share').PrivilegeId.toLowerCase(), privilegedepthmask: 8 });
  return { ...w, build, roleid };
}
const grantKey = (unit, table = 'contoso_log') => `grant:role:clerk@${unit}/${table}/read=organization,write=organization`;
test('a role of the root unit that no app uses and no solution holds is what an unfinished build left: it is finished without a question, and one below the root unit asks', LIMIT, async () => {
  for (const more of [{}, { businessUnitId: ROOT }]) {
    const { build, org, roleid } = await leftBehind();
    const r = await build(spec({ more }), { authorize: [grantKey(more.businessUnitId || 'root')] });
    assert.deepEqual([r.ok, org.find('roleprivilegescollection', (p) => p.roleid === roleid && p.privilegedepthmask === 8).length], [true, 7], r.message);
  }
  const { build, roleid } = await leftBehind(BELOW);
  const r = await build(spec({ more: { businessUnitId: BELOW } }), { authorize: [grantKey(BELOW)] });
  assert.deepEqual([r.ok, r.writes], [false, []], r.message);
  assert.match(r.message, /and nothing here shows that it is this app's: no app uses it, and it is in no solution\. This build would replace its rights, and whoever holds it would lose: share on contoso_log \(organization\)\./);
  assert.ok(r.message.includes(`replace:role:clerk@${BELOW}/${roleid}`), r.message);
});

// Who holds a role is linked as the platform links it. `who`: 'systemusers' or 'teams'.
const hold = async (w, who, id, roleid) => {
  const answer = await w.org.request({ method: 'POST', url: `${w.org.origin}/api/data/v9.2/${who}(${id})/${who === 'teams' ? 'teamroles' : 'systemuserroles'}_association/$ref`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.id': `${w.org.origin}/api/data/v9.2/roles(${roleid})` }) });
  assert.equal(answer.statusCode, 204, answer.body);
};
const PERSON = '33333333-0000-4000-8000-00000000000a', TEAM = '44444444-0000-4000-8000-00000000000b';
const people = (w) => { w.org.seedRow('systemusers', { systemuserid: PERSON, fullname: 'Ada', domainname: 'ada@contoso.onmicrosoft.com', _businessunitid_value: ROOT }); w.org.seedRow('teams', { teamid: TEAM, name: 'Field', _businessunitid_value: ROOT }); };
const HOLDER_READS = /^GET \/(?:systemusers|teams)\?\$select=/;
const said = (r) => r.log.join('\n').split('\n').filter((line) => /was there before this run/.test(line));

test('a role that somebody holds is not what an unfinished build left: it asks, also where a team holds it, or a person in a business unit below holds its copy', LIMIT, async () => {
  for (const who of ['systemusers', 'teams', 'a copy below']) {
    const w = await leftBehind();
    people(w);
    let held = w.roleid;
    if (who === 'a copy below') w.org.seedRow('roles', { roleid: held = '55555555-0000-4000-8000-00000000000c', name: 'Clerk', description: MARKER, _businessunitid_value: BELOW, _parentrootroleid_value: w.roleid, _createdby_value: w.role()._createdby_value, _modifiedby_value: w.role()._modifiedby_value, ismanaged: false });
    await hold(w, who === 'teams' ? 'teams' : 'systemusers', who === 'teams' ? TEAM : PERSON, held);
    const before = w.rights();
    const r = await w.build(spec(), { authorize: [grantKey('root')] });
    assert.deepEqual([r.ok, r.writes, w.rights()], [false, [], before], r.message);
    assert.ok(r.message.includes(`and nothing here shows that it is this app's: no app uses it, it is in no solution, and at least one ${who === 'teams' ? 'team' : 'person'} holds it. This build would replace its rights, and whoever holds it would lose: share on contoso_log (organization).`), r.message);
    const approved = await w.build(spec(), { authorize: [grantKey('root'), key(w.roleid)] });
    assert.equal(approved.ok, true, approved.message);
  }
});

test('a build that takes rights from a role that was there says so once, before it writes: which role, which rights, and whether anybody holds it; the dry run says the same', LIMIT, async () => {
  // Two apps in one solution, the first persona without app access: nothing tells whose the role is, and what goes is told.
  const w = world();
  assert.equal((await w.maker()(spec({ access: ['read', 'create', 'write', 'delete'], more: { appAccess: false } }))).ok, true);
  people(w);
  const second = w.maker(), want = spec({ ...OTHER, solution: 'contoso' });
  const line = (held) => `\u26a0 Persona role 'Clerk' in the root business unit was there before this run, and this build takes rights from it: read, create, write, delete on contoso_log (organization). ${held}`;
  const sorted = (text) => text.replace(/it: (.*?) on/, (_, rights) => `it: ${rights.split(', ').sort().join(', ')} on`);
  const dry = await second(want, { apply: false });
  assert.deepEqual([dry.ok, dry.writes], [true, []], dry.message);
  assert.match(dry.log.join('') + JSON.stringify(dry.result), /was there before this run, and this build takes rights from it: .* on contoso_log \(organization\)\. Nobody your account can see holds it\./);
  await hold(w, 'systemusers', PERSON, w.role().roleid);
  await hold(w, 'teams', TEAM, w.role().roleid);
  const built = await second(want);
  assert.equal(built.ok, true, built.message);
  assert.deepEqual(said(built).map(sorted), [sorted(line('At least one person and at least one team hold it.'))]);
  // It has what this app gives now, so the next build takes nothing and says nothing.
  const again = await second(want);
  assert.deepEqual([again.ok, said(again), again.sent.filter((l) => HOLDER_READS.test(l) || OWNER_READS.test(l))], [true, [], []], again.message);
});

test('also of its own role, and of one that was approved, a build says what it takes; who holds it is two looks, and one that fails stops nothing', LIMIT, async () => {
  const w = world();
  const first = w.maker();
  assert.equal((await first(spec())).ok, true);
  const no = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no' } }) };
  const fewer = await first(spec({ access: ['read'] }), { answer: (req) => (HOLDER_READS.test(`${req.method} ${pathOf(req)}`) ? no : null) });
  assert.equal(fewer.ok, true, fewer.message);
  assert.deepEqual(said(fewer), ['\u26a0 Persona role \'Clerk\' in the root business unit was there before this run, and this build takes rights from it: write on contoso_log (organization). Who holds it could not be read.']);
  assert.equal(fewer.sent.filter((l) => HOLDER_READS.test(l)).length, 2);
  // The names of the rights cannot be read: what goes may be only what Dataverse keeps anyway.
  const unnamed = await first(spec({ access: ['read'] }), { answer: (req) => (/^GET \/privileges\?/.test(`${req.method} ${pathOf(req)}`) ? no : null) });
  assert.match(said(unnamed).join('\n'), /and this build may take rights from it: \d whose names could not be read\. Nobody your account can see holds it\.$/);
  const approved = await w.maker()(spec(OTHER), { authorize: [key(w.role().roleid)] });
  assert.equal(approved.ok, true, approved.message);
  assert.match(said(approved).join('\n'), /takes rights from it: read on contoso_log \(organization\)\. Nobody your account can see holds it\.$/);
});

test('a right the persona keeps for fewer rows is said from where to where, and not as one that goes', LIMIT, async () => {
  const first = world().maker();
  assert.equal((await first(spec())).ok, true);
  const lower = spec({ access: ['read'] });
  lower.personas[0].jobs[0].privileges[0].scope = 'user';
  const less = await first(lower);
  assert.equal(less.ok, true, less.message);
  assert.match(said(less).join('\n'), /takes rights from it: (?:read on contoso_log from organization to user; write on contoso_log \(organization\)|write on contoso_log \(organization\); read on contoso_log from organization to user)\. Nobody/);
});

test('the access a process flow gives the persona stays, so it is not said to go and nobody is asked about it; taken out of the flow, it goes and is said', LIMIT, async () => {
  const flow = { name: 'Log Handling', entity: 'contoso_log', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Name', field: 'contoso_name' }] }] };
  const withFlow = (more = {}) => ({ ...spec(), businessProcessFlows: [{ ...flow, ...more }] });
  const w = world({ processFlowTables: true });
  const build = w.maker();
  const made = await build(withFlow({ securityRoles: { personas: ['Clerk'] } }));
  assert.equal(made.ok, true, made.message);
  const before = w.rights();
  const same = await build(withFlow({ securityRoles: { personas: ['Clerk'] } }));
  assert.deepEqual([same.ok, said(same), same.sent.filter((l) => HOLDER_READS.test(l) || OWNER_READS.test(l)), w.rights()], [true, [], [], before], same.message);
  const without = await build(withFlow());
  assert.equal(without.ok, true, without.message);
  assert.match(said(without).join('\n'), /takes rights from it: (?:(?:create|read|write|delete)(?:, )?){4} on new_loghandling \(organization\)\./);
});

test('where grants need an approval as well, the stop names every key the same command needs, and that another name changes them; with all of them it goes through', LIMIT, async () => {
  const { maker, role } = world();
  assert.equal((await maker()(spec())).ok, true);
  const second = maker();
  assert.equal((await second({ ...spec(OTHER), personas: [] })).ok, true);
  const keys = [key(role().roleid), grantKey('root', 'contoso_visit')];
  const r = await second(spec(OTHER));
  assert.deepEqual([r.ok, r.writes], [false, []]);
  assert.ok(r.message.includes(`Only if this role is to become this app's, approve it with: --authorize ${keys[0]}`), r.message);
  assert.match(r.message, /The same command needs an approval for these grants too: Persona role 'Clerk': contoso_visit . read at organization, write at organization\./);
  assert.ok(r.message.includes(`With another name for a persona, its keys are others: the next run prints them. If every name stays, run it again with all of these: ${keys.map((k) => `--authorize ${k}`).join(' ')}`), r.message);
  const all = await second(spec(OTHER), { authorize: keys });
  assert.equal(all.ok, true, all.message);
});

test('the last check before the write holds the role to what admission found: rights it got in between are not taken, and the same command then asks', LIMIT, async () => {
  const added = (org, roleid) => org.seedRow('roleprivilegescollection', { roleid, privilegeid: org.metadata.tables.get('contoso_log').Privileges.find((p) => p.PrivilegeType === 'Share').PrivilegeId.toLowerCase(), privilegedepthmask: 8 });
  for (const access of [['read', 'write', 'delete'], ['read']]) { // nothing would go, and one certain right
    const { maker, org, role } = world();
    const build = maker();
    assert.equal((await build(spec())).ok, true);
    const { roleid } = role();
    let late = false;
    // Once the build writes, admission has decided.
    const answer = (req) => { if (!late && req.method !== 'GET') { late = true; added(org, roleid); } return null; };
    const grant = `grant:role:clerk@root/contoso_log/${access.map((a) => `${a}=organization`).join(',')}`;
    const r = await build(spec({ access }), { authorize: access.length > 1 ? [grant] : [], answer });
    assert.equal(late, true);
    assert.deepEqual([r.ok, r.writes.filter((at) => /ReplacePrivilegesRole/.test(at))], [false, []], r.message);
    assert.match(r.message, /Persona role 'Clerk': this role holds more now than when this build checked it, and the build would take that away\. Run the same command again/);
    // The role is this app's alone, so the next run takes it, as before.
    const again = await build(spec({ access }), { authorize: access.length > 1 ? [grant] : [] });
    assert.equal(again.ok, true, again.message);
  }
});

test('the dry run says the same, and only the whole key of that role approves it', LIMIT, async () => {
  const { maker, role } = world();
  assert.equal((await maker()(spec())).ok, true);
  const second = maker(), { roleid } = role();
  const dry = await second(spec(OTHER), { apply: false });
  const said = JSON.stringify(dry.result) + dry.log.join('\n');
  assert.match(said, /The apply refuses: Persona role 'Clerk' in the root business unit is there already, and it is not this app's/);
  for (const wrong of ['replace:role:clerk@root', `replace:role:clerk@root/${roleid.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'))}`, `replace:role:agent@root/${roleid}`, `replace:role:Clerk@root/${roleid}`]) {
    const r = await second(spec(OTHER), { authorize: [wrong] });
    assert.deepEqual([r.ok, r.writes], [false, []], wrong);
  }
});
