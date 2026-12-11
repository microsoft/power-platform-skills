'use strict';
// Preloaded (`--require`) into a spawned command line, or required by an in-process test: a getter that throws on Object.prototype
// for each name a write root's per-send identity travels under (engine/gates/write-root.js `pending`, the evidence's `offers` and
// `take`, an attempt record's `offer`). A read route (the download, the teardown plan) is made with ordinary option objects, so
// were any of its parts to look one of these names up on an object that does not own it, the run would fail on this throw: the
// route is proved inert to the identity only if it plans, prints and sends exactly as it does without this preload.
// The identity itself is made with `Object.freeze(Object.create(null))` in the gate run (engine/gates/gate-run.js, an admission's
// `offer`), and only in a run the write root gave its slot. So `Object.create` and `Object.freeze` are planted too: a call of
// either made straight from the gate run or its final leave (engine/gates/final-leave.js) for a token — a prototype of null, or
// a keyless object of none — throws. Neither file makes any such object for anything else, so on a read route neither fires.
const NAMES = Object.freeze(['pending', 'offers', 'take', 'offer']);
const MINTING = /[\\/]engine[\\/]gates[\\/](?:gate-run|final-leave)\.js:\d+/;

// Whether the caller of the planted builtin (three frames up: this function, the planted builtin, then its caller) is in one of
// the two files that mint the identity. The trace is cut short to those frames so the check costs little on hot paths.
function calledFromMinting() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 3;
  const stack = String(new Error().stack).split('\n');
  Error.stackTraceLimit = limit;
  return MINTING.test(stack[3] || '');
}

function plant() {
  for (const name of NAMES) {
    Object.defineProperty(Object.prototype, name, { configurable: true, get() { throw new Error(`an inherited ${name} was read`); } });
  }
  const { create, freeze } = Object;
  Object.create = function plantedCreate(proto, ...rest) {
    if (proto === null && rest.length === 0 && calledFromMinting()) throw new Error('a send identity was made on a read route');
    return Reflect.apply(create, this, [proto, ...rest]);
  };
  Object.freeze = function plantedFreeze(value) {
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === null && Reflect.ownKeys(value).length === 0 && calledFromMinting()) {
      throw new Error('a send identity was made on a read route');
    }
    return Reflect.apply(freeze, this, [value]);
  };
  return () => {
    for (const name of NAMES) delete Object.prototype[name];
    Object.create = create;
    Object.freeze = freeze;
  };
}

if (require.main !== module && process.env.INHERITED_SEND_NAMES === '1') plant();

module.exports = { plant, NAMES };
