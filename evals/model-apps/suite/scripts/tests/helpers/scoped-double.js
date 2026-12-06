'use strict';
// A test double put on a shared global (Node's global agent's createConnection, an export of host/dataverse-auth.js) for as long as one
// scope is open. Scopes can overlap — a run left pending beside another, a build route beside an engine answer — and end in either order,
// so a plain save-and-put-back is wrong both ways: the first to end would put back the original under a scope still open (its guard
// gone, a send let through to the network), and the last to end would put back a double that has already ended.
//
// So each double is live only while its scope is open; once ended it passes every call on to what it replaced. Release puts back only a
// double that is still this scope's (another may have been put over it since), and puts back the nearest one beneath that is still live,
// so once every scope has ended the global is exactly what it was before the first.

// Every double made here, with its liveness and what it replaced: release walks past the ended ones.
const DOUBLES = new WeakMap();

function nearestLive(fn) {
  let next = fn;
  while (DOUBLES.has(next) && !DOUBLES.get(next).own.live) next = DOUBLES.get(next).previous;
  return next;
}

/**
 * @param {object} target  the object whose member is replaced
 * @param {string} key     the member
 * @param {(previous: Function) => Function} makeLive  what the double does while its scope is open; it is handed what it replaced, for
 *   calls it does not answer itself
 * @returns {{ double: Function, release: () => void }}
 */
function installDouble(target, key, makeLive) {
  const previous = target[key];
  const own = { live: true };
  const live = makeLive(previous);
  const double = function scopedDouble(...args) {
    return Reflect.apply(own.live ? live : previous, this, args);
  };
  DOUBLES.set(double, { own, previous });
  target[key] = double;
  return {
    double,
    release() {
      if (!own.live) return;
      own.live = false;
      if (target[key] === double) target[key] = nearestLive(previous);
    },
  };
}

module.exports = { installDouble };
