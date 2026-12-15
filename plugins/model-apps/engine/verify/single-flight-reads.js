'use strict';
// The SDK a verify reader reads through, with each table's first record read single-flighted (engine/verify/verify-reader.js). Pure.

// The SDK resolves a table's EntitySetName with one metadata GET before the table's first record read, and
// remembers only the ANSWER — so reads of one table that start together each ask for it. Verify's checks
// overlap, and many of them read the same table (every view reads `savedquery`, every persona `role`), so
// the first read of each table goes by itself and the others start when its answer is cached: the same
// requests as when the checks ran one after another, not one extra per overlapping read.
//
// A first read that FAILS cached nothing, so the next waiting read becomes the first and the failure is
// never shared — each check still reports the outcome of its own read. Everything but `queryRecords`
// is the SDK's own, bound to it.
function singleFlightFirstReads(sdk) {
  if (!sdk || typeof sdk.queryRecords !== 'function') return sdk;
  const cached = new Set();
  const firstReads = new Map();
  const queryRecords = async (set, query) => {
    const table = String(set);
    while (!cached.has(table)) {
      const inFlight = firstReads.get(table);
      if (!inFlight) {
        const read = sdk.queryRecords(set, query);
        firstReads.set(table, Promise.resolve(read).then(() => { cached.add(table); }, () => {}).then(() => { firstReads.delete(table); }));
        return read;
      }
      await inFlight;
    }
    return sdk.queryRecords(set, query);
  };
  return new Proxy(sdk, {
    get(target, prop) {
      if (prop === 'queryRecords') return queryRecords;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

module.exports = { singleFlightFirstReads };
