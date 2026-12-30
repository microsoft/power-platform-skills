'use strict';
// The two late sends a build attempt is granted after `sending` (host/managed-epoch-hold.js GRANTED), read from the request that would leave, never
// from its caller. A match only adds the grant to the window's fence: the store still decides under its lease (phase, epoch, group, witness, row or solution).
//   - activation: a window its owner armed while open (build-dispatch.js); the admitted `state` effect of its attempt still dispatching
//     under its own mark (effect-handle.js `admission.own`), sent as a PATCH of its row with If-Match = its version;
//   - membership: a live membership scope over the window (its facet in the request's lineage, minted for this run and attempt); an
//     unbatched POST of AddSolutionComponent whose ComponentId is one of the scope's ids, AddRequiredComponents exactly false (true pulls rows it never made).
const L = require('../context/scope-lineage.js');
const P = require('./publish-request.js');
const { normalizeGuid } = require('../contract/canonical.js');

const headerOf = (h, name) => { const k = Object.keys(h || {}).find((n) => n.toLowerCase() === name); return k === undefined ? undefined : h[k]; };
const jsonOf = (text) => { try { return Object(typeof text === 'string' ? JSON.parse(text) : null); } catch { return {}; } };
// `/api/data/v9.2/workflows(5d3c...)` -> its row; an alternate key or a path past the parentheses is not one row's PATCH.
const WORKFLOW = /\/workflows\(([^)]*)\)$/i;
/** The grants of one run: `owner` its private identity, `currentAttempt()` its attempt, `windows` its live windows. */
function createEpochGrants({ owner, currentAttempt, windows }) {
  const [of, armed, memberships] = [new WeakMap(), new WeakSet(), new WeakMap()]; // handle -> window; armed windows; scope key -> terms
  const windowOf = (handle, what) => { const w = of.get(handle); if (w && windows.has(w)) return w; throw new TypeError(`${what}: an unended window of this run is required`); };
  const grantOf = (w, { lineage, method, own, conn }, o) => {
    const [path, m] = [P.pathOf(o.url) || '', memberships.get(L.lineageFacets(lineage).membershipGrant)];
    if (m && m.w === w && method === 'POST' && /\/AddSolutionComponent$/i.test(path)) {
      const { ComponentId, SolutionUniqueName: solution, AddRequiredComponents: required } = jsonOf(P.textOf(o.body)), componentId = normalizeGuid(ComponentId);
      return m.ids.has(componentId) && required === false && typeof solution === 'string' && solution ? { kind: 'membership', componentId, solution, live: m.live } : null;
    }
    const e = armed.has(w) && method === 'PATCH' && own ? own.effect : null;
    const [now, row, rowId] = [e ? conn.gate.effectRecord(own.token) : null, WORKFLOW.exec(path), e ? normalizeGuid(e.rowId) : ''];
    if (!now || now.state !== 'dispatching' || now.dispatchToken !== own.dispatchToken || e.effect !== 'state' || e.attemptToken !== w.token
      || typeof e.expectedVersion !== 'string' || !e.expectedVersion || !row || !rowId || normalizeGuid(row[1]) !== rowId
      || headerOf(o.headers, 'if-match') !== e.expectedVersion) return null;
    // Armed and unended are read here: the match and the store's hold of it run in one synchronous turn (final-leave.js heldLeave).
    return { kind: 'activation', rowId, live: () => true };
  };
  return {
    /** The fence of window `w` for the request `o` of `admission`: `w.fence`, or a frozen copy carrying its grant. */
    fenceOf(w, admission, o) { const g = Number.isSafeInteger(w.epoch) ? grantOf(w, admission, o) : null; return g ? Object.freeze({ ...w.fence, grant: Object.freeze(g) }) : w.fence; },
    own(w, handle) { of.set(handle, w); return handle; },
    methods: {
      /** Arm the window `handle` for its attempt's activation; answers the revoke. */
      armActivation(handle) { const w = windowOf(handle, 'armActivation'); armed.add(w); return () => { armed.delete(w); }; },
      /** A lineage handle for a membership scope over `handle`: live while `live()` is (its lineage holds it to the attempt, and the match to an unended window). */
      membershipGrant(handle, { ids, live } = {}) {
        const [attempt, w, key] = [currentAttempt(), windowOf(handle, 'membershipGrant'), Object.freeze({})];
        if (!Array.isArray(ids) || typeof live !== 'function') throw new TypeError('membershipGrant: the ids and the scope\'s liveness are required');
        memberships.set(key, { w, ids: new Set(ids.map(normalizeGuid).filter(Boolean)), live });
        return L.mintHandle(owner, 'membershipGrant', key, attempt);
      },
    },
  };
}
module.exports = { createEpochGrants };
