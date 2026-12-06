'use strict';
// The scenarios of the declared form layout settlement (form-layout-reconcile.js) that its golden record pins: one build
// invocation after another over the managed wire (helpers/managed-wire.js), each through the plugin's real client, the real
// vendored SDK and the real binding store. For every invocation it answers the decision (action, or the refusal's code and
// text), every request that reached the wire in order (method, path, query and body, the form XML bytes included) and what
// the store then holds for the form (its committed records, origins and publication debt, and any pending attempt).
//
// `flr` is the module under test: { FAMILY, formLayoutKey, formCatalogIntent, reconcileDeclaredForm, publishDeclaredFormTable }.
// The same scenarios run on any build of it, so one record judges the library route and the engine's handed-in route alike.
const { guid, createHarness, seedForm, NOTES_CLASS_ID } = require('./form-store-harness.js');
const { createManagedWire, sdkOver, ORIGIN } = require('./managed-wire.js');
const { makeTempDir } = require('./temp-dirs.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { compileFormIntent } = require('../../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');

const INTENT = { notesClassId: NOTES_CLASS_ID };
const cell = (n, field) => ({ id: guid(n), control: { id: `ctl_${field}`, fieldName: field } });
const section = (name, columns, rows, n) => ({ id: guid(n), name, label: name, columns, visible: true, showLabel: true, rows });
const tab = (sections, n) => ({ id: guid(n), name: 'tab_main', label: 'Overview', visible: true, expanded: true, columns: [{ width: '100%', sections }] });

function specOf(fields, { name = 'Main', formType = 'Main' } = {}) {
  return {
    solution: { uniqueName: 'FormProbe', displayName: 'Form Probe', publisherPrefix: 'new' },
    app: { name: 'Form Probe', uniqueName: 'new_formprobe' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [
      { schemaName: 'new_code', displayName: 'Code', type: 'Text' }, { schemaName: 'new_notes', displayName: 'Notes', type: 'Memo' },
      { schemaName: 'new_area', displayName: 'Area', type: 'Text' }, { schemaName: 'new_extra', displayName: 'Extra', type: 'Text' },
    ] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_ticket', title: 'Tickets' }] }] }] },
    forms: [{ entity: 'new_ticket', name, formType, layout: 'explicit', prune: false, notes: false, reconcile: 'declared',
      tabs: [{ name: 'tab_main', label: 'Overview', sections: [{ name: 'sec_main', label: 'sec_main', columns: 1, fields }] }] }],
  };
}

// The managed wire with the row version the SDK's optimistic concurrency reads (as form-layout-reconcile-real-bundle.test.js).
const etagged = (wire) => ({ ...wire, request: async (req) => {
  const r = await wire.request(req);
  if (String(req.method).toUpperCase() !== 'GET' || !/systemforms\(/i.test(req.url) || (r.headers || {}).etag || !r.body) return r;
  let t;
  try { t = JSON.parse(r.body)['@odata.etag']; } catch { t = undefined; }
  if (t) r.headers = { ...(r.headers || {}), etag: t };
  return r;
} });

// A published Main form of new_ticket on the wire: one section, one row holding new_name.
async function onWire(wire, id, name, n, cleanups) {
  const h = createHarness({ formId: id, formName: name });
  cleanups.push(h.cleanup);
  await seedForm(h, [tab([section('sec_main', 1, [{ cells: [cell(n + 1, 'new_name')] }], n + 50)], n + 900)], { name });
  wire.putForm({ ...h.store.row, formid: id }, { publishedToo: true });
}

const haltFactory = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label} did not settle (${code})`), { code, phase, cause, retry: 'never' });

// What a request carried: its query split into its own field, and an `@odata.etag`-like row version kept (the wire's counter).
function requestOf(e) {
  const at = e.url.indexOf('?');
  return { method: e.method, path: e.path, query: at >= 0 ? decodeURIComponent(e.url.slice(at + 1)) : '', body: e.body, ifMatch: e.headers['If-Match'] || e.headers['if-match'] || null };
}

// The form's group as the store holds it after an invocation, with the pending attempt's token left out (a fresh random one).
function groupOf(store, flr, form) {
  const { committed, pending } = store.readGroup(flr.FAMILY, flr.formLayoutKey(form));
  return {
    committed: committed ? {
      root: committed.root,
      records: committed.records.map((r) => [r.kind, r.key, r.id, r.origin]),
      publication: committed.publication ? { state: committed.publication.state, scope: committed.publication.scope, desiredSha256: committed.publication.desiredSha256 || null } : null,
      proof: committed.proof,
      declaration: committed.consumerState ? committed.consumerState.declaration : undefined,
    } : null,
    pending: pending ? { root: pending.root, expected: pending.expected ? { rootId: pending.expected.rootId, baseObservation: pending.expected.baseObservation, children: pending.expected.children.length } : null } : null,
  };
}

function errorOf(err) {
  // The halt factory's error names only the code; the refusal's own words are its cause.
  const cause = err.cause && typeof err.cause === 'object' ? { code: err.cause.code || null, message: err.cause.message || null, ...(err.cause.category ? { category: err.cause.category } : {}) } : null;
  return { code: err.code || 'thrown', message: err.message, ...(cause ? { cause } : {}), ...(err.hold ? { hold: true } : {}), ...(err.category ? { category: err.category } : {}) };
}

// One scenario: a wire, a workspace folder for the binding store kept across its invocations, and a log of each step.
function scenario(flr) {
  const cleanups = [];
  const wire = createManagedWire();
  const w = etagged(wire);
  const dir = makeTempDir('form-golden-');
  const steps = [];
  let mark = 0;
  const take = () => { const out = wire.log.slice(mark).map(requestOf); mark = wire.log.length; return out; };
  const ctxBase = { dir, members: [] };
  const open = () => {
    const barrier = createPublicationBarrier();
    const { store } = openManagedContext({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'new_formprobe', solutionUniqueName: 'FormProbe', barrier });
    return { store, barrier };
  };
  let last = null;
  async function run(label, spec, { id, approve = true, ctx: extra = {}, afterPush } = {}) {
    const form = spec.forms[0];
    const { store, barrier } = open();
    const { sdk } = await sdkOver(w, { barrier });
    if (afterPush) { const push = sdk.pushArtifact.bind(sdk); sdk.pushArtifact = async (...a) => { const r = await push(...a); afterPush(); return r; }; }
    take();
    const catalog = createIntentCatalog([flr.formCatalogIntent(form, { solution: 'FormProbe' })]);
    const ctx = { store, barrier, halt: haltFactory, catalog, ensureMembership: async ({ root }) => { if (root) ctxBase.members.push(root.id); }, ...(approve ? { authorizedAdoption: true } : {}), ...extra };
    let decision;
    try {
      const r = await flr.reconcileDeclaredForm({ form, spec, def: compileFormIntent(spec, form, INTENT), sdk, events: [], resolveExisting: async () => id }, ctx);
      decision = { action: r.action, formId: r.formId, ...(r.continued ? { continued: true } : {}), ...(r.resumed ? { resumed: true } : {}) };
    } catch (err) {
      decision = errorOf(err);
    }
    steps.push({ step: label, decision, requests: take(), group: groupOf(store, flr, form) });
    last = { store, barrier, sdk, form };
    return decision;
  }
  async function publish(label) {
    const { store, barrier, sdk, form } = last;
    let decision;
    try {
      const r = await flr.publishDeclaredFormTable({ store, barrier, sdk, table: 'new_ticket' });
      decision = { sent: r.sent, withheld: !!r.withheld, confirmed: r.confirmed === undefined ? null : r.confirmed };
    } catch (err) {
      decision = errorOf(err);
    }
    steps.push({ step: label, decision, requests: take(), group: groupOf(store, flr, form) });
  }
  return { wire, steps, run, publish, onWire: (id, name, n) => onWire(wire, id, name, n, cleanups), done: () => { for (const c of cleanups) c(); return steps; } };
}

const A = guid(4100);
const fields2 = ['new_name', 'new_code'];

// The vendored SDK draws its header and footer ids from Math.random (its Guid.NewGuid) and the ids it mints from randomUUID,
// and the store its attempt and dispatch tokens from randomUUID (through the node:crypto module object or Web Crypto, each at
// the call). For the record those draws are seeded or counted, so the form XML bytes and every hash over them repeat; every
// replaced function is put back however the scenarios end.
async function withCountedUuids(fn) {
  const nodeCrypto = require('node:crypto');
  const web = globalThis.crypto;
  const saved = { node: nodeCrypto.randomUUID, web: web && web.randomUUID, random: Math.random };
  let n = 0;
  const next = () => { n += 1; return `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`; };
  // mulberry32: a small seeded generator, enough to make the draws repeat.
  let seed = 0x5eed;
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  nodeCrypto.randomUUID = next;
  Math.random = random;
  if (web) Object.defineProperty(web, 'randomUUID', { value: next, configurable: true, writable: true });
  try { return await fn(); } finally {
    nodeCrypto.randomUUID = saved.node;
    Math.random = saved.random;
    if (web) Object.defineProperty(web, 'randomUUID', { value: saved.web, configurable: true, writable: true });
  }
}

function goldenAnswers(flr) { return withCountedUuids(() => scenarios(flr)); }

async function scenarios(flr) {
  const out = {};

  // An existing published form: the declared field is added (one PATCH, nothing published), a re-run changes nothing, the
  // table's publish is one plain PublishXml and its read-back, and a later run that changes nothing publishes nothing more.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('update', specOf(fields2), { id: A });
    await s.run('rerun', specOf(fields2), { id: A });
    await s.publish('publish');
    await s.run('third', specOf(fields2), { id: A });
    await s.publish('publish-again');
    out.updatePublish = s.done();
  }

  // A new form: created whole under the catalog's id in one push, then a re-run changes nothing and the table is published.
  {
    const s = scenario(flr);
    await s.run('create', specOf(fields2), { id: undefined });
    await s.run('rerun', specOf(fields2), { id: undefined });
    await s.publish('publish');
    out.create = s.done();
  }

  // An existing form without the form adoption approval: refused before anything is written; with it, written and adopted.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('unapproved', specOf(fields2), { id: A, approve: false });
    await s.run('approved', specOf(fields2), { id: A });
    out.adopt = s.done();
  }

  // Refusals that read or write nothing: a field placed twice, prune, and the required ports.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('duplicate-field', specOf(['new_name', 'new_code', 'new_name']), { id: A });
    const pruned = specOf(fields2);
    pruned.forms[0].prune = true;
    await s.run('prune', pruned, { id: A });
    await s.run('no-halt', specOf(fields2), { id: A, ctx: { halt: undefined } });
    await s.run('no-membership', specOf(fields2), { id: A, ctx: { ensureMembership: undefined } });
    await s.run('no-store', specOf(fields2), { id: A, ctx: { store: undefined } });
    out.refusals = s.done();
  }

  // A row of another type under the key: a Main row resolved for a Quick View key refuses and writes nothing.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('identity', specOf(['new_name'], { formType: 'QuickView' }), { id: A });
    out.identity = s.done();
  }

  // The edit's answer is lost after it was applied: the next run proves the stored form from its proof, and never sends again.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    s.wire.script((e) => e.method === 'PATCH' && /^systemforms\(/i.test(e.path), { error: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
    await s.run('lost', specOf(fields2), { id: A });
    await s.run('recover', specOf(fields2), { id: A });
    out.lostAnswer = s.done();
  }

  // The store answers the push as saved but keeps another field where the build put new_code: unproved, unbound, held.
  {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('unproved', specOf(fields2), { id: A, afterPush: () => { const row = s.wire.saved.get(A); row.formxml = row.formxml.replace(/datafieldname="new_code"/g, 'datafieldname="new_extra"'); } });
    await s.publish('publish-held');
    out.unproved = s.done();
  }

  // The publish's answer is lost (503) after it landed: unconfirmed and held; the next change confirms it read-only, then
  // edits; that run's publish is withheld, and the next run pays the new debt.
  for (const [name, unapplied] of [['publishLanded', false], ['publishNotLanded', true]]) {
    const s = scenario(flr);
    await s.onWire(A, 'Main', 0);
    await s.run('update', specOf(fields2), { id: A });
    s.wire.script((e) => /PublishXml/.test(e.path), { statusCode: 503, body: { error: { code: '0x80040216', message: 'Generic SQL error.' } }, unapplied });
    await s.publish('publish-503');
    await s.run('change', specOf(['new_name', 'new_code', 'new_extra']), { id: A });
    await s.publish('publish-after-change');
    await s.run('later', specOf(['new_name', 'new_code', 'new_extra']), { id: A });
    await s.publish('publish-later');
    out[name] = s.done();
  }

  // What reconcileDeclaredForm hands the managed settlement it runs on: the arguments' names and values, the incarnation
  // token of the key (a root retired and created again under the catalog) and the adoption verdict included.
  {
    const spec = specOf(fields2);
    const form = spec.forms[0];
    const seen = [];
    const catalog = { ...createIntentCatalog([flr.formCatalogIntent(form, { solution: 'FormProbe' })]), incarnationOf: (family, key) => `${family}/${key}#2` };
    const dir = makeTempDir('form-golden-');
    const barrier = createPublicationBarrier();
    const { store } = openManagedContext({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'new_formprobe', solutionUniqueName: 'FormProbe', barrier });
    const runner = async (args) => {
      seen.push(Object.fromEntries(Object.keys(args).sort().map((k) => [k, typeof args[k] === 'function' ? 'function' : (k === 'store' || k === 'barrier' || k === 'client') ? typeof args[k] : args[k]])));
      return { result: { noop: true }, committedGroup: null };
    };
    const r = await flr.reconcileDeclaredForm({ form, spec, def: compileFormIntent(spec, form, INTENT), sdk: { dataverse: {} }, events: [] },
      { store, barrier, halt: haltFactory, catalog, ensureMembership: async () => {}, authorizedAdoption: new Set([`form:${flr.formLayoutKey(form)}`]), phase: 'forms' }, runner);
    out.runnerHandIn = { result: r, seen };
  }
  return out;
}

module.exports = { goldenAnswers };
