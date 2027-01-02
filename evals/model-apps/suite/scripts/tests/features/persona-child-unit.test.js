'use strict'; // @test area=features layer=entry kind=behaviour
// A persona whose businessUnitId is a business unit below the root one. Dataverse makes the role there, gives it its rights and changes them later (live-verified: 204 each time), but takes only roles of the
// root unit into a solution. So the build leaves that role out of the app's solution and says so. Of a role of a unit above, a unit below has a copy, which nobody can change: that is refused before the first write.
// Whole builds, verifies and teardowns over the REAL vendored SDK and the plugin's own HTTP client, on the stateful fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const LIMIT = { timeout: 240000 };
const ROOT = '11111111-0000-4000-8000-000000000002';
const BELOW = '22222222-0000-4000-8000-00000000000b';
const MARKER = 'Authored by @maker-studio/cds-maker-sdk (persona/security role).';
const persona = (name, businessUnitId, access = ['read']) => ({ persona: name, ...(businessUnitId ? { businessUnitId } : {}), jobs: [{ name: 'Work', privileges: [{ entity: 'contoso_log', access, scope: 'organization' }] }] });
const spec = (...personas) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Logs' },
  entities: [{ schemaName: 'contoso_log', displayName: 'Log', pluralName: 'Logs', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  personas,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
});
const key = (name, unit, access) => `grant:role:${name}@${unit}/contoso_log/${access.map((a) => `${a}=organization`).join(',')}`;
const pathOf = (r) => decodeURIComponent(r.url).replace(/^.*\/api\/data\/v9\.\d/, '');

// One environment with a business unit below the root one, and a maker's commands on it. `on(req)` may answer a request in the environment's place.
async function world() {
  const org = createLifecycleOrg();
  const call = (method, at, body) => org.request({ method, url: `${org.origin}/api/data/v9.2/${at}`, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal((await call('POST', 'businessunits', { businessunitid: BELOW, name: 'Field', 'parentbusinessunitid@odata.bind': `/businessunits(${ROOT})` })).statusCode, 204);
  let on = () => null, sent = [];
  const request = async (req) => { sent.push(req); return (await on(req)) || org.request(req); };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('child-unit-'));
  const build = async (s, { authorize = [], answer = () => null } = {}) => {
    on = answer;
    sent = [];
    const { result, warnings = [] } = await harness.build(s, { authorize, verify: false }).catch((stop) => ({ result: { ok: false, error: stop.message } }));
    return { ok: result.ok, message: String(result.error || ((result.errors || [])[0] || {}).message || (result.errors || [])[0] || ''), warnings, sent: sent.map((r) => `${r.method} ${pathOf(r)}`), writes: sent.filter((r) => r.method !== 'GET').map(pathOf) };
  };
  const roles = (name) => org.find('roles', (r) => r.name === name);
  const inSolution = (id) => org.find('solutioncomponents', (c) => c.objectid === id && Number(c.componenttype) === 20).length > 0;
  return { org, call, build, roles, inSolution, verify: harness.verify, teardown: harness.teardown };
}
const UNITS = (sent) => sent.filter((line) => /^GET \/businessunits/.test(line));
const BELOW_ASKED = 'businessunitid,_parentbusinessunitid_value';
const LEFT_OUT = (name) => `persona role '${name}' is in business unit ${BELOW}, so it is not in the solution 'contoso': Dataverse takes only roles of the root business unit into a solution. It works here. In another environment, build the app there to get it.`;

test('a persona of a business unit below: the role is made there with its rights and the app, left out of the solution, and that is said', LIMIT, async () => {
  const { build, roles, inSolution, verify, org } = await world();
  const s = spec(persona('Agent'), persona('Field Agent', BELOW));
  const first = await build(s);
  assert.equal(first.ok, true, first.message);
  const [role] = roles('Field Agent');
  assert.deepEqual([roles('Field Agent').length, role._businessunitid_value, inSolution(role.roleid), inSolution(roles('Agent')[0].roleid)], [1, BELOW, false, true]);
  assert.ok(org.find('roleprivilegescollection', (p) => p.roleid === role.roleid).length > 1, 'it has its rights');
  assert.deepEqual(first.warnings.filter((w) => /solution/.test(w)), [LEFT_OUT('Field Agent')]);
  const checked = await verify(s);
  assert.equal(checked.ok, true, JSON.stringify(checked.checks && checked.checks.filter((c) => !c.ok)));
  assert.deepEqual(checked.checks.filter((c) => c.name === 'Field Agent').map((c) => c.kind).sort(), ['app-role', 'role', 'role-privileges'], 'the app is given to it too');
});

test('the next build changes the rights of that role, sends nothing to put it into the solution, and a teardown removes it', LIMIT, async () => {
  const { build, roles, org, teardown } = await world();
  const s = spec(persona('Field Agent', BELOW));
  assert.equal((await build(s)).ok, true);
  const same = await build(s);
  assert.deepEqual([same.ok, same.writes.filter((at) => /AddSolutionComponent|PrivilegesRole|^\/roles/.test(at))], [true, []], same.message);
  assert.deepEqual(same.warnings.filter((w) => /solution/.test(w)), [LEFT_OUT('Field Agent')]);
  const [{ roleid }] = roles('Field Agent'), held = () => org.find('roleprivilegescollection', (p) => p.roleid === roleid).length, before = held();
  const wider = ['read', 'write'];
  const more = await build(spec(persona('Field Agent', BELOW, wider)), { authorize: [key('field%20agent', BELOW, wider)] });
  assert.deepEqual([more.ok, held(), roles('Field Agent').length], [true, before + 1, 1], more.message);
  const gone = await teardown(s);
  assert.deepEqual([gone.result.ok, roles('Field Agent').length], [true, 0]);
});

test('a role an earlier version left behind when it stopped there is finished by the next build', LIMIT, async () => {
  const { build, call, roles } = await world();
  assert.equal((await call('POST', 'roles', { name: 'Field Agent', description: MARKER, 'businessunitid@odata.bind': `/businessunits(${BELOW})` })).statusCode, 204);
  const r = await build(spec(persona('Field Agent', BELOW)));
  assert.deepEqual([r.ok, roles('Field Agent').length, r.warnings.includes(LEFT_OUT('Field Agent'))], [true, 1, true], r.message);
});

test('a copy of a role above is refused before anything is written, with what to do', LIMIT, async () => {
  const { build, call, roles } = await world();
  assert.equal((await build(spec(persona('Agent')))).ok, true);
  const [{ roleid }] = roles('Agent');
  assert.equal((await call('POST', 'roles', { name: 'Agent', description: MARKER, 'businessunitid@odata.bind': `/businessunits(${BELOW})`, 'parentrootroleid@odata.bind': `/roles(${roleid})` })).statusCode, 204);
  const OWN = ` To change the original, which a build of this app made, give this persona the 'businessUnitId' ${ROOT} instead.`;
  const COPY = "The role 'Agent' in that business unit is Dataverse's copy of the role of that name in a business unit above, and nobody can change a copy. Its people get what the original gives. For a role of its own there, give this persona another name.";
  for (const others of [[], [persona('Clerk')]]) {
    const r = await build(spec(...others, persona('Agent', BELOW)));
    assert.deepEqual([r.ok, r.writes], [false, []]);
    assert.match(r.message, /This build stopped before it changed anything/);
    assert.ok(r.message.includes(COPY + OWN), r.message);
  }
  // Both ways out, as they are printed.
  for (const way of [persona('Agent', ROOT), persona('Field Agent', BELOW)]) { const r = await build(spec(way), way.persona === 'Agent' ? {} : { authorize: [key('field%20agent', BELOW, ['read'])] }); assert.equal(r.ok, true, r.message); }
  // An original that is not this app's: another app's build made it, or somebody by hand, or it can not be read. Only another name helps there.
  const other = { ...spec(persona('Agent', BELOW)), app: { name: 'Visits' }, solution: { uniqueName: 'visits', displayName: 'Visits', publisherPrefix: 'contoso' } };
  const no = (req) => (req.method === 'GET' && pathOf(req).startsWith(`/roles(${roleid})`) ? { statusCode: 403, headers: {}, body: '{}' } : null);
  for (const [s, answer] of [[other], [spec(persona('Agent', BELOW)), no]]) { const r = await build(s, answer && { answer }); assert.deepEqual([r.ok, r.writes, r.message.includes(COPY), /original, which/.test(r.message)], [false, [], true, false], r.message); }
  assert.equal((await call('PATCH', `roles(${roleid})`, { description: 'Made by hand' })).statusCode, 204);
  const hand = await build(spec(persona('Agent', BELOW)));
  assert.deepEqual([hand.ok, hand.writes, hand.message.includes(COPY), /original, which/.test(hand.message)], [false, [], true, false], hand.message);
});

test('a persona of the root business unit asks and sends what it did, also where its id is written out', LIMIT, async () => {
  for (const unit of [undefined, ROOT]) {
    const { build, roles, inSolution } = await world();
    const s = spec(persona('Agent', unit)), first = await build(s), again = await build(s);
    assert.deepEqual([first.ok, again.ok, inSolution(roles('Agent')[0].roleid)], [true, true, true], first.message + again.message);
    assert.deepEqual([...first.warnings, ...again.warnings].filter((w) => /solution/.test(w)), []);
    assert.deepEqual([...UNITS(first.sent), ...UNITS(again.sent)].filter((line) => line.includes(BELOW_ASKED)), []);
    assert.deepEqual(again.writes.filter((at) => /AddSolutionComponent|^\/roles/.test(at)), []);
  }
});

test('where the unit cannot be read, or the role is of the root unit, a refused add stops the build as it did', LIMIT, async () => {
  const json = (statusCode, message) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message } }) });
  const refusesRole = (req) => (/AddSolutionComponent$/.test(req.url) && JSON.parse(req.body).ComponentType === 20 ? json(403, 'not allowed') : null);
  for (const [unit, unread] of [[BELOW, true], [ROOT, false], [undefined, false]]) {
    const { build } = await world();
    const r = await build(spec(persona('Agent', unit)), { answer: (req) => refusesRole(req) || (unread && req.method === 'GET' && pathOf(req).includes(BELOW_ASKED) ? json(403, 'no read') : null) });
    assert.equal(r.ok, false, String(unit));
    assert.match(r.message, /not allowed/);
  }
});
