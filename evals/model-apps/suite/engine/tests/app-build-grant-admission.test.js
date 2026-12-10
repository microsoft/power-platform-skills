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
// persona's name, and the table the persona grants on, present, with its privileges and the tables they apply to.

const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planSpec } = require('./helpers/plan-files.js');
const { applyPorts } = require('./helpers/apply-files.js');
const nodeEngine = require('../../../../../plugins/model-apps/engine/index.js');
const { stagePhasesOrResolve, PHASES } = require('../../../../../plugins/model-apps/engine/support/stages.js');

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
const privilegeId = (type) => `00000000-0000-4000-8000-00000000000${TYPES.indexOf(type) + 1}`;

// The Web API answers the admission reads. Paths arrive without their leading slash, e.g.
//   businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value%20eq%20null&$top=1
//   EntityDefinitions(LogicalName='contoso_task')?$select=LogicalName,MetadataId,Privileges
//   privilegeobjecttypecodeses?$select=objecttypecode,_privilegeid_value&$filter=_privilegeid_value%20eq%20<id>%20or%20…
function answer(method, apiPath) {
  if (/^WhoAmI/.test(apiPath)) return { status: 200, data: { UserId: USER, OrganizationId: 'org' } };
  if (/^businessunits\?/.test(apiPath)) return { status: 200, data: { value: [{ businessunitid: ROOT_BU }] } };
  if (/^roles\?/.test(apiPath)) return { status: 200, data: { value: [] } };
  if (/^appmodules\?/.test(apiPath)) return { status: 200, data: { value: [] } };
  const table = /^EntityDefinitions\(LogicalName='([^']+)'\)/.exec(apiPath);
  if (table) {
    const t = table[1];
    return { status: 200, data: { LogicalName: t, MetadataId: '22222222-0000-4000-8000-000000000001', Privileges: TYPES.map((type) => ({ Name: `prv${type}${t}`, PrivilegeId: privilegeId(type), PrivilegeType: type, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true })) } };
  }
  if (/^privilegeobjecttypecodeses\?/.test(apiPath)) {
    const ids = [...decodeURIComponent(apiPath).matchAll(/_privilegeid_value eq ([0-9a-f-]{36})/g)].map((m) => m[1]);
    return { status: 200, data: { value: ids.map((id) => ({ objecttypecode: 'contoso_task', _privilegeid_value: id })) } };
  }
  return { status: 404, data: {} };
}

// The memory ports of an apply (helpers/apply-files.js) over that environment. `managed` is whether protected configuration is in play
// (the apply's managed-create gate); `transient` is what the host's lease says of its own effects before admission; `classified` is the
// decision the changed-only flow's read-only classification answers (`noop`, `fast` or `full`).
// `observed` is what the protected branch's read-only observation answers of the snapshot; `fences` collects what each invalidation is
// handed beside the workspace.
function portsFor({ managed = false, transient, workspace = new Map(), classified = 'full', classifiedState, observed, fences = [] } = {}) {
  const seen = [];
  const ports = applyPorts({ workspace, build: (spec, opts) => { seen.push(opts); return { ok: true, applied: true, errors: [], warnings: [] }; } });
  const flow = ports.environment.runChangedOnlyApply;
  const environment = {
    ...ports.environment,
    dataverseRequest: async (envUrl, method, apiPath) => { ports.trace.push(['request', method, apiPath]); return answer(method, apiPath); },
    gates: () => ({ workflow: () => false, managed: () => managed }),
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
const admissionReads = (trace) => trace.filter(([name, , apiPath]) => name === 'request' && /^(roles\?|EntityDefinitions\(|privilegeobjecttypecodeses\?)/.test(apiPath));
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
