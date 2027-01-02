'use strict';
// Scenarios for the stable creates' publication side: the managed table publisher (managed-scope-publisher.js
// createManagedTablePublisher) and the recovery of a view publish an earlier run lost (view-publication-recovery.js visit), over
// an in-memory binding store and barrier (memory-managed-store.js, with the routing members the publisher reads) and a scripted
// Dataverse client. Each answers what was read and sent, in order, every store and barrier receipt, the halts with their codes,
// findings and causes, and the words the recovery says. The same scenarios run on the library route (the old paths, over the
// library contract binding's single instance) and on the engine's own modules inside the bare-V8 realm (helpers/hosted-realm.js)
// handed an engine instance of the contract, and must answer the same.
//   publishOwed          a routed table whose view owes its publish: the layers read, ONE PublishXml, the read-back, the debt confirmed;
//   publishRefused       a PublishXml the service refused: the halt, its finding, what `onHalt` is told; then the same table again;
//   notComposed          a publisher handed an engine-route wiring with a part missing: refused before any work;
//   needs                a publisher made without its store: refused at construction;
//   recoveryProved       an earlier run's lost view publish a fresh read proves: no words, and the table is published when it is asked for;
//   recoveryUnproved     one a fresh read does not prove: the dispatch's approval in every word, the halt the publisher throws;
//   recoveryUnreadable   one whose read fails: said unproved, nothing sent;
//   intents              the catalog intents of a spec's declared views and charts (creates-stable-build.js stableIntents);
//   publisherEdgeAnswers a lost PublishXml answer, a refusal worded by `sayRefusal`, a carried group that owes nothing, the
//                        engine route's wiring; recoveryEdgeAnswers a dispatch never handed to the wire, a withheld table's
//                        words with a pending change (recorded from the code before the fold, like the rest);
//   exportShapes         what a caller sees of an old path's exports without calling them (arity, name, tag, `new`).
// The contract's own tokens are v4 UUIDs from the host's entropy (Node's on the library route, the hosted one in the realm), so
// they are replaced by `<uuid>` before anything is compared; every row id here is a version-1 shape that never matches.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.
const { createMemoryManagedStore } = require('./memory-managed-store.js');
const { savedQueryLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/savedquery-published.js');

const VIEW_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_ID = '22222222-2222-1222-8222-222222222222';
const SAVED = { savedqueryid: VIEW_ID, name: 'Active Items', description: null, fetchxml: '<fetch><entity name="contoso_item"/></fetch>', layoutxml: '<grid/>' };
const LIVE_BEFORE = { ...SAVED, layoutxml: '<grid name="before"/>' };
const SHIPPED = savedQueryLayerSha256('view', SAVED);
const V4 = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value).replace(V4, '<uuid>'));

// The store's routing members (publication-barrier.js route, routedTables, routePaid, routedWanted) beside the contract's,
// which the memory store already answers and traces.
function routedBarrier(store) {
  const routes = new Map();
  const paid = new Set();
  const note = (line) => store.trace.push(line);
  return {
    route(table, label) { note(`barrier.route ${table} ${label}`); if (!routes.has(table)) routes.set(table, label); },
    routedTables: () => [...routes.keys()],
    routePaid(table) { note(`barrier.routePaid ${table}`); paid.add(table); },
    routedWanted: () => [...routes.keys()].filter((t) => !paid.has(t)),
    registerKnown: (...a) => store.registerKnown(...a),
    hold: (...a) => store.hold(...a),
    release: (...a) => store.release(...a),
    quarantine: (...a) => store.quarantine(...a),
    blockScope: (...a) => store.blockScope(...a),
    allowScope: (...a) => store.allowScope(...a),
    withSendPermit: (...a) => store.withSendPermit(...a),
    sendPermitFacets: (...a) => store.sendPermitFacets(...a),
  };
}

// A Dataverse client that answers each GET from `script` by path, in order, and every POST with `post(path, body)`; both are
// listed. A missing answer is a scenario's mistake, answered 599 so it shows in the record.
function scriptedClient(script, post = () => ({ status: 204, body: null })) {
  const sent = [];
  const client = {
    get: async (path) => {
      sent.push(`GET ${path}`);
      const queue = script[path.includes('RetrieveUnpublished') ? 'saved' : 'published'] || [];
      const a = queue.shift();
      if (!a) return { status: 599, body: null };
      if (a.throws) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      return a;
    },
    post: async (path, body) => {
      sent.push(`POST ${path} ${body && body.ParameterXml}`);
      return post(path, body);
    },
  };
  return { client, sent };
}
const row = (r) => ({ status: 200, body: { ...r } });

const halt = (phase, label, code, extra = {}) => Object.assign(new Error(`${phase}: ${label}: ${code}`), { code, cause: extra.cause, findings: extra.findings });
function failure(e) {
  const c = e && e.cause;
  return {
    threw: (e && e.code) || (e && e.name) || String(e),
    message: e && e.message,
    findings: (e && e.findings) || null,
    cause: c ? { code: c.code || c.name || null, message: c.message, dispatchToken: c.dispatchToken === undefined ? null : c.dispatchToken, approval: c.approval === undefined ? null : c.approval, sent: c.sent === undefined ? null : c.sent } : null,
    dispatchToken: e && e.dispatchToken !== undefined ? e.dispatchToken : null,
    approval: e && e.approval !== undefined ? e.approval : null,
    remedy: e && e.remedy !== undefined ? e.remedy : null,
    sent: e && e.sent !== undefined ? e.sent : null,
  };
}
async function outcomeOf(work) {
  try { return { value: await work() }; } catch (e) { return failure(e); }
}

// A committed view group of table `account`, its publication as given.
const VIEW_GROUP = (publication) => ({ generation: 1, root: { kind: 'view', key: 'contoso_item/Active Items', id: VIEW_ID }, records: [], publication: { scope: { type: 'table', table: 'account' }, ...publication } });
const SETTLE = { delaysMs: [1], sleep: async () => {} };

function world({ publication, script, post }) {
  const store = createMemoryManagedStore();
  store.seed('view', 'contoso_item/Active Items', VIEW_GROUP(publication));
  const barrier = routedBarrier(store);
  const { client, sent } = scriptedClient(script, post);
  return { store, barrier, client, sent };
}

async function publisherAnswers({ createManagedTablePublisher }) {
  const out = {};
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED), row(SAVED)], published: [row(LIVE_BEFORE), row(SAVED)] } });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    const uncertain = p.routeStored();
    const before = { routed: [p.routed('ACCOUNT'), p.routed('contact')], owed: p.owedTables(), wanted: p.wanted() };
    const res = await outcomeOf(() => p.flush(['ACCOUNT', 'contact', 'account']));
    out.publishOwed = { uncertain, before, res, after: { owed: p.owedTables(), wanted: p.wanted() }, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED)], published: [row(LIVE_BEFORE)] }, post: () => ({ status: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }) });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    p.routeStored();
    const told = [];
    const first = await outcomeOf(() => p.flush(['account'], { phase: 'views', path: 'views', onHalt: (partial) => told.push(partial) }));
    const again = await outcomeOf(() => p.flush(['account']));
    out.publishRefused = { first, told, again, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: {} });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt }, { publication: () => null, workspaces: () => null, provision: null, barrier: w.barrier });
    p.routeStored();
    out.notComposed = { res: await outcomeOf(() => p.flush(['account'])), sent: w.sent, store: w.store.trace };
  }
  out.needs = await outcomeOf(async () => createManagedTablePublisher({ barrier: { route() {} }, client: {}, halt }));
  return plain(out);
}

async function recoveryAnswers({ createManagedTablePublisher, visit }) {
  const out = {};
  const recover = async (name, script) => {
    const w = world({ publication: { state: 'unconfirmed', desiredSha256: SHIPPED, dispatchToken: 'dispatch-1' }, script });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    const units = p.routeStored();
    const said = await visit({ store: w.store, barrier: w.barrier, client: w.client, units, publisher: p });
    const label = 'managed view "contoso_item/Active Items" (its publish may have been sent and is not yet confirmed; it settles when a fresh read proves it)';
    const words = said && {
      withheld: said.withheld({ table: 'ACCOUNT', blockedBy: [label, 'managed form "account/main" (an earlier change is not yet proved)'] }),
      withheldOther: said.withheld({ table: 'contact', blockedBy: ['managed form "contact/main" (an earlier change is not yet proved)'] }),
      app: said.app({ tables: ['account'], blockedBy: [label], dashboards: [] }),
      appHoldings: said.app({ tables: ['account', 'contact'], unknownHoldings: true, blockedBy: [label, 'x'], dashboards: [] }),
      says: [said.says('Account'), said.says('contact')],
      cause: failure(said.cause()),
      causeText: said.cause().withheldText({ table: 'account', blockedBy: [label] }),
    };
    const flushed = await outcomeOf(() => p.flush(['account']));
    const reflushed = await outcomeOf(() => p.flush(['account']));
    out[name] = { units: (units || []).map((u) => `${u.family}/${u.key}`), words, flushed, reflushed, sent: w.sent, store: w.store.trace };
  };
  await recover('recoveryProved', { saved: [1, 2, 3, 4, 5].map(() => row(SAVED)), published: [1, 2, 3, 4, 5].map(() => row(SAVED)) });
  await recover('recoveryUnproved', { saved: [row(SAVED)], published: [row(LIVE_BEFORE)] });
  await recover('recoveryUnreadable', { saved: [{ throws: true }] });
  {
    const store = createMemoryManagedStore();
    out.nothing = await visit({ store, barrier: routedBarrier(store), client: scriptedClient({}).client, units: [{ family: 'form', key: 'account/main', group: VIEW_GROUP({ state: 'unconfirmed', dispatchToken: 'd' }) }], publisher: null });
  }
  return plain(out);
}

// The fake lease of the engine route's wiring (managed-scope-publisher.js wiredOf): its selector answers only a selection its
// coordinator registered and has not closed; the permit runs the work with one {post} that marks the dispatch, then answers
// `answer`. Every step is listed.
function leaseOf(log, answer) {
  const PROVISION = { name: 'provision' };
  const live = new Set();
  const workspaces = (scope) => {
    log.push(`workspaces ${scope.purpose}/${scope.operation}/${scope.base}`);
    const mine = [];
    return {
      register: (sel, ws) => { log.push(`register ${ws === PROVISION}`); mine.push(sel); live.add(sel); },
      close: () => { log.push('close'); for (const s of mine) live.delete(s); },
    };
  };
  const publication = (sel) => {
    log.push(`publication ${live.has(sel)}`);
    return {
      ready: () => true, receiptReady: () => false, receipt: () => Promise.reject(new Error('no receipt')),
      permit: async (args, fn) => {
        log.push(`permit ${args.scope.type} ${args.scope.table}`);
        return fn({
          post: async (p, body) => {
            await args.onDispatch();
            log.push(`facet POST ${p} ${body && body.ParameterXml}`);
            return answer();
          },
        });
      },
    };
  };
  return { publication, workspaces, provision: PROVISION };
}

// The publisher's branches the recorded scenarios leave out: a PublishXml whose answer is lost (the transport threw), a refused
// one worded by the caller's `sayRefusal`, a table whose only group owes nothing (carried, not paid), and a publish on the
// engine route's wiring (one selection, one permit, the send over its facet). Each answers its outcome, what `onHalt` was told,
// what was read and sent and every store receipt.
async function publisherEdgeAnswers({ createManagedTablePublisher }) {
  const out = {};
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED), row(SAVED)], published: [row(LIVE_BEFORE), row(LIVE_BEFORE)] }, post: () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    p.routeStored();
    const told = [];
    const first = await outcomeOf(() => p.flush(['account'], { onHalt: (partial) => told.push(partial) }));
    const again = await outcomeOf(() => p.flush(['account']));
    out.publishLost = { first, told, again, after: { owed: p.owedTables(), wanted: p.wanted() }, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED)], published: [row(LIVE_BEFORE)] }, post: () => ({ status: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }) });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    p.routeStored();
    const seen = [];
    const res = await outcomeOf(() => p.flush(['account'], { phase: 'views', sayRefusal: (r) => { seen.push(Object.keys(r).sort()); return `the service refused the publish of account (${r.ok})`; } }));
    out.sayRefusal = { res, seen, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'confirmed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED), row(SAVED)], published: [row(LIVE_BEFORE), row(SAVED)] } });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    p.routeStored();
    const res = await outcomeOf(() => p.flush(['account']));
    out.carriedNotOwed = { res, after: { owed: p.owedTables(), wanted: p.wanted() }, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'owed', desiredSha256: SHIPPED, dispatchToken: null }, script: { saved: [row(SAVED), row(SAVED)], published: [row(LIVE_BEFORE), row(SAVED)] } });
    const log = [];
    const lease = leaseOf(log, () => ({ status: 204, body: null }));
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE }, { ...lease, barrier: w.barrier });
    p.routeStored();
    const res = await outcomeOf(() => p.flush(['account', 'contact']));
    out.wired = { res, log, sent: w.sent, store: w.store.trace };
  }
  return plain(out);
}

// The recovery's branches the recorded scenarios leave out: a stored dispatch the store says was never handed to the wire
// (`dispatching`, sent false), and the words for a withheld table whose app work also waits on a pending change already live.
async function recoveryEdgeAnswers({ createManagedTablePublisher, visit }) {
  const out = {};
  {
    const w = world({ publication: { state: 'dispatching', desiredSha256: SHIPPED, dispatchToken: 'dispatch-2', sent: false }, script: { saved: [row(SAVED)], published: [row(LIVE_BEFORE)] } });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    const units = p.routeStored();
    const said = await outcomeOf(() => visit({ store: w.store, barrier: w.barrier, client: w.client, units, publisher: p }));
    const words = said.value ? { says: said.value.says('account'), cause: failure(said.value.cause()) } : null;
    const flushed = await outcomeOf(() => p.flush(['account']));
    out.dispatchingUnsent = { units: (units || []).map((u) => `${u.family}/${u.key}`), said: said.value ? 'words' : said, words, flushed, sent: w.sent, store: w.store.trace };
  }
  {
    const w = world({ publication: { state: 'unconfirmed', desiredSha256: SHIPPED, dispatchToken: 'dispatch-1' }, script: { saved: [row(SAVED)], published: [row(LIVE_BEFORE)] } });
    const p = createManagedTablePublisher({ store: w.store, barrier: w.barrier, client: w.client, halt, settle: SETTLE });
    const units = p.routeStored();
    const said = await visit({ store: w.store, barrier: w.barrier, client: w.client, units, publisher: p });
    const label = 'managed view "contoso_item/Active Items" (its publish may have been sent and is not yet confirmed; it settles when a fresh read proves it)';
    out.withheldPending = {
      live: said.withheld({ table: 'account', blockedBy: [label], pending: [{ family: 'form', key: 'account/main', live: true }] }),
      notLive: said.withheld({ table: 'account', blockedBy: [label], pending: [{ family: 'form', key: 'account/main', live: false }] }),
      others: said.withheld({ table: 'account', blockedBy: [label], tables: ['account', 'contact'], pending: [{ family: 'form', key: 'account/main', live: true }] }),
    };
  }
  return plain(out);
}

// What a caller sees of each export of a module without calling it: its type and, for a function, its arity, its name, its
// tag (an async function's is AsyncFunction), whether it owns a prototype and whether `new` accepts it.
function constructible(f) {
  try { Reflect.construct(String, [], f); return true; } catch { return false; }
}
function exportShapes(mod) {
  const out = {};
  for (const key of Object.keys(mod).sort()) {
    const v = mod[key];
    out[key] = typeof v !== 'function' ? { typeof: typeof v } : {
      typeof: 'function', length: v.length, name: v.name, tag: Object.prototype.toString.call(v),
      prototype: Object.prototype.hasOwnProperty.call(v, 'prototype'), constructible: constructible(v),
    };
  }
  return out;
}

const SPEC = {
  solution: { uniqueName: 'ContosoSD' },
  createIdentity: 'stable-v1',
  views: [
    { entity: 'Contoso_Item', name: ' Active Items ', reconcile: 'declared' },
    { entity: 'contoso_item', name: 'Keyed', key: 'contoso_item/keyed-view', reconcile: 'declared' },
    { entity: 'contoso_item', name: '', reconcile: 'declared' },
    { entity: 'contoso_item', name: 'Plain' },
  ],
  charts: [{ entity: 'Contoso_Item', name: 'By Owner ', reconcile: 'declared' }, { entity: '', name: 'No table', reconcile: 'declared' }],
};

function intentAnswers({ stableIntents, SHIPPED_KINDS, PROOF_SCHEMA }) {
  return plain({ intents: stableIntents(SPEC), none: stableIntents({}), shipped: SHIPPED_KINDS, proofSchema: PROOF_SCHEMA, ids: [VIEW_ID, OTHER_ID] });
}

module.exports = { publisherAnswers, recoveryAnswers, intentAnswers, publisherEdgeAnswers, recoveryEdgeAnswers, exportShapes, SPEC };
