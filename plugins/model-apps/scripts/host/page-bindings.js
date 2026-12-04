'use strict';
// Moved to engine/contract/page-bindings.js, the pure App Spec contract layer. This path keeps working for existing callers,
// with Node's URL parser passed to the functions that check a URL (contract-host.js), so they decide exactly as before.
const contract = require('../../engine/contract/page-bindings.js');
const { parseUrl } = require('../lib/contract-host.js');

module.exports = {
  ...contract,
  statableBinding: (kind, entry) => contract.statableBinding(kind, entry, parseUrl),
  statableBindings: (kind, list) => contract.statableBindings(kind, list, parseUrl),
  mergeBindings: (kind, stated, held) => contract.mergeBindings(kind, stated, held, parseUrl),
};