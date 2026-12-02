'use strict';
// The lifecycle of one protected create set's scope: open it from the caller's set, close it once its operation has settled,
// and hand a run's own view the scope as its facet. Split out of managed-create-transport.js, which screens the requests
// in the scope; the scope itself is plain data, so either carrier (the ambient store or a run's facet) holds the same object.
// The batch option's parser is handed in (`parseBatch`, managed-create-batch.js batchConfig): that module requires the
// transport, so requiring it here would close a require cycle through this module.

const { Lifetime, scopedView } = require('../../engine/context/run-scope-gates.js');

const MISMATCH = 'managed-create-request-mismatch';
const CREATE_SET_FACET = 'managedCreateSet';

// The scope of one create set (runWithManagedCreateSet's `set`, checked as `who` checks it; `fnOk`: its operation's check).
function openCreateSet(set, who, fnOk, parseBatch) {
  if (!set || typeof set.classify !== 'function' || !Array.isArray(set.entries) || set.entries.length === 0) throw new TypeError(`${who} needs the set's entries and its classifier`);
  if (!fnOk) throw new TypeError(`${who} needs the operation to run`);
  const batch = set.batch === undefined || set.batch === null ? null : parseBatch(set.batch);
  const entries = new Map();
  for (const e of set.entries) {
    if (!e || typeof e.token !== 'string' || entries.has(e.token)) throw new TypeError(`${who} entries are distinct { token, epoch }`);
    entries.set(e.token, { token: e.token, epoch: e.epoch === undefined ? null : e.epoch });
  }
  return {
    store: set.store || null, entries, classify: set.classify, deleteCode: set.deleteCode || MISMATCH, label: set.label || 'create set', batch,
    sent: new Set(), facts: [], errors: [], handles: [], closed: false,
  };
}

// Close the set once its operation has settled (a later request of it is refused unsent). A request dispatched and never
// answered by then may still be applied: an unknown fact, never silence a later check could read as success.
function closeCreateSet(scope) {
  const open = !scope.closed;
  scope.closed = true;
  if (open) for (const pending of scope.handles) scope.facts.push(...pending());
  return { localError: scope.errors[0] || null, facts: scope.facts.slice() };
}

// runWithManagedCreateSet's explicit form, `set` without `fn`: `facets` for a run's view (scopedClient), whose every request
// is screened in this set, and `end()` when the operation settles, even by throw: closes it, answers `{ localError, facts }`.
function createSetFacets(set, parseBatch) {
  const scope = Lifetime.open(openCreateSet(set, 'managedCreateSetFacets', true, parseBatch));
  return Object.freeze({ facets: Object.freeze({ [CREATE_SET_FACET]: scope }), end: () => { Lifetime.end(scope); return closeCreateSet(scope); } });
}

// runWithManagedCreateSet over a view (managed-create-transport.js withManagedCreateSetView): `fn(view)` runs in the set, and
// `view(target)` (run-scope-gates.js scopedView: a client, or an SDK whose every derived SDK keeps it; a view of another run's
// view keeps that run's scope too) sends inside it. Answers as runWithManagedCreateSet does; the set closes when `fn` settles,
// so a request sent later through the view is refused unsent.
async function createSetView(set, fn, parseBatch) {
  if (typeof fn !== 'function') openCreateSet(set, 'withManagedCreateSetView', false, parseBatch);
  const run = createSetFacets(set, parseBatch);
  let value;
  let error = null;
  try {
    // No receiver, as the ambient set's `als.run` gives none.
    value = await Reflect.apply(fn, null, [(target) => scopedView(target, run.facets)]);
  } catch (e) {
    error = e;
  }
  return { value, error, ...run.end() };
}

module.exports = { MISMATCH, CREATE_SET_FACET, openCreateSet, closeCreateSet, createSetFacets, createSetView };
