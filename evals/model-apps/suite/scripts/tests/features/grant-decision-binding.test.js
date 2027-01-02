'use strict'; // @test area=features layer=root kind=behaviour
// An apply's grant decision belongs to the invocation that admitted it, and to the grants it admitted. The engine entry pair
// (engine/build/entry-pair.js createEngineEntry) admits through the product's read-only admission and hands its own run an opaque
// handle; the run looks the handle up in that pair's private record, so a handle another pair minted, a forged one, or the decision
// object itself reaches the build as no decision at all, and the writer's backstop (engine/build/grant-admission.js requireAdmission)
// refuses the apply before anything is sent. The backstop also holds the spec to the grants, personas, flows and environment the
// decision was made for: a spec changed after admission, or another environment, is refused. And every outgoing privilege replacement
// must carry exactly the compiled union of its own call's privileges: a subset or two personas' privileges in one request are refused.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { admitSecurity, requireAdmission } = require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
const { directWriterRoute, writesOf } = require('../helpers/direct-writer-route.js');

const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const PHASES = ['solution', 'data-model', 'security'];
const TEAM_A = 'aaaaaaaa-0000-4000-8000-00000000000a';

function table(schemaName, displayName) {
  return { schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: `${schemaName}name`, displayName: 'Name' } };
}
// Two tables this build makes, and a persona that reads both and is given to one team.
function spec(change = (s) => s) {
  return change({
    solution: { uniqueName: 'GD', displayName: 'GD', publisherPrefix: 'new' },
    app: { name: 'GD App', description: 'd' },
    entities: [table('new_ticket', 'Ticket'), table('new_site', 'Site')],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'write'] }, { entity: 'new_site', access: ['read'] }] }], assignTo: { teams: [TEAM_A] } }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'R', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  });
}

// The product's admission over the fake environment, as the apply command reads it (GET only). `binding` is what the apply command
// opens its invocation's pair with (engine/build/apply-run.js): the environment, the GET-only reader, the caller and the maker's keys.
function admissionReads(approved = []) {
  const r = directWriterRoute();
  r.org.seedRow('teams', { teamid: TEAM_A, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  const reads = [];
  const read = async (apiPath) => {
    reads.push(apiPath);
    const answer = await r.client.get(`${r.org.origin}/api/data/v9.0/${apiPath}`);
    return { status: answer.status, data: answer.body };
  };
  const callerId = async () => (await read('WhoAmI')).data.UserId;
  const deps = { read, callerId, approved: new Set(approved), brand: {}, environment: r.org.origin };
  const binding = { environment: r.org.origin, read, callerId, approved };
  return { r, deps, binding, reads };
}

// A pair over a body that is the writer's own backstop, then "ran": what the pair hands its body is what the backstop judges, with the
// invocation's latches the pair hands it.
function pairOverBackstop(binding) {
  const ran = [];
  const pair = entriesOver(async (s, opts, ops, bound, ports, invocation) => { requireAdmission(s, opts, 'runSdkBuild', invocation); ran.push('ran'); return { ok: true }; }).createEngineEntry(binding);
  const sealed = () => pair.seal(Object.freeze({}), { state: () => 'ready', creates: Object.freeze({ run: async () => { throw new Error('no create in this test'); } }), bound: {} });
  return { pair, ran, run: (s, opts) => pair.run(s, opts, sealed()) };
}
const applyOpts = (env, grantAdmission) => ({ apply: true, phases: PHASES, env, grantAdmission });
const refused = (err) => err && err.code === REFUSED;
// An invocation that holds exactly `verdict` as admitted: the backstop's other checks, judged on their own.
const holding = (verdict) => ({ admitted: { has: (v) => v === verdict } });

// --- the decision is this invocation's -------------------------------------------------------------------------------------------

test('the pair admits through the product admission and hands its own run an opaque handle the build accepts', async () => {
  const { r, binding } = admissionReads();
  const b = pairOverBackstop(binding);
  const admitted = await b.pair.admit(spec(), { brand: {} });
  assert.ok(admitted.handle, 'admitted');
  assert.equal(Object.isFrozen(admitted.handle), true);
  assert.deepEqual(Reflect.ownKeys(admitted.handle), [], 'the handle carries nothing a caller can read');
  assert.equal(Object.getPrototypeOf(admitted.handle), null);
  await b.run(spec(), applyOpts(r.org.origin, admitted.handle));
  assert.deepEqual(b.ran, ['ran']);
});

test('a handle another invocation\'s pair minted is no decision here: the apply is refused before its body runs', async () => {
  const { r, binding } = admissionReads();
  const other = pairOverBackstop(binding);
  const mine = pairOverBackstop(binding);
  const theirs = await other.pair.admit(spec(), { brand: {} });
  assert.ok(theirs.handle);
  await assert.rejects(mine.run(spec(), applyOpts(r.org.origin, theirs.handle)), refused);
  assert.deepEqual(mine.ran, []);
});

test('the decision object itself, a forged handle, or none: each is refused before the body runs', async () => {
  const { r, deps, binding } = admissionReads();
  const genuine = await admitSecurity(spec(), deps);
  assert.ok(genuine.verdict, 'the product minted a genuine decision');
  for (const given of [genuine.verdict, Object.freeze(Object.create(null)), undefined]) {
    const b = pairOverBackstop(binding);
    await assert.rejects(b.run(spec(), applyOpts(r.org.origin, given)), refused);
    assert.deepEqual(b.ran, []);
  }
});

test('a refused admission mints no handle', async () => {
  const { binding } = admissionReads();
  // An existing table the persona grants on, with no key: admission refuses.
  const s = spec((x) => ({ ...x, personas: [{ ...x.personas[0], jobs: [{ name: 'Read', privileges: [{ entity: 'account', access: ['read'] }] }] }] }));
  const b = pairOverBackstop(binding);
  const admitted = await b.pair.admit(s, { brand: {} });
  assert.equal(admitted.handle, undefined);
  assert.equal(admitted.refusal.code, REFUSED);
});

// --- admission reads, approves and decides for the invocation that opened the pair, never for what a call hands it -------------------

test('the pair admits over the reader, keys and environment it was opened with, whatever the call hands it', async () => {
  // account is organization-owned in the fake (its privileges can be granted only at organization depth).
  const KEY = 'grant:role:dispatcher@root/account/read=organization';
  const s = spec((x) => ({ ...x, personas: [{ ...x.personas[0], jobs: [{ name: 'Read', privileges: [{ entity: 'account', access: ['read'], scope: 'organization' }] }] }] }));
  // Opened with the key: admitted, over the opened reader, though the call hands another reader, no key and another environment.
  const opened = admissionReads([KEY]);
  const elsewhere = admissionReads();
  const b = pairOverBackstop(opened.binding);
  const admitted = await b.pair.admit(s, { ...elsewhere.deps, environment: 'https://other.crm.dynamics.com' });
  assert.ok(admitted.handle, JSON.stringify(admitted.refusal && admitted.refusal.lines));
  assert.ok(opened.reads.length > 0, 'the opened reader made the reads');
  assert.deepEqual(elsewhere.reads, [], 'the reader the call handed was never asked');
  await b.run(s, applyOpts(opened.r.org.origin, admitted.handle));
  assert.deepEqual(b.ran, ['ran']);
  await assert.rejects(pairOverBackstop(opened.binding).run(s, applyOpts('https://other.crm.dynamics.com', admitted.handle)), refused);
  // Opened without the key: refused, though the call hands it.
  const keyless = admissionReads();
  const refusedHere = await pairOverBackstop(keyless.binding).pair.admit(s, { ...keyless.deps, approved: new Set([KEY]) });
  assert.equal(refusedHere.handle, undefined);
  assert.equal(refusedHere.refusal.code, REFUSED);
});

test('a pair opened without its admission binding admits nothing', async () => {
  const { deps } = admissionReads();
  const pair = entriesOver(async () => ({ ok: true })).createEngineEntry();
  await assert.rejects(pair.admit(spec(), deps), (e) => e && e.code === 'build-ops-refused');
  for (const binding of [{ read: deps.read, callerId: deps.callerId, approved: [] }, { environment: deps.environment, callerId: deps.callerId, approved: [] }, { environment: deps.environment, read: deps.read, callerId: deps.callerId, approved: [], get extra() { return 1; } }]) {
    assert.throws(() => entriesOver(async () => ({ ok: true })).createEngineEntry(binding), (e) => e && e.code === 'build-ops-refused', JSON.stringify(Object.keys(binding)));
  }
});

test('an apply that grants is refused at the ambient entry, even with a decision the admission minted, and sends nothing', async () => {
  const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { r, deps } = admissionReads();
  const genuine = await admitSecurity(spec(), deps);
  assert.ok(genuine.verdict);
  const mark = r.org.mark();
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const appDir = makeTempDir('ambient-grant-app-');
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('ambient-grant-')), instanceUrl: r.org.origin, httpClient: r.client, solutionUniqueName: 'GD', languageCode: 1033 });
  const provisionSdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(require('node:path').join(appDir, '.maker-workspace')), instanceUrl: r.org.origin, httpClient: r.client, languageCode: 1033, createRecovery: 'adoptExact' });
  await provisionSdk.initWorkspace();
  const run = await runSdkBuild(spec(), { apply: true, phases: PHASES, env: r.org.origin, preResolvedLanguageCode: 1033, appDir, grantAdmission: genuine.verdict, sdk, provisionSdk }).then((result) => ({ result }), (error) => ({ error }));
  assert.equal(run.error && run.error.code, REFUSED, String(run.error ? run.error.message : JSON.stringify(run.result && run.result.ok)));
  assert.deepEqual(writesOf(r.org.since(mark)), [], 'not one write of any kind');
});

// --- the decision is for these grants, these personas and flows, and this environment ----------------------------------------------

const CHANGED = [
  ['a role grant added', (s) => ({ ...s, roleGrants: [{ role: 'Basic User', privileges: [{ entity: 'new_site', access: ['read'] }] }] })],
  ['an access widened', (s) => ({ ...s, personas: [{ ...s.personas[0], jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'write', 'delete'] }, { entity: 'new_site', access: ['read'] }] }] }] })],
  ['a depth deepened', (s) => ({ ...s, personas: [{ ...s.personas[0], jobs: [{ name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'write'], scope: 'organization' }, { entity: 'new_site', access: ['read'] }] }] }] })],
  ['a persona\'s assignment changed', (s) => ({ ...s, personas: [{ ...s.personas[0], assignTo: { teams: [TEAM_A], users: ['bbbbbbbb-0000-4000-8000-00000000000b'] } }] })],
  ['a persona\'s app access turned off', (s) => ({ ...s, personas: [{ ...s.personas[0], appAccess: false }] })],
  ['a persona\'s business unit named', (s) => ({ ...s, personas: [{ ...s.personas[0], businessUnitId: 'cccccccc-0000-4000-8000-00000000000c' }] })],
  ['a flow given to the persona', (s) => ({ ...s, businessProcessFlows: [{ name: 'Triage', entity: 'new_ticket', stages: [], securityRoles: { personas: ['Dispatcher'] } }] })],
];
for (const [what, change] of CHANGED) {
  test(`a spec changed after admission (${what}) is refused at the writer's entry`, async () => {
    const { r, deps } = admissionReads();
    const genuine = await admitSecurity(spec(), deps);
    assert.ok(genuine.verdict);
    assert.throws(() => requireAdmission(spec(change), applyOpts(r.org.origin, genuine.verdict), 'runSdkBuild', holding(genuine.verdict)), refused);
  });
}

test('another environment is refused at the writer\'s entry; the same origin written differently is the same environment', async () => {
  const { r, deps } = admissionReads();
  const genuine = await admitSecurity(spec(), deps);
  const mine = holding(genuine.verdict);
  assert.throws(() => requireAdmission(spec(), applyOpts('https://other.crm.dynamics.com', genuine.verdict), 'runSdkBuild', mine), refused);
  assert.doesNotThrow(() => requireAdmission(spec(), applyOpts(`${r.org.origin.toUpperCase()}/`, genuine.verdict), 'runSdkBuild', mine));
  assert.doesNotThrow(() => requireAdmission(spec(), applyOpts(r.org.origin, genuine.verdict), 'runSdkBuild', mine));
});

test('the writer\'s backstop takes only a decision its own invocation admitted, made for a named environment', async () => {
  const { r, deps } = admissionReads();
  const genuine = await admitSecurity(spec(), deps);
  // Minted by the product, but admitted by no invocation (or by another one): refused.
  for (const invocation of [undefined, {}, { admitted: new WeakSet() }, holding({})]) {
    assert.throws(() => requireAdmission(spec(), applyOpts(r.org.origin, genuine.verdict), 'runSdkBuild', invocation), refused);
  }
  // Made for no environment: refused whatever environment the apply names.
  const { environment, ...nowhere } = deps;
  const unplaced = await admitSecurity(spec(), nowhere);
  assert.ok(unplaced.verdict && environment);
  assert.throws(() => requireAdmission(spec(), applyOpts(r.org.origin, unplaced.verdict), 'runSdkBuild', holding(unplaced.verdict)), refused);
  assert.throws(() => requireAdmission(spec(), applyOpts(undefined, unplaced.verdict), 'runSdkBuild', holding(unplaced.verdict)), refused);
});

// The security phase's own last check (engine/build/writer/grant-boundary.js), after the writer's entry let the apply in: a spec that
// changed while the build ran must not send a grant nobody approved.
const { createGrantBoundary } = require('../../../../../../plugins/model-apps/engine/build/writer/grant-boundary.js');
const boundaryOver = (s, verdict) => createGrantBoundary({ spec: s, verdict, createdTableIds: new Map(), provision: {} });

test('the security phase sends only grants the decision admitted: one added or widened after the writer let the apply in is refused by name', async () => {
  const { deps } = admissionReads();
  const { verdict } = await admitSecurity(spec(), deps);
  assert.doesNotThrow(() => boundaryOver(spec(), verdict), 'control: the admitted spec opens the phase');
  const added = [
    [CHANGED[0], 'grant:role:basic%20user@root/new_site/read=user'],
    [CHANGED[1], 'grant:role:dispatcher@root/new_ticket/read=user,write=user,delete=user'],
    [CHANGED[2], 'grant:role:dispatcher@root/new_ticket/read=organization,write=organization'],
  ];
  for (const [[what, change], key] of added) {
    assert.throws(() => boundaryOver(spec(change), verdict), (err) => refused(err) && err.message.includes(`were not admitted (${key})`), what);
  }
});

test('the security phase opens only on a decision the product minted: none, or a copy of one, is refused', async () => {
  const { deps } = admissionReads();
  const { verdict } = await admitSecurity(spec(), deps);
  for (const given of [undefined, null, {}, { ...verdict }, Object.freeze(Object.assign(Object.create(null), verdict))]) {
    assert.throws(() => boundaryOver(spec(), given), (err) => refused(err) && /without an admitted verdict/.test(err.message));
  }
});

test('the decision is immutable all the way down', async () => {
  const { deps } = admissionReads();
  const { verdict } = await admitSecurity(spec(), deps);
  const g = verdict.grants[0];
  assert.throws(() => { g.target.name = 'Someone else'; }, TypeError);
  assert.throws(() => { verdict.personas[0].assignTo.teams.push('dddddddd-0000-4000-8000-00000000000d'); }, TypeError);
  const facts = verdict.tables.get('new_ticket');
  assert.ok(facts);
  for (const value of Object.values(facts)) if (value && typeof value === 'object') assert.equal(Object.isFrozen(value), true);
  // Every call the build may send is recorded at admission, frozen all the way down and with no collection that can be added to.
  const walk = (value, at) => {
    if (value === null || typeof value !== 'object') return;
    assert.equal(value instanceof Map || value instanceof Set, false, `${at} is not a collection that can be added to`);
    assert.equal(Object.isFrozen(value), true, `${at} is frozen`);
    for (const key of Object.keys(value)) walk(value[key], `${at}.${key}`);
  };
  assert.ok(verdict.calls && Array.isArray(verdict.calls.personas) && verdict.calls.personas.length === 1, 'the persona call is recorded');
  walk(verdict.calls, 'calls');
  for (const [table, f] of verdict.tables) walk(f, `tables.${table}`);
  const [dispatcher] = verdict.calls.personas;
  assert.deepEqual({ name: dispatcher.name, appAccess: dispatcher.appAccess, teams: dispatcher.assignTo.teams }, { name: 'Dispatcher', appAccess: true, teams: [TEAM_A] });
  assert.deepEqual(dispatcher.members.map((m) => [m.table, m.key === null, m.conditional, m.injected]).sort(), [['appmodule', true, false, true], ['new_site', false, true, false], ['new_ticket', false, true, false]]);
});
// --- each privilege replacement is exactly its own call's privileges ---------------------------------------------------------------

const dropSite = (roleSpec) => ({ ...roleSpec, jobs: (roleSpec.jobs || []).map((j) => ({ ...j, privileges: (j.privileges || []).filter((p) => String(p.entity).toLowerCase() !== 'new_site') })) });
const addOther = (roleSpec) => ({ ...roleSpec, additionalPrivileges: [...(roleSpec.additionalPrivileges || []), { entity: 'new_part', access: ['read'], scope: 'user' }] });
for (const [what, rewrite] of [['a subset (one table left out)', dropSite], ['another persona\'s privileges combined into it', addOther]]) {
  test(`a persona's privilege replacement carrying ${what} is withheld unsent`, async () => {
    const r = directWriterRoute({ failing: { view: { createPersonaRole: (real) => (roleSpec, opts) => real(rewrite(roleSpec), opts) } } });
    r.org.seedRow('teams', { teamid: TEAM_A, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
    const both = spec((s) => ({ ...s, entities: [...s.entities, table('new_part', 'Part')], personas: [...s.personas, { persona: 'Clerk', jobs: [{ name: 'Look', privileges: [{ entity: 'new_part', access: ['read'] }] }] }] }));
    const run = await r.apply(both, { phases: PHASES, emit: () => {}, warn: () => {} });
    const replaced = writesOf(run.sent).filter((w) => /PrivilegesRole$/.test(w));
    const dispatcher = r.org.find('roles', (x) => x.name === 'Dispatcher')[0];
    assert.ok(dispatcher, 'the role create was sent');
    assert.equal(replaced.some((w) => w.includes(dispatcher.roleid)), false, 'no replacement reached the Dispatcher role');
    assert.ok(run.error || (run.result && run.result.ok === false), 'the run did not succeed');
  });
}

test('a multi-table persona with app access: its one replacement carries every table and the app read, and is sent', async () => {
  const r = directWriterRoute();
  r.org.seedRow('teams', { teamid: TEAM_A, name: 'Team A', _businessunitid_value: r.org.IDS.businessUnit });
  const run = await r.apply(spec(), { phases: PHASES, emit: () => {}, warn: () => {} });
  assert.equal(run.result && run.result.ok, true, String(run.error && run.error.message));
  const dispatcher = r.org.find('roles', (x) => x.name === 'Dispatcher')[0];
  const replacements = run.sent.filter((q) => q.method === 'POST' && /PrivilegesRole$/.test(q.path) && q.path.includes(dispatcher.roleid));
  assert.equal(replacements.length, 1);
  const ids = new Set(replacements[0].body.Privileges.map((p) => String(p.PrivilegeId).toLowerCase()));
  const names = r.org.find('privileges', (p) => ids.has(String(p.privilegeid).toLowerCase())).map((p) => String(p.name).toLowerCase());
  for (const name of ['prvreadnew_ticket', 'prvwritenew_ticket', 'prvreadnew_site', 'prvreadappmodule']) assert.ok(names.includes(name), `the replacement carries ${name}: ${names.join(', ')}`);
  assert.equal(names.length, 4, 'and nothing else');
});
