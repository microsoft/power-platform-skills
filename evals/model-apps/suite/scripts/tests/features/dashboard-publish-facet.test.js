'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's publish on the engine route (host/dashboard-reconcile.js publishDeclaredDashboard) runs its fetch and its
// publish on the one facet its publication's permit hands its work: the SELECTED workspace forked over the permit's child, for
// the scope's own row. It never touches the SDK it was given, so its requests are that scope's, behind the permit's mark. Today's
// route (no publication) is locked in dashboard-route-lock.test.js.
//
// Over a real lease publication on the memory host (helpers/lease-publication-host.js), with workspace doubles whose fork sends
// through the transport the child binds (each call logged with the workspace it ran on, ` unforked` when it ran on the double
// itself). The scope publish (managed-feature-contract.js publishManagedScope) is stood in for by the one step this file is
// about: its permit, taken through the same adapter (managed-send-ports.js sendPermitOf) and handed the family's publish.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
// Wrapped before the reconciler loads: it takes the export when it is required.
const contract = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const realScopePublish = contract.publishManagedScope;
let scopePublish = null;
contract.publishManagedScope = (o) => (scopePublish ? scopePublish(o) : realScopePublish(o));
const { publishDeclaredDashboard } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-reconcile.js');
const { withDashboardWorkspaceScope } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const { sendPermitOf } = require('../../../../../../plugins/model-apps/engine/managed/managed-send-ports.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');

const { ROOT } = D;
const OTHER = 'e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4';
const K = Symbol('test forks');
const DRAFT = 'd'.repeat(64);
const wire = (call) => `send ${call.method} ${String(call.url).replace(/^.*\/api\/data\/v9\.\d\//, '')}`;
const codeOf = (p) => Promise.resolve(p).then(() => 'answered', (e) => e.code || e.message);
// The publish's store and gate: a group with nothing missing (the declaration check passes), and every scope it blocks.
const STORE = Object.freeze({ readGroup: () => ({ committed: null, pending: null }) });

// A workspace double named for the files it holds: its fork (withTransport) sends through the transport the child binds, its own
// methods (what a captured SDK would do) through the run's client as it is. `dataverse` is what an isolate is made over.
function workspace(name, client, log) {
  const pieces = (t, via) => {
    const call = (method, send) => (...given) => { log.push(`${name}${via} ${method} ${given.map(String).join(' ')}`); return send(given); };
    return {
      fetchArtifact: call('fetch', ([, id]) => t.get(`${S.API}/systemforms(${id})`)),
      publishArtifact: call('publish', ([, id]) => t.post(D.PUBLISH, D.publishOf([], [id]))),
    };
  };
  return Object.freeze({
    name, ...pieces(client, ' unforked'),
    dataverse: Object.freeze({ instanceUrl: S.ORG, httpClient: Object.freeze({}) }),
    initWorkspace: async () => undefined, dispose: () => undefined,
    withTransport: (wrap) => Object.freeze(pieces(wrap(client), '')),
  });
}

// One lease publication whose views fork a registered workspace over the permit's child, as the build root's derive does.
// `fn({ lp, B, log, trace, host, blocked, gate, open, face, made })`: `open(target, isolate)` opens a dashboard workspace scope over the
// lease's coordinator for that scope (its source the provision base; `isolate` the workspace its isolated SDK is made as).
function lease(fn) {
  const log = [];
  const trace = [];
  const blocked = [];
  let B;
  const derive = (_clients, bind) => ({ [K]: { fork: (ws) => ws.withTransport((t) => bind(t, 'dataverse')) } });
  return inLeasePublication(async (h) => {
    const gate = Object.freeze({ blockScope: (scope) => { blocked.push(scope.id); } });
    const open = (target, body, isolate = null) => withDashboardWorkspaceScope({
      sourceSdk: B.provision,
      coordinator: h.lp.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision', ...(target ? { target } : {}) }),
      ...(isolate ? { deps: { makerSdk: { createNodeWorkspaceStorage: () => ({}), createMakerSdk: () => isolate } } } : {}),
    }, body);
    // The lease's publication of the scope's current selection, as the build hands it to the publish (sdk-build.js).
    const face = (scope) => h.lp.publication(scope.selection);
    return fn({ ...h, B, log, trace, blocked, gate, open, face, made: (name) => workspace(name, h.client, log) });
  }, {
    bases: (client) => (B = { provision: workspace('source', client, log), sdk: workspace('sdk', client, log) }),
    derive, onSend: (call) => trace.push(wire(call)),
    parts: { forkOf: (child, ws) => child[K].fork(ws), dryFor: () => async () => null },
  });
}

// The scope publish as far as its permit: the permit's arguments for the scope the family names, its mark pushed to `trace`.
const permitted = (trace, token, work = (o, f) => o.publish(f)) => (o) => {
  const { role, ...args } = D.permitOf(trace, token, o.scope);
  assert.equal(role, 'dataverse');
  return sendPermitOf(o.publication).withSendPermit(args, (...given) => work(o, ...given)).then((answer) => ({ sent: answer.status === 204, withheld: false, confirmed: [] }));
};
const publish = ({ gate, sdk, publication, id = ROOT }) => publishDeclaredDashboard({ store: STORE, barrier: gate, sdk, key: 'ops', id, publication });

test.afterEach(() => { scopePublish = null; });

test('a declared dashboard\'s publish fetches and publishes its own row on the selected workspace\'s fork, under the permit, and never on the SDK it was given', async () => {
  await lease(async ({ host, log, trace, gate, open, face }) => {
    host.http.expect({ method: 'GET', path: `/api/data/v9.2/systemforms(${ROOT})`, reply: { status: 200, body: D.FORM } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    const handed = [];
    scopePublish = permitted(trace, 'permit-1', (o, ...given) => { handed.push(given.length); return o.publish(...given); });
    await open(ROOT, async (scope) => {
      const out = await publish({ gate, sdk: scope.currentSdk, publication: face(scope) });
      assert.deepEqual(out, { sent: true, withheld: false, confirmed: [], held: false });
    });
    assert.deepEqual(handed, [1], 'the family\'s publish is handed the facet alone');
    assert.deepEqual(log, [`source fetch dashboard ${ROOT}`, `source publish dashboard ${ROOT}`], 'the fixed row, on the fork; nothing on the given SDK');
    assert.deepEqual(trace, [`send GET systemforms(${ROOT})`, 'permit dispatch', 'send POST PublishXml'], 'the mark is the one thing before the publish reaches the socket');
    host.assertDone();
  });
});

test('a facet kept past the permit\'s work is refused when the publish runs again: no SDK call, no mark, no send', async () => {
  await lease(async ({ host, log, trace, gate, open, face }) => {
    host.http.expect({ method: 'GET', path: `/api/data/v9.2/systemforms(${ROOT})`, reply: { status: 200, body: D.FORM } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    const kept = {};
    scopePublish = permitted(trace, 'permit-1', (o, f) => { kept.publish = o.publish; kept.facet = f; return o.publish(f); });
    await open(ROOT, async (scope) => {
      await publish({ gate, sdk: scope.currentSdk, publication: face(scope) });
      const [calls, marks] = [log.length, trace.length];
      assert.equal(await codeOf(kept.publish(kept.facet)), TERMINAL_CODES.REFUSED);
      assert.deepEqual([log.length, trace.length], [calls, marks]);
    });
    host.assertDone();
  });
});

test('a publish under another selection\'s permit is refused before its work: the scope declared for another row sends nothing and the dashboard\'s scope is blocked', async () => {
  await lease(async ({ log, trace, gate, open, face, blocked, host }) => {
    let ran = 0;
    scopePublish = permitted(trace, 'permit-1', () => { ran += 1; });
    await open(OTHER, async (foreign) => {
      await open(ROOT, async (own) => {
        const err = await publish({ gate, sdk: own.currentSdk, publication: face(foreign) }).catch((e) => e);
        assert.equal(err && err.code, TERMINAL_CODES.REFUSED, String(err && err.stack));
      });
    });
    assert.deepEqual([ran, log, trace, blocked], [0, [], [], [ROOT]]);
    host.assertDone();
  });
});

test('on the engine route a permit that hands no facet is an incomplete composition: refused, coded, before anything is fetched or sent', async () => {
  await lease(async ({ log, trace, gate, open, face, blocked, host }) => {
    scopePublish = (o) => o.publish();
    await open(ROOT, async (scope) => {
      const err = await publish({ gate, sdk: scope.currentSdk, publication: face(scope) }).catch((e) => e);
      assert.equal(err && err.code, TERMINAL_CODES.NOT_COMPOSED, String(err && err.stack));
      assert.match(err.message, /incomplete: its permit hands the publish no workspace facet/);
    });
    assert.deepEqual([log, trace, blocked], [[], [], [ROOT]]);
    host.assertDone();
  });
});

test('once the scope is isolated its publish runs on the isolated workspace\'s fork, never on the source it replaced', async () => {
  await lease(async ({ host, log, trace, gate, open, face, made }) => {
    host.http.expect({ method: 'GET', path: `/api/data/v9.2/systemforms(${ROOT})`, reply: { status: 200, body: D.FORM } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    scopePublish = permitted(trace, 'permit-1');
    await open(ROOT, async (scope) => {
      await scope.activateIsolated({ id: ROOT, draftSha256: DRAFT });
      await publish({ gate, sdk: scope.currentSdk, publication: face(scope) });
    }, made('isolate'));
    assert.deepEqual(log, [`isolate fetch dashboard ${ROOT}`, `isolate publish dashboard ${ROOT}`]);
    assert.deepEqual(trace, [`send GET systemforms(${ROOT})`, 'permit dispatch', 'send POST PublishXml']);
    host.assertDone();
  });
});

