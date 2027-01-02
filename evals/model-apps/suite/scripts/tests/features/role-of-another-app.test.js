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

function world() {
  const org = createLifecycleOrg();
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

test('once approved the role is this app\'s: its next build needs no approval, also with fewer rights', LIMIT, async () => {
  const { maker, role } = world();
  assert.equal((await maker()(spec())).ok, true);
  const second = maker();
  assert.equal((await second(spec(OTHER), { authorize: [key(role().roleid)] })).ok, true);
  for (const s of [spec(OTHER), spec({ ...OTHER, access: ['read'] })]) { const r = await second(s); assert.equal(r.ok, true, r.message); }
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

test('what cannot be read does not count as this app\'s, and a role no app and no solution holds is said as that', LIMIT, async () => {
  const no = { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no' } }) };
  const { maker, org, role } = world();
  const build = maker();
  assert.equal((await build(spec())).ok, true);
  const unread = await build(spec({ access: ['read'] }), { answer: (req) => (req.method === 'GET' && OWNER_READS.test(`GET ${pathOf(req)}`) ? no : null) });
  assert.deepEqual([unread.ok, unread.writes], [false, []]);
  assert.match(unread.message, /is there already, and whether it is this app's could not be read\. This build would replace its rights, and whoever holds it would lose: write on contoso_log \(organization\)\. Run the same command again once it can be read\./);
  const { roleid } = role();
  await org.request({ method: 'DELETE', url: `${org.origin}/api/data/v9.2/solutions(${org.find('solutions', (s) => s.uniquename === 'contoso')[0].solutionid})`, headers: {} });
  const r = await maker()(spec({ ...OTHER }), { answer: (req) => (req.method === 'GET' && /appmoduleroles_association\/any/.test(pathOf(req)) ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' } : null) });
  assert.deepEqual([r.ok, r.writes], [false, []], r.message);
  assert.match(r.message, /and nothing here shows that it is this app's: no app uses it, and it is in no solution\./);
  assert.ok(r.message.includes(key(roleid)));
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
