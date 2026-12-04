'use strict';
// The connection inventory's own refusals (host/build-root.js marks them): its lease was not ready, ended, was cancelled, or the root has
// no part, role or client to read with. Such a refusal is no read at all, so the body fails the step on it rather than keep a
// binding 'unknown' (host/configuration-artifacts.js connectionInventory); any other failure of the read stays advisory, whatever
// its message or code says, as a service's error body can spell a lease's code. Told by identity: a WeakSet private to this module.
//
// Kept apart from the build's entry pair (engine/build/entry-pair.js), where it was: it is an identity brand shared by the root that
// marks and the body that tells, holding no data and no latch, so it may stay module-level (one per process); the engine's file rule
// admits no module-level collection (scripts/tests/helpers/architecture.js engineFileFindings), and the pair uses neither function.

const INVENTORY_REFUSALS = new WeakSet();
const isObject = (o) => o !== null && (typeof o === 'object' || typeof o === 'function');

function inventoryRefusal(error) {
  const refusal = isObject(error) ? error : new Error(`the connection inventory was refused: ${String(error)}`, { cause: error });
  INVENTORY_REFUSALS.add(refusal);
  return refusal;
}
const isInventoryRefusal = (error) => INVENTORY_REFUSALS.has(error);

module.exports = { inventoryRefusal, isInventoryRefusal };
