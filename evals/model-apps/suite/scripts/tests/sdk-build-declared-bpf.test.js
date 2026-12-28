'use strict'; // @test area=features layer=root kind=behaviour
// Declared business process flows (businessProcessFlows[].reconcile: "declared") wired into the build: the spec gate, the
// business-process-flows phase's dispatch to the managed flow helper (host/bpf-settlement.js settleDeclaredBpf), the halt it is
// given, the workflow effect gate the build binds to its store (host/deferred-workflow-gate.js), the backing table it hands to the
// role grants, and a stored attempt whose declaration left the spec. Everything runs through the real engine
// (host/sdk-build.js runSdkBuild), the real vendored SDK and the plugin's real client over an in-memory workflow table
// (helpers/workflow-wire.js) that enforces If-Match, with the CLI's transport shape: the publication barrier with the send
// observer inside it, and the gate on the client.
// The round trip is here too: the typed approval (build-model-app.js authorizationKeys), verify's check of a bound flow
// (host/verify-spec.js over verify-model-app.js readerFor) and the explicit managed download's restore (download-model-app.js main), each
// over the same wire, and the whole CLI assembly (build-model-app.js buildModelApp) from the printed approval to the download.
// The build path is behind engine/contract/declared-features.js; each test sets it explicitly and restores it.

const test = require('node:test');
// First: the managed download's seam must be in place before anything loads the engine's operations (helpers/managed-download.js).
const { managedDownload } = require('./helpers/managed-download.js');
const assert = require('node:assert/strict');
const { runSdkBuild, personaRoleSpecFor } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { validateAppSpec, BPF_ROLE_ACCESS } = require('../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { JOB_NAME } = require('../../../../../plugins/model-apps/engine/features/app/persona-restore.js');
const { directWriterRoute } = require('./helpers/direct-writer-route.js');
const { withRoles, CHILD_BU, ORG_OWNED, USER_OWNED, CALLER } = require('./helpers/role-wire.js');
const OTHER = 'a0000000-0000-4000-8000-0000000000c2'; // an account other than the one that builds and downloads
const { openManagedBindings, attemptProvenUnsent } = require('../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createDeferredWorkflowGate } = require('../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { DECLARED_FEATURES } = require('../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { RETRY } = require('../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { createWorkflowWire, ORIGIN } = require('./helpers/workflow-wire.js');
const { sdkOver, clientOver } = require('./helpers/managed-wire.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { configureWithViews } = require('./helpers/sdk-views.js');
const fs = require('node:fs');
const path = require('node:path');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { buildModelApp, authorizationKeys } = require('./helpers/build-host-for-test.js');
const { admitForTest } = require('./helpers/grant-admission-for-test.js');
const { readerFor, isolatedReaderFor } = require('../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { verifySpec } = require('../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readVerifyManifest } = require('../../../../../plugins/model-apps/scripts/host/declared-form-io.js');
const { storeFileName } = require('../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { environmentFingerprint } = require('../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const SOLUTION = 'BP';
const APP = 'new_bpapp';
const FLOW = {
  name: 'Ticket process', entity: 'new_ticket', reconcile: 'declared',
  stages: [
    { key: 'triage', name: 'Triage', steps: [{ key: 'owner', name: 'Owner', field: 'new_owner', required: true }] },
    { key: 'resolve', name: 'Resolve', steps: [{ key: 'notes', name: 'Notes', field: 'new_notes' }] },
  ],
};
// The same flow as the build has always made it: no reconcile, no keys.
const legacy = (f) => ({
  name: f.name, entity: f.entity,
  stages: f.stages.map(({ key, steps, ...st }) => ({ ...st, steps: steps.map(({ key: k, ...step }) => step) })),
});
const KEY = `new_ticket|${FLOW.name}`;
const GROUP = `new_ticket/${FLOW.name}`;
const APPROVAL = `bpf:${GROUP}`;

function specWith(flows) {
  return {
    solution: { uniqueName: SOLUTION, displayName: 'BP', publisherPrefix: 'new' },
    app: { name: 'BP App', uniqueName: APP, description: '' },
    minimumPluginVersion: '2.21.0',
    entities: [{
      schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets',
      primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
      columns: [
        { schemaName: 'new_status', displayName: 'Status', type: 'Choice', options: ['New', 'Closed'] },
        { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' },
        { schemaName: 'new_owner', displayName: 'Owner', type: 'Text' },
      ],
    }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    businessProcessFlows: flows,
  };
}

async function withBpf(on, fn) {
  const was = DECLARED_FEATURES.bpf;
  DECLARED_FEATURES.bpf = on;
  try { return await fn(); } finally { DECLARED_FEATURES.bpf = was; }
}

const storeOf = (dir) => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOLUTION });

// One invocation, as build-model-app.js assembles it: a fresh barrier, send observer, workflow effect gate and SDK over the same
// wire and the same build workspace `dir`, which holds the binding store. `gate: false` leaves the client without a gate.
// `configureSdk(sdk, gate)`, when given, adjusts that invocation's SDK before the build runs (e.g. an operation it lacks).
// A spec that grants privileges (a persona, a roleGrant) to its security phase is admitted first, as the apply command admits it
// (helpers/grant-admission-for-test.js), with the maker's `authorize` keys; a refusal is answered as `err`, nothing sent after it.
async function build(wire, dir, spec, { gate = true, configureSdk, sdkDir, authorize, ...opts } = {}) {
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const workflowEffectGate = gate ? createDeferredWorkflowGate() : null;
  const binds = [];
  if (workflowEffectGate) {
    const bind = workflowEffectGate.bind;
    workflowEffectGate.bind = (store) => { binds.push(store); return bind(store); };
  }
  const { sdk, httpClient } = await sdkOver(wire, { barrier, observer: sendObserver, workflowEffectGate, ...(sdkDir ? { workspaceDir: sdkDir } : {}) });
  if (configureSdk) await configureWithViews(sdk, (s) => configureSdk(s, workflowEffectGate));
  const mark = wire.log.length;
  const warnings = [];
  let out;
  let err;
  try {
    const buildOpts = {
      sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: (w) => warnings.push(String(w)),
      phases: ['business-process-flows'], publicationBarrier: barrier, sendObserver, ...(workflowEffectGate ? { workflowEffectGate } : {}), ...opts,
    };
    const admitted = await admitForTest(spec, buildOpts, httpClient, ORIGIN, authorize);
    if (admitted.refusal) throw admitted.refusal;
    out = await (admitted.runBuild || runSdkBuild)(spec, admitted.opts);
  } catch (e) {
    err = e;
  }
  const writes = wire.log.slice(mark).filter((c) => c.method !== 'GET');
  return { out, err, warnings, writes, lines: wire.lines(mark), writeLines: wire.lines(mark).filter((l) => !l.startsWith('GET')), binds: binds.length };
}

// Every word a stop says: its message, its causes and the findings it carries.
function chainText(err) {
  const out = [];
  for (let e = err, n = 0; e && n < 10; e = e.cause, n += 1) {
    out.push(String(e.message || ''));
    for (const f of Array.isArray(e.findings) ? e.findings : []) out.push(`${f.code}: ${f.message}`);
  }
  return out.join('\n');
}
const ownHalt = (err) => { for (let e = err; e; e = e.cause) if (Array.isArray(e.findings)) return e; return null; };
const ifMatchOf = (e) => e.headers['If-Match'] || e.headers['if-match'] || null;

// --- the spec gate -----------------------------------------------------------------------------------------------------------

test('with the build path off, a declared process flow is refused with the words it always had', async () => {
  await withBpf(false, () => {
    const v = validateAppSpec(specWith([FLOW]), { profile: 'deploy' });
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.startsWith("business process flow 'Ticket process': unsupported key 'reconcile' (allowed: name, entity, description, status, order, stages, securityRoles).")), JSON.stringify(v.errors));
    assert.ok(v.errors.some((e) => e.startsWith("business process flow 'Ticket process': stage 'Triage' has unsupported key 'key' (allowed: name, entity, steps).")), JSON.stringify(v.errors));
  });
});

test('with the build path on, a declared flow validates with its stage and step keys, and what the helper cannot settle is refused', async () => {
  await withBpf(true, () => {
    assert.deepEqual(validateAppSpec(specWith([FLOW]), { profile: 'deploy' }).errors, []);
    // Only the flow's own settings: allowed for a declared flow (the helper refuses to create or adopt one without stages).
    assert.deepEqual(validateAppSpec(specWith([{ name: FLOW.name, entity: FLOW.entity, reconcile: 'declared', description: 'Triage first' }]), { profile: 'deploy' }).errors, []);
    const refused = (flows) => {
      const v = validateAppSpec(specWith(flows), { profile: 'deploy' });
      assert.equal(v.ok, false, JSON.stringify(flows));
      return v.errors.join('\n');
    };
    assert.match(refused([{ ...FLOW, reconcile: 'additive' }]), /business process flow 'Ticket process': reconcile must be "declared" \(or left out\)/);
    assert.match(refused([{ ...FLOW, stages: [{ ...FLOW.stages[0], key: undefined }, FLOW.stages[1]] }]), /business process flow 'Ticket process': stages\[0\]: a declared stage needs a key/);
    assert.match(refused([{ ...FLOW, stages: [FLOW.stages[0], { ...FLOW.stages[1], key: 'triage' }] }]), /the stage key "triage" is used twice/);
    assert.match(refused([{ ...FLOW, stages: [{ ...FLOW.stages[0], steps: [FLOW.stages[0].steps[0], { ...FLOW.stages[1].steps[0], key: 'owner' }] }] }]), /the step key "owner" is used twice in its stage/);
    assert.match(refused([{ ...FLOW, stages: [] }]), /stages, when given, must list at least one stage/);
    // Keys belong to a declared flow only: an undeclared flow refuses them with the words it always had.
    assert.match(refused([{ ...legacy(FLOW), stages: FLOW.stages }]), /stage 'Triage' has unsupported key 'key' \(allowed: name, entity, steps\)/);
    // The column check still applies to a declared flow's steps.
    assert.match(refused([{ ...FLOW, stages: [{ ...FLOW.stages[0], steps: [{ key: 'x', name: 'X', field: 'new_ghost' }] }] }]), /step 'X' references 'new_ghost', which is not a column on new_ticket/);
    // One `bpf:<table>/<name>` approval names one flow: two flows with one name are refused, declared or not.
    assert.match(refused([FLOW, { ...legacy(FLOW), name: 'ticket PROCESS' }]), /collides with 'Ticket process'/);
    assert.deepEqual(validateAppSpec(specWith([legacy(FLOW)]), { profile: 'deploy' }).errors, [], 'an undeclared flow is what it always was');
  });
});

// --- the build ---------------------------------------------------------------------------------------------------------------

test('with the build path off or on, an undeclared flow sends exactly the requests it always sent', async () => {
  const run = (on) => withBpf(on, async () => {
    const wire = createWorkflowWire();
    const b = await build(wire, makeTempDir('declared-bpf-'), specWith([legacy(FLOW)]));
    assert.equal(b.err, undefined, chainText(b.err));
    assert.equal(b.binds, 0, 'no declared flow and no stored effect: the gate stays unbound');
    return b.lines;
  });
  const off = await run(false);
  assert.ok(off.includes('POST workflows'), 'control: the legacy flow is created');
  assert.deepEqual(await run(true), off);
});

test('a declared flow is created Draft under its catalog ids, proved, then activated by one conditional write; the rebuild sends nothing', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const first = await build(wire, dir, specWith([FLOW]));
    assert.equal(first.err, undefined, chainText(first.err));
    const id = first.out.created.businessProcessFlows[KEY];
    assert.match(String(id), /^[0-9a-f-]{36}$/);
    const workflowWrites = first.writes.filter((c) => /^workflows/i.test(c.path));
    assert.deepEqual(workflowWrites.map((c) => `${c.method} ${c.path.replace(id, '<id>')}`), ['POST workflows', 'PATCH workflows(<id>)']);
    const [create, activate] = workflowWrites;
    assert.equal(create.body.workflowid, id, 'the catalog id is the row id');
    assert.equal(create.body.statecode === undefined || create.body.statecode === 0, true, 'created Draft');
    assert.deepEqual(activate.body, { statecode: 1, statuscode: 2 });
    assert.equal(ifMatchOf(activate), `W/"${wire.row(id).version - 1}"`, 'against the version of the read that proved the body');
    assert.deepEqual(wire.deleted, []);
    assert.equal(wire.row(id).statecode, 1);
    assert.ok(first.writes.some((c) => /AddSolutionComponent/i.test(c.path) && JSON.stringify(c.body).includes(id)), 'the created flow joins the solution');
    assert.equal(first.binds, 1, 'the build bound the gate of its client to its store');
    // The backing table the role grants use is the name the platform stored for the flow.
    assert.equal(first.out.created.bpfBackingTables[KEY], String(wire.row(id).uniquename).toLowerCase());
    const { committed, pending } = storeOf(dir).readGroup('bpf', GROUP);
    assert.equal(pending, null);
    assert.equal(committed.records.find((r) => r.id === id).origin, 'created');

    const again = await build(wire, dir, specWith([FLOW]));
    assert.equal(again.err, undefined, chainText(again.err));
    assert.deepEqual(again.writes.filter((c) => /^workflows/i.test(c.path)), [], 'the same declaration again is a no-op');
    assert.equal(again.out.created.businessProcessFlows[KEY], id);
    assert.equal(again.out.created.bpfBackingTables[KEY], first.out.created.bpfBackingTables[KEY]);
  });
});

// The way out a lost activation's stop names, through the build: the maker activates the exact row by hand and reruns. The
// rerun proves it by reading and sends no state change; the one write it may still make is the flow's solution membership,
// which this wire never reports held (its solution read answers no rows), so it is exactly that add.
test('a declared flow whose activation answer was lost: once the maker activates it by hand, the rebuild binds it, its one write the membership add', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    wire.script((e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path), { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    assert.ok((await build(wire, dir, specWith([FLOW]))).err);
    const stuck = await build(wire, dir, specWith([FLOW]));
    assert.match(chainText(stuck.err), /Activate the process flow yourself if it is as declared, then rerun: the run proves it by reading, and the state change is not sent again/);
    assert.deepEqual(stuck.writes.filter((c) => /^workflows/i.test(c.path)), [], 'the activation is not sent again');
    const id = storeOf(dir).readGroup('bpf', GROUP).pending.root.id;
    Object.assign(wire.row(id), { statecode: 1, statuscode: 2, version: wire.row(id).version + 1 });
    const out = await build(wire, dir, specWith([FLOW]));
    assert.equal(out.err, undefined, chainText(out.err));
    assert.deepEqual(out.writes.map((c) => `${c.method} ${c.path}`), ['POST AddSolutionComponent']);
    assert.ok(JSON.stringify(out.writes[0].body).includes(id), 'the add names the flow');
    const { committed, pending } = storeOf(dir).readGroup('bpf', GROUP);
    assert.equal(pending, null);
    assert.equal(committed.root.id, id);
  });
});

// #796: the flow's identity read on a table this invocation created can meet the table's metadata-cache lag (HTTP 400 0x80041102 "…was not found in the MetadataCache…"). The build's stop is then one its bounded
// retry may ride out (build-model-app.js isTransientHalt); with the table not created by this invocation the same answer stays final. Nothing is sent either way, and the next build creates the flow once.
test('a declared flow whose identity read meets the lag of a table this invocation created stops as a retry may ride out, and the next attempt creates it once (#796)', async () => {
  const { isTransientHalt } = require('../../../../../plugins/model-apps/scripts/build-model-app.js');
  const lag = { statusCode: 400, body: { error: { code: '0x80041102', message: "The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 1 and timestamp 1" } } };
  const nameRead = (e) => e.method === 'GET' && e.path === 'workflows';
  await withBpf(true, async () => {
    for (const fresh of [true, false]) {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      const createdTables = fresh ? new Set(['new_ticket']) : new Set();
      wire.script(nameRead, lag);
      const first = await build(wire, dir, specWith([FLOW]), { createdTables });
      assert.ok(first.err, `fresh=${fresh}: the run stops`);
      assert.deepEqual(first.writes.filter((c) => /^workflows/i.test(c.path)), [], `fresh=${fresh}: nothing is sent for the flow`);
      assert.equal(isTransientHalt(first.err, { spec: specWith([FLOW]) }), fresh, `fresh=${fresh}: ${chainText(first.err)}`);
      if (!fresh) continue;
      const again = await build(wire, dir, specWith([FLOW]), { createdTables });
      assert.equal(again.err, undefined, chainText(again.err));
      assert.deepEqual(again.writes.filter((c) => /^workflows/i.test(c.path)).map((c) => c.method), ['POST', 'PATCH'], 'created once, then activated');
    }
  });
});

// The whole CLI assembly (build-model-app.js buildModelApp) over the same wire, its attempt told the table was created by this invocation:
// a lag on the flow's identity read is read again in place within the build's one retry allowance, and once that is spent the build stops
// with the service's own answer in the words the CLI prints (dataverse-auth.js emitResult: redactOutput(err.message)), not only in its cause chain.
test('a declared flow\'s identity read on a table this invocation created is read again in place; past the build\'s retries the printed stop quotes the service\'s answer (#796)', async () => {
  const { redactOutput } = require('../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const MESSAGE = "The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 1 and timestamp 1";
  const nameRead = (e) => e.method === 'GET' && e.path === 'workflows';
  await withBpf(true, async () => {
    const cli = async (lags) => {
      const wire = createWorkflowWire();
      for (let i = 0; i < lags; i += 1) wire.script(nameRead, { statusCode: 400, body: { error: { code: '0x80041102', message: MESSAGE } } });
      const appDir = makeTempDir('declared-bpf-');
      const dir = path.join(appDir, '.maker-workspace');
      fs.mkdirSync(dir);
      const barrier = createPublicationBarrier();
      const sendObserver = createAttemptSendObserver();
      const workflowEffectGate = createDeferredWorkflowGate();
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ORIGIN, httpClient: clientOver(wire, { barrier, observer: sendObserver, workflowEffectGate }) });
      await sdk.initWorkspace();
      const events = [];
      let attempts = 0;
      let err;
      try {
        await buildModelApp(specWith([FLOW]), { apply: true, env: ORIGIN, workspaceDir: dir, appDir, retryDelayMs: 0 }, {
          sdk, provisionSdk: sdk, publicationBarrier: barrier, sendObserver, workflowEffectGate, warn: () => {}, log: () => {},
          journal: { path: 'x', record: (e) => events.push(e), close: () => {} },
          runBuild: (s, o) => { attempts += 1; o.createdTables.add('new_ticket'); return runSdkBuild(s, { ...o, phases: ['business-process-flows'] }); },
        });
      } catch (e) { err = e; }
      return { err, attempts, retries: events.filter((e) => e.status === 'retry').length, workflowWrites: wire.log.filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)) };
    };
    const recovered = await cli(2);
    assert.equal(recovered.err, undefined, chainText(recovered.err));
    assert.equal(recovered.attempts, 1, 'one attempt: the read was made again where it failed');
    assert.equal(recovered.retries, 2);
    assert.deepEqual(recovered.workflowWrites.map((c) => c.method), ['POST', 'PATCH'], 'created once, then activated');
    const spent = await cli(4);
    assert.ok(spent.err, 'the lag outlasts the three retries');
    assert.equal(spent.attempts, 1);
    assert.equal(spent.retries, 3);
    assert.deepEqual(spent.workflowWrites, [], 'nothing is sent for the flow');
    const printed = redactOutput(spent.err.message);
    assert.match(printed, /HTTP 400/, printed);
    assert.ok(printed.includes('0x80041102'), printed);
    assert.ok(printed.includes(MESSAGE), printed);
  });
});

test('a declared flow found unbound halts through the build halt with the typed adoption it needs; the adopted flow keeps its stored backing table', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const seeded = await build(wire, makeTempDir('declared-bpf-'), specWith([legacy(FLOW)]));
    assert.equal(seeded.err, undefined, chainText(seeded.err));
    const id = seeded.out.created.businessProcessFlows[KEY];
    // A flow authored elsewhere keeps a unique name unrelated to its display name: that name, not a derivation, is its table.
    wire.row(id).uniquename = 'new_makerauthoredflow';
    const dir = makeTempDir('declared-bpf-');
    const refused = await build(wire, dir, specWith([FLOW]));
    assert.ok(refused.err, 'the run stops');
    assert.deepEqual(refused.writes, [], 'nothing is written for an unbound flow');
    const halt = ownHalt(refused.err);
    assert.ok(halt, chainText(refused.err));
    assert.equal(halt.name, 'BuildHalt');
    assert.equal(halt.code, 'create-ownership-required');
    assert.equal(halt.retry, RETRY.NEVER);
    assert.deepEqual(halt.findings.map((f) => f.code), ['create-ownership-required']);
    assert.match(halt.message, /\(approve with --authorize "adopt:bpf:new_ticket\/Ticket process"\)/);

    const adopted = await build(wire, dir, specWith([FLOW]), { authorizedAdoption: new Set([APPROVAL]) });
    assert.equal(adopted.err, undefined, chainText(adopted.err));
    assert.deepEqual(adopted.writes.filter((c) => /^workflows/i.test(c.path)), [], 'a read-only adoption');
    assert.equal(adopted.out.created.businessProcessFlows[KEY], id);
    assert.equal(adopted.out.created.bpfBackingTables[KEY], 'new_makerauthoredflow');
    assert.equal(storeOf(dir).readGroup('bpf', GROUP).committed.records.find((r) => r.id === id).origin, 'adopted');
  });
});

test('a declared flow whose client has no workflow effect gate bound to the store stops before any request for it', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const b = await build(wire, makeTempDir('declared-bpf-'), specWith([FLOW]), { gate: false });
    const halt = ownHalt(b.err);
    assert.ok(halt, chainText(b.err));
    assert.equal(halt.code, 'workflow-state-path-unavailable');
    assert.equal(halt.retry, RETRY.NEVER);
    assert.deepEqual(b.lines.filter((l) => /workflows/.test(l) && !/EntityDefinitions/.test(l)), [], 'no request for the flow, read or write');
  });
});

test('a stored flow change still waiting to be proved after its declaration left the spec holds the run, and its row is not written', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    const lost = await build(wire, dir, specWith([FLOW]));
    assert.ok(lost.err, 'the lost activation stops the run');
    const id = [...wire.rows.keys()][0];
    assert.equal(wire.row(id).statecode, 0, 'Draft');

    // The entry is now undeclared: the legacy path would activate the Draft row it finds by name.
    const undeclared = await build(wire, dir, specWith([legacy(FLOW)]));
    assert.ok(undeclared.err, 'the run ends incomplete');
    assert.equal(undeclared.err.code, 'managed-not-settled');
    assert.match(chainText(undeclared.err), /declared business process flow "new_ticket\/Ticket process": an earlier run's change of this flow is still waiting to be proved, and the spec no longer declares it/);
    assert.deepEqual(undeclared.writes, [], 'nothing is written to the held row');
    assert.equal(undeclared.binds, 1, 'the store holds a workflow effect, so the gate is bound with no declared flow');
    assert.equal(wire.row(id).statecode, 0);

    // Removed altogether: the same hold, and nothing sent.
    const removed = await build(wire, dir, specWith([]));
    assert.equal(removed.err && removed.err.code, 'managed-not-settled');
    assert.deepEqual(removed.writes, []);
  });
});

test('a settled flow whose stored backing table the settlement does not answer has it read by id, and one that cannot be read stops the run unmapped', async () => {
  await withBpf(true, async () => {
    const settlement = require('../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');
    const real = settlement.settleDeclaredBpf;
    settlement.settleDeclaredBpf = async (args) => ({ ...(await real(args)), uniqueName: null });
    try {
      const wire = createWorkflowWire();
      const b = await build(wire, makeTempDir('declared-bpf-'), specWith([FLOW]));
      assert.equal(b.err, undefined, chainText(b.err));
      const id = b.out.created.businessProcessFlows[KEY];
      assert.equal(b.out.created.bpfBackingTables[KEY], String(wire.row(id).uniquename).toLowerCase(), 'read back by the flow id');

      const unread = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      const first = await build(unread, dir, specWith([FLOW]));
      assert.equal(first.err, undefined, chainText(first.err));
      delete unread.row(first.out.created.businessProcessFlows[KEY]).uniquename;
      const again = await build(unread, dir, specWith([FLOW]));
      const halt = ownHalt(again.err);
      assert.ok(halt, chainText(again.err));
      assert.equal(halt.code, 'bpf-backing-unproved');
      assert.equal(halt.retry, RETRY.NEVER);
      assert.deepEqual(again.writes.filter((c) => /^workflows/i.test(c.path)), []);
    } finally {
      settlement.settleDeclaredBpf = real;
    }
  });
});
test('a bound flow is never edited by default, and a declaration that omits or reorders its stages is refused before any request for it', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const first = await build(wire, dir, specWith([FLOW]));
    assert.equal(first.err, undefined, chainText(first.err));
    const id = first.out.created.businessProcessFlows[KEY];
    const before = JSON.stringify(wire.row(id));
    const renamed = await build(wire, dir, specWith([{ ...FLOW, stages: [FLOW.stages[0], { ...FLOW.stages[1], name: 'Close' }] }]));
    assert.ok(renamed.err, 'a rename under the same key is an edit, which is off by default');
    assert.match(chainText(renamed.err), /workflow-edit-refused|the declaration renames the stage "resolve"/);
    assert.match(chainText(renamed.err), /renames the stage "resolve"/);
    assert.deepEqual(renamed.writes, []);
    const reordered = await build(wire, dir, specWith([{ ...FLOW, stages: [FLOW.stages[1], FLOW.stages[0]] }]));
    assert.match(chainText(reordered.err), /puts its stages in another order; stages and steps are never removed or moved/);
    assert.deepEqual(reordered.writes, []);
    const omitted = await build(wire, dir, specWith([{ ...FLOW, stages: [FLOW.stages[0]] }]));
    assert.match(chainText(omitted.err), /omits the stage "resolve"/);
    assert.deepEqual(omitted.writes, []);
    assert.equal(JSON.stringify(wire.row(id)), before, 'the row is untouched');
    assert.equal(storeOf(dir).readGroup('bpf', GROUP).committed.root.id, id, 'still bound to the same id');
  });
});

test('a bound flow kept Draft with its status left out is a no-op for the build and passes verify; a stated status is held to as written', async () => {
  await withBpf(true, async () => {
    const legacyChecks = (r) => r.checks.filter((c) => c.kind === 'business-process-flow').map((c) => [c.present, c.detail]);
    const DRAFT = 'deployed but DRAFT — the process does not appear on the form';
    const ACTIVE = 'deployed ACTIVE but the spec asks for Draft — the process is running';
    // The flow's own checks only (the stub reader answers no sitemap, so the app shell's checks never pass here).
    const flowMissing = (r) => r.missing.filter((m) => m.kind === 'business-process-flow' || m.kind === 'managed-bpf').map((m) => m.kind);
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const first = await build(wire, dir, specWith([{ ...FLOW, status: 'Draft' }]));
    assert.equal(first.err, undefined, chainText(first.err));
    const id = storeOf(dir).readGroup('bpf', GROUP).committed.root.id;
    assert.equal(wire.row(id).statecode, 0, 'created and kept Draft');
    assert.equal(manifestOf(dir).groups.find((g) => g.family === 'bpf').declaration.applied.status, 'Draft');

    // The status left out: the build changes nothing and verify expects the Draft it keeps, both checks passing.
    const omitted = await build(wire, dir, specWith([FLOW]));
    assert.equal(omitted.err, undefined, chainText(omitted.err));
    assert.deepEqual(omitted.writes.filter((c) => /^workflows/i.test(c.path)), [], 'no workflow write');
    assert.equal(wire.row(id).statecode, 0, 'never activated');
    const { read } = await verifyReader(wire);
    const verify = (spec) => verifySpec(spec, read, { managedManifest: manifestOf(dir) });
    const kept = await verify(specWith([FLOW]));
    assert.deepEqual(legacyChecks(kept), [[true, '']]);
    assert.deepEqual(bpfChecks(kept).map((c) => c.present), [true]);
    assert.deepEqual(flowMissing(kept), []);

    // Controls: Draft stated passes; Active stated is an edit the build refuses with no write, and verify fails it.
    assert.deepEqual(flowMissing(await verify(specWith([{ ...FLOW, status: 'Draft' }]))), []);
    const activate = await build(wire, dir, specWith([{ ...FLOW, status: 'Active' }]));
    assert.match(chainText(activate.err), /workflow-edit-refused/);
    assert.deepEqual(activate.writes, []);
    const wantActive = await verify(specWith([{ ...FLOW, status: 'Active' }]));
    assert.deepEqual(legacyChecks(wantActive), [[false, DRAFT]]);
    assert.deepEqual(flowMissing(wantActive), ['business-process-flow', 'managed-bpf']);
    // The flow activated outside the spec: the omitted status still expects the Draft its last build proved.
    Object.assign(wire.row(id), { statecode: 1, statuscode: 2 });
    const drifted = await verify(specWith([FLOW]));
    assert.deepEqual(legacyChecks(drifted), [[false, ACTIVE]]);
    assert.ok(flowMissing(drifted).includes('business-process-flow'));
    Object.assign(wire.row(id), { statecode: 0, statuscode: 1 });

    // Re-adoption never unlocks a structural change: stages reordered under the typed approval are still refused, with no request.
    const reordered = await build(wire, dir, specWith([{ ...FLOW, stages: [FLOW.stages[1], FLOW.stages[0]] }]), { authorizedAdoption: new Set([APPROVAL]) });
    assert.match(chainText(reordered.err), /bpf-structure-refused|puts its stages in another order/);
    assert.deepEqual(reordered.lines, []);

    // A new flow with its status left out is created Active, and verify expects Active.
    const fresh = createWorkflowWire();
    const fdir = makeTempDir('declared-bpf-');
    assert.equal((await build(fresh, fdir, specWith([FLOW]))).err, undefined);
    const fid = storeOf(fdir).readGroup('bpf', GROUP).committed.root.id;
    assert.equal(fresh.row(fid).statecode, 1);
    const fv = await verifySpec(specWith([FLOW]), (await verifyReader(fresh)).read, { managedManifest: manifestOf(fdir) });
    assert.deepEqual(legacyChecks(fv), [[true, '']]);
    assert.deepEqual(flowMissing(fv), []);
  });
});

// --- the approval ------------------------------------------------------------------------------------------------------------

test('--authorize adopt:bpf:<table>/<name> is read in any case, typed or not, as the helper\'s approval; an overwrite, an undeclared flow or an ambiguous key is refused', async () => {
  await withBpf(true, () => {
    const spec = specWith([FLOW]);
    const keys = (...list) => authorizationKeys(list.flatMap((k) => ['--authorize', k]), spec);
    for (const key of ['adopt:bpf:NEW_TICKET/ticket PROCESS', `adopt:${FLOW.entity}/${FLOW.name}`, 'adopt:New_Ticket/TICKET process']) {
      const r = keys(key);
      assert.equal(r.error, null, key);
      assert.deepEqual([...r.adopt], [APPROVAL], key);
      assert.equal(r.overwrite.size, 0, key);
    }
    for (const [key, words] of [
      [`overwrite:bpf:${FLOW.entity}/${FLOW.name}`, /is not an approval a declared business process flow takes: it is adopted whole, never overwritten by an approval \(use adopt:bpf:new_ticket\/Ticket process/],
      [`overwrite:${FLOW.entity}/${FLOW.name}`, /is not an approval a declared business process flow takes/],
      ['adopt:bpf:new_ticket/Other process', /approves an artifact the spec does not declare \(it would need a business process flow with reconcile: "declared" named new_ticket\/Other process, as <table>\/<name>\)/],
      ['adopt:new_ticket/Other process', /it would need a view or chart, or a business process flow, with reconcile: "declared" keyed new_ticket\/Other process/],
    ]) {
      const r = keys(key);
      assert.match(String(r.error), words, key);
      assert.equal(r.adopt.size + r.overwrite.size, 0, key);
    }
    // A declared business rule of the same table and name: the untyped key could mean either; each typed key means one.
    const both = { ...specWith([FLOW]), businessRules: [{ entity: 'new_ticket', name: FLOW.name, reconcile: 'declared', conditions: [{ key: 'c', field: 'new_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }], actions: [{ key: 'a', type: 'SetVisibility', field: 'new_notes', visible: false }] }] };
    const ambiguous = authorizationKeys(['--authorize', `adopt:${FLOW.entity}/${FLOW.name}`], both);
    assert.match(String(ambiguous.error), /could approve more than one declared artifact; name the one you mean with its typed key: (adopt:rule:new_ticket\/Ticket process or adopt:bpf:new_ticket\/Ticket process|adopt:bpf:new_ticket\/Ticket process or adopt:rule:new_ticket\/Ticket process)/);
    assert.equal(ambiguous.adopt.size, 0);
    assert.deepEqual([...authorizationKeys(['--authorize', `adopt:bpf:${FLOW.entity}/${FLOW.name}`], both).adopt], [APPROVAL]);
    // An undeclared flow of the same name takes no approval.
    assert.match(String(authorizationKeys(['--authorize', `adopt:bpf:${FLOW.entity}/${FLOW.name}`], specWith([legacy(FLOW)])).error), /does not declare/);
  });
  await withBpf(false, () => {
    const off = authorizationKeys(['--authorize', `adopt:bpf:${FLOW.entity}/${FLOW.name}`], specWith([FLOW]));
    assert.match(String(off.error), /does not declare/);
    assert.equal(off.adopt.size, 0);
  });
});

// --- verify ------------------------------------------------------------------------------------------------------------------

// verify's reader as the CLI builds it (verify-model-app.js readerFor): a declared flow is read by its bound id on a throwaway SDK
// (isolatedReaderFor) over the same wire, never the build's.
async function verifyReader(wire) {
  const { sdk } = await sdkOver(wire);
  const cli = readerFor(sdk, APP, { isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) });
  const bpfReads = [];
  const idReads = [];
  return {
    bpfReads,
    idReads,
    read: {
      findTable: async () => ({ logicalName: 'new_ticket' }),
      findColumns: async () => ['new_subject', 'new_status', 'new_notes', 'new_owner'],
      // The bound-id reads verify makes: of a group it does not hold as declared, and the presence and state of a declared flow's
      // own row (workflow by workflowid), answered from the wire. A read by name answers nothing.
      queryRecords: async (table, o) => {
        const id = (/workflowid eq (\S+)/.exec((o && o.filter) || '') || [])[1];
        if (table === 'workflow' && id) { idReads.push(id); return wire.row(id) ? [{ workflowid: id, statecode: wire.row(id).statecode }] : []; }
        return [];
      },
      sitemapXml: async () => '',
      declaredBpf: async (id) => { bpfReads.push(id); return cli.declaredBpf(id); },
    },
  };
}
const bpfChecks = (r) => r.checks.filter((c) => c.kind === 'managed-bpf');
const manifestOf = (dir) => readVerifyManifest({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOLUTION });

test('verify holds a bound declared flow to its declaration and last proof by a fresh read of its id', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const id = storeOf(dir).readGroup('bpf', GROUP).committed.root.id;
    const { read, bpfReads } = await verifyReader(wire);
    const verify = (spec) => verifySpec(spec, read, { managedManifest: manifestOf(dir) });
    const pass = await verify(specWith([FLOW]));
    assert.deepEqual(bpfChecks(pass).map((c) => [c.name, c.present, c.detail]), [[`${GROUP} (${id})`, true, '']]);
    assert.deepEqual(bpfReads, [id], 'read by the bound id');
    assert.deepEqual((pass.unverified || []).filter((u) => u.startsWith('managed:')), []);
    // A declaration the flow does not hold yet fails it, with the way out.
    const edited = await verify(specWith([{ ...FLOW, stages: [FLOW.stages[0], { ...FLOW.stages[1], steps: [{ ...FLOW.stages[1].steps[0], required: true }] }] }]));
    assert.equal(bpfChecks(edited)[0].present, false);
    assert.match(bpfChecks(edited)[0].detail, /^bpf-declaration-changed: the spec's declaration changes the step "resolve\/notes", which is not on the flow yet/);
    assert.ok(edited.missing.some((m) => m.kind === 'managed-bpf'), 'a failing bound flow fails verify');
    const added = await verify(specWith([{ ...FLOW, stages: [...FLOW.stages, { key: 'close', name: 'Close', steps: [{ key: 'status', name: 'Status', field: 'new_status' }] }] }]));
    assert.match(bpfChecks(added)[0].detail, /adds the stage "close"/);
    // What a build refuses outright is named as such: a stage left out, or the stages reordered.
    assert.match(bpfChecks(await verify(specWith([{ ...FLOW, stages: [FLOW.stages[0]] }])))[0].detail, /^bpf-declaration-changed: the spec's declaration omits the stage "resolve"; stages and steps are never removed or moved/);
    assert.match(bpfChecks(await verify(specWith([{ ...FLOW, stages: [FLOW.stages[1], FLOW.stages[0]] }])))[0].detail, /puts its stages in another order/);
    // An omitted description, order or status keeps its live value, as it does for the build; a stated one that differs is a change.
    assert.equal(bpfChecks(await verify(specWith([{ ...FLOW, status: 'Active', order: 100 }])))[0].present, true);
    assert.match(bpfChecks(await verify(specWith([{ ...FLOW, status: 'Draft' }])))[0].detail, /sets the flow Draft/);
    // The flow deactivated outside the spec fails it under the unchanged declaration; so does a renamed flow row.
    Object.assign(wire.row(id), { statecode: 0, statuscode: 1 });
    assert.match(bpfChecks(await verify(specWith([FLOW])))[0].detail, /^bpf-changed: the flow \(now Draft\) is not what its last build proved/);
    Object.assign(wire.row(id), { statecode: 1, statuscode: 2 });
    assert.equal(bpfChecks(await verify(specWith([FLOW])))[0].present, true, 'control: Active again');
    const name = wire.row(id).name;
    wire.row(id).name = 'Ticket process (copy)';
    assert.match(bpfChecks(await verify(specWith([FLOW])))[0].detail, /^bpf-changed: /);
    wire.row(id).name = name;
    // And a flow no read can find is reported failed, never passed.
    wire.rows.delete(id);
    assert.deepEqual(bpfChecks(await verify(specWith([FLOW]))).map((c) => c.present), [false]);
  });
});

test('verify lists a reader that cannot read a flow as unverified, and a flow the spec no longer declares, or any with the build path off, is held to its bound id', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const id = storeOf(dir).readGroup('bpf', GROUP).committed.root.id;
    const { read, bpfReads, idReads } = await verifyReader(wire);
    const { declaredBpf, ...plain } = read;
    void declaredBpf;
    const blind = await verifySpec(specWith([FLOW]), plain, { managedManifest: manifestOf(dir) });
    assert.deepEqual(bpfChecks(blind), []);
    assert.ok(blind.unverified.includes(`managed:bpf ${GROUP} (this reader cannot read a business process flow by id)`), JSON.stringify(blind.unverified));
    // The flow's presence and state are still read by its bound id, never by its name.
    assert.deepEqual(blind.checks.filter((c) => c.kind === 'business-process-flow').map((c) => c.present), [true]);
    assert.deepEqual(idReads, [id]);
    // A flow is keyed by its table and name, so a renamed flow is another flow: the bound one is held to its id.
    const renamed = await verifySpec(specWith([{ ...FLOW, name: 'Ticket journey' }]), read, { managedManifest: manifestOf(dir) });
    assert.deepEqual(bpfChecks(renamed).map((c) => [c.name, c.present, c.detail]), [[`${GROUP} (${id})`, true, '']]);
    assert.deepEqual(bpfReads, [], 'not read as a declared flow');
    assert.deepEqual(idReads, [id, id]);
    await withBpf(false, async () => {
      const off = await verifySpec(specWith([legacy(FLOW)]), read, { managedManifest: manifestOf(dir) });
      assert.deepEqual(bpfChecks(off).map((c) => [c.name, c.present]), [[`${GROUP} (${id})`, true]]);
      assert.deepEqual(bpfReads, []);
      assert.deepEqual(idReads, [id, id, id], 'held to its bound workflow id');
    });
  });
});

// --- the explicit managed download -------------------------------------------------------------------------------------------

// The command line's download (download-model-app.js main) over the wire (helpers/managed-download.js): the app's read answers the spec
// a download of this app hydrates, which holds no process flow (a plain download reconstructs none), or `plain` if given; `spec`
// answers that spec instead, and `read` the whole read (helpers/managed-download.js).
async function download(wire, out, argv, { plain, personas, appId, spec, read, signIn } = {}) {
  const downloaded = specWith([]);
  delete downloaded.businessProcessFlows;
  if (plain) downloaded.businessProcessFlows = plain;
  // A plain download writes no personas[]; `personas` stands in for a spec that has them, the control of a flow that names one.
  // `appId` is the app's id in the app's lookups, which the persona proof needs to read the roles the app is associated with.
  if (personas) downloaded.personas = personas;
  const mark = wire.log.length;
  const { emitted, said } = await managedDownload({ request: wire.request, origin: ORIGIN, app: APP, ...(appId ? { appId } : {}), out, argv, ...(signIn ? { signIn } : {}), read: read || (() => ({ spec: spec || downloaded })) });
  const specFile = path.join(out, 'app-spec.json');
  return { emitted, said, calls: wire.log.slice(mark), written: fs.existsSync(specFile) ? JSON.parse(fs.readFileSync(specFile, 'utf8')) : null };
}
const storeFileOf = (dir) => path.join(dir, storeFileName(environmentFingerprint(ORIGIN), APP, SOLUTION));

test('the explicit managed download restores a proved declared flow, keys included, into businessProcessFlows, and names any it cannot restore', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const described = { ...FLOW, description: 'Triage first', order: 3 };
    assert.equal((await build(wire, dir, specWith([described]))).err, undefined);
    const id = storeOf(dir).readGroup('bpf', GROUP).committed.root.id;
    const flags = ['--include-managed', '--managed-manifest', storeFileOf(dir)];
    const restored = await download(wire, makeTempDir('declared-bpf-'), flags);
    assert.equal(restored.emitted.length, 1);
    assert.equal(restored.emitted[0].ok, true, JSON.stringify(restored.emitted) + restored.said);
    assert.deepEqual(restored.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [] });
    assert.deepEqual(restored.written.businessProcessFlows, [described], 'the declaration it was built from, whole');
    // An entry for the same table and name is replaced, never doubled.
    const other = { ...legacy(FLOW), name: 'Escalation' };
    const replaced = await download(wire, makeTempDir('declared-bpf-'), flags, { plain: [legacy(FLOW), other] });
    assert.deepEqual(replaced.written.businessProcessFlows, [described, other]);
    // A flow changed since its last proof is named and left out; the rest of the download is written.
    Object.assign(wire.row(id), { statecode: 0, statuscode: 1 });
    const changed = await download(wire, makeTempDir('declared-bpf-'), flags);
    assert.equal(changed.emitted[0].ok, true);
    assert.deepEqual(changed.emitted[0].payload.managedBpfs.restored, []);
    assert.match(changed.emitted[0].payload.managedBpfs.stale[0].reason, new RegExp(`process flow ${id} is not what its last build proved \\(bpf-changed\\)`));
    assert.match(changed.said, /WARNING: managed business process flow new_ticket\/Ticket process was not restored: /);
    assert.equal(changed.written.businessProcessFlows, undefined);
  });
});

test('the explicit managed download names a flow whose last attempt is not settled, and without the flags reads no flow by id', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    assert.ok((await build(wire, dir, specWith([FLOW]))).err);
    const pending = await download(wire, makeTempDir('declared-bpf-'), ['--include-managed', '--managed-manifest', storeFileOf(dir)]);
    assert.equal(pending.emitted[0].ok, true, JSON.stringify(pending.emitted));
    assert.deepEqual(pending.emitted[0].payload.managedBpfs.restored, []);
    assert.match(pending.emitted[0].payload.managedBpfs.stale[0].reason, /its last attempt is not settled/);
    assert.deepEqual(pending.calls.filter((c) => /^workflows\(/i.test(c.path)), [], 'an unsettled flow is not read');
    const plain = await download(wire, makeTempDir('declared-bpf-'), []);
    assert.equal(plain.emitted[0].ok, true, JSON.stringify(plain.emitted) + plain.said);
    assert.equal('managedBpfs' in plain.emitted[0].payload, false);
    assert.deepEqual(plain.calls.filter((c) => /^workflows\(/i.test(c.path)), [], 'no flow is read');
  });
});

test('the explicit managed download leaves out a flow whose securityRoles name personas it cannot prove from their roles, and says what to copy', async () => {
  await withBpf(true, async () => {
    const DISPATCHER = { persona: 'Dispatcher', jobs: [{ name: 'Triage tickets', privileges: [{ entity: 'new_ticket', access: ['read', 'write'] }] }] };
    const AGENT = { persona: 'Agent', jobs: [{ name: 'Resolve tickets', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] };
    const roled = { ...FLOW, securityRoles: { personas: ['Dispatcher', 'Agent'] } };
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, { ...specWith([roled]), personas: [DISPATCHER, AGENT] })).err, undefined);
    assert.deepEqual(storeOf(dir).readGroup('bpf', GROUP).committed.originalDeclaration.securityRoles, roled.securityRoles, 'the store keeps the roles');
    const flags = ['--include-managed', '--managed-manifest', storeFileOf(dir)];
    const out = makeTempDir('declared-bpf-');
    const left = await download(wire, out, flags);
    assert.equal(left.emitted[0].ok, true, JSON.stringify(left.emitted) + left.said);
    // This wire holds no role and no business unit: the proof reads, finds nothing to prove from, and makes no persona up.
    const unproved = (p) => `persona '${p}', which the download could not prove from its role: the root business unit could not be read`;
    const reason = `its securityRoles name ${unproved('Dispatcher')}; ${unproved('Agent')}; copy this flow and the personas it names from the spec it was built from`;
    assert.deepEqual(left.emitted[0].payload.managedBpfs, { restored: [], stale: [{ key: GROUP, reason }] });
    assert.match(left.said, /WARNING: managed business process flow new_ticket\/Ticket process was not restored: its securityRoles name persona 'Dispatcher'/);
    assert.equal(left.written.businessProcessFlows, undefined, 'never restored without its roles');
    assert.equal(left.written.personas, undefined, 'and no persona is made up');
    // The proved flow is written ready to paste, with the personas it still needs, in the download's own fragments file.
    // A new file, named for this download: the result and the warning name it.
    const fragmentsFile = left.emitted[0].payload.managedFragments.file;
    assert.equal(path.dirname(fragmentsFile), path.join(out, '.maker-workspace'));
    assert.match(path.basename(fragmentsFile), /^managed-fragments-\d{8}T\d{6}Z-[0-9a-f]{6}\.json$/);
    assert.deepEqual(left.emitted[0].payload.managedFragments, { file: fragmentsFile, keys: [{ family: 'bpf', key: GROUP }] });
    assert.ok(left.said.includes(`WARNING: 1 managed item(s) left out only for what the download could not bring are written ready to paste in ${fragmentsFile}:`), left.said);
    const fragments = JSON.parse(fs.readFileSync(fragmentsFile, 'utf8'));
    assert.equal(fragments.kind, 'model-apps.managed-download-fragments');
    assert.equal(fragments.formatVersion, 1);
    assert.equal(fragments.app, APP);
    assert.deepEqual(fragments.items, [{ family: 'bpf', key: GROUP, reason, needs: [{ persona: 'Dispatcher' }, { persona: 'Agent' }], paste: { businessProcessFlows: [roled] } }]);
    // Only the persona it lacks is named; with every one there, the same flow is restored whole, roles included.
    const one = await download(wire, makeTempDir('declared-bpf-'), flags, { personas: [{ ...DISPATCHER, persona: ' dispatcher ' }] });
    assert.match(one.emitted[0].payload.managedBpfs.stale[0].reason, /^its securityRoles name persona 'Agent', which the download could not prove from its role: /);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(one.emitted[0].payload.managedFragments.file), 'utf8')).items[0].needs, [{ persona: 'Agent' }]);
    // Into the same folder: nothing is left out, so the payload says nothing of fragments, nothing is written, and the file the
    // earlier download wrote is kept as it was (the download never removes a file there).
    const earlier = fs.readFileSync(fragmentsFile);
    const both = await download(wire, out, flags, { personas: [DISPATCHER, AGENT] });
    assert.deepEqual(both.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [] });
    assert.deepEqual(both.written.businessProcessFlows, [roled]);
    assert.equal('managedFragments' in both.emitted[0].payload, false);
    assert.deepEqual(fs.readFileSync(fragmentsFile), earlier, 'the earlier download\'s file is kept, byte for byte');
    assert.deepEqual(fs.readdirSync(path.join(out, '.maker-workspace')).filter((n) => n.startsWith('managed-fragments')), [path.basename(fragmentsFile)]);
  });
});

// --- personas proved from their roles ---------------------------------------------------------------------------------------

const APP_ID = '00000000-0000-0000-0000-00000000a333';
const DISPATCHER = { persona: 'Dispatcher', jobs: [{ name: 'Triage tickets', privileges: [{ entity: 'new_ticket', access: ['read', 'write'] }] }] };
const ROLED = { ...FLOW, securityRoles: { personas: ['Dispatcher'] } };

// A flow built with a persona, and the persona's role as a build leaves it: made by the real SDK from the persona
// (createPersonaRole), with the flow's grants on its backing table (addEntityPrivilegesToRole), in the solution, and associated
// with the app unless the persona opts out. `grants`, `member` and `associated` leave one of those undone. `also` are more flows
// built with it whose backing tables the role is NOT granted on.
async function rolesBuilt({ persona = DISPATCHER, grants = true, member = true, associated = persona.appAccess !== false, also = [] } = {}) {
  const wire = createWorkflowWire();
  const roles = withRoles(wire, { solution: SOLUTION, appId: APP_ID });
  roles.table('new_ticket');
  const appRead = roles.table('appmodule', ORG_OWNED).read;
  const dir = makeTempDir('declared-bpf-');
  assert.equal((await build(wire, dir, { ...specWith([ROLED, ...also]), personas: [persona] })).err, undefined);
  const backingOf = (flow) => wire.row(storeOf(dir).readGroup('bpf', `new_ticket/${flow.name}`).committed.root.id).uniquename;
  const backing = backingOf(ROLED);
  assert.ok(backing, 'the built flow names its backing table');
  for (const flow of [ROLED, ...also]) roles.table(backingOf(flow), { ...ORG_OWNED, bpf: true });
  const { sdk } = await sdkOver(wire);
  const { roleId } = await sdk.createPersonaRole(personaRoleSpecFor(persona));
  if (grants) await sdk.addEntityPrivilegesToRole(roleId, [{ entity: backing, access: BPF_ROLE_ACCESS, scope: 'organization' }]);
  if (member) roles.members.add(roleId);
  if (associated) roles.appRoles.add(roleId);
  return { wire, roles, backing, roleId, appRead, role: roles.roles.get(roleId), flags: ['--include-managed', '--managed-manifest', storeFileOf(dir)] };
}

test('access to the backing table of a declared flow this build creates and activates, approved before it was there: the persona\'s role is given it', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const roles = withRoles(wire, { solution: SOLUTION, appId: APP_ID });
    roles.table('new_ticket');
    roles.table('appmodule', ORG_OWNED);
    // The table is there once the flow is active.
    const under = wire.request;
    const made = new Map();
    wire.request = async (req) => {
      const answer = await under(req);
      for (const row of wire.rows.values()) if (row.kind === 'bpf' && Number(row.statecode) === 1 && !made.has(row.uniquename)) made.set(row.uniquename, roles.table(row.uniquename, { ...ORG_OWNED, bpf: true }));
      return answer;
    };
    const persona = { persona: 'Dispatcher', jobs: [{ name: 'Run', privileges: [{ entity: 'new_ticketprocess', access: ['read'], scope: 'organization' }] }] };
    const r = await build(wire, makeTempDir('declared-bpf-'), { ...specWith([FLOW]), personas: [persona] }, { phases: ['business-process-flows', 'security'], authorize: ['grant:role:dispatcher@root/new_ticketprocess/read=organization'] });
    assert.equal(r.err, undefined, chainText(r.err));
    assert.deepEqual([...made.keys()], ['new_ticketprocess']);
    const [role] = [...roles.roles.values()].filter((x) => x.name === 'Dispatcher');
    assert.equal(role.held.get(made.get('new_ticketprocess').read), 8);
  });
});

// A table made with something else a build makes counts as this build's own only when the build itself sent the write that makes it and the service
// answered that very write as made (engine/features/tables/created-table-identities.js rememberMadeWith). Every place that says so is here, each
// with a build nobody disturbs, one in which someone else did it a moment before, and one whose answer was lost: only the first may give the
// access its approval was given for before the table was there.
const ACTIVATES = (req) => req.method === 'PATCH' && /\/workflows\(/.test(req.url) && /"statecode":1/.test(String(req.body));
const LOST = () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
const odata = (statusCode, code, message) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message } }) });
const quiet = { emit: () => undefined, warn: () => undefined };

// A build over the lifecycle fake: `start(route)` is what is there before it; `write` picks the write that makes the table; `first(route, req)` is
// someone else doing it just before, and may answer the build's own write.
async function overLifecycle(how, { spec, table, start = async () => {}, write, first, phases, warn = quiet.warn }) {
  let route;
  const state = { armed: false, met: false };
  route = directWriterRoute({ orgOptions: { processFlowTables: true }, transport: (request) => async (req) => {
    if (!state.armed || state.met || how === 'undisturbed' || !write(req)) return request(req);
    state.met = true;
    if (how === 'lost') { await request(req); return LOST(); }
    return (await first(route, req)) || request(req);
  } });
  await start(route);
  state.armed = true;
  const run = await route.apply(spec, { phases, authorize: [`grant:role:runner@root/${table}/read=organization`], ...quiet, warn });
  const id = String(((route.org.metadata.tables.get(table) || { Privileges: [] }).Privileges.find((p) => p.PrivilegeType === 'Read') || {}).PrivilegeId).toLowerCase();
  return { ok: !!(run.result && run.result.ok), said: String((run.error || run.refusal || {}).message), met: state.met, there: route.org.metadata.tables.has(table), held: route.org.find('roleprivilegescollection', (r) => String(r.privilegeid).toLowerCase() === id).length };
}
const RUNNER = (entity) => [{ persona: 'Runner', jobs: [{ name: 'Run', privileges: [{ entity, access: ['read'], scope: 'organization' }] }] }];
const lifecycleSpec = (table, extra) => ({
  schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Contoso' },
  entities: ['ticket', 'note'].map((n) => ({ schemaName: `contoso_${n}`, displayName: n, primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: 'contoso_text', type: 'Text' }] })),
  personas: RUNNER(table), appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] }, ...extra,
});
const HANDLING = (status, steps) => ({ name: 'Handling', entity: 'contoso_ticket', status, stages: [{ name: 'Triage', steps: steps.map((name) => ({ name, field: 'contoso_text' })) }] });
const FLOW_RUN = ['solution', 'data-model', 'business-process-flows', 'security'];
const built = async (route, spec) => { const first = await route.apply(spec, { phases: FLOW_RUN, ...quiet }); assert.ok(first.result && first.result.ok, String((first.error || first.refusal || {}).message)); };
const draftThere = (steps) => async (route) => { await built(route, lifecycleSpec('new_handling', { personas: [], businessProcessFlows: [HANDLING('Draft', steps)] })); assert.ok(!route.org.metadata.tables.has('new_handling'), 'a draft has no table'); };
const activatedByOther = async (route, req) => { await route.org.request({ ...req, headers: { 'content-type': 'application/json' } }); };

// The declared flow, over the workflow wire: created Draft, then activated by a write of its own.
async function overWorkflowWire(how, { adopted = false } = {}) {
  return withBpf(true, async () => {
    const wire = createWorkflowWire();
    const roles = withRoles(wire, { solution: SOLUTION, appId: APP_ID });
    roles.table('new_ticket');
    roles.table('appmodule', ORG_OWNED);
    const under = wire.request;
    const state = { met: false, made: null };
    let wait = adopted;
    if (adopted) assert.equal((await build(wire, makeTempDir('declared-bpf-'), specWith([FLOW]))).err, undefined);
    const makeTables = () => { for (const row of wire.rows.values()) if (!wait && !state.made && row.kind === 'bpf' && Number(row.statecode) === 1) state.made = roles.table(row.uniquename, { ...ORG_OWNED, bpf: true }); };
    wire.request = async (req) => {
      // The adopted flow becomes active once the grants were decided: its first read by this build shows it so.
      if (wait && /\/workflows/.test(req.url)) { wait = false; state.met = true; }
      if (!adopted && how !== 'undisturbed' && !state.met && ACTIVATES(req)) {
        state.met = true;
        const { 'If-Match': _held, ...headers } = req.headers || {};
        await under(how === 'other' ? { ...req, headers } : req);
        makeTables();
        if (how === 'lost') return LOST();
      }
      const answer = await under(req);
      makeTables();
      return answer;
    };
    const table = 'new_ticketprocess';
    const r = await build(wire, makeTempDir('declared-bpf-'), { ...specWith([FLOW]), personas: RUNNER(table) }, { phases: ['business-process-flows', 'security'], authorize: [`grant:role:runner@root/${table}/read=organization`, ...(adopted ? [`adopt:${APPROVAL}`] : [])], ...(adopted ? { authorizedAdoption: new Set([APPROVAL]) } : {}) });
    const held = [...roles.roles.values()].filter((x) => state.made && x.held.has(state.made.read)).length;
    return { ok: !r.err, said: chainText(r.err), met: state.met, there: !!state.made, held };
  });
}

const refusedAsTaken = (code) => async (route, req) => { await route.org.request({ ...req, headers: { 'content-type': 'application/json' } }); return odata(400, code, 'It exists already.'); };
const MADE_HERE = [
  ['a flow the build creates, activated by the same push', ['undisturbed', 'other', 'lost'], (how) => overLifecycle(how, {
    table: 'new_handling', phases: FLOW_RUN, spec: lifecycleSpec('new_handling', { businessProcessFlows: [HANDLING('Active', ['Notes'])] }),
    write: ACTIVATES, first: activatedByOther,
  })],
  ['a draft found and activated', ['undisturbed', 'other', 'lost'], (how) => overLifecycle(how, {
    table: 'new_handling', phases: FLOW_RUN, spec: lifecycleSpec('new_handling', { businessProcessFlows: [HANDLING('Active', ['Notes'])] }),
    start: draftThere(['Notes']), write: ACTIVATES, first: activatedByOther,
  })],
  ['a draft whose steps are edited, then activated', ['undisturbed', 'other', 'lost'], (how) => overLifecycle(how, {
    table: 'new_handling', phases: FLOW_RUN, spec: lifecycleSpec('new_handling', { businessProcessFlows: [HANDLING('Active', ['Notes', 'More'])] }),
    start: draftThere(['Notes']), write: ACTIVATES, first: activatedByOther,
  })],
  ['a declared flow the build creates and activates', ['undisturbed', 'other', 'lost'], (how) => overWorkflowWire(how)],
  ['a declared flow found active and adopted', ['other'], (how) => overWorkflowWire(how, { adopted: true })],
  ['the table of an N:N relationship', ['undisturbed', 'other', 'lost'], (how) => overLifecycle(how, {
    table: 'contoso_ticket_note', phases: ['solution', 'data-model', 'security'], spec: lifecycleSpec('contoso_ticket_note', { relationships: [{ type: 'ManyToMany', entity1: 'contoso_ticket', entity2: 'contoso_note', schemaName: 'contoso_ticket_note' }] }),
    write: (req) => req.method === 'POST' && /\/RelationshipDefinitions$/.test(req.url), first: refusedAsTaken('0x80044363'),
  })],
];
const HOW = { undisturbed: 'with nobody else there', other: 'when someone else did it a moment before', lost: 'when the answer was lost' };
for (const [place, hows, go] of MADE_HERE) {
  for (const how of hows) {
    test(`${place}, ${HOW[how]}: ${how === 'undisturbed' ? 'the approved access is given' : 'its table is not this build\'s, so nothing is given'}`, async () => {
      const r = await go(how);
      assert.equal(r.there, true, 'the table is there');
      if (how === 'undisturbed') { assert.equal(r.ok, true, r.said); assert.equal(r.held, 1); return; }
      assert.equal(r.met, true, 'the build met it');
      assert.equal(r.held, 0, r.said);
      assert.equal(r.ok, false);
    });
  }
}

test('a draft whose activation the service refuses is reported in the service\'s own words, and nothing is given', async () => {
  const warned = [];
  const r = await overLifecycle('refused', {
    table: 'new_handling', phases: FLOW_RUN, spec: lifecycleSpec('new_handling', { businessProcessFlows: [HANDLING('Active', ['Notes'])] }),
    start: draftThere(['Notes']), write: ACTIVATES, first: async () => odata(403, '0x80040220', 'The account may not activate processes.'), warn: (m) => warned.push(String(m)),
  });
  assert.equal(r.met, true);
  assert.ok(warned.some((m) => /could not be activated \(The account may not activate processes\.\)/.test(m)), warned.join('\n'));
  assert.deepEqual([r.there, r.held], [false, 0]);
});

test('no other place says that a table was made with something this build made', () => {
  const root = path.join(__dirname, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'engine');
  const calls = (file, name) => fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*)/.test(l) && l.includes(name)).length;
  const users = fs.readdirSync(root, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => f.endsWith('.js') && calls(f, 'rememberMadeWith(') > 0).sort();
  assert.deepEqual(users, ['build/writer/business-process-flows.js', 'features/tables/created-table-identities.js', 'features/tables/entity-provision.js']);
  assert.equal(calls('build/writer/business-process-flows.js', 'await activatedHere('), 3, 'the declared flow, the draft activated and the flow created');
  assert.equal(calls('features/tables/entity-provision.js', 'rememberMadeWith('), 1, 'the N:N relationship');
});

// Answers the GETs `match` picks with `answer(req, prior)` in place of the wire's own (`prior` is the wire's own, to edit).
function answerGets(r, match, answer) {
  const prior = r.wire.request;
  r.wire.request = async (req) => (req.method === 'GET' && match(req) ? answer(req, prior) : prior(req));
}
const json = (body) => ({ statusCode: 200, headers: {}, body: JSON.stringify(body) });
const isAssociation = (req) => /appmoduleroles_association/.test(req.url);
const isTables = (req) => /\/EntityDefinitions\?/.test(req.url);
// The association's next page, as the service links it: the first page's own URL with a `$skiptoken` (a run's session follows only a
// link of the collection it read, on the API root it read it at: engine/transport/continuation-chain.js).
const associationPage2 = (req) => `${req.url}&$skiptoken=2`;

test('the explicit managed download writes a persona a restored flow names from its role, when a rebuild provably leaves that role as it is', async () => {
  await withBpf(true, async () => {
    for (const persona of [DISPATCHER, { ...DISPATCHER, appAccess: false }]) {
      const r = await rolesBuilt({ persona });
      const before = r.roles.heldOf(r.roleId);
      const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
      assert.equal(got.emitted[0].ok, true, JSON.stringify(got.emitted) + got.said);
      assert.deepEqual(got.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [], personas: [{ name: 'Dispatcher', flows: [GROUP] }] });
      const privileges = [
        { entity: r.backing, access: ['create', 'read', 'write', 'delete'], scope: 'organization' },
        { entity: 'new_ticket', access: ['read', 'write'], scope: 'user' },
      ].sort((a, b) => (a.entity < b.entity ? -1 : 1));
      const written = { persona: 'Dispatcher', ...(persona.appAccess === false ? { appAccess: false } : {}), jobs: [{ name: JOB_NAME, privileges }] };
      assert.deepEqual(got.written.personas, [written]);
      assert.deepEqual(got.written.businessProcessFlows, [ROLED], 'the flow is restored with its roles');
      assert.equal('managedFragments' in got.emitted[0].payload, false);
      assert.match(got.said, /NOTE: persona 'Dispatcher' was written from its role as it is now; a build owns a persona's role, so a privilege added to that role outside the spec is removed by the next build\./);
      assert.deepEqual(got.calls.filter((c) => c.method !== 'GET'), [], 'the download writes nothing to the environment');
      // A rebuild from what was written, as its security phase makes it with the real SDK: the same role, converged onto exactly
      // what it held (before the flow grants are added again, too), and the flow grants then change nothing.
      const { sdk } = await sdkOver(r.wire);
      const again = await sdk.createPersonaRole(personaRoleSpecFor(got.written.personas[0]));
      assert.equal(again.roleId, r.roleId);
      assert.deepEqual(r.roles.heldOf(r.roleId), before, 'ReplacePrivilegesRole leaves the role as it was');
      await sdk.addEntityPrivilegesToRole(r.roleId, [{ entity: r.backing, access: BPF_ROLE_ACCESS, scope: 'organization' }]);
      assert.deepEqual(r.roles.heldOf(r.roleId), before);
    }
  });
});

// The platform keeps four privileges in every role at organization depth (engine/features/security/role-privileges.js SERVICE_ROLE_PRIVILEGES),
// and tables do carry them, so they read like access someone gave. They are told by name and depth; anything else on those tables is the maker's.
test('a persona is written without the privileges the platform keeps in every role, and with the maker\'s own access to the same tables', async () => {
  await withBpf(true, async () => {
    for (const [what, change, own] of [
      ['the four alone', () => {}, []],
      ['one of the four at another depth', (held, data) => held.set(data.read, 2), [{ entity: 'sharepointdata', access: ['read'], scope: 'businessUnit' }]],
      ['another access at organization depth', (held, data) => held.set(data.append, 8), [{ entity: 'sharepointdata', access: ['append'], scope: 'organization' }]],
    ]) {
      const r = await rolesBuilt();
      const data = r.roles.table('sharepointdata', { ...USER_OWNED, schemaName: 'SharePointData' });
      const document = r.roles.table('sharepointdocument', { ...USER_OWNED, schemaName: 'SharePointDocument' });
      for (const id of [data.create, data.read, data.write, document.read]) r.role.held.set(id, 8);
      change(r.role.held, data);
      const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
      assert.equal(got.emitted[0].ok, true, what + JSON.stringify(got.emitted) + got.said);
      assert.deepEqual(got.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [], personas: [{ name: 'Dispatcher', flows: [GROUP] }] }, what);
      const { privileges } = got.written.personas[0].jobs[0];
      assert.deepEqual(privileges.filter((p) => /^sharepoint/.test(p.entity)), own, what);
      assert.deepEqual(privileges.filter((p) => !/^sharepoint/.test(p.entity)).map((p) => p.entity).sort(), [r.backing, 'new_ticket'].sort(), what);
      assert.deepEqual(got.calls.filter((c) => /\/privileges\?/.test(c.path)), [], 'the tables\' own definitions name them');
    }
  });
});

test('the account a persona\'s role is judged by is the sign-in check\'s; one it did not name is asked for once more, and only for a persona', async () => {
  await withBpf(true, async () => {
    const r = await rolesBuilt();
    let checks = 0;
    const naming = (from) => async () => { checks += 1; return checks >= from ? { ok: true, userId: CALLER } : { ok: false, inconclusive: true, error: 'the sign-in could not be checked' }; };
    const personasOf = (got) => (got.emitted[0].payload.managedBpfs.personas || []).map((p) => p.name);
    const known = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID, signIn: naming(1) });
    assert.deepEqual(personasOf(known), ['Dispatcher']);
    assert.equal(checks, 1);
    assert.deepEqual(known.calls.filter((c) => /WhoAmI/i.test(c.path)), [], 'the run asks for nothing it was told');
    checks = 0;
    assert.deepEqual(personasOf(await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID, signIn: naming(2) })), ['Dispatcher']);
    assert.equal(checks, 2);
    checks = 0;
    const never = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID, signIn: naming(9) });
    assert.match(never.emitted[0].payload.managedBpfs.stale[0].reason, /the account this download runs as could not be read, so it is not known whether a build may change its role/);
    assert.equal(checks, 2);
    checks = 0;
    await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID, personas: [DISPATCHER], signIn: naming(9) });
    assert.equal(checks, 1, 'no persona is read from its role');
  });
});

test('a persona the managed download wrote for one flow is proved again for the next flow that names it', async () => {
  await withBpf(true, async () => {
    // Groups are restored in key order, so 'Zeta process' comes after 'Ticket process' and finds the persona already written.
    const ZETA = { ...ROLED, name: 'Zeta process' };
    const r = await rolesBuilt({ also: [ZETA] });
    const before = r.roles.heldOf(r.roleId);
    const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
    assert.equal(got.emitted[0].ok, true, JSON.stringify(got.emitted) + got.said);
    const { managedBpfs } = got.emitted[0].payload;
    assert.deepEqual(managedBpfs.restored, [GROUP]);
    assert.deepEqual(managedBpfs.personas, [{ name: 'Dispatcher', flows: [GROUP] }], 'written for the first flow only');
    assert.equal(managedBpfs.stale.length, 1);
    assert.equal(managedBpfs.stale[0].key, 'new_ticket/Zeta process');
    assert.match(managedBpfs.stale[0].reason, /^its securityRoles name persona 'Dispatcher', which the download could not prove from its role: its role does not hold prvCreate\w+, prvRead\w+, prvWrite\w+ and 1 more at organization scope on the flow's backing table '\w+', which a build would grant; copy this flow/);
    assert.deepEqual(got.written.businessProcessFlows, [ROLED]);
    assert.equal(got.written.personas.length, 1);
    assert.deepEqual(got.calls.filter((c) => c.method !== 'GET'), []);
    assert.deepEqual(r.roles.heldOf(r.roleId), before);
  });
});

test('the persona proof reads every page of the app association: a role the server answers on a later page is associated, never appAccess false', async () => {
  await withBpf(true, async () => {
    const r = await rolesBuilt();
    const before = r.roles.heldOf(r.roleId);
    const pages = [];
    answerGets(r, isAssociation, (req) => {
      pages.push(req.url);
      return /\$skiptoken=2/.test(req.url)
        ? json({ value: [{ roleid: r.roleId }] })
        : json({ value: [{ roleid: '00000000-0000-4000-8000-00000000eeee' }], '@odata.nextLink': associationPage2(req) });
    });
    const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
    assert.equal(got.emitted[0].ok, true, JSON.stringify(got.emitted) + got.said);
    assert.equal(pages.length, 2, 'the next link is followed');
    assert.deepEqual(got.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [], personas: [{ name: 'Dispatcher', flows: [GROUP] }] });
    assert.equal('appAccess' in got.written.personas[0], false, 'associated: the default, which keeps the association');
    assert.equal(got.written.personas[0].jobs[0].privileges.some((p) => p.entity === 'appmodule'), false, 'the appmodule read is the build\'s own, not a job privilege');
    const { sdk } = await sdkOver(r.wire);
    assert.equal((await sdk.createPersonaRole(personaRoleSpecFor(got.written.personas[0]))).roleId, r.roleId);
    assert.deepEqual(r.roles.heldOf(r.roleId), before, 'a rebuild leaves the role as it was');
  });
});

test('a flow whose securityRoles name two personas is restored only when both are proved', async () => {
  await withBpf(true, async () => {
    const r = await rolesBuilt();
    const two = { ...ROLED, securityRoles: { personas: ['Dispatcher', 'Agent'] } };
    const dir = path.dirname(r.flags[2]);
    assert.equal((await build(r.wire, dir, { ...specWith([two]), personas: [DISPATCHER, { ...DISPATCHER, persona: 'Agent' }] })).err, undefined);
    const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
    assert.equal(got.emitted[0].ok, true, JSON.stringify(got.emitted) + got.said);
    assert.deepEqual(got.emitted[0].payload.managedBpfs.restored, []);
    assert.equal(got.written.personas, undefined, 'none of them, not the one that was proved');
    assert.equal(got.written.businessProcessFlows, undefined);
    assert.deepEqual(got.emitted[0].payload.managedFragments.keys, [{ family: 'bpf', key: GROUP }]);
  });
});

test('the explicit managed download writes no persona it cannot prove from its role, and leaves the flow out with what to copy', async () => {
  await withBpf(true, async () => {
    const cases = [
      ['a privilege no table carries', {}, (r) => r.role.held.set(r.roles.plainPrivilege('prvExportToExcel'), 8), /its role holds 1 privilege\(s\) no table carries \(prvExportToExcel\); a persona declares table privileges only, so a build would remove them$/],
      ['a service privilege at the wrong depth', {}, (r) => r.role.held.set(r.roles.plainPrivilege('prvReadSharePointData'), 2), /its role holds 1 privilege\(s\) no table carries \(prvReadSharePointData\)/],
      ['an incomplete service privilege name read', {}, (r) => {
        const id = r.roles.plainPrivilege('prvReadSharePointData');
        r.role.held.set(id, 8);
        answerGets(r, (req) => /\/privileges\?/.test(req.url), (req) => json({ value: [{ privilegeid: id, name: 'prvReadSharePointData' }], '@odata.nextLink': `${req.url}&$skiptoken=2` }));
      }, /its role holds 1 privilege\(s\) no table carries/],
      ['its role in a child business unit only', {}, (r) => { r.role._businessunitid_value = CHILD_BU; }, /no role named 'Dispatcher' is in the root business unit$/],
      ['a role a build did not make', {}, (r) => { r.role.description = 'Made by hand'; }, /a role named 'Dispatcher' in the root business unit is managed or was not made by a build, and a build refuses to change it$/],
      ['a managed role', {}, (r) => { r.role.ismanaged = true; }, /is managed or was not made by a build/],
      // A build reuses a persona's role only for the account that made it and changed it last (engine/build/grant-admission.js), so a persona
      // written from any other would stop the next build of whoever downloaded it.
      ['a role another account made', {}, (r) => { r.role._createdby_value = OTHER; }, /its role was made by another account than the one this download runs as, and a build under this one refuses to change it$/],
      ['a role another account changed since', {}, (r) => { r.role._modifiedby_value = OTHER; }, /its role was last changed by another account than the one this download runs as, and a build under this one refuses to change it$/],
      ['a role that does not say who made it', {}, (r) => { r.role._createdby_value = null; }, /who made its role and changed it last could not be read$/],
      ['a second role made by a build', {}, (r) => r.roles.addRole({ name: 'Dispatcher' }), /more than one role made by a build is named 'Dispatcher' in the root business unit$/],
      ['no flow grants', { grants: false }, () => {}, /its role does not hold prvCreate\w+, prvRead\w+, prvWrite\w+ and 1 more at organization scope on the flow's backing table '\w+', which a build would grant$/],
      ['the app associated without its read', {}, (r) => r.role.held.delete(r.appRead), /a persona read from its role would not rebuild it exactly \(a build would add prvReadAppmodule at Global\)$/],
      ['outside the solution', { member: false }, () => {}, /its role is not in solution 'BP', so a build would add it$/],
      // Whether the app is associated is written as `appAccess`, so only a complete, well-formed association read decides it.
      ['an app association answered without its list', {}, (r) => answerGets(r, isAssociation, () => json({ unexpected: 'no list' })), /whether the app is associated with its role could not be read \(the association rows: no readable result set\)$/],
      ['an app association row that names no role', {}, (r) => answerGets(r, isAssociation, () => json({ value: [{ roleid: r.roleId }, { name: 'no id' }] })), /whether the app is associated with its role could not be read \(an association row names no role\)$/],
      ['an app association page after the first refused', {}, (r) => answerGets(r, isAssociation, (req) => (/\$skiptoken=2/.test(req.url)
        ? { statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: '0x80040220', message: 'no read privilege' } }) }
        : json({ value: [{ roleid: r.roleId }], '@odata.nextLink': associationPage2(req) }))), /whether the app is associated with its role could not be read \(the association rows: HTTP 403 /],
      // A second marked role of the name, and a lookup the server cuts to one row with a next link: one row read is not one role.
      ['a role lookup cut short', {}, (r) => {
        r.roles.addRole({ name: 'Dispatcher' });
        answerGets(r, (req) => /\/roles$/.test(new URL(req.url).pathname), async (req, prior) => {
          const answer = await prior(req);
          const body = JSON.parse(answer.body);
          body.value = body.value.slice(0, 1);
          body['@odata.nextLink'] = `${ORIGIN}/api/data/v9.2/roles?$skiptoken=2`;
          return { ...answer, body: JSON.stringify(body) };
        });
      }, /its role lookup was cut short, so it is not known to be the only role named 'Dispatcher' in the root business unit$/],
      ['table metadata the server says continues', {}, (r) => answerGets(r, isTables, async (req, prior) => {
        const answer = await prior(req);
        const body = JSON.parse(answer.body);
        body['@odata.nextLink'] = `${ORIGIN}/api/data/v9.2/EntityDefinitions?$skiptoken=2`;
        return { ...answer, body: JSON.stringify(body) };
      }), /which table each privilege of its role belongs to could not be read \(the answer says more tables exist\)$/],
      ['table metadata refused', {}, (r) => answerGets(r, isTables, () => ({ statusCode: 403, headers: {}, body: JSON.stringify({ error: { code: '0x80040220', message: 'no metadata access' } }) })), /which table each privilege of its role belongs to could not be read \(HTTP 403\)$/],
    ];
    for (const [label, opts, change, why] of cases) {
      const r = await rolesBuilt(opts);
      await change(r);
      const before = r.roles.heldOf(r.roleId);
      const got = await download(r.wire, makeTempDir('declared-bpf-'), r.flags, { appId: APP_ID });
      assert.equal(got.emitted[0].ok, true, label + JSON.stringify(got.emitted) + got.said);
      const { managedBpfs } = got.emitted[0].payload;
      assert.deepEqual(managedBpfs.restored, [], label);
      assert.equal('personas' in managedBpfs, false, label);
      const { reason } = managedBpfs.stale[0];
      assert.match(reason, /^its securityRoles name persona 'Dispatcher', which the download could not prove from its role: /, label);
      assert.match(reason.replace(/; copy this flow and the personas it names from the spec it was built from$/, ''), why, label);
      assert.equal(got.written.personas, undefined, label);
      assert.equal(got.written.businessProcessFlows, undefined, label);
      assert.deepEqual(got.emitted[0].payload.managedFragments.keys, [{ family: 'bpf', key: GROUP }], label);
      assert.doesNotMatch(got.said, /NOTE: persona/, label);
      assert.deepEqual(got.calls.filter((c) => c.method !== 'GET'), [], label);
      assert.deepEqual(r.roles.heldOf(r.roleId), before, label);
    }
  });
});

test('the managed download writes its fragments to a new file it creates, and never writes over, through or instead of a file that is there', async () => {
  await withBpf(true, async () => {
    const roled = { ...FLOW, securityRoles: { personas: ['Dispatcher'] } };
    const DISPATCHER = { persona: 'Dispatcher', jobs: [{ name: 'Triage tickets', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] };
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, { ...specWith([roled]), personas: [DISPATCHER] })).err, undefined);
    const flags = ['--include-managed', '--managed-manifest', storeFileOf(dir)];
    const OWN = `${JSON.stringify({ kind: 'model-apps.managed-download-fragments', formatVersion: 1, app: APP, items: [{ family: 'bpf', key: 'old/Old' }] })}\n`;
    // Whatever is in .maker-workspace before the download is there after it, byte for byte; the one new fragments file is added.
    const writtenBeside = async (label, prepare) => {
      const out = makeTempDir('declared-bpf-');
      const ws = path.join(out, '.maker-workspace');
      fs.mkdirSync(ws);
      prepare(ws);
      const before = snapshotTree(ws);
      const got = await download(wire, out, flags);
      assert.equal(got.emitted[0].ok, true, label + JSON.stringify(got.emitted) + got.said);
      const { file, keys } = got.emitted[0].payload.managedFragments;
      assert.deepEqual(keys, [{ family: 'bpf', key: GROUP }], label);
      assert.equal(path.dirname(file), ws, label);
      assert.match(path.basename(file), /^managed-fragments-\d{8}T\d{6}Z-[0-9a-f]{6}\.json$/, label);
      assert.equal(path.basename(file) in before, false, `${label}: a name that was free`);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items.map((i) => i.key), [GROUP], label);
      assert.ok(got.said.includes(`are written ready to paste in ${file}:`), label);
      const after = snapshotTree(ws);
      for (const name of Object.keys(before)) assert.equal(after[name], before[name], `${label}: ${name} is as it was`);
      assert.deepEqual(Object.keys(after).filter((n) => n.startsWith('managed-fragments') && !(n in before)), [path.basename(file)], label);
      return { out, ws, file };
    };
    // A maker's file at the name earlier versions used, one that is not JSON, a folder there, and a file a download wrote: all kept.
    await writtenBeside('a maker\'s JSON file', (ws) => fs.writeFileSync(path.join(ws, 'managed-fragments.json'), '{"mine":true}\n'));
    await writtenBeside('a maker\'s notes', (ws) => fs.writeFileSync(path.join(ws, 'managed-fragments.json'), 'notes'));
    await writtenBeside('a folder', (ws) => { fs.mkdirSync(path.join(ws, 'managed-fragments.json')); fs.writeFileSync(path.join(ws, 'managed-fragments.json', 'inside.txt'), 'kept'); });
    await writtenBeside('an earlier download\'s file', (ws) => fs.writeFileSync(path.join(ws, 'managed-fragments.json'), OWN));
    // Files named the way this download names its own, a maker's and an earlier download's: kept, and the new one is another name.
    await writtenBeside('files of the new kind', (ws) => {
      fs.writeFileSync(path.join(ws, 'managed-fragments-20260101T000000Z-000000.json'), 'maker notes');
      fs.writeFileSync(path.join(ws, 'managed-fragments-20260102T000000Z-abcdef.json'), OWN);
    });
    // A hard link to a file elsewhere: nothing is written through it.
    const outside = path.join(makeTempDir('declared-bpf-'), 'other.json');
    fs.writeFileSync(outside, OWN);
    await writtenBeside('a hard link', (ws) => fs.linkSync(outside, path.join(ws, 'managed-fragments.json')));
    assert.equal(fs.readFileSync(outside, 'utf8'), OWN);
    // Two downloads into one folder write two files; the first is kept as it was.
    const first = await writtenBeside('a first download', () => {});
    const firstBytes = fs.readFileSync(first.file);
    const second = await download(wire, first.out, flags);
    assert.equal(second.emitted[0].ok, true, JSON.stringify(second.emitted));
    assert.notEqual(second.emitted[0].payload.managedFragments.file, first.file);
    assert.deepEqual(fs.readFileSync(first.file), firstBytes);
    assert.deepEqual(fs.readFileSync(second.emitted[0].payload.managedFragments.file), firstBytes, 'the same app writes the same bytes');
    // <out> given through a junction (a directory symlink off Windows) in a parent folder: the result and the warning name the
    // file under <out> as it was given, and the file lands in the real folder.
    {
      const real = makeTempDir('declared-bpf-');
      const via = path.join(makeTempDir('declared-bpf-'), 'via');
      fs.symlinkSync(real, via, process.platform === 'win32' ? 'junction' : 'dir');
      const given = path.join(via, 'app');
      fs.mkdirSync(path.join(real, 'app'));
      const got = await download(wire, given, flags);
      assert.equal(got.emitted[0].ok, true, JSON.stringify(got.emitted) + got.said);
      const { file } = got.emitted[0].payload.managedFragments;
      assert.equal(path.dirname(file), path.join(given, '.maker-workspace'));
      assert.ok(got.said.includes(`are written ready to paste in ${file}:`), got.said);
      assert.equal(fs.lstatSync(path.join(real, 'app', '.maker-workspace', path.basename(file))).isFile(), true);
    }
    // A junction or a file at .maker-workspace would put the file outside the app folder or where a folder is not: refused, and
    // the app folder is exactly as it was.
    const elsewhere = makeTempDir('declared-bpf-');
    for (const [label, prepare] of [
      ['a junction', (ws) => fs.symlinkSync(elsewhere, ws, 'junction')],
      ['a file', (ws) => fs.writeFileSync(ws, 'maker notes')],
    ]) {
      const out = makeTempDir('declared-bpf-');
      prepare(path.join(out, '.maker-workspace'));
      const before = snapshotTree(out);
      const r = await download(wire, out, flags);
      assert.equal(r.emitted[0].ok, false, label + JSON.stringify(r.emitted));
      assert.equal(r.emitted[0].payload.code, 'managed-fragments-unwritable', label);
      assert.match(r.emitted[0].payload.error, /No other output was written\.$/, label);
      assert.deepEqual(snapshotTree(out), before, `${label}: the app folder is exactly as it was`);
    }
    assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing is written where the junction points');
    // Without --include-managed nothing is looked at: a plain download writes and refuses exactly as before.
    const plainOut = makeTempDir('declared-bpf-');
    fs.mkdirSync(path.join(plainOut, '.maker-workspace'));
    fs.writeFileSync(path.join(plainOut, '.maker-workspace', 'managed-fragments.json'), 'notes');
    const plain = await download(wire, plainOut, []);
    assert.equal(plain.emitted[0].ok, true, JSON.stringify(plain.emitted));
    assert.equal('managedFragments' in plain.emitted[0].payload, false);
    assert.equal(fs.readFileSync(path.join(plainOut, '.maker-workspace', 'managed-fragments.json'), 'utf8'), 'notes');
  });
});

test('a managed download with nothing to write as fragments writes nothing there and removes nothing', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const flags = ['--include-managed', '--managed-manifest', storeFileOf(dir)];
    const OWN = `${JSON.stringify({ kind: 'model-apps.managed-download-fragments', formatVersion: 1, app: APP, items: [] })}\n`;
    for (const [label, prepare] of [
      ['a maker\'s file', (ws) => fs.writeFileSync(path.join(ws, 'managed-fragments.json'), 'maker notes')],
      ['a folder', (ws) => { fs.mkdirSync(path.join(ws, 'managed-fragments.json')); fs.writeFileSync(path.join(ws, 'managed-fragments.json', 'inside.txt'), 'kept'); }],
      ['an earlier download\'s files', (ws) => {
        fs.writeFileSync(path.join(ws, 'managed-fragments.json'), OWN);
        fs.writeFileSync(path.join(ws, 'managed-fragments-20260101T000000Z-abcdef.json'), OWN);
      }],
    ]) {
      const out = makeTempDir('declared-bpf-');
      const ws = path.join(out, '.maker-workspace');
      fs.mkdirSync(ws);
      prepare(ws);
      const before = snapshotTree(ws);
      const got = await download(wire, out, flags);
      assert.equal(got.emitted[0].ok, true, label + JSON.stringify(got.emitted));
      assert.deepEqual(got.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [] }, label);
      assert.equal('managedFragments' in got.emitted[0].payload, false, label);
      const after = snapshotTree(ws);
      for (const name of Object.keys(before)) assert.equal(after[name], before[name], `${label}: ${name} is as it was`);
      assert.deepEqual(Object.keys(after).filter((n) => n.startsWith('managed-fragments') && !(n in before)), [], `${label}: nothing new`);
    }
  });
});

// The managed download of an app with one declared process and one generative page into a folder that holds a maker's edit of that page
// and an older spec: the read stages the page's new text in the run's staging session, as the page download does (stagingPageSink),
// and the restore input is the flow this wire built. Call inside withBpf. `run()` downloads; `staged()` says whether the page went
// to the run's staging; `stagingLeft()` lists staging folders left.
async function managedPagesFixture() {
  // Its own flow and persona, so the tests that use it stand without the persona-proof tests (and their constants) above.
  const roled = { ...FLOW, securityRoles: { personas: ['Dispatcher'] } };
  const dispatcher = { persona: 'Dispatcher', jobs: [{ name: 'Triage tickets', privileges: [{ entity: 'new_ticket', access: ['read', 'write'] }] }] };
  const wire = createWorkflowWire();
  const dir = makeTempDir('declared-bpf-');
  assert.equal((await build(wire, dir, { ...specWith([roled]), personas: [dispatcher] })).err, undefined);
  const out = makeTempDir('declared-bpf-');
  const pid = '00000000-0000-4000-8000-00000000bbbb';
  const pageFile = path.join(out, 'pages', pid, 'page.tsx');
  fs.mkdirSync(path.dirname(pageFile), { recursive: true });
  fs.writeFileSync(pageFile, 'MAKER EDIT THAT MUST SURVIVE FAILURE');
  const oldSpec = JSON.stringify({ ...specWith([]), pages: [{ key: 'old', name: 'Page', pageId: pid }] });
  fs.writeFileSync(path.join(out, 'app-spec.json'), oldSpec);
  const source = 'export default function Page(){return null;}';
  let staged = false;
  const run = () => download(wire, out, ['--include-managed', '--managed-manifest', storeFileOf(dir)], {
    read: async (_options, { pageSink }) => {
      await pageSink.replaceSource(`pages/${pid}/page.tsx`, source);
      staged = true;
      return { spec: specWith([]) };
    },
  });
  const stagingLeft = () => fs.readdirSync(out).filter((n) => n.startsWith('.download-pages.'));
  return { out, pageFile, oldSpec, source, run, stagingLeft, staged: () => staged };
}

test('a fragments file that cannot be written leaves every output that was there as it was: the page tree, the spec and the baseline are published only after it', async () => {
  await withBpf(true, async () => {
    const { out, pageFile, oldSpec, source, run, stagingLeft, staged } = await managedPagesFixture();
    // A file where the fragments folder goes: no new file can be made in it.
    const ws = path.join(out, '.maker-workspace');
    fs.writeFileSync(ws, 'maker notes');
    {
      const before = snapshotTree(out);
      const failed = await run();
      assert.equal(failed.emitted[0].ok, false);
      assert.equal(failed.emitted[0].payload.code, 'managed-fragments-unwritable');
      assert.equal(fs.readFileSync(pageFile, 'utf8'), 'MAKER EDIT THAT MUST SURVIVE FAILURE');
      assert.equal(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'), oldSpec);
      assert.match(failed.emitted[0].payload.error, /No other output was written\.$/);
      assert.deepEqual(stagingLeft(), [], 'the staging folder is removed');
      assert.equal(staged(), true, 'the managed download stages its pages');
      assert.deepEqual(snapshotTree(out), before, 'no baseline, no fragments, no leftover name: the app folder is exactly as it was');
    }
    fs.unlinkSync(ws);
    // Once the file can be written, the same download publishes everything, the page tree included.
    const done = await run();
    assert.equal(done.emitted[0].ok, true, JSON.stringify(done.emitted) + done.said);
    assert.deepEqual(done.emitted[0].payload.managedFragments.keys, [{ family: 'bpf', key: GROUP }]);
    assert.equal(fs.readFileSync(pageFile, 'utf8'), source);
    assert.notEqual(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'), oldSpec);
    assert.deepEqual(stagingLeft(), []);
  });
});

for (const [what, plant, refusal] of [
  ['read-only', (file) => fs.chmodSync(file, 0o444), (e) => e.code === 'IO_ERROR' && e.reason === 'read-only'],
  ['a hard link', (file, elsewhere) => fs.linkSync(file, path.join(elsewhere, 'twin.json')), (e) => e.code === 'UNSAFE_OUTPUT' && e.reason === 'hard-link'],
]) {
  test(`a managed download whose app-spec.json is ${what} is refused before the fragments file or pages/ is written: the app folder is exactly as it was`, async () => {
    await withBpf(true, async () => {
      const { out, pageFile, oldSpec, run, stagingLeft, staged } = await managedPagesFixture();
      const specFile = path.join(out, 'app-spec.json');
      const elsewhere = makeTempDir('declared-bpf-');
      plant(specFile, elsewhere);
      try {
        const before = snapshotTree(out);
        await assert.rejects(run(), (e) => refusal(e) && /^refusing to write .*app-spec\.json: .* The download stopped before replacing anything: /.test(e.message));
        assert.equal(staged(), true, 'the managed download stages its pages');
        assert.equal(fs.readFileSync(pageFile, 'utf8'), 'MAKER EDIT THAT MUST SURVIVE FAILURE');
        assert.equal(fs.readFileSync(specFile, 'utf8'), oldSpec);
        assert.deepEqual(stagingLeft(), [], 'the staging folder is removed');
        assert.deepEqual(snapshotTree(out), before, 'no fragments, no baseline, no new pages, no leftover name: the app folder is exactly as it was');
      } finally {
        fs.chmodSync(specFile, 0o666);
      }
    });
  });
}


test('the fragments file is made by an exclusive create under a new name: a name that is taken, even at the last moment, is left as it is and another is used', () => {
  const { settleFragments } = require('../../../../../plugins/model-apps/scripts/host/managed-fragments.js');
  const ITEMS = [{ family: 'bpf', key: GROUP }];
  const at = new Date('2026-11-03T17:14:12.667Z');
  const nameOf = (suffix) => `managed-fragments-20261103T171412Z-${suffix}.json`;
  const sequence = (...values) => () => values.shift() || 'ffffff';
  const workspace = () => {
    const out = makeTempDir('declared-bpf-');
    const ws = path.join(out, '.maker-workspace');
    fs.mkdirSync(ws);
    return { out, ws };
  };
  const hooked = (name, hook, fn) => {
    const saved = fs[name];
    fs[name] = function (...args) { return hook(saved, this, args); };
    try { return fn(); } finally { fs[name] = saved; }
  };
  // Nothing due: nothing is made, not even the folder.
  {
    const out = makeTempDir('declared-bpf-');
    assert.equal(settleFragments(out, { app: APP, items: [] }), null);
    assert.deepEqual(fs.readdirSync(out), []);
  }
  // A name that is taken (a maker's file, a folder) is passed over and kept.
  {
    const { out, ws } = workspace();
    fs.writeFileSync(path.join(ws, nameOf('aaaaaa')), 'MAKER NOTES');
    fs.mkdirSync(path.join(ws, nameOf('bbbbbb')));
    const got = settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: sequence('aaaaaa', 'bbbbbb', 'cccccc') });
    assert.equal(got.file, path.join(ws, nameOf('cccccc')));
    assert.equal(fs.readFileSync(path.join(ws, nameOf('aaaaaa')), 'utf8'), 'MAKER NOTES');
    assert.deepEqual(fs.readdirSync(path.join(ws, nameOf('bbbbbb'))), []);
    assert.deepEqual(fs.readdirSync(ws).sort(), [nameOf('aaaaaa'), nameOf('bbbbbb'), nameOf('cccccc')]);
  }
  // A file that takes the chosen name after it was chosen, just before the create: kept, and the next name is used.
  {
    const { out, ws } = workspace();
    let raced = 0;
    const got = hooked('openSync', (open, self, args) => {
      if (args[1] === 'wx' && !raced) { raced += 1; fs.writeFileSync(args[0], 'ARRIVED AT THE LAST MOMENT'); }
      return open.apply(self, args);
    }, () => settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: sequence('aaaaaa', 'bbbbbb') }));
    assert.equal(raced, 1);
    assert.equal(got.file, path.join(ws, nameOf('bbbbbb')));
    assert.equal(fs.readFileSync(path.join(ws, nameOf('aaaaaa')), 'utf8'), 'ARRIVED AT THE LAST MOMENT');
  }
  // A link at the name, even one pointing nowhere, is not followed: nothing is made where it points.
  {
    const { out, ws } = workspace();
    const target = path.join(makeTempDir('declared-bpf-'), 'not-there.json');
    let linked = true;
    try { fs.symlinkSync(target, path.join(ws, nameOf('aaaaaa')), 'file'); } catch (e) { if (e.code !== 'EPERM') throw e; linked = false; }
    if (linked) {
      const got = settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: sequence('aaaaaa', 'bbbbbb') });
      assert.equal(got.file, path.join(ws, nameOf('bbbbbb')));
      assert.equal(fs.existsSync(target), false, 'nothing is made through the link');
      assert.equal(fs.readlinkSync(path.join(ws, nameOf('aaaaaa'))), target);
    }
  }
  // A link put at the chosen name just before the create (it would have to guess the name): on POSIX the create refuses it and
  // the next name is used; on Windows the create follows it, and the download sees that and writes nothing, through it or at all.
  {
    const { out, ws } = workspace();
    const target = path.join(makeTempDir('declared-bpf-'), 'not-there.json');
    const at0 = path.join(ws, nameOf('aaaaaa'));
    let linked = true;
    try { fs.symlinkSync(target, path.join(ws, 'probe'), 'file'); fs.unlinkSync(path.join(ws, 'probe')); } catch (e) { if (e.code !== 'EPERM') throw e; linked = false; }
    if (linked) {
      let got;
      let error;
      try {
        got = hooked('openSync', (open, self, args) => {
          // By name: the create is given the folder's real path, which differs from `ws` when the temp folder holds an 8.3
          // short name (C:\Users\RUNNER~1 on a CI runner).
          if (args[1] === 'wx' && path.basename(args[0]) === nameOf('aaaaaa')) fs.symlinkSync(target, at0, 'file');
          return open.apply(self, args);
        }, () => settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: sequence('aaaaaa', 'bbbbbb') }));
      } catch (e) { error = e; }
      assert.equal(fs.readlinkSync(at0), target, 'the link is left as it is');
      if (error) {
        assert.equal(error.code, 'managed-fragments-unwritable');
        assert.match(error.message, /took the name while it was made, so nothing was written to it/);
        assert.equal(fs.readFileSync(target, 'utf8'), '', 'nothing is written through the link');
        assert.deepEqual(fs.readdirSync(ws), [nameOf('aaaaaa')]);
      } else {
        assert.equal(got.file, path.join(ws, nameOf('bbbbbb')));
        assert.equal(fs.existsSync(target), false);
      }
    }
  }
  // Every name tried taken: refused, and nothing is written.
  {
    const { out, ws } = workspace();
    fs.writeFileSync(path.join(ws, nameOf('aaaaaa')), 'MAKER NOTES');
    assert.throws(() => settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: () => 'aaaaaa' }),
      (e) => e.code === 'managed-fragments-unwritable' && /every name tried \(8\) was taken/.test(e.message));
    assert.deepEqual(fs.readdirSync(ws), [nameOf('aaaaaa')]);
    assert.equal(fs.readFileSync(path.join(ws, nameOf('aaaaaa')), 'utf8'), 'MAKER NOTES');
  }
  // A write that fails after the create: refused, and the half-written file, its own, is named and left for the maker.
  {
    const { out, ws } = workspace();
    assert.throws(() => hooked('writeFileSync', (write, self, args) => {
      if (typeof args[0] === 'number') throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      return write.apply(self, args);
    }, () => settleFragments(out, { app: APP, items: ITEMS, now: () => at, suffix: () => 'aaaaaa' })),
    (e) => e.code === 'managed-fragments-unwritable' && e.message.includes(`A partial file was left at ${path.join(ws, nameOf('aaaaaa'))}; delete it.`));
    assert.deepEqual(fs.readdirSync(ws), [nameOf('aaaaaa')]);
  }
  // The path is reported as the caller gave <out>, not as the folder it really is: here <out> reaches its folder through a
  // directory junction (a directory symlink off Windows) in a parent, like an 8.3 short name or a mapped folder would. The file
  // really lands in the target.
  {
    const real = makeTempDir('declared-bpf-');
    const via = path.join(makeTempDir('declared-bpf-'), 'via');
    fs.symlinkSync(real, via, process.platform === 'win32' ? 'junction' : 'dir');
    const given = path.join(via, 'app');
    fs.mkdirSync(path.join(real, 'app'));
    const got = settleFragments(given, { app: APP, items: ITEMS, now: () => at, suffix: () => 'aaaaaa' });
    assert.equal(got.file, path.join(given, '.maker-workspace', nameOf('aaaaaa')));
    assert.equal(fs.lstatSync(path.join(real, 'app', '.maker-workspace', nameOf('aaaaaa'))).isFile(), true, 'it lands in the real folder');
    assert.deepEqual(fs.readdirSync(path.join(real, 'app', '.maker-workspace')), [nameOf('aaaaaa')]);
  }
  // The real clock and random suffix: a UTC time to the second and six hex digits.
  {
    const { out, ws } = workspace();
    const got = settleFragments(out, { app: APP, items: ITEMS });
    assert.equal(path.dirname(got.file), ws);
    assert.match(path.basename(got.file), /^managed-fragments-\d{8}T\d{6}Z-[0-9a-f]{6}\.json$/);
  }
});

test('the fragments file is written in the folder that was checked: a parent junction retargeted after the check, to a folder whose .maker-workspace is a junction elsewhere, does not move the write there', () => {
  const { settleFragments } = require('../../../../../plugins/model-apps/scripts/host/managed-fragments.js');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const name = 'managed-fragments-20261103T182124Z-aaaaaa.json';
  const checked = makeTempDir('declared-bpf-');
  const other = makeTempDir('declared-bpf-');
  const outside = makeTempDir('declared-bpf-');
  const via = path.join(makeTempDir('declared-bpf-'), 'via');
  const checkedWorkspace = path.join(checked, 'app', '.maker-workspace');
  fs.mkdirSync(checkedWorkspace, { recursive: true });
  fs.mkdirSync(path.join(other, 'app'));
  fs.symlinkSync(outside, path.join(other, 'app', '.maker-workspace'), linkType);
  fs.symlinkSync(checked, via, linkType);
  const given = path.join(via, 'app');
  const givenWorkspace = path.join(given, '.maker-workspace');
  // assertSafeOutputDir answers the real path last, after its link checks: retarget `via` right then, once.
  const realpath = fs.realpathSync.native;
  let raced = 0;
  let got;
  let error;
  fs.realpathSync.native = function (file, ...args) {
    const resolved = realpath.call(this, file, ...args);
    if (path.resolve(String(file)) === givenWorkspace && !raced) {
      raced += 1;
      fs.rmSync(via, { recursive: true, force: true });
      fs.symlinkSync(other, via, linkType);
    }
    return resolved;
  };
  try {
    got = settleFragments(given, { app: APP, items: [{ family: 'bpf', key: GROUP }], now: () => new Date('2026-11-03T18:21:24Z'), suffix: () => 'aaaaaa' });
  } catch (e) { error = e; } finally { fs.realpathSync.native = realpath; }
  assert.equal(raced, 1, 'the retarget ran after the check');
  assert.deepEqual(fs.readdirSync(outside), [], 'nothing is written through the junction nobody checked');
  assert.equal(error, undefined);
  assert.deepEqual(fs.readdirSync(checkedWorkspace), [name], 'it lands in the folder that was checked');
  assert.equal(got.file, path.join(givenWorkspace, name), 'and is reported as the caller gave <out>');
});

// Every name under `dir`, with each file's bytes, without following links: what a refusal must leave as it was.
function snapshotTree(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name);
      const st = fs.lstatSync(full);
      const key = rel ? `${rel}/${name}` : name;
      if (st.isSymbolicLink()) out[key] = `link:${fs.readlinkSync(full)}`;
      else if (st.isDirectory()) { out[key] = 'dir'; walk(full, key); } else out[key] = fs.readFileSync(full, 'base64');
    }
  };
  walk(dir, '');
  return out;
}

// --- the CLI -----------------------------------------------------------------------------------------------------------------

test('the enabled feature through the CLI: the printed typed approval binds the flow, verify passes then fails a changed declaration, and the managed download restores it', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    assert.equal((await build(wire, makeTempDir('declared-bpf-'), specWith([legacy(FLOW)]))).err, undefined, 'the maker\'s flow');
    const appDir = makeTempDir('declared-bpf-');
    const dir = path.join(appDir, '.maker-workspace');
    fs.mkdirSync(dir);
    const { read } = await verifyReader(wire);
    const cli = async (spec, extra = {}) => {
      const barrier = createPublicationBarrier();
      const sendObserver = createAttemptSendObserver();
      const workflowEffectGate = createDeferredWorkflowGate();
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ORIGIN, httpClient: clientOver(wire, { barrier, observer: sendObserver, workflowEffectGate }) });
      await sdk.initWorkspace();
      let verified = null;
      let err;
      const mark = wire.log.length;
      try {
        await buildModelApp(spec, { apply: true, env: ORIGIN, workspaceDir: dir, appDir, retryDelayMs: 0, ...extra }, {
          sdk, provisionSdk: sdk, runBuild: (s, o) => runSdkBuild(s, { ...o, phases: ['business-process-flows'] }), publicationBarrier: barrier, sendObserver, workflowEffectGate, warn: () => {}, log: () => {},
          verify: async (s, o) => { verified = await verifySpec(s, read, o); return verified; },
        });
      } catch (e) { err = e; }
      return { err, verified, workflowWrites: wire.log.slice(mark).filter((c) => c.method !== 'GET' && /^workflows/i.test(c.path)) };
    };
    const halted = await cli(specWith([FLOW]));
    assert.ok(halted.err, 'the unbound flow is not taken over');
    assert.deepEqual(halted.workflowWrites, []);
    const printed = /--authorize "(adopt:bpf:[^"]+)"/.exec(chainText(halted.err));
    assert.ok(printed, chainText(halted.err));
    assert.equal(printed[1], `adopt:bpf:${FLOW.entity}/${FLOW.name}`);
    const keys = authorizationKeys(['--authorize', printed[1]], specWith([FLOW]));
    assert.equal(keys.error, null);
    const bound = await cli(specWith([FLOW]), { authorizedAdoption: keys.adopt, verify: true });
    assert.equal(bound.err, undefined, chainText(bound.err));
    assert.deepEqual(bound.workflowWrites, [], 'a read-only adoption');
    const g = storeOf(dir).readGroup('bpf', GROUP).committed;
    assert.equal(g.records[0].origin, 'adopted');
    assert.deepEqual(bpfChecks(bound.verified).map((c) => c.present), [true], 'the inline verify reads the bound flow');
    const edited = specWith([{ ...FLOW, stages: [FLOW.stages[0], { ...FLOW.stages[1], name: 'Close' }] }]);
    const standalone = await verifySpec(edited, read, { managedManifest: manifestOf(dir) });
    assert.equal(bpfChecks(standalone)[0].present, false, 'the flow does not hold a declaration it was never built from');
    const downloaded = await download(wire, makeTempDir('declared-bpf-'), ['--include-managed', '--managed-manifest', storeFileOf(dir)]);
    assert.deepEqual(downloaded.emitted[0].payload.managedBpfs, { restored: [GROUP], stale: [] });
    assert.deepEqual(downloaded.written.businessProcessFlows, [FLOW]);
  });
});
// --- a removed or pending flow's identity -------------------------------------------------------------------------------------

test('a removed declared flow whose create answer was lost fences its table and name: the legacy path reads and creates nothing, even with the row not visible yet, and a late arrival leaves one flow', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const isCreate = (e) => e.method === 'POST' && /^workflows$/i.test(e.path);
    wire.script(isCreate, { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    const lost = await build(wire, dir, specWith([FLOW]));
    assert.ok(lost.err, 'the lost create stops the run');
    assert.equal(wire.rows.size, 0, 'the create has not arrived');
    const original = wire.log.find(isCreate);
    const held = storeOf(dir).readGroup('bpf', GROUP);
    assert.ok(held.pending && typeof held.pending.root.id === 'string');
    // Undeclared under the same table and name, in the same case or another (the service compares names without case).
    for (const flows of [[legacy(FLOW)], [{ ...legacy(FLOW), name: FLOW.name.toUpperCase() }], []]) {
      const next = await build(wire, dir, specWith(flows));
      assert.equal(next.err && next.err.code, 'managed-not-settled', chainText(next.err));
      assert.match(chainText(next.err), /declared business process flow "new_ticket\/Ticket process": an earlier run's change of this flow is still waiting to be proved/);
      assert.deepEqual(next.writes, [], 'no legacy create beside the unproved one');
      assert.deepEqual(next.lines.filter((l) => /workflows/i.test(l)), [], 'the table and name are not even read');
      assert.equal(wire.rows.size, 0);
    }
    // The first request arrives late: still one flow, the held one.
    await wire.request({ method: original.method, url: original.url, headers: original.headers, body: JSON.stringify(original.body) });
    assert.deepEqual([...wire.rows.keys()].map((k) => k.toLowerCase()), [held.pending.root.id.toLowerCase()]);
  });
});

test('verify reads a pending or bound declared flow by its own id before any name lookup, so a namesake never passes for it', async () => {
  await withBpf(true, async () => {
    const namesake = '77777777-7777-4777-8777-777777777777';
    const legacyChecks = (r) => r.checks.filter((c) => c.kind === 'business-process-flow').map((c) => [c.present, c.detail]);
    const DRAFT = 'deployed but DRAFT — the process does not appear on the form';
    const readOver = async (wire, queries) => {
      const { sdk } = await sdkOver(wire);
      const { read } = await verifyReader(wire);
      return { ...read, queryRecords: async (table, o) => { queries.push(String((o && o.filter) || '')); return table === 'workflow' ? sdk.queryRecords(table, o) : []; } };
    };

    // Pending: the activation's answer was lost, so the Draft row is held; a maker renames it, and an Active flow takes its name.
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    assert.ok((await build(wire, dir, specWith([FLOW]))).err);
    const id = storeOf(dir).readGroup('bpf', GROUP).pending.root.id;
    const manifest = manifestOf(dir);
    assert.deepEqual(manifest.pending.map((p) => [p.family, p.key, p.root && p.root.id]), [['bpf', GROUP, id]], 'the pending entry carries the row its attempt holds');
    wire.rows.set(namesake, { ...wire.row(id), workflowid: namesake, statecode: 1, statuscode: 2 });
    wire.row(id).name = 'Renamed in Maker';
    const queries = [];
    const read = await readOver(wire, queries);
    const pending = await verifySpec(specWith([FLOW]), read, { managedManifest: manifest });
    assert.deepEqual(legacyChecks(pending), [[false, DRAFT]], 'its own Draft row, not the Active namesake');
    assert.ok(queries.includes(`workflowid eq ${id}`), JSON.stringify(queries));
    assert.ok(!queries.some((q) => /\bname eq/.test(q)), 'never looked up by name');
    assert.ok(!pending.ok);

    // What cannot be read safely is unverified, never a pass and never a name read: no row named, a failed read, another row answered.
    const unnamed = { ...manifest, pending: manifest.pending.map((p) => ({ ...p, root: null })) };
    const failing = { ...read, queryRecords: async () => { throw new Error('connection reset'); } };
    const other = { ...read, queryRecords: async (table) => (table === 'workflow' ? [{ workflowid: namesake, statecode: 1 }] : []) };
    for (const [r, m, why] of [[read, unnamed, /the store does not name its row/], [failing, manifest, /could not be read: connection reset/], [other, manifest, /answered another row/]]) {
      queries.length = 0;
      const out = await verifySpec(specWith([FLOW]), r, { managedManifest: m });
      assert.deepEqual(legacyChecks(out), []);
      assert.ok(out.unverified.some((u) => u.startsWith('business-process-flow:new_ticket.Ticket process (') && why.test(u)), JSON.stringify(out.unverified));
      assert.ok(!queries.some((q) => /\bname eq/.test(q)));
    }

    // Bound: the same holds for a committed flow — its row deactivated and renamed beside an Active namesake fails as Draft.
    const bound = createWorkflowWire();
    const bdir = makeTempDir('declared-bpf-');
    assert.equal((await build(bound, bdir, specWith([FLOW]))).err, undefined);
    const bid = storeOf(bdir).readGroup('bpf', GROUP).committed.root.id;
    bound.rows.set(namesake, { ...bound.row(bid), workflowid: namesake });
    Object.assign(bound.row(bid), { statecode: 0, statuscode: 1, name: 'Renamed in Maker' });
    const bq = [];
    const committed = await verifySpec(specWith([FLOW]), await readOver(bound, bq), { managedManifest: manifestOf(bdir) });
    assert.deepEqual(legacyChecks(committed), [[false, DRAFT]]);
    assert.ok(!bq.some((q) => /\bname eq/.test(q)));
  });
});
// --- a removed flow whose row is gone ----------------------------------------------------------------------------------------

const RETIRED = /^managed-root-retired: declared business process flow "new_ticket\/Ticket process": its row [0-9a-f-]{36} is gone \(a read by its exact id answered not found\) and the spec no longer declares it/;
const isStateChange = (e) => e.method === 'PATCH' && /^workflows\(/i.test(e.path);
const idReadOf = (id) => (e) => e.method === 'GET' && e.path.toLowerCase() === `workflows(${id})`;

for (const [how, refuse] of [
  ['answered 412 and was not applied', (wire) => wire.script(isStateChange, { statusCode: 412, body: { error: { code: '0x80060882', message: 'version mismatch' } }, unapplied: true })],
  ['met a row a maker saved after the run read it', (wire) => wire.advance(isStateChange)],
]) {
  test(`a removed flow whose activation ${how} is retired, with a notice, once a fresh read by its id answers not found; until then it is held`, async () => {
    await withBpf(true, async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      refuse(wire);
      const first = await build(wire, dir, specWith([FLOW]));
      assert.ok(first.err, 'the refused activation stops the run');
      const held = storeOf(dir).readGroup('bpf', GROUP);
      const id = held.pending.root.id;
      assert.deepEqual(held.effects.map((e) => [e.effect, e.state]), [['create', 'confirmed'], ['state', 'definitely-unsent']]);
      assert.equal(wire.row(id).statecode, 0, 'Draft');

      // The row is there: held, and nothing is written.
      const present = await build(wire, dir, specWith([]));
      assert.equal(present.err && present.err.code, 'managed-not-settled', chainText(present.err));
      assert.match(chainText(present.err), /it is not retired: its row is still there/);
      assert.deepEqual(present.writes, []);
      assert.equal(present.lines.filter((l) => l === 'GET workflows(<id>)?$select').length, 1, 'one read by its exact id');

      // Gone, but the answer proves nothing: a refusal, a 404 without the documented code, another row. Held each time.
      wire.rows.delete(id);
      for (const answer of [
        { statusCode: 403, body: { error: { code: '0x80040220', message: 'Principal user is missing prvReadWorkflow privilege' } } },
        { statusCode: 404, body: { error: { code: '0x80060888', message: 'Resource not found for the segment' } } },
        { statusCode: 200, body: { workflowid: '77777777-7777-4777-8777-777777777777' } },
      ]) {
        wire.script(idReadOf(id), answer);
        const unread = await build(wire, dir, specWith([]));
        assert.equal(unread.err && unread.err.code, 'managed-not-settled', JSON.stringify(answer));
        assert.match(chainText(unread.err), /it is not retired: its row could not be read/);
        assert.deepEqual(unread.writes, []);
        assert.ok(storeOf(dir).readGroup('bpf', GROUP).pending, 'still pending');
      }

      // Proved gone: retired with a notice that names the key and claims no change; nothing is written, and it stays retired.
      const retired = await build(wire, dir, specWith([]));
      assert.equal(retired.err, undefined, chainText(retired.err));
      assert.deepEqual(retired.writes, []);
      const notices = retired.warnings.filter((w) => w.startsWith('managed-root-retired:'));
      assert.equal(notices.length, 1, retired.warnings.join('\n'));
      assert.match(notices[0], RETIRED);
      assert.doesNotMatch(notices[0], /\bactivated\b/);
      const after = storeOf(dir);
      assert.deepEqual(after.readGroup('bpf', GROUP), { committed: null, pending: null, effects: [] });
      const entry = after.snapshot().envelope.retiredGroups.at(-1);
      assert.deepEqual([entry.family, entry.key, entry.generation, entry.rootId, entry.reason], ['bpf', GROUP, null, id, 'root-absent']);
      assert.deepEqual(entry.attempt.effects, [{ effect: 'create', state: 'confirmed' }, { effect: 'state', state: 'definitely-unsent' }], 'the record says what each change was');
      const again = await build(wire, dir, specWith([]));
      assert.equal(again.err, undefined);
      assert.deepEqual(again.lines.filter((l) => /workflows/i.test(l)), [], 'nothing left to read');
      assert.deepEqual(again.warnings.filter((w) => w.startsWith('managed-root-retired:')), []);
    });
  });
}

test('a committed flow the spec no longer declares is retired once its row is proved gone, so verify stops checking it; a row that is there or cannot be read keeps it', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const id = storeOf(dir).readGroup('bpf', GROUP).committed.root.id;

    const present = await build(wire, dir, specWith([]));
    assert.equal(present.err, undefined);
    assert.deepEqual(present.writes, []);
    assert.deepEqual(present.warnings, []);
    assert.ok(storeOf(dir).readGroup('bpf', GROUP).committed, 'still managed');

    wire.rows.delete(id);
    wire.script(idReadOf(id), { statusCode: 403, body: { error: { code: '0x80040220', message: 'Principal user is missing prvReadWorkflow privilege' } } });
    const unread = await build(wire, dir, specWith([]));
    assert.equal(unread.err, undefined, 'a removed committed flow never stopped the run, and an unreadable row does not either');
    assert.match(unread.warnings.join('\n'), /declared business process flow "new_ticket\/Ticket process": the spec no longer declares it, and it stays in the binding store: its row could not be read \(HTTP 403: Principal user is missing prvReadWorkflow privilege\)/);
    assert.ok(storeOf(dir).readGroup('bpf', GROUP).committed);
    const { read } = await verifyReader(wire);
    assert.equal((await verifySpec({}, read, { managedManifest: manifestOf(dir) })).ok, false, 'verify still checks the row it is bound to');

    const retired = await build(wire, dir, specWith([]));
    assert.equal(retired.err, undefined);
    assert.deepEqual(retired.writes, []);
    assert.match(retired.warnings.join('\n'), RETIRED);
    const entry = storeOf(dir).snapshot().envelope.retiredGroups.at(-1);
    assert.deepEqual([entry.key, entry.rootId, entry.attempt], [GROUP, id, null]);
    assert.ok(typeof entry.generation === 'string' && entry.generation);
    const verified = await verifySpec({}, read, { managedManifest: manifestOf(dir) });
    assert.equal(verified.ok, true, JSON.stringify(verified.checks));
  });
});

test('a removed flow whose binding store changes while its row is read is not retired by that read, and stays held for the rest of the run', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const committed = storeOf(dir).readGroup('bpf', GROUP).committed;
    const id = committed.root.id;
    wire.rows.delete(id);
    // Another run retires the group from its own store handle (observing it first, as the store requires) while this run's read
    // of the row is on the wire.
    let raced = false;
    wire.script((e) => {
      if (!raced && idReadOf(id)(e)) {
        raced = true;
        const other = storeOf(dir);
        const { observation } = other.observeRetirement({ family: 'bpf', key: GROUP });
        other.retireAbsentGroup({ family: 'bpf', key: GROUP, generation: committed.generation, rootId: id, evidence: { kind: 'root-absent', rootId: id, row: 'not-found' }, observation });
      }
      return false;
    }, null);
    const res = await build(wire, dir, specWith([]));
    assert.equal(raced, true);
    // The other run's retirement is durable, but this run cannot confirm it: it ends incomplete, and the next run is clean.
    assert.equal(res.err && res.err.code, 'managed-not-settled', chainText(res.err));
    assert.deepEqual(res.writes, []);
    assert.doesNotMatch(res.warnings.join('\n'), RETIRED);
    assert.match(chainText(res.err), /declared business process flow "new_ticket\/Ticket process": the spec no longer declares it, and its retirement could not be confirmed \(the binding store did not confirm the retirement \(managed-not-settled: .*\); this run wrote nothing to it and keeps its row, table and name held, and the next invocation rereads the durable result/);
    assert.equal(storeOf(dir).snapshot().envelope.retiredGroups.length, 1, 'only the other run\'s retirement is recorded');
    const next = await build(wire, dir, specWith([]));
    assert.equal(next.err, undefined, chainText(next.err));
    assert.deepEqual([next.writes, next.lines.filter((l) => /workflows/i.test(l))], [[], []]);
  });
});

// A refused retirement leaves this run's cached store from before the race. Another run that, while this run's exact read is on
// the wire, retires the group and prepares a fresh create of the same flow (a new row id, the same table and name) must still
// find that table and name held in this run: a legacy entry of the same name reads and creates nothing beside the other run's
// create, and the run ends incomplete.
test('a removed flow whose retirement could not be confirmed keeps its table and name held: a legacy entry of the same name creates nothing', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    const committed = storeOf(dir).readGroup('bpf', GROUP).committed;
    const id = committed.root.id;
    wire.rows.delete(id);
    let raced = false;
    wire.script((e) => {
      if (!raced && idReadOf(id)(e)) {
        raced = true;
        const other = storeOf(dir);
        const { observation } = other.observeRetirement({ family: 'bpf', key: GROUP });
        other.retireAbsentGroup({ family: 'bpf', key: GROUP, generation: committed.generation, rootId: id, evidence: { kind: 'root-absent', rootId: id, row: 'not-found' }, observation });
        other.prepareAttempt({ family: 'bpf', key: GROUP, baseGeneration: null, root: { ...committed.root, id: '99999999-9999-4999-8999-999999999999' }, knownScopes: [], declarationSha256: 'a'.repeat(64), declaration: committed.originalDeclaration });
      }
      return false;
    }, null);
    const res = await build(wire, dir, specWith([legacy(FLOW)]));
    assert.equal(raced, true);
    assert.equal(res.err && res.err.code, 'managed-not-settled', chainText(res.err));
    assert.match(chainText(res.err), /its retirement could not be confirmed .*keeps its row, table and name held/);
    assert.deepEqual(res.writes, [], 'no legacy create beside the other run\'s');
    assert.deepEqual(res.lines.filter((l) => /\bname eq\b/i.test(decodeURIComponent(l))), [], 'not even read by name');
  });
});

// The store's observation is taken BEFORE the row is read. Another run that moves the removed flow's attempt on while that read is on
// the wire (it counts a send of the activation, or marks it dispatching) may put the row back after the 404, so the retirement is
// refused against that observation: nothing is written, the attempt and its effects stay as the other run left them, and the run
// ends incomplete. A counted send leaves every effect settled and the create confirmed, so only the observation refuses it: an
// observation taken after the read would let it through.
for (const [how, move] of [
  ['counts a send', (s, held) => s.noteAttemptDispatch(held.pending.token)],
  ['marks its activation dispatching', (s, held) => s.markEffectDispatching(held.effects.find((e) => e.effect === 'state').token, 'another-run-dispatch')],
]) {
  test(`a removed flow whose attempt another run ${how} while its row is read is not retired by that read`, async () => {
    await withBpf(true, async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      wire.script(isStateChange, { statusCode: 412, body: { error: { code: '0x80060882', message: 'version mismatch' } }, unapplied: true });
      assert.ok((await build(wire, dir, specWith([FLOW]))).err);
      const held = storeOf(dir).readGroup('bpf', GROUP);
      const id = held.pending.root.id;
      wire.rows.delete(id);
      let raced = false;
      wire.script((e) => {
        if (!raced && idReadOf(id)(e)) { raced = true; move(storeOf(dir), held); }
        return false;
      }, null);
      const before = storeOf(dir).readGroup('bpf', GROUP);
      const res = await build(wire, dir, specWith([]));
      assert.equal(raced, true);
      assert.equal(res.err && res.err.code, 'managed-not-settled', chainText(res.err));
      assert.match(chainText(res.err), /its retirement could not be confirmed \(the binding store did not confirm the retirement \(managed-binding-generation-conflict: .*changed since it was observed.*keeps its row, table and name held, and the next invocation rereads the durable result/);
      assert.deepEqual(res.writes, []);
      assert.doesNotMatch(res.warnings.join('\n'), RETIRED);
      const after = storeOf(dir);
      assert.equal((after.snapshot().envelope.retiredGroups || []).length, 0);
      assert.equal(after.readGroup('bpf', GROUP).pending.token, before.pending.token, 'the attempt is kept');
    });
  });
}

test('a removed flow whose operation was never sent is only noted: no read of its row, nothing written, and the run goes on', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const denied = await build(wire, dir, specWith([FLOW]), {
      configureSdk: (sdk) => { sdk.pushPrepared = async () => { throw Object.assign(new Error('flow operation unavailable'), { code: 'BPF_API_UNAVAILABLE' }); }; },
    });
    assert.ok(denied.err);
    assert.deepEqual(denied.writes, []);
    assert.ok(storeOf(dir).readGroup('bpf', GROUP).effects.every((e) => e.state === 'definitely-unsent'));
    const removed = await build(wire, dir, specWith([]));
    assert.equal(removed.err, undefined, chainText(removed.err));
    assert.deepEqual(removed.writes, []);
    assert.deepEqual(removed.lines.filter((l) => /workflows/i.test(l)), [], 'nothing sent, so nothing to read');
    assert.match(removed.warnings.join('\n'), /declared business process flow "new_ticket\/Ticket process": an earlier run prepared it and sent nothing/);
  });
});

// --- a removed declaration whose attempt sent nothing, on a committed flow or rule ----------------------------------------------

// A change of the security roles alone is a declaration-only attempt on the committed flow: it sends no workflow write, so its
// journal is empty. When it fails before it commits, its own record still says nothing was sent (a send window that counted no
// possible send). A maker who then deletes the flow and removes the entry must not leave the group and attempt held forever:
// once a fresh read by the row's id answers not found, the store retires both. The rest pins what must not change around it.
const ROLE_FLOW = { ...FLOW, securityRoles: { personas: ['Ops'] } };
const roleSpec = () => ({ ...specWith([ROLE_FLOW]), personas: [
  { persona: 'Ops', appAccess: false, jobs: [{ name: 'Triage', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
] });
const workflowWrites = (r) => r.writes.filter((e) => /^workflows/i.test(e.path));
// The run's saved proof of a change of a committed flow fails to persist, before the attempt can commit.
const failSavedNote = (sdk, gate) => {
  const bind = gate.bind;
  gate.bind = (store) => {
    const note = store.noteSaved;
    store.noteSaved = (token, ...args) => {
      const a = store.readGroup('bpf', GROUP).pending;
      if (a && a.baseGeneration !== null) throw Object.assign(new Error('the store refused the write'), { code: 'managed-binding-write-failed' });
      return note(token, ...args);
    };
    return bind(store);
  };
};
async function rolesOnlyFailed(wire, dir) {
  assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
  assert.deepEqual(validateAppSpec(roleSpec(), { profile: 'deploy' }).errors, []);
  assert.ok((await build(wire, dir, roleSpec(), { configureSdk: failSavedNote })).err);
  const held = storeOf(dir).readGroup('bpf', GROUP);
  assert.deepEqual(held.effects, [], 'a declaration-only attempt journals nothing');
  assert.equal(attemptProvenUnsent(held.pending, held.effects), true, 'its record says nothing was sent');
  return held;
}

test('a declaration-only attempt that failed recovers the recorded roles with no workflow write while its flow is there', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    await rolesOnlyFailed(wire, dir);
    const recovered = await build(wire, dir, roleSpec());
    assert.equal(recovered.err, undefined, chainText(recovered.err));
    assert.deepEqual(workflowWrites(recovered), []);
    assert.deepEqual(storeOf(dir).readGroup('bpf', GROUP).committed.originalDeclaration, ROLE_FLOW);
  });
});

test('a removed declaration-only attempt whose flow was deleted is retired with its group once a read by its id answers not found', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    const held = await rolesOnlyFailed(wire, dir);
    const id = held.pending.root.id;

    // The flow is there: only noted, as before; nothing is written.
    const present = await build(wire, dir, specWith([]));
    assert.equal(present.err, undefined, chainText(present.err));
    assert.deepEqual(present.writes, []);
    assert.match(present.warnings.join('\n'), /an earlier run prepared it and sent nothing/);
    assert.equal(storeOf(dir).readGroup('bpf', GROUP).pending.token, held.pending.token);

    wire.rows.delete(id);
    const retired = await build(wire, dir, specWith([]));
    assert.equal(retired.err, undefined, chainText(retired.err));
    assert.deepEqual(retired.writes, []);
    assert.equal(retired.lines.filter((l) => l === 'GET workflows(<id>)?$select').length, 1, 'one read by its exact id');
    assert.match(retired.warnings.join('\n'), RETIRED);
    assert.deepEqual(storeOf(dir).readGroup('bpf', GROUP), { committed: null, pending: null, effects: [] });
    const entry = storeOf(dir).snapshot().envelope.retiredGroups.at(-1);
    assert.deepEqual([entry.key, entry.rootId, entry.generation, entry.attempt && entry.attempt.effects], [GROUP, id, held.committed.generation, []]);
    const again = await build(wire, dir, specWith([]));
    assert.equal(again.err, undefined, chainText(again.err));
    assert.deepEqual(again.lines.filter((l) => /workflows/i.test(l)), [], 'nothing left to read');
  });
});

// The same shape for both families through the store API: an attempt prepared on the committed group (nothing planned, nothing
// sent) by a run that stopped before its send. A rule has no declaration-only change, so this is how its shape is reached.
const RULE = {
  entity: 'new_ticket', name: 'Hide notes when closed', reconcile: 'declared',
  conditions: [{ key: 'closed', field: 'new_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'new_notes', visible: false }],
};
async function withRules(on, fn) {
  const was = DECLARED_FEATURES.rules;
  DECLARED_FEATURES.rules = on;
  try { return await fn(); } finally { DECLARED_FEATURES.rules = was; }
}
const FAMILIES = {
  bpf: { on: withBpf, decl: FLOW, key: GROUP, spec: (d) => specWith(d ? [d] : []), opts: {} },
  rule: { on: withRules, decl: RULE, key: `new_ticket/${RULE.name}`, spec: (d) => ({ ...specWith([]), businessRules: d ? [d] : [] }), opts: { phases: ['business-rules'] } },
};

for (const [family, f] of Object.entries(FAMILIES)) {
  test(`${family}: a removed attempt prepared on its committed group and never sent is retired with the group once its row is gone`, async () => {
    await f.on(true, async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      assert.equal((await build(wire, dir, f.spec(f.decl), f.opts)).err, undefined);
      const g = storeOf(dir).readGroup(family, f.key).committed;
      storeOf(dir).prepareAttempt({ family, key: f.key, baseGeneration: g.generation, root: g.root, knownScopes: [], declarationSha256: 'a'.repeat(64), declaration: g.originalDeclaration });
      wire.rows.delete(g.root.id);
      const retired = await build(wire, dir, f.spec(null), f.opts);
      assert.equal(retired.err, undefined, chainText(retired.err));
      assert.deepEqual(retired.writes, []);
      assert.equal(retired.warnings.filter((w) => w.startsWith('managed-root-retired:')).length, 1, retired.warnings.join('\n'));
      assert.deepEqual(storeOf(dir).readGroup(family, f.key), { committed: null, pending: null, effects: [] });
    });
  });

  test(`${family}: every managed workflow write is journaled before it is sent, a retry reuses its effect, and an unchanged or refused build writes nothing`, async () => {
    await f.on(true, async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      const observed = [];
      const raw = wire.request;
      wire.request = async (req) => {
        if (req.method !== 'GET' && /\/workflows/i.test(req.url)) {
          // The write runs inside its effect (its view's context): the gate marked exactly one record dispatching before it left.
          const dispatching = storeOf(dir).readGroup(family, f.key).effects.filter((e) => e.state === 'dispatching');
          assert.equal(dispatching.length, 1, 'a managed workflow write runs inside its effect');
          const record = dispatching[0];
          if (req.method === 'PATCH') assert.ok(Object.entries(req.headers || {}).some(([k, v]) => k.toLowerCase() === 'if-match' && v));
          observed.push({ token: record.token, effect: record.effect });
        }
        return raw(req);
      };
      const failFirst = await build(wire, dir, f.spec(f.decl), { ...f.opts, configureSdk: (sdk) => {
        sdk.pushPrepared = async () => { throw Object.assign(new Error('before transport'), { code: 'ECONNREFUSED' }); };
      } });
      assert.ok(failFirst.err);
      const firstToken = storeOf(dir).readGroup(family, f.key).effects[0].token;
      const resumed = await build(wire, dir, f.spec(f.decl), f.opts);
      assert.equal(resumed.err, undefined, chainText(resumed.err));
      assert.deepEqual(observed.map((x) => x.effect), ['create', 'state']);
      assert.equal(observed[0].token, firstToken, 'the retry reuses the persisted create effect');
      const id = storeOf(dir).readGroup(family, f.key).committed.root.id;
      const noop = await build(wire, dir, f.spec(f.decl), f.opts);
      assert.equal(noop.err, undefined, chainText(noop.err));
      assert.deepEqual(workflowWrites(noop), []);
      const edit = await build(wire, dir, f.spec({ ...f.decl, status: 'Draft' }), f.opts);
      assert.ok(edit.err);
      assert.deepEqual(workflowWrites(edit), []);
      assert.equal(wire.row(id).statecode, 1);
    });
  });

  test(`${family}: a held activation whose answer was lost settles by its late arrival without a second send`, async () => {
    await f.on(true, async () => {
      const wire = createWorkflowWire();
      const dir = makeTempDir('declared-bpf-');
      wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
      assert.ok((await build(wire, dir, f.spec(f.decl), f.opts)).err);
      const a = storeOf(dir).readGroup(family, f.key);
      const id = a.pending.root.id;
      const late = wire.log.find((e) => e.method === 'PATCH');
      const legacyDecl = family === 'bpf' ? legacy(f.decl) : { entity: RULE.entity, name: RULE.name, conditions: RULE.conditions.map(({ key, ...c }) => c), actions: RULE.actions.map(({ key, ...x }) => x) };
      const held = await build(wire, dir, f.spec(legacyDecl), f.opts);
      assert.ok(held.err);
      assert.deepEqual(held.writes, []);
      assert.equal(storeOf(dir).readGroup(family, f.key).pending.token, a.pending.token);
      await wire.request({ method: late.method, url: late.url, headers: late.headers, body: JSON.stringify(late.body) });
      assert.equal(wire.row(id).statecode, 1);
      const recovered = await build(wire, dir, f.spec(f.decl), f.opts);
      assert.equal(recovered.err, undefined, chainText(recovered.err));
      assert.deepEqual(workflowWrites(recovered), []);
      assert.equal(storeOf(dir).readGroup(family, f.key).pending, null);
    });
  });
}

test('retiring a removed flow leaves an unrelated rule attempt and its effects exactly as they were', async () => {
  await withBpf(true, () => withRules(true, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('declared-bpf-');
    assert.equal((await build(wire, dir, specWith([FLOW]))).err, undefined);
    wire.script((e) => e.method === 'PATCH', { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    assert.ok((await build(wire, dir, { ...specWith([FLOW]), businessRules: [RULE] }, { phases: ['business-rules'] })).err);
    const before = storeOf(dir).readGroup('rule', FAMILIES.rule.key);
    assert.ok(before.pending);
    wire.rows.delete(storeOf(dir).readGroup('bpf', GROUP).committed.root.id);
    const result = await build(wire, dir, specWith([]));
    assert.equal(result.err, undefined, chainText(result.err));
    assert.deepEqual(result.writes, []);
    assert.deepEqual(storeOf(dir).readGroup('rule', FAMILIES.rule.key), before);
    assert.equal(storeOf(dir).readGroup('bpf', GROUP).committed, null);
  }));
});

// --- a change of the authored flow alone -------------------------------------------------------------------------------------

test('a change of the security roles alone sends no workflow write, grants on the stored backing table, and the managed download restores the flow as now written', async () => {
  await withBpf(true, async () => {
    const wire = createWorkflowWire();
    // The persona's role is made and granted by the real SDK over the wire (helpers/role-wire.js), as an apply makes it.
    const roles = withRoles(wire, { solution: SOLUTION });
    roles.table('new_ticket');
    const dir = makeTempDir('declared-bpf-');
    const persona = { persona: 'Ops', appAccess: false, jobs: [{ name: 'Triage', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] };
    // The ticket table was made before these runs, so the persona's grant on it needs the maker's approval in each of them; the flow's
    // backing table is read back by the flow's id, so its grant needs none.
    const authorize = ['grant:role:ops@root/new_ticket/read=user'];
    // A flow a maker made, with a backing table name the build would not derive: the grant must follow the stored one.
    const seeded = await build(wire, makeTempDir('declared-bpf-'), specWith([legacy(FLOW)]));
    assert.equal(seeded.err, undefined);
    wire.row(seeded.out.created.businessProcessFlows[KEY]).uniquename = 'new_maker_owned_backing';
    roles.table('new_maker_owned_backing', { ...ORG_OWNED, bpf: true });
    const added = (run) => run.writes.filter((e) => /Microsoft\.Dynamics\.CRM\.AddPrivilegesRole$/.test(e.path));
    const phases = ['business-process-flows', 'security'];
    const spec = { ...specWith([FLOW]), personas: [persona] };
    assert.deepEqual(validateAppSpec(spec, { profile: 'deploy' }).errors, []);
    const first = await build(wire, dir, spec, { phases, authorize, authorizedAdoption: new Set([APPROVAL]) });
    assert.equal(first.err, undefined, chainText(first.err));
    assert.deepEqual(added(first), [], 'no flow grant while the flow names no persona');

    const updated = { ...FLOW, securityRoles: { personas: ['Ops'] } };
    const next = await build(wire, dir, { ...spec, businessProcessFlows: [updated] }, { phases, authorize });
    assert.equal(next.err, undefined, chainText(next.err));
    assert.deepEqual(next.writes.filter((e) => /^workflows/i.test(e.path)), [], 'no workflow write');
    const backingIds = ['Create', 'Read', 'Write', 'Delete'].map((type) => roles.idOf(`prv${type}New_maker_owned_backing`)).sort();
    assert.deepEqual(added(next).map((e) => (e.body.Privileges || []).map((p) => p.PrivilegeId).sort()), [backingIds], 'one grant, on the stored backing table');
    const group = storeOf(dir).readGroup('bpf', GROUP);
    assert.deepEqual(group.committed.originalDeclaration, updated, 'the commit records the flow as now written');
    assert.equal(group.committed.consumerState.declaration.backing, 'new_maker_owned_backing', 'and keeps the backing table it proved');

    // The same flow again records nothing new.
    const file = storeFileOf(dir);
    const before = fs.readFileSync(file, 'utf8');
    const same = await build(wire, dir, { ...spec, businessProcessFlows: [updated] }, { phases, authorize });
    assert.equal(same.err, undefined);
    assert.deepEqual(same.writes.filter((e) => /^workflows/i.test(e.path)), []);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'an unchanged declaration is a no-op');

    const dl = await download(wire, makeTempDir('declared-bpf-'), ['--include-managed', '--managed-manifest', file], { spec: { ...specWith([]), personas: [persona] } });
    assert.equal(dl.emitted[0].ok, true, JSON.stringify(dl.emitted) + dl.said);
    assert.deepEqual(dl.written.businessProcessFlows, [updated]);
  });
});
// --- a key declared again after its root was retired -------------------------------------------------------------------------

// A process flow made by a build, then deleted and retired by a build without its declaration, so the store's key has a new
// incarnation and the old id is the retired one. `retainSdk`: every build keeps the SDK's workspace in `dir` (answered as `sdk`,
// the options that keep it for later builds), so it still holds its synced copy of the retired row.
async function retiredFlow({ retainSdk = false } = {}) {
  const wire = createWorkflowWire();
  const dir = makeTempDir('declared-bpf-');
  const sdk = retainSdk ? { sdkDir: dir } : {};
  assert.equal((await build(wire, dir, specWith([FLOW]), sdk)).err, undefined);
  const old = JSON.parse(JSON.stringify(storeOf(dir).readGroup('bpf', GROUP).committed));
  wire.rows.delete(old.root.id);
  const retired = await build(wire, dir, specWith([]), sdk);
  assert.equal(retired.err, undefined, chainText(retired.err));
  assert.match(retired.warnings.join('\n'), RETIRED);
  // Read from the envelope, not incarnations(), so a build without incarnations fails on what it sends, not on an accessor.
  const reborn = (storeOf(dir).snapshot().envelope.incarnations || []).find((x) => x.family === 'bpf' && x.key === GROUP) || {};
  return { wire, dir, old, reborn: reborn.rootId, sdk };
}
// Whether the SDK workspace kept in `dir` (sdkOver `workspaceDir`) still lists the artifact `id` in its manifest.
const sdkHolds = (dir, id) => fs.existsSync(path.join(dir, 'manifest.json')) && fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').toLowerCase().includes(id);
const createdIdsOf = (r) => r.writes.filter((c) => c.method === 'POST' && c.path === 'workflows').map((c) => String(c.body.workflowid).toLowerCase());

for (const fresh of [false, true]) {
  test(`a declared process flow declared again after its root was retired is created under a fresh id, never the retired one, and the next build is write-free (${fresh ? 'a fresh' : 'the same'} workspace)`, async () => {
    await withBpf(true, async () => {
      // The SDK's workspace is the build workspace throughout: the same one keeps it (and its synced copy of the retired
      // row) through the create, the retirement and the new declaration; a fresh one is a new directory with only the store.
      const { wire, dir, old, reborn } = await retiredFlow({ retainSdk: true });
      const ws = fresh ? makeTempDir('declared-bpf-') : dir;
      if (fresh) fs.copyFileSync(storeFileOf(dir), storeFileOf(ws));
      assert.equal(sdkHolds(ws, old.root.id), !fresh, 'the same workspace still holds the SDK\'s copy of the retired row; a fresh one holds none');
      const first = await build(wire, ws, specWith([FLOW]), { sdkDir: ws });
      assert.equal(first.err, undefined, chainText(first.err));
      assert.ok(!createdIdsOf(first).includes(old.root.id), 'the retired id is never created again');
      assert.deepEqual(createdIdsOf(first), [reborn], 'one create, under the incarnation');
      assert.ok(!JSON.stringify(first.writes).toLowerCase().includes(old.root.id), 'no write names the retired id');
      const bound = storeOf(ws).readGroup('bpf', GROUP).committed;
      assert.equal(bound.root.id, reborn);
      assert.equal(wire.row(reborn).statecode, 1);
      const oldIds = new Set(old.records.map((r) => String(r.id).toLowerCase()));
      assert.deepEqual(bound.records.map((r) => String(r.id).toLowerCase()).filter((id) => oldIds.has(id)), [], 'every id is derived under the new root');
      const second = await build(wire, ws, specWith([FLOW]), { sdkDir: ws });
      assert.equal(second.err, undefined, chainText(second.err));
      assert.deepEqual(second.writes.filter((c) => /^workflows/i.test(c.path)), []);
    });
  });
}

test('a declared process flow declared again after retirement keeps its incarnation through a lost create answer: the landed row is bound under it with the approval, the unlanded one is held, never sent under a second id', async () => {
  await withBpf(true, async () => {
    // Both SDK workspace lifetimes: a new one per build, and the build workspace kept throughout.
    for (const [applied, retainSdk] of [[false, false], [true, false], [false, true], [true, true]]) {
      const { wire, dir, old, reborn, sdk } = await retiredFlow({ retainSdk });
      wire.script((e) => e.method === 'POST' && e.path === 'workflows', { error: 'socket hang up', code: 'ECONNRESET', ...(applied ? {} : { unapplied: true }) });
      const lost = await build(wire, dir, specWith([FLOW]), sdk);
      assert.ok(lost.err, `applied=${applied}: the lost answer stops the build`);
      assert.ok(!createdIdsOf(lost).includes(old.root.id), 'the retired id is never created again');
      assert.deepEqual(createdIdsOf(lost), [reborn]);
      assert.equal(storeOf(dir).readGroup('bpf', GROUP).pending.root.id, reborn, 'the attempt holds the incarnation');
      const next = await build(wire, dir, specWith([FLOW]), { ...sdk, ...(applied ? { authorizedAdoption: new Set([APPROVAL]) } : {}) });
      assert.deepEqual(createdIdsOf(next), [], `applied=${applied}: never sent again`);
      if (applied) {
        assert.equal(next.err, undefined, chainText(next.err));
        assert.equal(storeOf(dir).readGroup('bpf', GROUP).committed.root.id, reborn);
      } else {
        assert.match(chainText(next.err), /managed-settlement-pending/);
        assert.equal(storeOf(dir).readGroup('bpf', GROUP).pending.root.id, reborn, 'still the incarnation, not a new id');
      }
      assert.ok(!JSON.stringify([lost.writes, next.writes]).toLowerCase().includes(old.root.id));
    }
  });
});
// The catalog selects an incarnation by its canonical identity too: a declaration whose name differs from the retired one
// only by case is the same artifact to the identity algorithm (and to Dataverse), so it takes the retired key's
// incarnation, never the retired stable id, in a retained SDK workspace that still holds the retired row's copy.
test('a declared process flow declared again after retirement under a case-only change of its name is created under the incarnation, never the retired id', async () => {
  await withBpf(true, async () => {
    const { wire, dir, old, reborn, sdk } = await retiredFlow({ retainSdk: true });
    const changed = { ...JSON.parse(JSON.stringify(FLOW)), name: FLOW.name.toUpperCase() };
    const first = await build(wire, dir, specWith([changed]), sdk);
    assert.equal(first.err, undefined, chainText(first.err));
    assert.deepEqual(createdIdsOf(first), [reborn], 'one create, under the incarnation of the same identity');
    assert.ok(!JSON.stringify(first.writes).toLowerCase().includes(old.root.id), 'no write names the retired id');
    const second = await build(wire, dir, specWith([changed]), sdk);
    assert.equal(second.err, undefined, chainText(second.err));
    assert.deepEqual(second.writes.filter((c) => /^workflows/i.test(c.path)), []);
  });
});