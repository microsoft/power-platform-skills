'use strict';
// The operations of the terminal authority (build-ports.js `createTerminalAuthority`). Every create the authority runs is one
// operation, minted when it is called: an opaque, frozen identity carrying its kind of operation, the mode the authority fixed for
// its lease, the parent it is bound to and its own snapshot of the descriptor. The authority pairs the operation with the opener
// and the continuation it hands the driver; a driver acts only for that operation and only with those functions.
//
// Why a snapshot and not the descriptor: the caller's descriptor may be changed while its work runs. Read once, here, every field
// the operation carries is the one that was checked — nothing reads the caller's object again. Only its own data fields are read:
// an inherited field is not the descriptor's, and a getter (anywhere in it) is refused unrun, since reading it would run its code.
//
// Why pairing by identity: two operations on the same row (same kind and key) are still two operations, and a callback saved from
// one must not run twice, run after its operation ended, or act for the other — even when every field of the two is equal. So a
// driver is entered only with an operation the authority minted, while it is live and not yet entered, in the mode it was minted
// for and with exactly the functions it was paired with; each paired function runs once, while its operation is live. Every
// refusal here sends nothing and spends nothing, so it is marked as one that sent nothing (edit-writer.js `unsent`).

const { unsent } = require('./edit-writer.js');
const { clonePlain } = require('../support/clone.js');

// The terminal authority's codes for the same two refusals (build-ports.js `TERMINAL_CODES.REFUSED` and `.LEASE`); that module
// requires this one, so they are named here rather than read from it.
const REFUSED = 'continuation-refused';
const LEASE = 'lease-finished';

// The fields each kind of operation owns: a create's descriptor (creates-passthrough.js `creates.run`), an exact edit's target.
const SHAPES = Object.freeze({ create: Object.freeze(['kind', 'key', 'identity', 'childKeys']), 'exact-edit': Object.freeze(['kind', 'key', 'id']) });
const ROLES = Object.freeze(['opener', 'continuation']);

// Identity brands. An object is an operation, or a lease's parent token, only when this module stamped it at mint with a private
// field of the brand's class: a forged one carrying its own `enter`, a copy, a Proxy around one or an object derived from one has
// no such field, and asking (`#value in o`) reads and calls nothing of the object's. The stamp lives on the minted object itself —
// a fresh object of this module's, stamped before it is frozen — not in a module-level table, so nothing is kept between the
// callers of one engine. (The base constructor returns its argument, so the subclass's field is added to that object.)
class Stamped {
  constructor(target) {
    return target;
  }
}
const brand = () => class extends Stamped {
  #value;
  constructor(target, value) {
    super(target);
    this.#value = value;
  }
  static of(o) {
    return o !== null && typeof o === 'object' && #value in o ? o.#value : undefined;
  }
};
// An operation's entry, read only by `enterOperation` and `operationLive`; a parent token's lease liveness, read by `isLeaseParent`.
const OPERATION = brand();
const PARENT = brand();
const stamp = (Brand, target, value) => Object.freeze(new Brand(target, value));

function refusal(code, message) {
  const e = new Error(message);
  e.code = code;
  return unsent(e);
}
const refused = (what) => refusal(REFUSED, `${what} was refused unsent: it is not the operation's own`);

// Plain data only, owned and frozen all the way down: support/clone.js walks own data properties alone, runs no accessor (one is
// refused), refuses a function, symbol, BigInt, undefined or class instance, a cycle and nesting past its depth bound, and uses no
// host global (the engine runs in a bare realm, so structuredClone is not used). A Proxy cannot be told from its target in plain
// JavaScript, so one is read through its traps into this owned copy; nothing reads it again. Any failure is the authority's typed
// refusal, marked as having sent nothing: it happens before the create is entered, so a family must be able to tell it from a send
// whose outcome is unknown.
function snapshot(shape, desc) {
  const out = {};
  try {
    for (const name of shape) {
      const own = desc !== null && typeof desc === 'object' ? Object.getOwnPropertyDescriptor(desc, name) : undefined;
      if (own === undefined) continue;
      if (!('value' in own)) throw new TypeError(`its ${name} is an accessor`);
      if (own.value === undefined) continue;
      out[name] = clonePlain(own.value, { freeze: true });
    }
  } catch (error) {
    throw Object.assign(refusal(REFUSED, 'an operation\'s descriptor was refused unsent: it is not plain data of its own'), { cause: error });
  }
  return Object.freeze(out);
}

/**
 * Mints one operation: answers the operation, for the driver, and its `pair`, for the authority alone. Its state lives in this
 * call's closure, reached only through the operation's own stamp (`OPERATION` above). `alive` answers whether the authority's own
 * record of the call is still open (closed in the call's `finally`): an operation is live only while its lease is ready and its
 * call has not ended. A descriptor that is not plain data of its own is refused (`snapshot` above).
 *
 * @param {{operation: 'create'|'exact-edit', mode: string, lease: {ready: () => boolean}, parent: object, desc: object,
 *   alive: () => boolean}} parts
 * @returns {{op: Readonly<{operation: string, mode: string, parent: object, desc: Readonly<object>}>,
 *   pair: (role: 'opener'|'continuation', fn: Function) => Function}}
 */
function mintOperation({ operation, mode, lease, parent, desc, alive } = {}) {
  const shape = Object.prototype.hasOwnProperty.call(SHAPES, operation) ? SHAPES[operation] : null;
  if (!shape || typeof mode !== 'string' || !lease || typeof lease.ready !== 'function' || parent === null || typeof parent !== 'object' || typeof alive !== 'function') {
    throw new TypeError('mintOperation: an operation kind, a mode, a lease, a parent and its liveness are required');
  }
  let entered = false;
  const paired = new Map();
  const live = () => lease.ready() && alive();

  // A driver's entry: answers the operation, entered, when it is live, not yet entered, minted in the driver's mode, and each
  // function the driver names is the one paired with it in that role. Otherwise throws, and nothing is spent: neither the
  // operation nor any function handed with it.
  function enter(expected) {
    if (!lease.ready()) throw refusal(LEASE, 'an operation was refused unsent: its lease is not ready');
    if (!alive() || entered || mode !== expected.mode) throw refused('an operation');
    for (const role of ROLES) {
      if (role in expected && paired.get(role) !== expected[role]) throw refused(`an operation's ${role}`);
    }
    entered = true;
    return op;
  }

  // Pairs `fn` as the opener or the continuation, once per role and before the operation is entered. Answers the paired
  // function — the one the driver must be handed — which runs `fn` at most once and only while the operation is live.
  function pair(role, fn) {
    if (entered || !ROLES.includes(role) || paired.has(role) || typeof fn !== 'function') {
      throw new TypeError('pair: an operation not yet entered, a role not yet paired and a function are required');
    }
    let used = false;
    const once = (...args) => {
      if (used || !live()) return Promise.reject(refused(`the operation's ${role}`));
      used = true;
      return fn(...args);
    };
    paired.set(role, once);
    return once;
  }

  const op = stamp(OPERATION, { operation, mode, parent, desc: snapshot(shape, desc) }, { enter, live });
  return { op, pair };
}

// A plain create's parent, minted by the authority (engine/gates/build-ports.js) for each create of a terminal lease: a frozen
// object with no members and no prototype, so a family-supplied member handed an operation reaches nothing through its parent.
// It is stamped with its lease's liveness, which the root fixes and no family names (engine/build/apply-lease-ports.js
// TERMINAL_MEMBERS): the lease's configuration opener (scripts/host/build-create-drivers.js) knows a token as one of its own by
// that liveness and resolves it to its bound view. A fresh token per call: one per lease would need a table keyed by the lease.

/** A parent token of `lease` (`{ready}`). */
const leaseParent = (lease) => stamp(PARENT, Object.create(null), lease.ready);

/** Whether `from` is a parent token of a lease whose liveness is `ready`. */
const isLeaseParent = (from, ready) => typeof ready === 'function' && PARENT.of(from) === ready;

/**
 * A driver's entry into `op` (see `enter` above), refused when `op` is not an operation this module minted.
 *
 * @param {object} op
 * @param {{mode: string, opener?: Function, continuation?: Function}} expected
 */
function enterOperation(op, expected) {
  const entry = OPERATION.of(op);
  if (!entry) throw refused('an operation');
  return entry.enter(expected);
}

/** Whether `op` is an operation this module minted that is still live (its lease ready, its call not ended). */
const operationLive = (op) => {
  const entry = OPERATION.of(op);
  return Boolean(entry) && entry.live();
};

module.exports = { mintOperation, enterOperation, operationLive, leaseParent, isLeaseParent };
