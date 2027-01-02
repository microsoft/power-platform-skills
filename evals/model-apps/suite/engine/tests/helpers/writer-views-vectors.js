'use strict';
// What the build writer's views slice sends, says and answers over a few scenarios. The slice is the views phase
// (engine/build/writer/views.js viewsPhase: the spec's views made through the attempt's `buildArtifact`, keyed `entity|name`, with
// the declared views that share a name listed apart) and the default views' enrichment (views.js defaultViewEnrichmentPhase, over
// engine/features/views/default-view-enrich-step.js), on an SDK that answers typed outcomes or not, with the workspace's default-view
// holds (engine/features/views/default-view-holds.js) kept on an in-memory workspace:
//   - created: three views, one authored with a sort, two declared under one name with two keys;
//   - untyped: today's bundle, the eager enrichment of both tables;
//   - typedHeld: a typed SDK whose record leaves a view of the first table in doubt — the table is held on the barrier and in the
//     workspace's record, and only the second table is published;
//   - typedDeferred: a typed SDK with the publish deferred to phase 8 — each record is owed, and nothing is published here;
//   - persistedHold: a later invocation of the same workspace — the hold the record keeps is loaded into the barrier first (as the
//     writer's call inputs do, holdPersistedDefaultViews), so the held table is never enriched again, and the other one is.
//
// The client is STRICT: a scenario declares every call it expects, in order and with its answer, before the phase runs, and a call
// that was not declared next is refused and recorded — so the two realms are held to the same requests, not just the same answers.
// Written to run in Node AND in a hosted realm (helpers/hosted-realm.js): the modules under test are handed in, and it requires only
// the helper loaded before it. Every answer is plain data, so the two realms' answers compare as JSON text.
const { plain } = require('./entity-provision-vectors.js');

const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const thrown = (err) => ({ threw: plain(err) });
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const WORKSPACE = '/work/contoso';

function declaredClient(io) {
  const declared = [];
  const send = async (name, args) => {
    const next = declared[0];
    if (!next || next.name !== name) {
      io.undeclared.push([name, ...args.map((a) => plain(a))]);
      throw new Error(`undeclared send: ${name}${next ? ` (declared next: ${next.name})` : ''}`);
    }
    declared.shift();
    io.sent.push([name, ...args.map((a) => plain(a))]);
    return next.answer(...args);
  };
  const method = (name) => (...args) => send(name, args);
  const provision = { enrichDefaultViews: method('enrichDefaultViews'), buildView: method('buildView'), dataverse: { get: method('dataverse.get') } };
  return { provision, declare: (name, answer) => { declared.push({ name, answer }); }, left: () => declared.map((d) => d.name) };
}

const io = () => ({ sent: [], undeclared: [], events: [], said: [], notes: [] });

// The invocation's publication barrier, as the enrichment step reads it: a table is published only while nothing blocks it, and what
// blocks it is read back (withheld).
function memoryBarrier(out) {
  const blocks = new Map();
  return {
    allow: (table, label) => { const ok = !blocks.has(table); out.notes.push(['allow', table, label, ok]); return ok; },
    block: (table, label) => { if (!blocks.has(table)) blocks.set(table, []); blocks.get(table).push(label); },
    withheld: () => [...blocks.entries()].map(([table, blockedBy]) => ({ table, blockedBy: blockedBy.slice() })),
  };
}

// The workspace's files, as the default-view holds read and write them: a folder map in memory. It has no readVersioned, so the holds
// take the released read-merge-write, as on the Node files port.
function memoryFiles(out, seed = {}) {
  const dirs = new Set([WORKSPACE]);
  const texts = new Map(Object.entries(seed));
  const missing = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
  return {
    texts,
    files: {
      join: (a, b) => `${a}/${b}`,
      resolve: (p) => String(p),
      lstat: (p) => { if (!dirs.has(p) && !texts.has(p)) throw missing(p); return { isDirectory: () => dirs.has(p) }; },
      safeDir: (p, { create } = {}) => { if (create) dirs.add(p); },
      readText: (p) => { out.notes.push(['readText', p]); if (!texts.has(p)) throw missing(p); return texts.get(p); },
      writeAtomic: (p, text) => { out.notes.push(['writeAtomic', p]); texts.set(p, text); },
    },
  };
}

// The URL facts the holds' fingerprint reads (engine/state/page-ownership-records.js): an origin with no credentials.
const url = {
  parse: (text) => {
    const m = /^([a-z]+:)\/\/([^/?#@]*)/i.exec(String(text));
    return m ? { protocol: m[1].toLowerCase(), username: '', password: '', origin: `${m[1].toLowerCase()}//${m[2].toLowerCase()}` } : null;
  },
};

const viewsSpec = () => ({
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: [
    { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', options: ['Basic', 'Pro'] }, { schemaName: 'contoso_city', displayName: 'City', type: 'Text', maxLength: 100 }] },
    { schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_priority', displayName: 'Priority', type: 'Choice', options: ['Low', 'High'] }] },
  ],
  views: [
    { entity: 'contoso_customer', name: 'Customers by city', columns: ['contoso_name', 'contoso_city'], sort: [{ attr: 'contoso_city', dir: 'desc' }] },
    { entity: 'contoso_ticket', name: 'Open tickets', reconcile: 'declared', key: 'open-a', columns: ['contoso_name', 'contoso_priority'] },
    { entity: 'contoso_ticket', name: 'Open tickets', reconcile: 'declared', key: 'open-b', columns: ['contoso_name'] },
  ],
});

// The views phase over the declared calls: each view is built through the attempt's buildArtifact, which the writer's run hands it
// (engine/build/writer/run-artifacts.js); here it sends one declared `buildView` with the definition and what the phase says of the view.
async function createdRun({ views, makeRunner }) {
  const out = io();
  const client = declaredClient(out);
  [21, 22, 23].forEach((n) => client.declare('buildView', () => GUID(n)));
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 3 });
  const result = { created: { views: {} } };
  const callInputs = { spec: viewsSpec(), provision: client.provision, concurrency: 1, bound: false };
  const attemptState = {
    runner, result, preflightResolved: null, stable: null,
    sayViewLabel: (m) => out.said.push(String(m)),
    buildArtifact: (type, def, meta) => runner.run('views', `${type} "${def.name}"`, () => client.provision.buildView(type, def, {
      ...meta, resolveValue: meta.resolveValue ? meta.resolveValue('contoso_ticket', 'contoso_priority', 2) : '<none>',
    })),
  };
  try {
    await views.viewsPhase(callInputs, attemptState);
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.result = plain(result);
  out.left = client.left();
  return out;
}

// One enrichment record per table, in the order the phase enriches them: `doubt` names a view the record cannot vouch for (a write
// that may stand, which the workspace did not record).
function enrichRecord(table, base, { doubt = false } = {}) {
  const ids = [GUID(base), GUID(base + 1)];
  const record = {
    updated: ids,
    results: ids.map((id) => ({ type: 'view', id, saved: true })),
    pendingPublish: [{ entity: table, artifacts: [{ type: 'view', id: ids[0] }, { type: 'view', id: ids[1] }] }],
  };
  if (doubt) Object.defineProperty(record, 'pushFacts', { value: Object.freeze({ outcome: 'saved', reconciliationRequired: [{ type: 'view', id: ids[1] }] }) });
  return record;
}

// The default views' enrichment phase over the declared calls. `typed`: the provisioning SDK is marked as one that answers typed
// outcomes (the compat facade's mark, engine/transport/push-result.js markGuardedDeletes, which the views part reads through the
// contract's typedOutcomesOf: one symbol, engine/contract/typed-outcomes.js). `defer`: phase 8 publishes. `held`: the
// workspace's record already holds a view of the first table for this environment (`seed`).
async function enrichmentRun({ views, makeRunner, createDefaultViewHolds, markGuardedDeletes }, { typed, defer = false, doubt = false, seed, answers }) {
  const out = io();
  const client = declaredClient(out);
  for (const answer of answers) client.declare('enrichDefaultViews', answer);
  if (typed) markGuardedDeletes(client.provision, true);
  const workspace = memoryFiles(out, seed);
  const stores = createDefaultViewHolds({ files: workspace.files, url, redact: { text: (t) => t }, locks: { pauseSync: () => { throw new Error('no pause expected'); } } });
  const barrier = memoryBarrier(out);
  const opts = { env: ENVIRONMENT };
  const leases = { workspaceOf: (o) => { out.notes.push(['workspaceOf', o === opts]); return WORKSPACE; } };
  // The call inputs' own step for a typed SDK (engine/build/writer/call-inputs.js): the barrier takes the workspace's holds first.
  if (typed) stores.holdPersistedDefaultViews(barrier, { workspaceDir: leases.workspaceOf(opts), environment: ENVIRONMENT });
  const runner = makeRunner({ emit: (e) => out.events.push(plain(e)), total: 2 });
  const result = { created: { views: { 'contoso_customer|Customers by city': GUID(21), 'contoso_ticket|Open tickets': GUID(23) }, sameNamedViews: [{ entity: 'contoso_ticket', name: 'Open tickets', key: 'open-a', id: GUID(22) }] } };
  const callInputs = { spec: viewsSpec(), provision: client.provision, opts, apply: true, ports: { stores: { defaultViewHolds: stores }, leases } };
  const attemptState = {
    createdTables: new Set(['contoso_customer', 'contoso_ticket']), owed: { barrier, heldBack: new Map() }, runner, result,
      // No save met a change (engine/build/writer/run-save-conflicts.js).
      saveConflicts: { waitingViews: () => [], heldViews: () => [], defaultView: () => ({ isRefused: () => false }), sentOf: () => null, areDone() {} },
    tablePublication: {
      one: async (type, id, table, label, how) => { out.notes.push(['publishOne', type, id, table, label, plain(how)]); },
      managed: async (tables, how) => { out.notes.push(['publishManaged', plain(tables), plain(how)]); },
    },
    isRouted: (table) => table === 'contoso_customer' && !typed,
    deferDefaultViewPublish: defer,
    recordOwed: (table, record) => out.notes.push(['owed', table, plain(record)]),
  };
  try {
    await views.defaultViewEnrichmentPhase(callInputs, attemptState);
    out.answer = 'done';
  } catch (err) {
    out.answer = thrown(err);
  }
  out.withheld = plain(barrier.withheld());
  out.workspace = plain([...workspace.texts.entries()]);
  out.left = client.left();
  return out;
}

// `modules`: { views, makeRunner, createDefaultViewHolds, markGuardedDeletes } — the build writer's views part, the table
// provisioning's runner (engine/features/tables/entity-provision.js makeRunner), the default-view holds' logic and the compat facade's
// typed-outcome mark, from the realm the vectors run in.
async function writerViewsVectors(modules) {
  const typedHeld = await enrichmentRun(modules, {
    typed: true,
    answers: [() => enrichRecord('contoso_customer', 31, { doubt: true }), () => enrichRecord('contoso_ticket', 41)],
  });
  const heldFile = typedHeld.workspace.find(([p]) => p === `${WORKSPACE}/default-view-holds.json`);
  return {
    created: await createdRun(modules),
    untyped: await enrichmentRun(modules, { typed: false, answers: [() => ({ updated: [GUID(31)] }), () => ({ updated: [GUID(41)] })] }),
    typedHeld,
    typedDeferred: await enrichmentRun(modules, {
      typed: true, defer: true,
      answers: [() => enrichRecord('contoso_customer', 31), () => enrichRecord('contoso_ticket', 41)],
    }),
    persistedHold: await enrichmentRun(modules, {
      typed: true, seed: heldFile ? { [heldFile[0]]: heldFile[1] } : {},
      answers: [() => enrichRecord('contoso_ticket', 41)],
    }),
  };
}

module.exports = { writerViewsVectors };
