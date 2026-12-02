'use strict';
// Moved to engine/build/entry-pair.js. This path remains as a binding of the same objects for a caller outside the plugin's own code
// that still names it; the plugin's own callers require the engine path. The connection inventory's refusal brand, which this module
// owned, is lib/connection-inventory-refusals.js's: re-exported here, the same two functions over its one WeakSet, so an error marked
// through either path is recognised through the other.
const pair = require('../../engine/build/entry-pair.js');
const refusals = require('./connection-inventory-refusals.js');

module.exports = {
  entriesOver: pair.entriesOver,
  BUILD_ENTRY_CODES: pair.BUILD_ENTRY_CODES,
  ROOT_OWNED_OPTS: pair.ROOT_OWNED_OPTS,
  inventoryRefusal: refusals.inventoryRefusal,
  isInventoryRefusal: refusals.isInventoryRefusal,
};
