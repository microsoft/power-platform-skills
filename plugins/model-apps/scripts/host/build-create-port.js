'use strict';
// A lease's view and chart creation port, `runCreate({kind, key, id}, work)`: the one caller of the root's create pin (build-dry-opener.js
// `pinFor`). The stable create outside it reserved the row and its id; this port mints nothing and decides no outcome. Nothing is made at
// the lease's mint: each call opens one fresh create scope (engine/gates/create-run.js) beneath the lease's view, whose pins are its own
// and released when it closes, and lends `work` two steps bound to the target, in order: `materialised({kind, id, artifact})` pins the
// draft (local draft, then its body, then the pin) and only its success arms `pushArtifact(kind, id)`, sent once through the child's own
// provision SDK — the workspace, language and headers the draft was read over, never the lease's SDK or the solution's; a fresh view's in its
// apply's refusal witness (`witness`, engine/gates/view-create-refusal.js). Another row, a push not armed, a second push or a step after
// `work` settled is refused unsent; on exit the started steps are awaited and the child is sealed (drained, then closed). `work`'s answer
// or failure passes unchanged: one after the push started stays unknown, never retried.

const { normalizeGuid } = require('../../engine/contract/reconcile-common.js');
const { TERMINAL_CODES } = require('../../engine/gates/build-ports.js');

const KINDS = Object.freeze(['view', 'chart']);
// Marked as a refusal that sent nothing, as build-create-drivers.js marks its own.
const SENT_NOTHING = Symbol.for('power-platform-skills.gate-refusal');
const fail = (code, why) => Object.assign(new Error(why), { code });
const refused = (why) => Object.defineProperty(fail(TERMINAL_CODES.REFUSED, `the view or chart create was refused unsent: ${why}`), SENT_NOTHING, { value: Object.freeze({ sentBefore: 0 }) });
// Read as own data only, so a getter or an inherited member of what the caller hands is never run.
const own = (o, k) => { const d = o !== null && typeof o === 'object' ? Object.getOwnPropertyDescriptor(o, k) : undefined; return d && 'value' in d ? d.value : undefined; };
// A step's synchronous throw becomes its rejection, so a caller sees every refusal the same way.
const settle = (fn) => { try { return Promise.resolve(fn()); } catch (error) { return Promise.reject(error); } };

/** @returns {(target: {kind: 'view'|'chart', key: string, id: string}, work: (face: {materialised: Function, pushArtifact: Function}) => Promise<unknown>) => Promise<unknown>} */
function createViewChartPort({ view, run, ready, store, pin, provisionOf, witness = null } = {}) {
  const { createRun, seal } = run !== null && typeof run === 'object' ? run : {};
  if (typeof createRun !== 'function' || typeof seal !== 'function' || !view || typeof view.withScope !== 'function' || typeof ready !== 'function'
    || typeof store !== 'function' || typeof pin !== 'function' || typeof provisionOf !== 'function') {
    throw new TypeError('createViewChartPort: the run, the lease\'s view and liveness, the latched store, the pin and the child\'s workspace are required');
  }
  // Every row admitted, for the lease's life: called again (inside `work`, after it, or after a refusal unsent) it is refused, never a second create; a retry is the next lease's.
  const reserved = new Set();
  return Object.freeze((target, work) => settle(() => {
    // The lease, then the store, before anything of the caller's is read: with no store the run's hook pins nothing, whatever the
    // build's eligibility, so a create is refused here rather than sent unpinned.
    if (!ready()) throw fail(TERMINAL_CODES.LEASE, 'the lease that made this creation port is not ready');
    if (!store()) throw fail(TERMINAL_CODES.STORE_MISSING, 'the view or chart create was refused: the managed binding store is not latched');
    const [kind, key, id] = ['kind', 'key', 'id'].map((k) => own(target, k));
    const guid = typeof id === 'string' ? normalizeGuid(id) : null;
    if (!KINDS.includes(kind) || typeof key !== 'string' || key === '' || !guid) throw refused('the target is not a view or chart with a key and a row id');
    if (typeof work !== 'function') throw new TypeError('runCreate: work is a function');
    if (reserved.has(`${kind}|${guid}`)) throw refused(`the ${kind} ${guid} was already created through this lease`);
    reserved.add(`${kind}|${guid}`);
    return view.withScope(Reflect.apply(createRun, run, []), async (child) => {
      let [ended, state, witnessing] = [false, 'idle', null];
      const started = new Set();
      // Observed here as well as by its caller, so a refused step its caller never awaited is no unhandled rejection that ends the build.
      const step = (fn) => { const p = settle(fn); p.catch(() => {}); started.add(p); return p; };
      const admit = (k, i, what) => {
        if (ended) throw refused('its create has ended');
        if (!ready()) throw fail(TERMINAL_CODES.LEASE, 'the lease that made this creation port is not ready');
        if (k !== kind || typeof i !== 'string' || normalizeGuid(i) !== guid) throw refused(`the ${what} is not this create's row`);
      };
      const face = Object.freeze({
        materialised: (draft) => step(() => {
          admit(own(draft, 'kind'), own(draft, 'id'), 'draft');
          if (state !== 'idle') throw refused('its draft was already materialised');
          state = 'pinning';
          const artifact = own(draft, 'artifact');
          return settle(() => pin(child, { kind, id, artifact })).then((want) => {
            witnessing = typeof witness === 'function' ? witness(kind, guid, artifact, want) : null;
            state = 'armed';
          }, (error) => { state = 'failed'; throw error; });
        }),
        // Pushed in the turn it was admitted: nothing is awaited between the checks and the push they let through.
        pushArtifact: (k, i) => step(() => {
          admit(k, i, 'push');
          if (state !== 'armed') throw refused(state === 'pushed' ? 'it was already pushed' : 'its draft is not pinned');
          state = 'pushed';
          return witnessing ? witnessing.push(child, (rc) => provisionOf(rc).pushArtifact(kind, id)) : provisionOf(child).pushArtifact(kind, id);
        }),
      });
      try {
        return await Reflect.apply(work, undefined, [face]);
      } finally {
        ended = true;
        await Promise.allSettled([...started]);
        await Reflect.apply(seal, run, [child]);
      }
    });
  }));
}

module.exports = { createViewChartPort };
