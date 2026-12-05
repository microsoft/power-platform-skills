'use strict';
// The engine body's protected configuration creates (scripts/host/configuration-build.js, configuration-artifacts.js applyCreate): loaded
// only on the engine route, never by an ambient build or a standalone writer, and it requires nothing, so loading it reaches no host
// module, engine gate or I/O. It keeps no table of its own: createBodyCreates makes one for its caller.

// The authority answers a protected operation as `{result, settled}` (engine/gates/build-ports.js): `result` is the driver's own
// answer, `{outcome: 'created' | 'updated', id, childIds, result}` (configuration-protected.js), `settled` its one push as the
// edit writer saw it, 'done' | 'nothing' | 'unknown'. The family is handed the driver's answer itself, never nested in the
// envelope, and only for a push known done: an unpushed or unknown push never reads as created or updated.
function familyAnswer(answer) {
  const result = answer !== null && typeof answer === 'object' ? answer.result : undefined;
  const settled = answer !== null && typeof answer === 'object' ? answer.settled : undefined;
  if (settled === 'done' && result !== null && typeof result === 'object') return result;
  throw Object.assign(new Error(`the protected operation's push was not known done (${String(settled)})`), { code: 'create-outcome-unknown', settled });
}

// The terminal's own refusal code (engine/gates/build-ports.js TERMINAL_CODES.REFUSED), spelled here so this module stays free of
// the gate, with the gate's marker that nothing was sent (engine/gates/refusal-count.js): a refusal here precedes every send.
const REFUSED = 'continuation-refused';
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const refusal = (message) => Object.defineProperty(Object.assign(new Error(message), { code: REFUSED }), GATE_REFUSAL, { value: Object.freeze({ sentBefore: 0 }) });
// An own data member's value, or undefined: no getter is run to obtain one.
const dataOf = (o, k) => { const d = o !== null && typeof o === 'object' ? Object.getOwnPropertyDescriptor(o, k) : undefined; return d && 'value' in d ? d.value : undefined; };

// The family's work as the terminal runs it: only with the terminal's own grant and a writer whose `push` is an own callable data
// member, handed on exactly as given; anything else is refused before the work runs, so no row is staged and nothing is pushed
// (the writer itself checks its receiver, lease, set and grant when it pushes). The work never reaches the ambient push this way.
const checkedWork = (work) => async (ids, grant, writer) => {
  if (grant === null || typeof grant !== 'object' || typeof dataOf(writer, 'push') !== 'function') throw refusal('a protected create was handed no grant or no writer: refused before its work ran');
  return work(ids, grant, writer);
};

/**
 * One table of the configuration contexts a build body runs as protected bodies, each with its creation adapter: private to the
 * table, so nothing on the context leads to it, and bound once, when the runtime is made. The table is made by whoever holds it
 * (the library binding keeps one for its process), never kept by this module, so two engines never share one.
 *
 * @returns {Readonly<{bindBodyCreates: Function, bodyCreatesOf: Function}>}
 */
function createBodyCreates() {
  const bodies = new WeakMap();

  /**
   * Bind the protected body's creation adapter for `ctx`: each create calls the lease's creation entrance (`creates.run`, taken once
   * with its receiver) exactly once with the create's own descriptor and the checked work, and answers the protected driver's own
   * answer (familyAnswer). Without an entrance the context is still bound, to an adapter that refuses every create unsent: a
   * protected body never falls back to another port.
   *
   * @param {object} ctx - the runtime's configuration context
   * @param {{run: Function}|undefined} creates - the lease's carried creation entrance (configuration-build.js carriedConfiguration)
   */
  function bindBodyCreates(ctx, creates) {
    if (bodies.has(ctx)) throw new TypeError('a configuration context\'s protected creation adapter is bound once');
    const run = dataOf(creates, 'run');
    bodies.set(ctx, Object.freeze({
      run: typeof run === 'function'
        ? async (desc, work) => familyAnswer(await Reflect.apply(run, creates, [desc, checkedWork(work)]))
        : async () => { throw refusal('a protected create was refused unsent: the build body was handed no creation entrance'); },
    }));
  }

  // The adapter bound for `ctx`, or null for a context that is no protected body (configuration-artifacts.js applyCreate then takes
  // its own port, as before).
  const bodyCreatesOf = (ctx) => bodies.get(ctx) || null;

  return Object.freeze({ bindBodyCreates, bodyCreatesOf });
}

module.exports = { familyAnswer, createBodyCreates };
