'use strict'; // @test area=features layer=unit kind=behaviour
// What a dry run says about the grants a build would make. Without the environment (`livePlan: false`) it says what the apply will
// decide and on what: a persona's role is replaced, created, or refused depending on what the business unit holds; a grant on a table
// the spec declares as new may need no approval, every other grant needs its printed key; a flow's grant lists its four accesses and
// does not guess its backing table's name. A live dry run reads the facts the apply's admission reads, GET only, and labels each line
// with what it found. A condition the apply would refuse on is printed as that refusal, ahead of everything else; a fact it could not
// read leaves that line's offline text; and no live line prints a key the offline lines do not. A grant the live role already holds is
// marked as needing no approval and prints no key.
const test = require('node:test');
const assert = require('node:assert');
const { inOwnFolder } = require('../helpers/own-app-folder.js');
const { runSdkBuild: runSdkBuildInPlace } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { SDK_ROLE_MARKER } = require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');
const { declarationProblems, INLINE_ROUTES } = require('../helpers/fake-routes.js');

const { SERVICE_ROLE_PRIVILEGES } = require('../helpers/fake-lifecycle-org.js');

const runSdkBuild = inOwnFolder(runSdkBuildInPlace);

const CALLER = '11111111-0000-4000-8000-000000000003';
const ROOT_BU = '11111111-0000-4000-8000-000000000002';
const ROLE = '11111111-0000-4000-8000-000000000009';
const TICKET_KEY = 'grant:role:dispatcher@root/contoso_ticket/read=user';
const ACCOUNT_KEY = 'grant:role:dispatcher@root/account/read=user';
const CONTACT_KEY = 'grant:role:sales%20manager@root/contact/read=businessUnit';
const CONDITIONAL = (key) => `No approval if this build confirms it created the table; otherwise: --authorize ${key}`;
const NEEDS = (key) => `needs: --authorize ${key}`;
const OFFLINE_PERSONA = "Persona role 'Dispatcher': If a same-name role in this business unit is eligible for reuse, its complete privilege set is replaced; if absent, a new role is created; otherwise apply refuses.";

// A persona granting read on the table this spec creates and on `account`, which it does not declare; a role grant on `contact`; and a
// flow whose backing table the persona is given.
function spec({ roleGrants = true, flow = true } = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
    app: { name: 'Contoso' },
    entities: [{ schemaName: 'contoso_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_notes', type: 'Text' }] }],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Dispatch', privileges: [{ entity: 'contoso_ticket', access: ['read'] }, { entity: 'account', access: ['read'] }] }] }],
    ...(roleGrants ? { roleGrants: [{ role: 'Sales Manager', privileges: [{ entity: 'contact', access: ['read'], scope: 'businessUnit' }] }] } : {}),
    ...(flow ? { businessProcessFlows: [{ name: 'Ticket Handling', entity: 'contoso_ticket', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Notes', field: 'contoso_notes' }] }], securityRoles: { personas: ['Dispatcher'] } }] } : {}),
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  };
}

const TYPES = ['Read', 'Write'];
const privilegeId = (table, type) => {
  const n = ['appmodule', 'account', 'contact', 'contoso_ticket'].indexOf(table) * 2 + TYPES.indexOf(type) + 1;
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
};
// Each table's own MetadataId: the all-tables answer is checked against what each table's own read said.
const metadataIdOf = (table) => `22222222-0000-4000-8000-${String(['appmodule', 'account', 'contact', 'contoso_ticket'].indexOf(table) + 1).padStart(12, '0')}`;
const ownedRole = { roleid: ROLE, description: SDK_ROLE_MARKER, ismanaged: false, _createdby_value: CALLER, _modifiedby_value: CALLER };

// The environment as a Dataverse Web API answers the dry run's GETs ({ status, body }). Paths arrive with or without their leading '/':
//   WhoAmI
//   businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1
//   roles?$select=roleid%2Cdescription%2C…&$filter=name%20eq%20'Dispatcher'%20and%20_businessunitid_value%20eq%20<bu>
//   EntityDefinitions(LogicalName='account')?$select=LogicalName%2CMetadataId%2CPrivileges
//   EntityDefinitions?$select=LogicalName%2CMetadataId%2CPrivileges&$filter=LogicalName%20eq%20'account'%20or%20...    the named tables that exist
//   EntityDefinitions?$select=LogicalName%2CPrivileges    every table, each with its MetadataId (which tables each privilege applies to)
//   roleprivilegescollection?$select=roleid%2Cprivilegeid%2Cprivilegedepthmask&$filter=roleid%20eq%20<role>    what one role holds
//   privilegeobjecttypecodeses?...                       404 for the previously requested spelling in live verification
// `env` says what is there: `persona` the Dispatcher rows, `salesManager` the Sales Manager rows, `present` the tables that exist,
// `unreadable` the paths (by prefix) that answer 500, `shared` a privilege id -> the extra table whose `Privileges` also list it,
// `holds` a role id -> what it holds, as [table, type, mask] (nothing, for a role not named), or [the platform's privilege, null, mask].
//   privileges?$select=privilegeid%2Cname&$filter=privilegeid%20eq%20<id>%20or%20...    what privileges no table read here lists are called
function environment(env = {}) {
  const { persona = [], salesManager = [{ roleid: ROLE, ismanaged: false, _businessunitid_value: ROOT_BU }], present = ['appmodule', 'account', 'contact'], unreadable = [], shared = {}, holds = {} } = env;
  const requests = [];
  // A table's definition as the platform answers it: its own privileges, then any privilege of another table it also applies to.
  const definitionOf = (t) => ({
    LogicalName: t, MetadataId: metadataIdOf(t),
    Privileges: [
      ...TYPES.map((type) => ({ Name: `prv${type}${t}`, PrivilegeId: privilegeId(t, type), PrivilegeType: type, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true })),
      ...Object.entries(shared).filter(([, extra]) => extra === t).map(([id]) => ({ Name: 'prvShared', PrivilegeId: id, PrivilegeType: 'Read', CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true })),
    ],
  });
  const answer = (raw) => {
    const apiPath = decodeURIComponent(String(raw).replace(/^\//, ''));
    // The first resource is checked before any pattern below (helpers/fake-routes.js): a name not declared is an unknown route.
    if (!INLINE_ROUTES['grant-plan-live-labels'].admits(apiPath)) return { status: 404, body: {} };
    if (unreadable.some((prefix) => apiPath.startsWith(prefix))) return { status: 500, body: {} };
    if (/^WhoAmI/.test(apiPath)) return { status: 200, body: { UserId: CALLER } };
    if (/^businessunits\?/.test(apiPath)) return { status: 200, body: { value: [{ businessunitid: ROOT_BU }] } };
    if (/^roles\?/.test(apiPath)) return { status: 200, body: { value: /'Dispatcher'/.test(apiPath) ? persona : salesManager } };
    const held = /^roleprivilegescollection\?.*roleid eq ([0-9a-f-]{36})$/.exec(apiPath);
    if (held) return { status: 200, body: { value: (holds[held[1]] || []).map(([t, type, privilegedepthmask]) => ({ roleid: held[1], privilegeid: type ? privilegeId(t, type) : t.id, privilegedepthmask })) } };
    // Whose the persona's role is, where a build would take something out of it (build/role-owner.js): this app uses it.
    if (/^appmodules\?.*appmoduleroles_association/.test(apiPath)) return { status: 200, body: { value: [{ appmoduleid: ROLE, uniquename: appUniqueName(spec()), name: 'Contoso' }] } };
    if (/^privileges\?/.test(apiPath)) return { status: 200, body: { value: SERVICE_ROLE_PRIVILEGES.filter((p) => apiPath.includes(p.id)).map((p) => ({ privilegeid: p.id, name: p.name })) } };
    const table = /^EntityDefinitions\(LogicalName='([^']+)'\)/.exec(apiPath);
    if (table) {
      const t = table[1];
      if (!present.includes(t)) return { status: 404, body: {} };
      return { status: 200, body: definitionOf(t) };
    }
    // One read of several tables fails whole when one of them cannot be read.
    const asked = [...apiPath.matchAll(/LogicalName eq '([^']+)'/g)].map((m) => m[1]);
    if (/^EntityDefinitions\?/.test(apiPath) && asked.length) {
      if (unreadable.some((prefix) => asked.some((t) => `EntityDefinitions(LogicalName='${t}')`.startsWith(prefix)))) return { status: 500, body: {} };
      return { status: 200, body: { value: present.filter((t) => asked.includes(t)).map(definitionOf) } };
    }
    if (/^EntityDefinitions\?/.test(apiPath) && /Privileges/.test(apiPath)) return { status: 200, body: { value: [...present.map(definitionOf), { LogicalName: 'contoso_unrelated', MetadataId: '22222222-0000-4000-8000-0000000000ff', Privileges: [] }] } };
    if (/^privilegeobjecttypecodeses\?/.test(apiPath)) return { status: 404, body: { error: { code: '0x80060888', message: "Resource not found for the segment 'privilegeobjecttypecodeses'." } } };
    return { status: 404, body: {} };
  };
  const refuse = (method) => async () => { requests.push([method]); throw new Error(`a dry run sent a ${method}`); };
  const sdk = {
    queryRecords: async () => [],
    dataverse: {
      get: async (apiPath, options) => { requests.push(['GET', apiPath, options]); return answer(apiPath); },
      post: refuse('POST'), patch: refuse('PATCH'), put: refuse('PUT'), delete: refuse('DELETE'),
    },
  };
  return { sdk, requests };
}

async function dryRun(s, { live = true, env, approved } = {}) {
  const { sdk, requests } = environment(env);
  const res = await runSdkBuild(s, { sdk, apply: false, livePlan: live, emit: () => {}, warn: () => {}, ...(approved ? { authorizedRoleGrants: new Set(approved) } : {}) });
  assert.deepStrictEqual(requests.filter(([method]) => method !== 'GET'), [], 'a dry run sends nothing but GETs');
  return { lines: res.plan.filter((l) => /^(Persona role|Role '|The apply refuses|flow roles)/.test(l)), plan: res.plan, requests };
}
const keysIn = (lines) => new Set(lines.flatMap((l) => [...l.matchAll(/--authorize (\S+)/g)].map((m) => m[1])));

test('offline, a dry run says what the apply will decide: the persona role, a conditional key for a declared new table, a key for every other one, and a flow\'s four accesses with no table guessed', async () => {
  const { lines } = await dryRun(spec(), { live: false });
  assert.deepStrictEqual(lines, [
    'flow roles for Ticket Handling: adds create, read, write and delete access at organization depth to the backing table of business process flow "Ticket Handling"',
    `${OFFLINE_PERSONA} Also: appmodule — read at organization (added by the build).`,
    `Persona role 'Dispatcher': contoso_ticket — read at user. ${CONDITIONAL(TICKET_KEY)}`,
    `Persona role 'Dispatcher': account — read at user. ${NEEDS(ACCOUNT_KEY)}`,
    `Role 'Sales Manager': contact — read at businessUnit. ${NEEDS(CONTACT_KEY)}`,
  ]);
});

test('a declared table with existing: true is offered no conditional key', async () => {
  const s = spec({ roleGrants: false, flow: false });
  s.entities[0].existing = true;
  const { lines } = await dryRun(s, { live: false });
  assert.ok(lines.includes(`Persona role 'Dispatcher': contoso_ticket — read at user. ${NEEDS(TICKET_KEY)}`), lines.join('\n'));
});

test('live: no same-name role in the business unit is a new role; the role grant\'s target is an existing role; the declared new table, absent, keeps its conditional key', async () => {
  const offline = await dryRun(spec(), { live: false });
  const { lines } = await dryRun(spec());
  assert.deepStrictEqual(lines, [
    offline.lines[0],
    "Persona role 'Dispatcher': a new role is created with these privileges. Also: appmodule — read at organization (added by the build).",
    `Persona role 'Dispatcher': contoso_ticket — read at user. ${CONDITIONAL(TICKET_KEY)}`,
    `Persona role 'Dispatcher': account — read at user. ${NEEDS(ACCOUNT_KEY)}`,
    `Role 'Sales Manager' (existing role): contact — read at businessUnit. ${NEEDS(CONTACT_KEY)}`,
  ]);
  for (const key of keysIn(lines)) assert.ok(keysIn(offline.lines).has(key), `a live line printed ${key}, which no offline line does`);
});

test('live: one same-name role the caller\'s SDK made is reused and replaced; a managed role grant target says so', async () => {
  const { lines } = await dryRun(spec({ flow: false }), { env: { persona: [ownedRole], salesManager: [{ roleid: ROLE.replace(/9$/, '8'), ismanaged: true, _businessunitid_value: ROOT_BU }] } });
  assert.strictEqual(lines[0], "Persona role 'Dispatcher': an existing role is eligible for reuse; its complete privilege set is replaced. Also: appmodule — read at organization (added by the build).");
  assert.strictEqual(lines[3], `Role 'Sales Manager' (existing role, managed): contact — read at businessUnit. ${NEEDS(CONTACT_KEY)}`);
});

const MANAGER = ROLE.replace(/9$/, '8');
const REBUILT = { persona: [ownedRole], salesManager: [{ roleid: MANAGER, ismanaged: false, _businessunitid_value: ROOT_BU }], present: ['appmodule', 'account', 'contact', 'contoso_ticket'] };
const WHOLE = [['contoso_ticket', 'Read', 1], ['account', 'Read', 1], ['appmodule', 'Read', 8]];

test('live: grants the roles already hold are marked as needing no approval, with no key; a role that holds exactly its set is not replaced', async () => {
  const { lines, requests } = await dryRun(spec({ flow: false }), { env: { ...REBUILT, holds: { [ROLE]: WHOLE, [MANAGER]: [['contact', 'Read', 15]] } } });
  assert.deepStrictEqual(lines, [
    "Persona role 'Dispatcher': an existing role is reused; it already holds exactly these privileges, so they are not replaced. Also: appmodule — read at organization (added by the build).",
    "Persona role 'Dispatcher': contoso_ticket — read at user. Already held: no approval needed.",
    "Persona role 'Dispatcher': account — read at user. Already held: no approval needed.",
    "Role 'Sales Manager' (existing role): contact — read at businessUnit. Already held: no approval needed.",
  ]);
  assert.strictEqual(requests.filter(([, apiPath]) => /roleprivilegescollection/.test(apiPath)).length, 2, 'one read for each role');
});

test('live: a role that holds its set and what the platform keeps in every role is not replaced; one that holds anything more is', async () => {
  const kept = SERVICE_ROLE_PRIVILEGES.filter((p) => p.kept).map((p) => [p, null, 8]);
  const line = async (more) => (await dryRun(spec({ flow: false }), { env: { ...REBUILT, holds: { [ROLE]: [...WHOLE, ...more] } } })).lines[0];
  assert.match(await line(kept), /it already holds exactly these privileges, so they are not replaced/);
  assert.match(await line([...kept.slice(1), [SERVICE_ROLE_PRIVILEGES.find((p) => !p.kept), null, 8]]), /its complete privilege set is replaced/);
});

test('live: a persona a process flow is given to is said to be replaced only when it holds more than its set and its flows\' access, which a plan does not read', async () => {
  const { lines } = await dryRun(spec({ roleGrants: false }), { env: { ...REBUILT, holds: { [ROLE]: [...WHOLE, ['contact', 'Read', 8]] } } });
  assert.match(lines[1], /its complete privilege set is replaced, unless it holds exactly these and its process flows' own access\./);
});

test('live: a grant held at a shallower depth, and one on a role that could not be read, still print their keys', async () => {
  const shallow = await dryRun(spec({ flow: false }), { env: { ...REBUILT, holds: { [ROLE]: [...WHOLE, ['account', 'Write', 1]], [MANAGER]: [['contact', 'Read', 1]] } } });
  assert.match(shallow.lines[0], /its complete privilege set is replaced/, 'it holds a privilege the spec does not declare');
  assert.strictEqual(shallow.lines[3], `Role 'Sales Manager' (existing role): contact — read at businessUnit. ${NEEDS(CONTACT_KEY)}`);
  const unread = await dryRun(spec({ flow: false }), { env: { ...REBUILT, holds: { [ROLE]: WHOLE }, unreadable: ['roleprivilegescollection'] } });
  assert.deepStrictEqual([...keysIn(unread.lines)], [TICKET_KEY, ACCOUNT_KEY, CONTACT_KEY]);
});

test('live: a declared new table that is already there needs its key', async () => {
  const { lines } = await dryRun(spec({ roleGrants: false, flow: false }), { env: { present: ['appmodule', 'account', 'contoso_ticket'] } });
  assert.strictEqual(lines[1], `Persona role 'Dispatcher': contoso_ticket — read at user. ${NEEDS(TICKET_KEY)}`);
});

test('live: a condition the apply refuses on is printed as that refusal, and nothing else of the grants', async () => {
  const foreign = await dryRun(spec(), { env: { persona: [{ ...ownedRole, description: 'made by hand' }] } });
  assert.deepStrictEqual(foreign.lines, [
    foreign.lines[0],
    'The apply refuses: security role "Dispatcher" could not be authored: a security role named "Dispatcher" already exists and this tooling did not make it, so the build will not change the role or give it to anyone: give the persona another name in the spec, or remove that role by hand',
  ]);
  assert.match(foreign.lines[0], /^flow roles for Ticket Handling: adds create, read, write and delete access/);
  const missing = await dryRun(spec({ flow: false }), { env: { salesManager: [] } });
  assert.strictEqual(missing.lines.length, 1, missing.lines.join('\n'));
  assert.match(missing.lines[0], /^The apply refuses: roleGrant "Sales Manager": no security role with that name exists in business unit/);
  const two = await dryRun(spec({ flow: false }), { env: { persona: [ownedRole, { ...ownedRole, roleid: ROLE.replace(/9$/, '7') }] } });
  assert.deepStrictEqual(two.lines, ["The apply refuses: security role \"Dispatcher\" could not be authored: Multiple (2) SDK-owned roles named 'Dispatcher' exist in this business unit; refusing to reuse one arbitrarily. Remove the duplicate role(s) and retry."]);
});

test('live: an approved grant whose privilege also reaches another table is printed as the apply\'s refusal', async () => {
  const { lines } = await dryRun(spec({ roleGrants: false, flow: false }), { approved: [ACCOUNT_KEY], env: { shared: { [privilegeId('account', 'Read')]: 'contact' } } });
  assert.deepStrictEqual(lines, ["The apply refuses: Granting read on 'account' would also grant it on 'contact' (they share one Dataverse privilege), which this build will not do."]);
});

// The apply refuses a role it could not read completely, and treats a table it could not read as one it cannot show it created: so a
// live dry run that could not read them says the same, never the offline text and never a label only a confirmed fact can earn.
test('live: a fact the dry run could not read is said as the apply would act on it: a role as the apply\'s refusal, a table as needing its key', async () => {
  const roles = await dryRun(spec({ flow: false }), { env: { unreadable: ['roles'] } });
  assert.deepStrictEqual(roles.lines, ["The apply refuses: The role 'Sales Manager' could not be read completely, so no approval can be applied to it."]);
  const caller = await dryRun(spec({ roleGrants: false, flow: false }), { env: { unreadable: ['WhoAmI'] } });
  assert.deepStrictEqual(caller.lines, ["The apply refuses: The role 'Dispatcher' could not be read completely, so no approval can be applied to it."]);
  const table = await dryRun(spec({ roleGrants: false, flow: false }), { env: { present: ['appmodule', 'account', 'contoso_ticket'], unreadable: ["EntityDefinitions(LogicalName='contoso_ticket')"] } });
  assert.strictEqual(table.lines[0], "Persona role 'Dispatcher': a new role is created with these privileges. Also: appmodule — read at organization (added by the build).");
  assert.strictEqual(table.lines[1], `Persona role 'Dispatcher': contoso_ticket — read at user. ${NEEDS(TICKET_KEY)}`);
  for (const run of [roles, caller, table]) assert.ok(!run.lines.some((l) => l.includes('No approval if this build confirms')), run.lines.join('\n'));
});

test('live: a business unit the dry run could not read is said as the apply\'s refusal', async () => {
  const s = spec({ roleGrants: false, flow: false });
  s.personas[0].businessUnitId = '33333333-0000-4000-8000-000000000001';
  const { lines } = await dryRun(s, { env: { unreadable: ['businessunits(33333333'] } });
  assert.deepStrictEqual(lines, ['The apply refuses: Persona role "Dispatcher": business unit 33333333-0000-4000-8000-000000000001 could not be read back, so this build cannot confirm where the role would be made.']);
});

test('a dry run asked not to read the environment reads nothing for its grants', async () => {
  const { requests } = await dryRun(spec(), { live: false });
  assert.deepStrictEqual(requests, []);
});

// The live plan sends one map request with `Consistency: Strong` if it has privilege IDs to check.
// This test checks that neither plan uses the historical reverse route and a grant-free plan sends no map request.
test('live: a plan with privilege IDs sends one map request with Consistency: Strong; a grant-free plan sends none', async () => {
  const { requests, lines } = await dryRun(spec());
  assert.ok(!lines.some((l) => /could not be read completely/.test(l)), lines.join('\n'));
  const map = requests.filter(([, apiPath]) => /^\/?EntityDefinitions\?/.test(apiPath)).map(([method, apiPath, options]) => [method, apiPath.replace(/^\//, ''), options && options.headers]);
  assert.deepStrictEqual(map.filter(([, apiPath]) => !/MetadataId/.test(apiPath)), [['GET', 'EntityDefinitions?$select=LogicalName%2CPrivileges', { Consistency: 'Strong' }]]);
  // A role is there and no key was given, so the tables it is compared with are each read by name, once, and not together before that.
  assert.deepStrictEqual(map.filter(([, apiPath]) => /MetadataId/.test(apiPath)), []);
  assert.deepStrictEqual(requests.map(([, apiPath]) => /EntityDefinitions\(LogicalName='([^']+)'\).*Privileges/.exec(apiPath)).filter(Boolean).map((m) => m[1]), ['contoso_ticket', 'account', 'contact', 'appmodule']);
  assert.ok(!requests.some(([, apiPath]) => /privilegeobjecttypecodes/i.test(apiPath)), 'the private set is never asked for');
  const free = spec({ roleGrants: false, flow: false });
  delete free.personas;
  const none = await dryRun(free);
  assert.ok(!none.requests.some(([, apiPath]) => /^\/?EntityDefinitions\?/.test(apiPath)), JSON.stringify(none.requests));
});

// The reader the live dry run hands the admission's fact reading is a GET and nothing else: a write planted in that reading — a method
// and body passed beside the path, or a write method looked up on the reader — still sends a GET or nothing, never the write.
test('a write planted in the live dry run\'s fact reading sends no write: the reader it is handed only GETs', async (t) => {
  const admission = require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
  const planPath = require.resolve('../../../../../../plugins/model-apps/engine/build/grant-plan.js');
  const real = admission.readGrantFacts;
  const planted = [];
  // The plan loads its fact reader when it first needs it (engine/build/writer/plan.js), so a fresh load takes the planted one.
  delete require.cache[planPath];
  admission.readGrantFacts = async (s, ports) => {
    planted.push(await ports.read("roles(00000000-0000-4000-8000-000000000001)/Microsoft.Dynamics.CRM.AddPrivilegesRole", 'POST', { Privileges: [] }));
    planted.push(typeof ports.read.post === 'function' ? await ports.read.post('roles', { name: 'planted' }) : 'no post');
    return real(s, ports);
  };
  t.after(() => { admission.readGrantFacts = real; delete require.cache[planPath]; });
  const { requests } = await dryRun(spec({ flow: false }));
  assert.strictEqual(planted.length, 2, 'the planted reading ran');
  assert.strictEqual(planted[1], 'no post');
  assert.deepStrictEqual(requests.filter(([method]) => method !== 'GET'), []);
  assert.ok(requests.some(([method, path]) => method === 'GET' && /AddPrivilegesRole/.test(path)), 'the planted path went out as a GET');
});

// The reader forwards one request header, on two reads: `Consistency: Strong` on the privilege map's own path and on a read of several tables' definitions. Headers handed with any
// other path, or beside that one, never reach the client, so a reading that asks for more cannot change the request sent.
test('the live dry run\'s reader sends Consistency: Strong on the map read and the definitions read alone, and no other header it is handed', async (t) => {
  const admission = require('../../../../../../plugins/model-apps/engine/build/grant-admission.js');
  const planPath = require.resolve('../../../../../../plugins/model-apps/engine/build/grant-plan.js');
  const real = admission.readGrantFacts;
  const MAP = 'EntityDefinitions?$select=LogicalName%2CPrivileges';
  delete require.cache[planPath];
  admission.readGrantFacts = async (s, ports) => {
    await ports.read('roles?$select=roleid', { headers: { Consistency: 'Strong' } });
    await ports.read(MAP, { headers: { Consistency: 'Strong', MSCRMCallerID: '12121212-0000-4000-8000-000000000012', Prefer: 'odata.maxpagesize=1' } });
    await ports.read(MAP, { headers: { Consistency: 'Eventual' } });
    return real(s, ports);
  };
  t.after(() => { admission.readGrantFacts = real; delete require.cache[planPath]; });
  const { requests } = await dryRun(spec({ flow: false }));
  assert.deepStrictEqual(requests.filter(([, apiPath]) => apiPath === 'roles?$select=roleid' || apiPath === MAP).slice(0, 3), [
    ['GET', 'roles?$select=roleid', undefined],
    ['GET', MAP, { headers: { Consistency: 'Strong' } }],
    ['GET', MAP, undefined],
  ]);
});

// The environment above answers only the first resources it declares (helpers/fake-routes.js INLINE_ROUTES), checked before its
// patterns: a served name's neighbour (`WhoAmI_not_a_served_set`, which /^WhoAmI/ would match) is answered as an unknown route, and the
// historical private-set spelling 404. dataverse-route-names.test.js holds the declared names to the service-document fixture.
test('the dry run\'s environment answers only the first resources it declares, and the historical private-set spelling 404', async () => {
  const { sdk } = environment();
  const send = async (method, where) => (method === 'GET' ? (await sdk.dataverse.get(where)).status : sdk.dataverse.post(where));
  assert.strictEqual(await send('GET', '/WhoAmI'), 200);
  assert.deepStrictEqual(await declarationProblems(INLINE_ROUTES['grant-plan-live-labels'], send), []);
});
