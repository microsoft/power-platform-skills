'use strict';

// What declared-dashboard work is handed in place of the gate's child. A selection of a dashboard workspace scope runs its
// permit's and its receipt's work as `work(facet)`, one argument: the facet is the selection's own registered workspace forked
// over that child's transport (so every piece of it is bound to the run's Dataverse receiver under the scope's permit or receipt,
// while its files, language and solution header stay the workspace's), narrowed to that operation's methods for one dashboard
// row. Neither the child, nor an SDK, nor a dry create, nor a selection is reachable from it.
// - permit: {fetchArtifact, publishArtifact}; receipt: {pushArtifact}. Each takes exactly ('dashboard', row) and forwards the
//   fixed row, with no options, to that workspace, answering what it answers.
// - Lifetime: the lease's own refusal (finishing, finished, the root's end) first, then the selection, the lease's liveness and
//   the callback's own life, checked before the callback and again in every method before its arguments or the SDK are touched;
//   a method is revoked once the callback returns, throws or settles.
// - One declared-dashboard callback per lease at a time: binding alone cannot tell one selection's live facet called from another
//   one's callback for the same row, so an overlapping or nested callback is refused before its facet exists (never queued, never
//   displacing the first). An ordinary publish has no workspace and never comes here.

const { dashboardKey } = require('../gates/publication-answers.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

const DASHBOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const METHODS = Object.freeze({ permit: Object.freeze(['fetchArtifact', 'publishArtifact']), receipt: Object.freeze(['pushArtifact']) });
// Each method as the forked child offers and answers it, by static name: fetchArtifact is a read, taken from the child's session family
// (support/sdk-families.js) where the SDK places it; publishArtifact and pushArtifact are writes, by name on the child as before.
const OFFERS = Object.freeze({
  fetchArtifact: (ws) => typeof familiesOf(ws).session.fetchArtifact === 'function',
  publishArtifact: (ws) => typeof ws.publishArtifact === 'function',
  pushArtifact: (ws) => typeof ws.pushArtifact === 'function',
});
const CALLS = Object.freeze({
  fetchArtifact: (ws, row) => familiesOf(ws).session.fetchArtifact('dashboard', row),
  publishArtifact: (ws, row) => ws.publishArtifact('dashboard', row),
  pushArtifact: (ws, row) => ws.pushArtifact('dashboard', row),
});
// A receipt's row as the dispatch read it: only a frozen descriptor's own data property (a Proxy's too) reads the same twice.
const rootOf = (d) => { const p = d !== null && typeof d === 'object' && Object.isFrozen(d) ? Object.getOwnPropertyDescriptor(d, 'rootId') : undefined; return p && typeof p.value === 'string' ? dashboardKey(p.value) : null; };

/**
 * The declared-dashboard runner of one lease: (entry, name, args, work, send) where `send(args, adapter)` is the selection's own
 * dispatch (its permit or receipt), which calls `adapter(child)` in its scope.
 * @param {{forkOf?: Function|null, closed: () => Error|null, live: () => boolean, active: (entry: object) => boolean,
 *   ingress: (args: *) => Error|null, refused: (why: string) => Error, notComposed: (why: string) => Error}} parts
 */
function createDeclaredDashboard({ forkOf, closed, live, active, ingress, refused, notComposed }) {
  let busy = false;
  const check = (entry, open) => closed() || (open() && active(entry) && live() === true ? null : refused('its workspace scope, its lease or its work has ended'));
  function adapter(entry, name, row, child, work, given) {
    let open = true;
    const stop = check(entry, () => open) || (busy ? refused('another declared dashboard\'s work is running in this lease') : null)
      || (name === 'receipt' && rootOf(given) !== row ? refused('a declared dashboard\'s receipt is for its scope\'s create target') : null);
    if (stop) throw stop;
    let ws = null;
    try { ws = typeof forkOf === 'function' ? forkOf(child, entry.workspace) : null; } catch { ws = null; }
    if (ws === null || typeof ws !== 'object' || METHODS[name].some((m) => !OFFERS[m](ws))) throw notComposed(`the selected workspace has no ${METHODS[name].join(' or ')} over this scope`);
    busy = true;
    const end = () => { open = false; busy = false; };
    const method = (m) => (...given) => {
      const why = check(entry, () => open);
      if (why) return Promise.reject(why);
      if (given.length !== 2 || given[0] !== 'dashboard' || dashboardKey(given[1]) !== row) return Promise.reject(refused(`${m} is for the dashboard row this work was opened for, as ('dashboard', id)`));
      try { return CALLS[m](ws, row); } catch (error) { return Promise.reject(error); }
    };
    const facet = Object.freeze(Object.fromEntries(METHODS[name].map((m) => [m, method(m)])));
    let out;
    try { out = work(facet); } catch (error) { end(); throw error; }
    // Settled by the promise's own internal state, never its (overridable) `then`: anything else ends the work as it returns.
    try { return Promise.prototype.then.call(out, (value) => { end(); return value; }, (error) => { end(); throw error; }); } catch { end(); return out; }
  }
  // A refusal, or the work's own synchronous throw, is the face's rejection, as its other refusals are.
  const run = (send, args, entry, name, row, work) => { try { return send(args, (child) => adapter(entry, name, row, child, work, args)); } catch (error) { return Promise.reject(error); } };
  return function declared(entry, name, args, work, send) {
    if (name === 'receipt') {
      // The descriptor goes to the dispatch as it was given (its identity is what a keyed receipt matches); the row pushed is the
      // scope's declared create target, and the descriptor's own root must be that row: a receipt is for that one create.
      if (entry.scope.target === undefined) return Promise.reject(refused('a declared dashboard\'s receipt is for its scope\'s create target'));
      const row = dashboardKey(entry.scope.target);
      return run(send, args, entry, name, row, work);
    }
    // The lease and the caller's own `role` first, as the dispatch's permit checks them, then the selection, then the arguments,
    // each read once; the dispatch is handed this frozen copy, so the scope it screens is the row the facet publishes.
    const stop = ingress(args) || (active(entry) ? null : refused('its workspace scope has ended'));
    if (stop) return Promise.reject(stop);
    const { token, scope, onDispatch, onWithheld, onRefused } = args || {};
    const type = scope !== null && typeof scope === 'object' ? scope.type : undefined;
    const row = type === 'dashboard' ? dashboardKey(scope.id) : '';
    if (!DASHBOARD_ID.test(row) || (entry.scope.target !== undefined && row !== dashboardKey(entry.scope.target))) {
      return Promise.reject(refused('a declared dashboard is published under its own dashboard scope, for the row its scope declares'));
    }
    const fixed = Object.freeze({ token, scope: Object.freeze({ type: 'dashboard', id: row }), onDispatch, onWithheld, onRefused });
    return run(send, fixed, entry, name, row, work);
  };
}

module.exports = { createDeclaredDashboard };
