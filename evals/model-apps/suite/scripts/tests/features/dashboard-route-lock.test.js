'use strict'; // @test area=features layer=root kind=pin
// Locks of what the dashboard and form layout paths send today, on the run's ambient connection, and in what order: the
// receipted create of a declared dashboard (host/dashboard-reconcile.js createReceipted), its scope publish
// (publishDeclaredDashboard), the publish of a plain dashboard this build created (host/dashboard-plain-publication.js), and
// the arguments the declared dashboard and the declared form layout hand the managed settlement (runManagedFeature). A
// later binding of these paths to a build's lease must leave every sequence here as it is when no lease binds them.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Wrapped before the reconcilers and the harness load: both take these exports when they are required.
const contract = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const runs = [];
const runManagedFeature = contract.runManagedFeature;
contract.runManagedFeature = (args) => { runs.push(args); return runManagedFeature(args); };
const barrierModule = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const createPublicationBarrier = barrierModule.createPublicationBarrier;
let onBarrier = null;
barrierModule.createPublicationBarrier = (...a) => { const b = createPublicationBarrier(...a); return onBarrier ? onBarrier(b) : b; };

const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createManagedWire } = require('../helpers/managed-wire.js');
const { makerRun, settle, declared, catalogFor } = require('../helpers/dashboard-maker-run.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { guid, createHarness, seedForm } = require('../helpers/form-store-harness.js');
const { publishDeclaredDashboard } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-reconcile.js');
const flr = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { compileFormIntent } = require('../../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { dashboardNameKey } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js'); // the client the engine sends its Dataverse requests through
const { familiesWith, ownFamilies, FAMILIES } = require('../helpers/sdk-views.js');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// `target`, with each call named in `names` pushed to `trace` before it is made on `target` itself; `override` answers
// its members in their place. Every other member reads through, bound to `target`. A target with families (an SDK: the plugin reads a
// member where the SDK places it, engine/support/sdk-families.js) answers them with the same traced and overriding members in place.
function traced(target, trace, names, override = {}) {
  const member = (t, k) => {
    if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
    const v = Reflect.get(t, k, t);
    if (typeof v !== 'function') return v;
    if (!names.includes(k)) return v.bind(t);
    return (...a) => { trace.push(k); return v.apply(t, a); };
  };
  return new Proxy(target, ownFamilies({
    get(t, k) {
      if (k === FAMILIES) return familiesWith(t, Object.fromEntries([...names, ...Object.keys(override)].map((name) => [name, member(t, name)])));
      if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      if (!names.includes(k)) return v.bind(t);
      return (...a) => { trace.push(k); return v.apply(t, a); };
    },
  }));
}

// Each request as it reaches the wire, `<METHOD> <path and query>` under the Web API root, pushed to `trace`; the bodies
// of the POSTs kept in `bodies` by that line.
function tapped(wire, trace, bodies = {}) {
  return {
    ...wire,
    request: (req) => {
      const u = new URL(req.url);
      const line = `${String(req.method || 'GET').toUpperCase()} ${decodeURIComponent(u.pathname.replace(/^\/api\/data\/v[\d.]+\//, '') + u.search)}`;
      trace.push(line);
      if (typeof req.body === 'string') bodies[line] = req.body;
      return wire.request(req);
    },
  };
}

const ID = '0608f2ed-9685-52c6-820a-ac300d79babb';
const SAVED = `GET systemforms(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,description,formxml,type,objecttypecode`;
const PUBLISHED = `GET systemforms(${ID})?$select=formid,name,description,formxml,type,objecttypecode`;
const SAVED_FULL = `GET systemforms(${ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,name,description,formxml,type,objecttypecode,istabletenabled,iscustomizable,componentstate,versionnumber`;
const CREATE = 'POST systemforms?$select=formid';
// The newer SDK asks whether the form row exists before it reads or saves one, and again after a fetch, so a row
// deleted under it is told apart from one it may not read.
const EXISTS = `GET systemforms(${ID})?$select=formid`;
const ENVELOPE = `<importexportxml><dashboards><dashboard>${ID}</dashboard></dashboards></importexportxml>`;

async function receiptedCreate() {
  const trace = [];
  const bodies = {};
  const w = await makerRun({ wire: tapped(createManagedWire(), trace, bodies), workspaceDir: makeTempDir('dash-lock-ws-') });
  const notes = [];
  const receipts = [];
  const store = traced(w.store, trace, ['markSending', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer', 'noteSaved', 'commitGroup'], {
    noteDashboardCreateDraft: (token, o) => { trace.push('noteDashboardCreateDraft'); notes.push(o); return w.store.noteDashboardCreateDraft(token, o); },
  });
  const barrier = traced(w.barrier, trace, ['release'], {
    pinCreate: (o) => { trace.push('pinCreate'); const pin = w.barrier.pinCreate(o); const release = pin.release; pin.release = () => { trace.push('pin.release'); release(); }; return pin; },
  });
  const observer = traced(w.observer, trace, [], {
    withDashboardReceiptView: (o, push) => { trace.push('withDashboardReceiptView'); receipts.push(o); return w.observer.withDashboardReceiptView(o, push); },
  });
  runs.length = 0;
  const d = declared([{ key: 'open', type: 'list', view: 'Open cases' }]);
  const out = await settle({ ...w, store, barrier, observer }, d);
  return { w, d, out, trace, bodies, notes, receipts, store, barrier, observer };
}

test('the receipted create of a declared dashboard: its draft and the body it sends recorded first, then the one create, which is that body', async () => {
  const { d, out, trace, bodies, notes, receipts } = await receiptedCreate();
  assert.equal(out.result.committed, true);
  assert.equal(out.id, catalogFor(d).identityFor('dashboard', 'ops').derivedId);
  assert.equal(out.id, ID);
  assert.deepEqual(trace, [
    EXISTS, 'markSending', 'noteDashboardCreateDraft', 'pinCreate', 'withDashboardReceiptView', 'noteDashboardCreateDispatch', CREATE,
    'noteDashboardCreateAnswer', 'pin.release', EXISTS, SAVED_FULL, EXISTS, SAVED, PUBLISHED, 'noteSaved', 'commitGroup', 'release',
  ]);
  assert.equal(notes.length, 1);
  assert.deepEqual(Object.keys(notes[0]), ['sendEpoch', 'rootId', 'draftSha256', 'bodySha256']);
  assert.equal(notes[0].rootId, ID);
  assert.match(notes[0].draftSha256, /^[0-9a-f]{64}$/);
  assert.equal(notes[0].bodySha256, sha(canonicalJson(JSON.parse(bodies[CREATE]))), 'the recorded body is the body that was sent');
  assert.deepEqual(Object.keys(receipts[0]), ['store', 'token', 'sendEpoch', 'rootId', 'bodySha256']);
  assert.equal(receipts[0].bodySha256, notes[0].bodySha256);
});

test('the scope publish of a declared dashboard: the layers read, one permit, the copy fetched, the dispatch marked, then the one PublishXml naming it, then confirmed', async () => {
  const { w, out, trace, bodies } = await receiptedCreate();
  trace.length = 0;
  const permits = [];
  const store = traced(w.store, trace, ['markPublishDispatch', 'notePublishOutcome', 'confirmPublished', 'blockScope']);
  const barrier = traced(w.barrier, trace, ['blockScope'], {
    withSendPermit: (o, fn) => { trace.push('permit'); permits.push(Object.keys(o)); return w.barrier.withSendPermit(o, fn); },
    sendPermitFacets: (o) => { trace.push('permit'); permits.push(Object.keys(o)); return w.barrier.sendPermitFacets(o); },
  });
  // The publish sends through the permit's view of the SDK (its child over the scoped transport), so that child is traced too.
  const sdkCalls = ['fetchArtifact', 'publishArtifact'];
  const sdk = traced(w.sdk, trace, sdkCalls, { withTransport: (wrap) => traced(w.sdk.withTransport(wrap), trace, sdkCalls) });
  const p = await publishDeclaredDashboard({ store, barrier, sdk, key: 'ops', id: out.id });
  assert.deepEqual(p, { sent: true, withheld: false, confirmed: [{ family: 'dashboard', key: 'ops' }], held: false });
  assert.deepEqual(trace, [
    SAVED, PUBLISHED, 'permit', 'fetchArtifact', EXISTS, SAVED_FULL, EXISTS, 'publishArtifact', 'markPublishDispatch', 'POST PublishXml', SAVED, PUBLISHED, 'confirmPublished',
  ]);
  assert.deepEqual(permits, [['token', 'scope', 'onDispatch', 'onWithheld', 'onRefused']]);
  assert.deepEqual(JSON.parse(bodies['POST PublishXml']), { ParameterXml: ENVELOPE });
});

test('the arguments a declared dashboard hands the managed settlement: these keys, the run\'s own store, barrier, observer and client, and no owner or producer', async () => {
  const { w, store, barrier, observer } = await receiptedCreate();
  assert.equal(runs.length, 1);
  const a = runs[0];
  assert.deepEqual(Object.keys(a), [
    'phase', 'family', 'key', 'label', 'knownScopes', 'knownIds', 'store', 'barrier', 'halt', 'sendObserver', 'adoptionApproved', 'incarnation',
    'client', 'readers', 'preflight', 'resumeCreate', 'resolve', 'plan', 'apply', 'prove', 'ensureMembership',
  ]);
  assert.deepEqual([a.store, a.barrier, a.sendObserver, a.client], [store, barrier, observer, requestClientOf(w.sdk)]);
});

// --- the declared form layout ---

const FORM_ID = guid(4000);
const cell = (n, field) => ({ id: guid(n), control: { id: `ctl_${field}`, fieldName: field } });
const formSpec = (fields) => ({
  solution: { uniqueName: 'FormProbe', displayName: 'Form Probe', publisherPrefix: 'new' },
  app: { name: 'Form Probe', uniqueName: 'new_formprobe' },
  entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [
    { schemaName: 'new_code', displayName: 'Code', type: 'Text' }, { schemaName: 'new_area', displayName: 'Area', type: 'Text' },
  ] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
  forms: [{ entity: 'new_ticket', name: 'Main', formType: 'Main', layout: 'explicit', prune: false, notes: false, reconcile: 'declared',
    tabs: [{ name: 'tab_main', label: 'Overview', sections: [{ name: 'sec_main', label: 'sec_main', columns: 1, fields }] }] }],
});
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label} did not settle (${code})`), { code, phase, cause, retry: 'never' });

test('the arguments a declared form layout hands the managed settlement: these keys, the run\'s own store and barrier, the SDK\'s client, and no owner or producer', async () => {
  const h = createHarness({ formId: FORM_ID });
  try {
    await seedForm(h, [{ id: guid(900), name: 'tab_main', label: 'Overview', visible: true, expanded: true, columns: [{ width: '100%', sections: [
      { id: guid(50), name: 'sec_main', label: 'sec_main', columns: 1, visible: true, showLabel: true, rows: [{ cells: [cell(1, 'new_name')] }] },
    ] }] }]);
    const spec = formSpec(['new_name', 'new_code']);
    const { sdk } = await h.freshSdk();
    const { store } = openManagedContext({ workspaceDir: makeTempDir('form-lock-'), environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'new_formprobe', solutionUniqueName: 'FormProbe', barrier: createPublicationBarrier() });
    const barrier = createPublicationBarrier();
    runs.length = 0;
    const out = await flr.reconcileDeclaredForm({ form: spec.forms[0], spec, def: compileFormIntent(spec, spec.forms[0], {}), sdk, resolveExisting: async () => h.formId }, {
      catalog: createIntentCatalog([flr.formCatalogIntent(spec.forms[0], { solution: 'FormProbe' })]), store, barrier, halt, authorizedAdoption: true, ensureMembership: async () => undefined,
    });
    assert.equal(out.action, 'update');
    assert.equal(runs.length, 1);
    const a = runs[0];
    assert.deepEqual(Object.keys(a), [
      'phase', 'family', 'key', 'label', 'knownScopes', 'knownIds', 'store', 'barrier', 'halt', 'preflight', 'resolve', 'plan', 'apply', 'prove', 'ensureMembership',
      'client', 'resumeCreate', 'adoptionApproved', 'incarnation',
    ]);
    assert.equal(a.store, store);
    assert.equal(a.barrier, barrier);
    assert.equal(a.client, requestClientOf(sdk));
  } finally {
    h.cleanup();
  }
});

// --- the plain dashboard's publish ---

const BOARD = 'Ops Overview';
const SOLUTION = 'ContosoBoards';
const APP = 'contoso_boards';
const plainSpec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: APP },
  entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' }, columns: [] }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Boards', subAreas: [{ dashboard: BOARD, title: 'Overview' }] }] }] },
});
const PLAIN = 'dashboard-plain-publication:';

test('the publish of a plain dashboard this build created: held under its own token, one permit, its record says it may have been applied before the one PublishXml leaves, then released', async () => {
  const org = createLifecycleOrg();
  const trace = [];
  let harness;
  // The record the build keeps for this app's dashboards, computed here (dashboard-publication.<sha256>.json).
  const recorded = () => {
    const file = path.join(harness.workspaceDir, `dashboard-publication.${sha256(JSON.stringify([environmentFingerprint(org.origin), APP, SOLUTION.toLowerCase()]))}.json`);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).entries[dashboardNameKey(BOARD)] || null; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const request = async (req) => {
    const where = new URL(req.url).pathname.replace(/^\/api\/data\/v[\d.]+/, '');
    if (String(req.method).toUpperCase() === 'POST' && where === '/PublishXml' && String(JSON.parse(req.body).ParameterXml).includes('<dashboards>')) {
      trace.push(`POST PublishXml ${JSON.parse(req.body).ParameterXml}`, `record pub=${(recorded() || {}).pub}`);
    }
    return org.request(req);
  };
  const plain = (a) => typeof a === 'string' && a.startsWith(PLAIN);
  onBarrier = (b) => traced(b, [], [], {
    hold: (token, ...rest) => { if (plain(token)) trace.push(`hold ${rest[0].map((s) => `${s.type}:${s.id}`)} ${rest[1]}`); return b.hold(token, ...rest); },
    release: (token, ...rest) => { if (plain(token)) trace.push('release'); return b.release(token, ...rest); },
    withSendPermit: (o, fn) => {
      if (!plain(o && o.token)) return b.withSendPermit(o, fn);
      trace.push(`permit ${Object.keys(o)}`);
      return b.withSendPermit({ ...o, onDispatch: () => { trace.push('onDispatch'); return o.onDispatch(); } }, fn);
    },
    // The plain publish asks for its permit as request facets; recorded the same way.
    sendPermitFacets: (o) => {
      if (!plain(o && o.token)) return b.sendPermitFacets(o);
      trace.push(`permit ${Object.keys(o)}`);
      return b.sendPermitFacets({ ...o, onDispatch: () => { trace.push('onDispatch'); return o.onDispatch(); } });
    },
  });
  try {
    harness = createLifecycleHarness({ ...org, request }, makeTempDir('dash-lock-plain-'));
    const run = await harness.build(plainSpec(), { publicationSettle: { sleep: async () => {} } });
    assert.equal(run.result.ok, true, JSON.stringify(run.result.errors));
  } finally {
    onBarrier = null;
  }
  const [id] = org.find('systemforms', (f) => Number(f.type) === 0 && f.name === BOARD).map((f) => String(f.formid).toLowerCase());
  assert.deepEqual(trace, [
    `hold dashboard:${id} ${id}`, 'permit token,scope,onDispatch,onWithheld,onRefused', 'onDispatch',
    `POST PublishXml <importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>`, 'record pub=may-have-been-applied', 'release',
  ]);
  assert.equal(recorded(), null, 'confirmed: the record entry is retired');
});
