'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.build's grant admission (engine/build/grant-admission.js), as the apply (engine/build/apply-run.js) classifies and admits it over
// memory ports: which executions are admitted, and that a refused one is answered before the construction (`environment.make`), the
// journal, the snapshot or any build — on every branch: a plain apply, the protected (managed) changed-only apply, and the ordinary
// changed-only apply whose classification decides whether its writer runs the security phase at all.
//
//   - Plain and managed applies are admitted when they run every phase; exactly the data stage, and a partial phase list the build refuses
//     anyway, make no admission read.
//   - An ordinary changed-only apply is classified first, read-only (the real flow's decision; here the memory port's answer): a no-op or a
//     pages-only apply runs no security phase and makes no admission read; a full one (whatever phases the request named: the full build
//     drops them) is admitted.
//   - A refused admission sends only GET requests, makes no construction and touches no workspace entry. The operation answers it as having
//     changed nothing only when the host's lease says its own effects before admission are transient; otherwise its outcome is unknown.
//
// The environment answers the admission's reads as a Dataverse Web API does (`{ status, data }`): the root business unit, no role of the
// persona's name, the table the persona grants on, present, with its privileges, and every table's privileges in one answer (which tables
// each privilege applies to).

const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planSpec } = require('./helpers/plan-files.js');
const { applyPorts } = require('./helpers/apply-files.js');
const nodeEngine = require('../../../../../plugins/model-apps/engine/index.js');
const { stagePhasesOrResolve, PHASES } = require('../../../../../plugins/model-apps/engine/support/stages.js');
const { declarationProblems, INLINE_ROUTES } = require('../../scripts/tests/helpers/fake-routes.js');

const ENV = 'https://contoso.crm.dynamics.com';
const USER = '11111111-0000-4000-8000-000000000003';
const ROOT_BU = '11111111-0000-4000-8000-000000000002';
const DATA_PHASES = stagePhasesOrResolve({ stage: 'data' });
const KEY = 'grant:role:dispatcher@root/contoso_task/read=user';

// The planned app with one persona that grants read on its own table. That table is present on the environment below, so this
// invocation cannot create it, and the grant needs its key.
const grantingSpec = () => ({
  ...planSpec(),
  personas: [{ persona: 'Dispatcher', appAccess: false, jobs: [{ name: 'Assign', privileges: [{ entity: 'contoso_task', access: ['read'] }] }] }],
});

const TYPES = ['Read', 'Write'];
// A distinct, stable id for each table's privilege of each type (no privilege here is shared by two tables), and for each table's MetadataId.
const TABLE_NO = (t) => [...t].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 0xffffff, 7);
const privilegeId = (table, type) => `00000000-0000-4000-8000-${TABLE_NO(table).toString(16).padStart(6, '0')}00000${TYPES.indexOf(type) + 1}`;
const metadataIdOf = (table) => `22222222-0000-4000-8000-${TABLE_NO(table).toString(16).padStart(12, '0')}`;
const PRESENT = ['contoso_task', 'appmodule'];
const privilegesOf = (t) => TYPES.map((type) => ({ Name: `prv${type}${t}`, PrivilegeId: privilegeId(t, type), PrivilegeType: type, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true }));

// The Web API answers the admission reads. Paths arrive without their leading slash, e.g.
//   businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1
//   EntityDefinitions(LogicalName='contoso_task')?$select=LogicalName,MetadataId,Privileges
//   EntityDefinitions?$select=LogicalName%2CMetadataId%2CPrivileges&$filter=LogicalName%20eq%20'contoso_task'%20or%20...   those tables alone
//   EntityDefinitions?$select=LogicalName%2CPrivileges   every table, each with its MetadataId, as the platform answers it; an unrelated
//                                                        table with no privileges is listed with `Privileges: []`
//   privilegeobjecttypecodeses?...                       404: a live environment does not serve this set
// `allTables(body)` rewrites the answer of the all-tables read; `ownTable(definition)` the granted table's own definition.
function answer(method, apiPath, { allTables = (b) => b, ownTable = (d) => d } = {}) {
  // The first resource is checked before any pattern below (scripts/tests/helpers/fake-routes.js): a name not declared is unknown.
  if (!INLINE_ROUTES['app-build-grant-admission'].admits(apiPath)) return { status: 404, data: {} };
  if (/^WhoAmI/.test(apiPath)) return { status: 200, data: { UserId: USER, OrganizationId: 'org' } };
  if (/^businessunits\?/.test(apiPath)) return { status: 200, data: { value: [{ businessunitid: ROOT_BU }] } };
  if (/^roles\?/.test(apiPath)) return { status: 200, data: { value: [] } };
  if (/^appmodules\?/.test(apiPath)) return { status: 200, data: { value: [] } };
  const definitionOf = (t) => {
    const definition = { LogicalName: t, MetadataId: metadataIdOf(t), Privileges: privilegesOf(t) };
    return t === 'contoso_task' ? ownTable(definition) : definition;
  };
  const table = /^EntityDefinitions\(LogicalName='([^']+)'\)/.exec(apiPath);
  if (table) return { status: 200, data: definitionOf(table[1]) };
  const asked = [...decodeURIComponent(apiPath).matchAll(/LogicalName eq '([^']+)'/g)].map((m) => m[1]);
  if (/^EntityDefinitions\?/.test(apiPath) && asked.length) return { status: 200, data: { value: asked.map(definitionOf) } };
  if (/^EntityDefinitions\?/.test(apiPath) && /Privileges/.test(decodeURIComponent(apiPath))) {
    const value = [...PRESENT.map((t) => ({ LogicalName: t, MetadataId: metadataIdOf(t), Privileges: privilegesOf(t) })), { LogicalName: 'contoso_unrelated', MetadataId: metadataIdOf('contoso_unrelated'), Privileges: [] }];
    return { status: 200, data: allTables({ value }) };
  }
  if (/^privilegeobjecttypecodeses\?/.test(apiPath)) return { status: 404, data: { error: { code: '0x80060888', message: "Resource not found for the segment 'privilegeobjecttypecodeses'." } } };
  return { status: 404, data: {} };
}

// The memory ports of an apply (helpers/apply-files.js) over that environment. `managed` is whether protected configuration is in play
// (the apply's managed-create gate); `transient` is what the host's lease says of its own effects before admission; `classified` is the
// decision the changed-only flow's read-only classification answers (`noop`, `fast` or `full`).
// `observed` is what the protected branch's read-only observation answers of the snapshot; `fences` collects what each invalidation is
// handed beside the workspace.
function portsFor({ managed = false, transient, workspace = new Map(), classified = 'full', classifiedState, observed, fences = [], allTables, ownTable, opened, validate } = {}) {
  const seen = [];
  const ports = applyPorts({ workspace, build: (spec, opts) => { seen.push(opts); return { ok: true, applied: true, errors: [], warnings: [] }; } });
  const flow = ports.environment.runChangedOnlyApply;
  const environment = {
    ...ports.environment,
    ...(opened ? { openEntry: (o) => { opened.push(o); return ports.environment.openEntry(o); } } : {}),
    dataverseRequest: async (envUrl, method, apiPath, body, options) => { ports.trace.push(['request', method, apiPath, (options && options.extraHeaders) || {}]); return answer(method, apiPath, { allTables, ownTable }); },
    gates: () => ({ workflow: () => false, managed: () => managed }),
    ...(validate ? { validateForBuild: (...args) => { ports.trace.push(['environment.validateForBuild']); return validate(...args); } } : {}),
    runChangedOnlyApply: async (request) => {
      if (request.classifyOnly === true && request.managed === true) {
        ports.trace.push(['changedOnly.observe']);
        return Object.freeze(observed || { observedGeneration: null, observedAbsent: !workspace.has('snapshot'), observedState: workspace.has('snapshot') ? 'readable' : 'absent' });
      }
      if (request.classifyOnly === true) {
        ports.trace.push(['changedOnly.classify']);
        const live = await request.deps.resolveLiveIdentity();
        return Object.freeze({ decision: classified, reason: `classified ${classified}`, selectedKeys: classified === 'fast' ? ['home'] : null, observedGeneration: null, observedAbsent: classifiedState ? classifiedState === 'absent' : !workspace.has('snapshot'), observedState: classifiedState || (workspace.has('snapshot') ? 'readable' : 'absent'), live, digest: 'd' });
      }
      if (classified !== 'full') { ports.trace.push([`changedOnly.${classified}`]); return { ok: true, changedOnly: { decision: classified }, errors: [], warnings: [] }; }
      return flow(request);
    },
  };
  const fenced = { ...ports.files, invalidateSnapshot: (dir, ...fence) => { fences.push(fence); return ports.files.invalidateSnapshot(dir, ...fence); } };
  const files = transient === undefined ? fenced : { ...fenced, appLease: (scope, fn) => ports.files.appLease(scope, (lease) => fn(lease, { transientBeforeAdmission: transient })) };
  const engine = nodeEngine.createEngine({ files, environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' });
  return { engine, ports, seen, workspace };
}

const request = (spec, options, extra = {}) => ({ op: 'app.build', input: { spec, env: ENV, workspaceDir: 'w', options: { apply: true, nonInteractive: true, ...options }, ...extra } });
const names = (trace) => trace.map(([name]) => name);
const admissionReads = (trace) => trace.filter(([name, , apiPath]) => name === 'request' && /^(roles\?|EntityDefinitions[(?]|privilegeobjecttypecodeses\?)/.test(apiPath));
const BEHIND_ADMISSION = ['environment.make', 'files.openJournal', 'files.invalidateSnapshot', 'files.readBaseline', 'files.persistAppliedBaseline', 'environment.buildModelApp', 'changedOnly.full'];

function assertRefusedBeforeEverything(envelope, ports, seen, workspace, before, outcome) {
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'OPERATION_FAILED');
  assert.equal(envelope.error.outcome, outcome);
  assert.match(envelope.error.message, /^This build would grant access to tables it cannot confirm it created in this run\./);
  assert.ok(envelope.error.message.includes(`--authorize ${KEY}`), envelope.error.message);
  assert.match(envelope.error.message, /No Dataverse changes were sent; trusted workspace state was not changed\./);
  const requests = ports.trace.filter(([name]) => name === 'request');
  assert.ok(admissionReads(ports.trace).length > 0, 'the admission read what it decides on');
  assert.deepEqual(requests.filter(([, method]) => method !== 'GET'), [], 'no request but a GET');
  for (const step of BEHIND_ADMISSION) assert.ok(!names(ports.trace).includes(step), `${step} is not reached`);
  assert.deepEqual(seen, [], 'no build ran');
  assert.deepEqual([...workspace], before, 'the baseline and the snapshot are as they were');
}

const keptWorkspace = () => new Map([['baseline', '{"kept":true}'], ['snapshot', '{"kept":true}']]);

test('a plain apply of every phase without its key is refused before the construction, the journal, the snapshot or any build', async () => {
  for (const transient of [true, false, undefined]) {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const { engine, ports, seen } = portsFor({ transient, workspace });
    const envelope = await engine.run(request(grantingSpec(), {}));
    assertRefusedBeforeEverything(envelope, ports, seen, workspace, before, transient === true ? 'nothing' : 'unknown');
  }
});

// The build refuses such rows whatever is approved, so the maker is told of them before being asked to approve anything.
test('a build that needs an approval and has sample rows it refuses is refused for the rows, before any approval is asked for', async () => {
  const { createApplyRules } = require('../../../../../plugins/model-apps/engine/build/apply-rules.js');
  const { validateAppSpec } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
  const { validateForBuild } = createApplyRules({ validateAppSpec });
  const specOf = (rows) => { const s = grantingSpec(); s.personas[0].jobs[0].surfaces = []; s.entities[0].columns = [{ schemaName: 'contoso_effort', displayName: 'Effort', type: 'Integer' }]; return { ...s, sampleData: { contoso_task: rows } }; };
  const refusedRows = specOf([{ contoso_name: 'One', contoso_effort: 'lots' }]);
  const { errors } = validateForBuild(refusedRows, { apply: true, sampleData: true });
  assert.ok(errors.length === 1 && /contoso_effort is a whole number column/.test(errors[0]), errors.join(' | '));
  for (const [what, setup, extra] of [['plain', {}, {}], ['protected changed-only', { managed: true }, { changedOnly: true }], ['changed-only, classified full', {}, { changedOnly: true }]]) {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const { engine, ports, seen } = portsFor({ ...setup, transient: true, workspace, validate: validateForBuild });
    const envelope = await engine.run(request(refusedRows, { sampleData: true }, extra));
    assert.deepEqual([envelope.ok, envelope.result && envelope.result.ok, envelope.result && envelope.result.payload],
      [true, false, { ok: false, errors, ...(setup.managed ? { changedOnly: { decision: 'full', reason: 'protected configuration is in play' } } : {}) }], what);
    assert.deepEqual(admissionReads(ports.trace), [], `${what}: nothing was read to decide on an approval`);
    for (const step of BEHIND_ADMISSION) assert.ok(!names(ports.trace).includes(step), `${what}: ${step} is not reached`);
    assert.deepEqual([seen, [...workspace]], [[], before], what);
    // Rows the build takes, and rows it does not add, go on to the approval.
    for (const [spec, options] of [[specOf([{ contoso_name: 'One', contoso_effort: 1 }]), { sampleData: true }], [refusedRows, {}]]) {
      const asked = await portsFor({ ...setup, transient: true, workspace: keptWorkspace(), validate: validateForBuild }).engine.run(request(spec, options, extra));
      assert.ok(asked.ok === false && asked.error.message.includes(`--authorize ${KEY}`), `${what}: ${JSON.stringify(asked.error || asked.result)}`);
    }
  }
});

test('a managed changed-only apply without its key is refused before the construction, the journal, the snapshot\'s invalidation or any build', async () => {
  const workspace = keptWorkspace();
  const before = [...workspace];
  const { engine, ports, seen } = portsFor({ managed: true, transient: true, workspace });
  const envelope = await engine.run(request(grantingSpec(), {}, { changedOnly: true }));
  assertRefusedBeforeEverything(envelope, ports, seen, workspace, before, 'nothing');
  assert.ok(!names(ports.trace).includes('changedOnly.classify'), 'the managed branch builds in full with the phases it was handed, so it is not classified');
});

test('an ordinary changed-only apply classified full is refused before the construction, the journal, the snapshot or any build — whatever phases it named', async () => {
  for (const phases of [undefined, DATA_PHASES]) {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const { engine, ports, seen } = portsFor({ transient: true, workspace });
    const envelope = await engine.run(request(grantingSpec(), phases ? { phases } : {}, { changedOnly: true }));
    assertRefusedBeforeEverything(envelope, ports, seen, workspace, before, 'nothing');
    assert.ok(names(ports.trace).indexOf('changedOnly.classify') < names(ports.trace).indexOf('request', names(ports.trace).indexOf('changedOnly.classify')), 'classified, then admitted');
  }
});

test('an ordinary changed-only apply classified no-op or pages-only makes no admission read and is not refused', async () => {
  for (const classified of ['noop', 'fast']) {
    const { engine, ports } = portsFor({ classified });
    const envelope = await engine.run(request(grantingSpec(), {}, { changedOnly: true }));
    assert.equal(envelope.ok, true, `${classified}: ${JSON.stringify(envelope.error)}`);
    assert.deepEqual(admissionReads(ports.trace), [], `${classified}: no admission read`);
    assert.ok(names(ports.trace).includes(`changedOnly.${classified}`), `${classified}: the flow ran its own decision`);
  }
});

test('a managed changed-only apply handed only the data phases makes no admission read: its writer runs those phases unchanged', async () => {
  const { engine, ports, seen } = portsFor({ managed: true });
  const envelope = await engine.run(request(grantingSpec(), { phases: DATA_PHASES }, { changedOnly: true }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.deepEqual(admissionReads(ports.trace), []);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].phases, DATA_PHASES);
  assert.equal(seen[0].grantAdmission, undefined);
});

test('a plain apply of exactly the data stage, or of a partial phase list the build refuses, makes no admission read', async () => {
  for (const phases of [DATA_PHASES, ['security'], PHASES.filter((p) => p !== 'pages')]) {
    const { engine, ports } = portsFor();
    await engine.run(request(grantingSpec(), { phases }));
    assert.deepEqual(admissionReads(ports.trace), [], phases.join(','));
  }
});

test('the same plain apply with its key is admitted and handed to the build with the admission\'s decision', async () => {
  const { engine, seen } = portsFor({ transient: true });
  const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.equal(seen.length, 1);
  assert.ok(seen[0].grantAdmission && typeof seen[0].grantAdmission === 'object', 'the build is handed the decision');
});

const DEFINITIONS = "EntityDefinitions?$select=LogicalName%2CMetadataId%2CPrivileges&$filter=LogicalName%20eq%20'contoso_task'%20or%20LogicalName%20eq%20'appmodule'";
// `Consistency: Strong` requests the most recent cached metadata for this GET. It does not lock metadata through the subsequent role write.
test('an admitted apply sends one combined map request with Consistency: Strong and does not request the historical reverse route', async () => {
  const { engine, ports } = portsFor({ transient: true });
  const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  const map = ports.trace.filter(([name, , apiPath]) => name === 'request' && /^EntityDefinitions\?/.test(apiPath)).map(([, method, apiPath, headers]) => [method, apiPath, headers]);
  assert.deepEqual(map, [['GET', 'EntityDefinitions?$select=LogicalName%2CPrivileges', { Consistency: 'Strong' }]]);
  assert.deepEqual(ports.trace.filter(([name, , apiPath]) => name === 'request' && /privilegeobjecttypecodes/i.test(apiPath)), []);
});

// The reader admission is handed forwards one request header, on two reads: `Consistency: Strong` on the privilege map's own path and on a read of several tables' definitions. Headers
// handed with any other path, or beside that one, never become the request's extra headers.
test('the reader admission is handed sends Consistency: Strong on the map read and the definitions read alone, and no other header it is handed', async () => {
  const opened = [];
  const { engine, ports } = portsFor({ transient: true, opened });
  const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  const MAP = 'EntityDefinitions?$select=LogicalName%2CPrivileges';
  const { read } = opened[0];
  ports.trace.length = 0;
  await read('roles?$select=roleid', { headers: { Consistency: 'Strong' } });
  await read(MAP, { headers: { Consistency: 'Strong', MSCRMCallerID: '12121212-0000-4000-8000-000000000012', Prefer: 'odata.maxpagesize=1' } });
  await read(MAP, { headers: { Consistency: 'Eventual' } });
  await read(DEFINITIONS, { headers: { Consistency: 'Strong', Prefer: 'odata.maxpagesize=1' } });
  assert.deepEqual(ports.trace.filter(([name]) => name === 'request').map(([, method, apiPath, headers]) => [method, apiPath, headers]), [
    ['GET', 'roles?$select=roleid', {}],
    ['GET', MAP, { Consistency: 'Strong' }],
    ['GET', MAP, {}],
    ['GET', DEFINITIONS, { Consistency: 'Strong' }],
  ]);
});

// The map is used only when its whole answer is valid: a paged answer, or one row that is not a table's privileges (null `Privileges`, on a
// table nothing here grants on), refuses the apply even with its key, before anything behind admission, and changes nothing.
test('a paged or malformed privilege map refuses a keyed apply before the construction, the journal, the snapshot or any build', async () => {
  const baseline = portsFor({ transient: true });
  assert.equal((await baseline.engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }))).ok, true, 'the valid map admits');
  for (const [label, allTables] of [
    ['paged', (b) => ({ ...b, '@odata.nextLink': `${ENV}/api/data/v9.2/EntityDefinitions?$skiptoken=2` })],
    ['malformed row', (b) => ({ value: b.value.map((r) => (r.LogicalName === 'contoso_unrelated' ? { ...r, Privileges: null } : r)) })],
  ]) {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const { engine, ports, seen } = portsFor({ transient: true, workspace, allTables });
    const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }));
    assert.equal(envelope.ok, false, label);
    assert.equal(envelope.error.outcome, 'nothing', label);
    assert.match(envelope.error.message, /could not be read completely, so this build will not grant it/, `${label}: ${envelope.error.message}`);
    assert.match(envelope.error.message, /No Dataverse changes were sent; trusted workspace state was not changed\./, label);
    assert.deepEqual(ports.trace.filter(([name, method]) => name === 'request' && method !== 'GET'), [], `${label}: no request but a GET`);
    for (const step of BEHIND_ADMISSION) assert.ok(!names(ports.trace).includes(step), `${label}: ${step} is not reached`);
    assert.deepEqual(seen, [], `${label}: no build ran`);
    assert.deepEqual([...workspace], before, `${label}: the baseline and the snapshot are as they were`);
  }
});

// The shared answers (scripts/tests/helpers/privilege-map-cases.js) the privilege map refuses or accepts, here at admission; the send
// site runs the same table (scripts/tests/features/privilege-map-both-sites.test.js). A refused one is answered with the existing wording before
// anything behind admission, sends only GET requests and changes nothing; an accepted one is admitted and its build runs.
const { CASES, PADDED_SOURCE_CASES, padOwnRead } = require('../../scripts/tests/helpers/privilege-map-cases.js');
const AT_ADMISSION = { granted: 'contoso_task', unrelated: 'contoso_unrelated' };
const WORDING = {
  incomplete: "The tables the privilege 'prvReadcontoso_task' applies to could not be read completely, so this build will not grant it.",
  mismatch: "The privilege 'prvReadcontoso_task' of 'contoso_task' does not read back as applying to 'contoso_task', so this build will not grant it.",
};
// `ownTable` rewrites the granted table's own definition: a source whose read id carries surrounding spaces is compared trimmed, so it is
// refused with the source-mismatch sentence wherever its unpadded twin is, and accepted where its unpadded twin is.
const RUNS = [
  ...CASES.map((c) => ({ c, label: `${c.control} at admission: ${c.what}` })),
  ...PADDED_SOURCE_CASES.map((c) => ({ c, ownTable: padOwnRead, label: `${c.control} at admission: ${c.what}, the granted table's own definition giving its read id with surrounding spaces,` })),
];
for (const { c, ownTable, label } of RUNS) {
  test(`${label} is ${c.expect === 'accept' ? 'accepted' : 'refused'}`, async () => {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const { engine, ports, seen } = portsFor({ transient: true, workspace, allTables: (b) => c.rewrite(b, AT_ADMISSION), ownTable });
    const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }));
    const maps = ports.trace.filter(([name, method, apiPath]) => name === 'request' && /^EntityDefinitions\?/.test(apiPath));
    assert.equal(maps.length, 1, 'admission read the map once');
    if (c.expect === 'accept') {
      assert.equal(envelope.ok, true, envelope.error && envelope.error.message);
      assert.equal(seen.length, 1, 'the build ran');
      return;
    }
    assert.equal(envelope.ok, false);
    assert.equal(envelope.error.outcome, 'nothing');
    assert.ok(envelope.error.message.includes(WORDING[c.expect]), envelope.error.message);
    assert.match(envelope.error.message, /No Dataverse changes were sent; trusted workspace state was not changed\./);
    assert.deepEqual(ports.trace.filter(([name, method]) => name === 'request' && method !== 'GET'), [], 'no request but a GET');
    for (const step of BEHIND_ADMISSION) assert.ok(!names(ports.trace).includes(step), `${step} is not reached`);
    assert.deepEqual(seen, [], 'no build ran');
    assert.deepEqual([...workspace], before, 'the baseline and the snapshot are as they were');
  });
}

// Every grant token a request carries is read before anything: one that does not parse, or one that approves no grant this spec declares,
// is refused as the request's input even beside every key the build needs — on app.build before its lease, and on app.plan — as the
// command line refuses it (engine/build/apply-authorize.js), so a key the maker meant for another grant is never silently ignored.
test('app.build and app.plan refuse a grant token that does not parse, or approves no declared grant, even beside the key the build needs', async () => {
  const extras = [
    'grant:role:dispatcher@root/contoso_task/read=organization',
    'grant:role:dispatcher@root/account/read=user',
    'grant:role:Dispatcher@root/contoso_task/read=user',
    'grant:role:dispatcher@root/contoso.task/read=user',
  ];
  for (const extra of extras) {
    const { engine, ports, seen } = portsFor({ transient: true });
    const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY, extra] }));
    assert.equal(envelope.ok, false, extra);
    assert.equal(envelope.error.code, 'INVALID_INPUT', `${extra}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.error.outcome, 'nothing', extra);
    assert.ok(envelope.error.message.includes(extra), `${extra}: the refusal names the token: ${envelope.error.message}`);
    assert.deepEqual(ports.trace, [], `${extra}: neither the lease nor any request is reached`);
    assert.deepEqual(seen, [], extra);

    const planned = await engine.run({ op: 'app.plan', input: { spec: grantingSpec(), env: ENV, workspaceDir: 'w', options: { livePlan: false, authorizedRoleGrants: [KEY, extra] } } });
    assert.equal(planned.ok, false, `plan ${extra}`);
    assert.equal(planned.error.code, 'INVALID_INPUT', `plan ${extra}: ${JSON.stringify(planned.error)}`);
    assert.ok(planned.error.message.includes(extra), `plan ${extra}: ${planned.error.message}`);
  }
  // A spec that grants nothing refuses every grant token.
  const { engine } = portsFor({ transient: true });
  const envelope = await engine.run(request(planSpec(), { authorizedRoleGrants: [KEY] }));
  assert.equal(envelope.error && envelope.error.code, 'INVALID_INPUT', JSON.stringify(envelope.error));
});

// The protected branch invalidates only the snapshot state it observed before admission — absent, readable with its generation, or
// unreadable — and the store compares that state inside its own operation, so an unreadable observation never invalidates anything.
test('a managed changed-only apply with its key hands the snapshot state it observed to the invalidation it makes before it builds', async () => {
  for (const [observed, state] of [
    [{ observedGeneration: null, observedAbsent: true, observedState: 'absent' }, 'absent'],
    [{ observedGeneration: 'g3', observedAbsent: false, observedState: 'readable' }, 'readable'],
  ]) {
    const fences = [];
    const { engine } = portsFor({ managed: true, transient: true, observed, fences });
    await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }, { changedOnly: true }));
    assert.deepEqual(fences, [[{ expectObserved: { state, generation: observed.observedGeneration } }]], state);
  }
});

// A changed-only apply of a spec that grants refuses a snapshot file it could not read when it first looks, on both branches: it cannot
// tell what that file says the last apply did, so it neither decides on it nor claims or invalidates it. The refusal comes before
// admission and before anything behind it, the workspace and the journal included.
test('a changed-only apply that finds a snapshot file it cannot read is refused before admission, the construction, the journal, the snapshot or any build', async () => {
  for (const [label, options] of [
    ['ordinary', { classifiedState: 'unreadable' }],
    ['managed', { managed: true, observed: { observedGeneration: null, observedAbsent: false, observedState: 'unreadable' } }],
  ]) {
    const workspace = keptWorkspace();
    const before = [...workspace];
    const fences = [];
    const { engine, ports, seen } = portsFor({ transient: true, workspace, fences, ...options });
    const envelope = await engine.run(request(grantingSpec(), { authorizedRoleGrants: [KEY] }, { changedOnly: true }));
    assert.equal(envelope.ok, false, label);
    assert.equal(envelope.error.outcome, 'nothing', label);
    assert.match(envelope.error.message, /^This build stopped before it changed anything: No Dataverse changes were sent; trusted workspace state was not changed./, label);
    assert.match(envelope.error.message, /could not be read/, label);
    assert.deepEqual(admissionReads(ports.trace), [], `${label}: no admission read`);
    assert.deepEqual(ports.trace.filter(([name, method]) => name === 'request' && method !== 'GET'), [], `${label}: no request but a GET`);
    for (const step of BEHIND_ADMISSION) assert.ok(!names(ports.trace).includes(step), `${label}: ${step} is not reached`);
    assert.deepEqual(fences, [], `${label}: no invalidation`);
    assert.deepEqual(seen, [], `${label}: no build ran`);
    assert.deepEqual([...workspace], before, `${label}: the baseline and the snapshot are as they were`);
  }
});

// The environment above answers only the first resources it declares (scripts/tests/helpers/fake-routes.js INLINE_ROUTES), checked
// before its patterns: a served name's neighbour (`WhoAmI_not_a_served_set`, which /^WhoAmI/ would match) is answered as an unknown
// route, and the historical private-set spelling 404. dataverse-route-names.test.js holds the declared names to the fixture.
test('the admission environment answers only the first resources it declares, and the historical private-set spelling 404', async () => {
  const send = async (method, where) => answer(method, where.slice(1)).status;
  assert.equal(await send('GET', '/WhoAmI'), 200);
  assert.deepEqual(await declarationProblems(INLINE_ROUTES['app-build-grant-admission'], send), []);
});
