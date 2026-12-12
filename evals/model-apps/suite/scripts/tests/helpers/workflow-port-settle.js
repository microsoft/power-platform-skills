'use strict';

// A declared business rule or process flow settled over a build lease's workflow port: the witness host's loopback Dataverse
// answered by the in-memory workflow table, the settlement's reads on a recording view of the lease's provision SDK, and its
// writes opened through the port's `effect` and sent through the child it hands over, each member noted as it is sent through,
// and its managed lifecycle run by the lease's own runner for the provision base (the root's terminal part runs the real
// runManagedFeature: witness `terminal: RUNS`).
const assert = require('node:assert/strict');
const { makeTempDir } = require('./temp-dirs.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { familiesThrough, ownFamilies, FAMILIES } = require('./sdk-views.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { settleDeclaredRule } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
const { settleDeclaredBpf } = require('../../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { TERMINAL } = require('./build-root-witness.js');
const { D_KIT } = require('./gate-pairs-dispatch.js');

// The witness's terminal part with the real managed feature runner, which the lease's bound runners call.
const RUNS = Object.freeze({ ...TERMINAL, runManagedFeature });
// What a witness's write root needs for a managed lifecycle to run on its lease: the publication barrier the latched store is
// opened over too (settleOver reads it back from the root's parts), and the dispatch kit its attempt windows are opened with.
const leaseRoot = () => ({ terminal: RUNS, writeRootExtra: { barrier: createPublicationBarrier(), dispatch: D_KIT } });

const ENV = 'https://contoso.crm.dynamics.com';
const RULE = {
  name: 'Hide fax', entity: 'account', reconcile: 'declared',
  conditions: [{ key: 'by-name', field: 'name', operator: 'Equals', value: 'A' }],
  actions: [{ key: 'hide-fax', type: 'SetVisibility', field: 'fax', visible: false }],
};
const FLOW = {
  name: 'Ticket flow', entity: 'account', reconcile: 'declared',
  stages: [{ key: 'qualify', name: 'Qualify', steps: [{ key: 'name', name: 'Name', field: 'name', required: true }] }],
};
const AS = {
  rule: { family: 'rule', key: 'account/Hide fax', settle: settleDeclaredRule, input: { rule: RULE }, catalog: 'businessRule', declaration: RULE, create: /^POST \/workflows\(0{8}-0{4}-0{4}-0{4}-0{12}\)\/Microsoft\.Dynamics\.CRM\.CreateProcessWithWfomJson$/ },
  bpf: { family: 'bpf', key: 'account/Ticket flow', settle: settleDeclaredBpf, input: { flow: FLOW }, catalog: 'bpf', declaration: FLOW, create: /^POST \/workflows$/ },
};
const halt = (phase, label, code, { cause } = {}) => new BuildHalt(`${label}: ${code}`, { phase, code, recoverable: false, retry: RETRY.NEVER, cause });
// The loopback Dataverse answered by the in-memory workflow table, at the origin that table expects.
const wireAnswer = (wire) => async (s) => {
  const r = await wire.request({ method: s.method, url: `${ENV}${s.url}`, body: s.body.length ? s.body : null, headers: s.headers });
  return r.error ? { status: 503, body: { error: { code: '0x0', message: r.error } } } : { status: r.statusCode, headers: r.headers, body: r.body };
};
const writes = (server) => server.seen.filter((s) => s.method !== 'GET').map((s) => `${s.method} ${s.path.replace(/^\/api\/data\/v[\d.]+/, '')}`);
const portOf = (w) => w.counts.sealed.at(-1).ops.workflow;
const runnerOf = (w) => w.counts.sealed.at(-1).ref.bound.runners('provision');
const end = async (w) => { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); };

/**
 * Settles `as` over the lease. The store is latched; `bind` binds the port to it; `instanceUrl` is the settlement's; the work of the
 * `lateAt`-th effect runs only once that effect's scope has closed, so every send it makes is dispatched too late. Answers the result
 * or the error, with the store, the child members sent through, every member read on the lease's SDK, and each member's rejection.
 */
async function settleOver(w, lease, as, { bind = true, port = portOf(w), runFeature = runnerOf(w), instanceUrl = w.server.origin, lateAt = 0 } = {}) {
  const dir = makeTempDir('wf-engine-port-');
  const { barrier } = w.counts.writeRoots.at(-1);
  const store = openManagedBindings({ workspaceDir: dir, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution', barrier });
  w.built.latchBindingGroups(Object.freeze({ store }));
  if (bind) assert.equal(port.bindStore(), true, 'the latched store is bound');
  const read = [];
  const sdk = new Proxy(lease.provisionSdk, ownFamilies({ get: (t, key) => {
    if (key === FAMILIES) return familiesThrough(t, (name, member) => { read.push(name); return member; }); // a member read where the SDK places it
    const v = Reflect.get(t, key); if (typeof v !== 'function') return v; read.push(String(key)); return v.bind(t);
  } }));
  const sent = [];
  const rejected = [];
  // Each member the port's child has is noted as it is sent through; one it lacks stays absent, so the driver sees the child as made.
  const noted = (name, send) => (typeof send === 'function' ? (...a) => {
    sent.push(name);
    return send(...a).catch((e) => { rejected.push({ name, error: e }); throw e; });
  } : undefined);
  const childOf = (child) => Object.freeze({
    provision: Object.freeze({ pushPrepared: noted('provision.pushPrepared', child.provision.pushPrepared) }),
    raw: Object.freeze({ patchIfMatch: noted('raw.patchIfMatch', child.raw.patchIfMatch) }),
  });
  let effects = 0;
  const through = (open) => (record, work) => {
    if ((effects += 1) !== lateAt) return open(record, (child) => work(childOf(child)));
    let held;
    return open(record, (child) => { held = child; }).then(() => work(childOf(held)));
  };
  const effect = through((record, work) => port.effect(record, work));
  // On the lease's runner an apply's sends go through the keyed facet it is handed, so that entrance is observed the same way.
  const runner = typeof runFeature === 'function' ? (feature) => runFeature({ ...feature, apply: (arg, keyed) => feature.apply(arg, keyed && Object.freeze({ store: keyed.store, effect: through(keyed.effect) })) }) : runFeature;
  const catalog = createIntentCatalog([{ catalogKind: as.catalog, key: as.key, scope: { kind: 'table', solution: 'contoso_solution', table: 'account' }, declaration: as.declaration }]);
  const from = w.server.seen.length;
  try {
    const result = await as.settle({ ...as.input, sdk, store, barrier, catalog, halt, instanceUrl, workflowEffect: effect }, runner);
    return { result, store, sent, read, rejected, from };
  } catch (error) {
    return { error, store, sent, read, rejected, from };
  }
}

module.exports = { AS, RUNS, leaseRoot, wireAnswer, writes, end, settleOver };
