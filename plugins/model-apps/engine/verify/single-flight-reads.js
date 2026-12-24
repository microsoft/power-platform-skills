'use strict';
// The record read a verify reader sends, with each table's first read single-flighted (engine/verify/verify-reader.js). Pure.
const { lazyFunctions, lazyExport, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them

// The SDK resolves a table's EntitySetName with one metadata GET before the table's first record read, and
// remembers only the ANSWER - so reads of one table that start together each ask for it. Verify's checks
// overlap, and many of them read the same table (every view reads `savedquery`, every persona `role`), so
// the first read of each table goes by itself and the others start when its answer is cached: the same
// requests as when the checks ran one after another, not one extra per overlapping read.
//
// A first read that FAILS cached nothing, so the next waiting read becomes the first and the failure is
// never shared - each check still reports the outcome of its own read.
//
// This is ONE READER'S CAPABILITY, not a wrapper: the SDK is left as it is. The record read is taken from the SDK's records family
// (support/sdk-families.js) ONCE, by an ordinary lookup, when the reader is made - so a read the family holds out of sight (inherited,
// not enumerable, answered by a Proxy's `get`, or fenced by a lease) is found as the family itself finds it - and every query this
// sends calls that one function on the family it came from. Replacing the read or the SDK's family map later does not retarget it.
// The scheduler's state lives in this closure: one per reader, never shared across readers or sessions.
/**
 * The single-flighted record read over `sdk`'s records family, or undefined when the SDK holds no record read (no scheduler: the
 * reader's own fallbacks and errors stand).
 * @param {object} sdk
 * @returns {((set: string, query?: object) => Promise<*>)|undefined}
 */
function singleFlightFirstReads(sdk) {
  if (!sdk) return undefined;
  const records = familiesOf(sdk).records;
  const query = records.queryRecords;
  if (typeof query !== 'function') return undefined;
  // Called on the family it was read from, as the SDK's own call would be.
  const send = (set, options) => Reflect.apply(query, records, [set, options]);
  const cached = new Set();
  const firstReads = new Map();
  return async function queryRecords(set, options) {
    const table = String(set);
    while (!cached.has(table)) {
      const inFlight = firstReads.get(table);
      if (!inFlight) {
        const read = send(set, options);
        firstReads.set(table, Promise.resolve(read).then(() => { cached.add(table); }, () => {}).then(() => { firstReads.delete(table); }));
        return read;
      }
      await inFlight;
    }
    return send(set, options);
  };
}

// Handed out through a getter that loads the selector it takes lazily when a caller takes it, so its first call loads nothing
// (engine/support/lazy-functions.js PREPARE); the function handed out is this one.
module.exports = { singleFlightFirstReads: undefined };
lazyExport(module.exports, 'singleFlightFirstReads', () => { loadFamilies(); return singleFlightFirstReads; });
