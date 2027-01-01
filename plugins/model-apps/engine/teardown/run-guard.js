'use strict';
// The run guard of one teardown (host/sdk-teardown.js runTeardown): a single run-scoped object, pure state, through which the runner
// does everything effectful. It makes the stop rule (engine/teardown/delete-outcomes.js) true by construction instead of at each call
// site: once a survivor is recorded, nothing the runner still reaches can send, read or write.
//
//   effect(kind, fn)   the ONLY way the runner performs anything effectful: every DELETE, every resolve, listing and confirming read,
//                      every publish (runTeardown's queued flush in `finally` included), the deferred form settling, the page
//                      bookkeeping and evidence writes, the managed fence's read. Before a stop it calls fn() and returns what fn
//                      returns, synchronously - the very value or promise, so the guard adds no promise turn and reorders nothing
//                      (scripts/tests/teardown-run-guard.test.js measures that). After the stop it runs nothing and returns STOPPED.
//                      scripts/tests/teardown-run-guard.test.js also scans host/sdk-teardown.js for an effectful call outside it.
//   undo(fn)           runs `fn()` whether or not the run has stopped. Only for putting back what this run itself changed on a row it does not own (the
//                      main forms it switched on, engine/teardown/run.js): left as they are, a stop would leave somebody else's form changed.
//   stop(rows)         records the survivor rows - { step, id, outcome, cause } - and latches. It is the FIRST thing done on meeting
//                      a survivor, before any bookkeeping or I/O, so an error thrown after or during the stop can never replace or
//                      drop it: later stops append (deduplicated), nothing removes a row, and the run's result is built from
//                      survivors() whatever ends it.
//   raise(err)         stop(err.survivorRows), and err - for a throw.
//   isGuarded(kind)    whether a kind's deletes are conditional - read ONCE, when the guard is made, from the handlers as they are
//                      then. handler(kind) is the handler the run uses: a frozen view of it as it was, whose `guarded` is that frozen
//                      flag, so a handler (or the table of handlers) changed during discovery changes nothing in this run.
//   handled, keyOf     the run's one map of ids already sent a delete. Once any kind is guarded it is consulted by guarded and
//                      unguarded handlers alike: an id is attempted at most once per run. With none guarded, an unguarded step only
//                      records into it, and a repeated id is sent again - today's run, its not-found tolerated as before.
//   settle, settled()  the deletions this run sent, the service acknowledged and whose evidence was settled - said as such when a
//                      later step stops the run.
//
// planFor(plan) validates the step plan before the first effect: every guarded child is planned before every table whose delete
// would remove it with it, and - once any kind is guarded - the evidence clean-up (the page manifest) is moved after the last step.
// With no kind guarded, every one of these is a pass-through: the very plan, `effect` calling fn, no id refused for having been sent.
const { CAUSES } = require('./delete-outcomes.js');

const STOPPED = Object.freeze({ stopped: true, reason: 'the teardown stopped at a survivor; nothing more is sent, read or written' });
const isStopped = (value) => value === STOPPED;

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Steps that update a row instead of deleting it: a default-view reset rewrites a view a later view step may legitimately delete, a
// column visualization is set back. Neither is an attempt at the row, so neither takes its id.
const NOT_DELETES = new Set(['resetDefaultViews', 'columnVisualization']);

// The run's key of an id, or null when it takes none. A GUID is the row's identity across kinds (a row two steps find is one row); any
// other id is only a name within its kind - a table and its row summary are both keyed by the table's logical name, and are not one row.
function keyOf(kind, id) {
  if (NOT_DELETES.has(kind) || typeof id !== 'string' || !id.trim()) return null;
  const v = id.trim().toLowerCase();
  return GUID_RE.test(v) ? v : `${kind}:${v}`;
}

function createRunGuard({ handlers = {} } = {}) {
  const table = handlers && typeof handlers === 'object' ? handlers : {};
  const kinds = Object.freeze(Object.keys(table).filter((k) => table[k] && table[k].guarded === true));
  const views = new Map();
  for (const k of Object.keys(table)) {
    if (table[k] && typeof table[k] === 'object') views.set(k, Object.freeze(Object.create(table[k], { guarded: { value: kinds.includes(k), enumerable: true } })));
  }
  const rows = [];
  const seen = new Set();
  const settledRows = [];
  let latched = false;
  const stop = (survivorRows) => {
    latched = true;
    for (const r of Array.isArray(survivorRows) ? survivorRows : []) {
      const row = r && typeof r === 'object' ? r : {};
      const entry = { step: String(row.step), id: row.id === undefined ? null : row.id, outcome: row.outcome === 'protected' ? 'protected' : 'unresolved', cause: typeof row.cause === 'string' ? row.cause : 'ambiguous' };
      const key = `${entry.step}\u0000${entry.id}\u0000${entry.cause}`;
      if (!seen.has(key)) { seen.add(key); rows.push(entry); }
    }
    if (!rows.length) rows.push({ step: '(teardown)', id: null, outcome: 'unresolved', cause: 'ambiguous' });
  };
  return Object.freeze({
    guardedKinds: kinds,
    isGuarded: (kind) => kinds.includes(kind),
    handler: (kind) => views.get(kind),
    get stopped() { return latched; },
    effect: (kind, fn) => (latched ? STOPPED : fn()),
    undo: (fn) => fn(),
    stop,
    raise(err) {
      stop(err && err.survivorRows);
      return err;
    },
    survivors: () => rows.map((r) => ({ ...r })),
    handled: new Map(),
    keyOf,
    settle: (step, id) => { settledRows.push({ step, id }); },
    settled: () => settledRows.map((r) => ({ ...r })),
  });
}

// The tables whose delete removes a step's rows with them: a component of one table names it; a relationship to its own table is
// held by it (`heldBy ... 'itself'`, host/sdk-teardown.js planTeardown); any other relationship may be removed with either of its tables,
// so it waits for none ('*'). The app, its pages, dashboards, roles, web resources, global choices and the solution go with no table.
function cascadingTables(step) {
  const t = (step && step.target) || {};
  const entity = t.entity || t.entityLogical || t.entityLogicalName;
  if (entity) return [String(entity).toLowerCase()];
  if (step.kind !== 'relationship') return [];
  const own = (step.heldBy || []).filter((h) => h && h.by === 'itself').map((h) => String(h.table).toLowerCase());
  return own.length ? own : ['*'];
}

// The error a plan is refused on: a guarded step planned after a table whose delete would remove its rows unchecked.
function orderRefusal(step, table) {
  const err = new Error(`kept everything: ${step.label} is planned after ${table.label}, whose delete would remove its rows with the table before its conditional delete could check them, so the plan is refused before anything is sent`);
  err.keptRows = 'unresolved';
  err.survivorRows = [{ step: step.label, id: null, outcome: 'unresolved', cause: 'order-unsafe' }];
  err.label = `${step.label} (kept \u2014 unresolved: ${CAUSES['order-unsafe'].words})`;
  return err;
}

// The plan a run with this guard follows, or { refusal } when it cannot be followed safely. A self-referencing 1:N is planned after its
// table on purpose (the platform refuses it before, while the table's own form uses its lookup - host/sdk-teardown.js planTeardown):
// guarded, it can be deleted neither before its table nor after it, so the plan is refused instead of run as `table -> relationship`.
// A table the spec reuses (`existing: true`) is never deleted, and holds nothing back.
function planFor(plan, guard) {
  if (!guard.guardedKinds.length) return { plan };
  for (let i = 0; i < plan.length; i += 1) {
    const step = plan[i];
    if (!guard.isGuarded(step.kind)) continue;
    const tables = cascadingTables(step);
    const before = plan.slice(0, i).find((p) => p.kind === 'table' && p.target && p.target.existing !== true
      && (tables.includes('*') || tables.includes(String(p.target.logical).toLowerCase())));
    if (before) return { plan, refusal: orderRefusal(step, before) };
  }
  // The evidence clean-up - the page manifest, the web resource named as a genpage step's `manifestName` (host/sdk-teardown.js keeps it
  // by that name too) - moved after the last step, so it runs only in a run no survivor stopped.
  const manifests = new Set(plan.filter((p) => p.kind === 'genpage').map((p) => String(p.target.manifestName).toLowerCase()));
  const isEvidence = (p) => p.kind === 'webResource' && manifests.has(String(p.target.name).toLowerCase());
  return { plan: [...plan.filter((p) => !isEvidence(p)), ...plan.filter(isEvidence)] };
}

// The kinds whose deletes are guarded on an SDK whose remote deletes are (engine/transport/push-result.js guardedDeletesOf): the
// command line's runner gives each its guarded handler (host/sdk-teardown.js teardownHandlers), and the engine's preview, which has no
// handlers of its own, judges its plan by these flags (guardedFlags) - so a dry run and the registered preview plan one order.
const GUARDED_KINDS = Object.freeze(['view', 'chart', 'dashboard', 'form', 'genpage', 'commands', 'role']);
const guardedFlags = (guarded) => (guarded === true ? Object.fromEntries(GUARDED_KINDS.map((kind) => [kind, Object.freeze({ guarded: true })])) : {});

module.exports = { createRunGuard, planFor, STOPPED, isStopped, keyOf, GUARDED_KINDS, guardedFlags };
