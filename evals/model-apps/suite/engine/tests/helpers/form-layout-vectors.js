'use strict';
// Scenarios of the declared form layout settlement (engine/features/forms/form-layout-reconcile.js: reconcileDeclaredForm and
// publishDeclaredFormTable) over in-memory ports only, so the same scenarios run on the Node library binding
// (scripts/host/form-layout-reconcile.js, over the library's one contract instance) and on the engine's own settlement handed the
// engine's own contract inside the bare-V8 realm (helpers/form-layout-hosted.js), and must answer the same:
//   created    a new form created at the catalog's id, its table published and read back, a rerun that changes nothing,
//              an edit that adds a field, and its publish;
//   refusals   a spec that prunes, one that places a field twice, and a context without the halt factory, the membership
//              port or the binding store;
//   adoption   a form already on the server that the store does not hold, found by resolveExisting: refused without the form
//              family's adoption approval, bound with it;
//   lostAnswer a create whose push answer is lost: halted possibly applied; the rerun proves it and binds it under approval;
//   publishFailure  a table publish the service refuses (HTTP 503): held, the scope blocked.
// Each step answers the decision (action, or the halt's code and text and its cause's), every SDK call and Dataverse request in
// order, and every binding store call (memory-managed-store.js). The contract's publish dispatch tokens are fresh random ids on
// each host, so each is replaced by its order of appearance; nothing else is.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { compileFormIntent } = require('../../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');

const NOTES_CLASS_ID = '06375649-C143-495E-A496-C962E5B4488E';
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const NOT_FOUND_BODY = JSON.stringify({ error: { code: '0x80040217', message: 'systemform With Id = x Does Not Exist' } });

function specOf(fields, { name = 'Main', prune = false } = {}) {
  return {
    solution: { uniqueName: 'FormProbe', displayName: 'Form Probe', publisherPrefix: 'new' },
    app: { name: 'Form Probe', uniqueName: 'new_formprobe' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [
      { schemaName: 'new_code', displayName: 'Code', type: 'Text' }, { schemaName: 'new_area', displayName: 'Area', type: 'Text' },
    ] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    forms: [{ entity: 'new_ticket', name, formType: 'Main', layout: 'explicit', prune, notes: false, reconcile: 'declared',
      tabs: [{ name: 'tab_main', label: 'Overview', sections: [{ name: 'sec_main', label: 'sec_main', columns: 1, fields }] }] }],
  };
}

// The workspace and the service, both in memory: `server` holds each form's saved and published layer, `copies` the SDK's
// workspace copy and the snapshot of what the server held at its last fetch or push, `log` every call and request in order, and
// `script` the answers a scenario plans: a push answer ('lost') and a publish answer ({ status, body }), each taken once. The form XML of a layer is a text made
// from the layer's content, so a publish is visible to the layer reads exactly when the saved content moved.
function memoryForms() {
  const log = [];
  const script = { push: [], publish: [] };
  const server = new Map();
  const copies = new Map();
  const formxmlOf = (doc) => `<form>${canonicalJson({ tabs: doc.tabs, bag: doc.bag })}</form>`;
  const rowOf = (id, doc) => JSON.stringify({ formid: id, name: doc.name, description: doc.description || null, formxml: formxmlOf(doc) });
  const at = (root, pointer) => {
    const parts = pointer.split('/').slice(1);
    const last = parts.pop();
    let node = root;
    for (const p of parts) node = node[p];
    return { node, last };
  };
  const copyOf = (id) => {
    const c = copies.get(id);
    if (!c) throw Object.assign(new Error(`no workspace copy of ${id}`), { code: 'ARTIFACT_NOT_FOUND' });
    return c;
  };
  const digest = (v) => sha256Hex(canonicalJson(v)).slice(0, 12);
  const dataverse = {
    async get(path) {
      log.push(`GET ${path}`);
      const m = /^\/systemforms\(([^)]+)\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?\?/.exec(path);
      const s = m && server.get(m[1]);
      const doc = s && (m[2] ? s.saved : s.published);
      if (!doc) return { status: 404, headers: {}, body: NOT_FOUND_BODY };
      return { status: 200, headers: {}, body: rowOf(m[1], doc) };
    },
    async post(path, body) {
      log.push(`POST ${path} ${canonicalJson(body)}`);
      const a = script.publish.shift() || { status: 204 };
      if (a.status >= 200 && a.status < 300) for (const s of server.values()) s.published = clone(s.saved);
      return { status: a.status, headers: {}, body: a.body };
    },
  };
  const sdk = {
    dataverse,
    async fetchArtifact(type, id, opts) {
      log.push(`sdk.fetchArtifact ${type} ${id} ${canonicalJson(opts || {})}`);
      const s = server.get(id);
      if (!s || !s.saved) throw Object.assign(new Error(`${id} not found`), { status: 404, code: 'NOT_FOUND' });
      copies.set(id, { copy: clone(s.saved), snapshot: clone(s.saved) });
    },
    async getArtifact(type, id) {
      log.push(`sdk.getArtifact ${type} ${id}`);
      const c = copies.get(id);
      return c ? clone(c.copy) : null;
    },
    async createArtifact(type, o) {
      log.push(`sdk.createArtifact ${type} ${canonicalJson(o)}`);
      copies.set(o.id, { copy: { ...clone(o), tabs: [], bag: { a: [], c: [] } }, snapshot: null });
      return { id: o.id };
    },
    async addElement(type, id, pointer, value) {
      log.push(`sdk.addElement ${type} ${id} ${pointer} ${digest(value)}`);
      const { node, last } = at(copyOf(id).copy, pointer);
      node[last].push(clone(value));
    },
    async removeElement(type, id, pointer) {
      log.push(`sdk.removeElement ${type} ${id} ${pointer}`);
      const { node, last } = at(copyOf(id).copy, pointer);
      node.splice(Number(last), 1);
    },
    async updateElement(type, id, pointer, value) {
      log.push(`sdk.updateElement ${type} ${id} ${pointer} ${digest(value)}`);
      const { node, last } = at(copyOf(id).copy, pointer);
      node[last] = clone(value);
    },
    async deleteArtifact(type, id) {
      log.push(`sdk.deleteArtifact ${type} ${id}`);
      copies.delete(id);
    },
    async diffArtifact(type, id) {
      const c = copies.get(id);
      const changes = !c || (c.snapshot && canonicalJson(c.copy) === canonicalJson(c.snapshot)) ? [] : [{ path: '/' }];
      log.push(`sdk.diffArtifact ${type} ${id} ${changes.length}`);
      return { changes };
    },
    // A push saves the copy as the server's saved layer; `lost` saves it and loses the answer, as a socket reset after the
    // request was carried out does.
    async pushArtifact(type, id) {
      const c = copyOf(id);
      log.push(`sdk.pushArtifact ${type} ${id} ${digest(c.copy)}`);
      const a = script.push.shift() || 'saved';
      const s = server.get(id) || { saved: null, published: null };
      s.saved = clone(c.copy);
      server.set(id, s);
      c.snapshot = clone(c.copy);
      if (a === 'lost') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return { saved: true, id };
    },
  };
  return { sdk, server, log, script };
}

const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label} did not settle (${code})`), { code, phase, cause });
function errorOf(err) {
  const cause = err.cause && typeof err.cause === 'object' ? { code: err.cause.code || null, message: err.cause.message || null } : null;
  return { code: err.code || 'thrown', message: err.message, ...(cause ? { cause } : {}), ...(err.hold ? { hold: true } : {}), ...(err.phase ? { phase: err.phase } : {}) };
}

// One world: a server and workspace, a binding store (its snapshot carrying the envelope the settlement records with) and one
// log. `run` reconciles the spec's form once; `publish` pays its table's debt once.
function world(flr, { store: given, forms: givenForms } = {}) {
  const forms = givenForms || memoryForms();
  const { log, script } = forms;
  const store = given || createMemoryManagedStore();
  if (!given) {
    const snapshot = store.snapshot;
    store.snapshot = () => Object.assign(snapshot(), { envelope: { appUniqueName: 'new_formprobe', environmentFingerprint: 'f'.repeat(64) } });
  }
  const steps = [];
  const members = [];
  let mark = 0;
  let traced = 0;
  const take = () => {
    const out = { requests: log.slice(mark), store: store.trace.slice(traced) };
    mark = log.length;
    traced = store.trace.length;
    return out;
  };
  async function run(label, spec, { found, approve = true, ctx: extra = {} } = {}) {
    const form = spec.forms[0];
    take();
    const catalog = createIntentCatalog([flr.formCatalogIntent(form, { solution: 'FormProbe' })]);
    const ctx = { store, barrier: store, halt, catalog, ensureMembership: async ({ root }) => { members.push(root ? root.id : null); }, ...(approve ? { authorizedAdoption: true } : {}), ...extra };
    let decision;
    try {
      const def = compileFormIntent(spec, form, { notesClassId: NOTES_CLASS_ID });
      const r = await flr.reconcileDeclaredForm({ form, spec, def, sdk: forms.sdk, events: [], resolveExisting: async () => found }, ctx);
      decision = { action: r.action, formId: r.formId, ...(r.continued ? { continued: true } : {}), ...(r.resumed ? { resumed: true } : {}) };
    } catch (err) {
      decision = errorOf(err);
    }
    steps.push({ step: label, decision, ...take() });
  }
  async function publish(label) {
    take();
    let decision;
    try {
      const r = await flr.publishDeclaredFormTable({ store, barrier: store, sdk: forms.sdk, table: 'new_ticket', settle: { delaysMs: [1], sleep: async () => {} } });
      decision = { sent: r.sent, withheld: !!r.withheld, confirmed: r.confirmed === undefined ? null : r.confirmed };
    } catch (err) {
      decision = errorOf(err);
    }
    steps.push({ step: label, decision, ...take() });
  }
  return { run, publish, script, forms, store, steps, members, log };
}

// The contract's publish dispatch token (a fresh random v4 id on each host), replaced by its order of appearance.
// A form or child id has the same shape, so only an id that appears as a store call's `token` is renamed, everywhere it appears.
function tokensNamed(value) {
  const named = new Map();
  const text = JSON.stringify(value);
  const tokenOf = /\\"(?:token|dispatchToken)\\":\\"([0-9a-f-]{36})\\"/g;
  let m;
  while ((m = tokenOf.exec(text))) if (!named.has(m[1])) named.set(m[1], `<token-${named.size + 1}>`);
  let out = text;
  for (const [id, name] of named) out = out.split(id).join(name);
  return JSON.parse(out);
}

async function formLayoutAnswers(flr) {
  const out = {};
  {
    const w = world(flr);
    await w.run('create', specOf(['new_name', 'new_code']));
    await w.publish('publish');
    await w.run('unchanged', specOf(['new_name', 'new_code']));
    await w.run('edit', specOf(['new_name', 'new_code', 'new_area']));
    await w.publish('publish again');
    out.created = { steps: w.steps, members: w.members };
  }
  {
    const w = world(flr);
    await w.run('prune', specOf(['new_name'], { prune: true }));
    await w.run('duplicate field', specOf(['new_name', 'new_name']));
    await w.run('no halt', specOf(['new_name']), { ctx: { halt: undefined } });
    await w.run('no membership', specOf(['new_name']), { ctx: { ensureMembership: undefined } });
    await w.run('no store', specOf(['new_name']), { ctx: { store: undefined } });
    out.refusals = { steps: w.steps, members: w.members };
  }
  {
    // The form is made on the server under another store (an earlier tool, or a maker), then found by this one.
    const first = world(flr);
    await first.run('made elsewhere', specOf(['new_name'], { name: 'Found' }));
    const w = world(flr, { forms: first.forms });
    const found = first.steps[0].decision.formId;
    await w.run('unapproved', specOf(['new_name', 'new_code'], { name: 'Found' }), { found, approve: false });
    await w.run('approved', specOf(['new_name', 'new_code'], { name: 'Found' }), { found });
    out.adoption = { steps: w.steps, members: w.members };
  }
  {
    const w = world(flr);
    w.script.push.push('lost');
    await w.run('lost answer', specOf(['new_name']), { approve: false });
    await w.run('rerun unapproved', specOf(['new_name']), { approve: false });
    await w.run('rerun approved', specOf(['new_name']));
    out.lostAnswer = { steps: w.steps, members: w.members };
  }
  {
    const w = world(flr);
    await w.run('create', specOf(['new_name']));
    w.script.publish.push({ status: 503, body: { error: { code: '0x80040216', message: 'Service unavailable.' } } });
    await w.publish('publish refused');
    out.publishFailure = { steps: w.steps, members: w.members };
  }
  return tokensNamed(out);
}

module.exports = { formLayoutAnswers };
