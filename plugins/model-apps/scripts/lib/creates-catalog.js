'use strict';
// Moved to engine/contract/creates-catalog.js (the validated catalog of a plan's declared creates). This path binds it for any
// library caller that still requires it here, with the same functions: the catalog brands its entries and catalogs inside the
// engine module, so an entry or catalog made through either path is recognised through the other, and a look-alike through
// neither.
const {
  createIntentCatalog,
  identityFor,
  reserveChildren,
  compositeCapability,
  routeIntent,
  isIntentCatalog,
  COMPOSITE_KINDS,
  HOST_SLOTS,
} = require('../../engine/contract/creates-catalog.js');

module.exports = {
  createIntentCatalog,
  identityFor,
  reserveChildren,
  compositeCapability,
  routeIntent,
  isIntentCatalog,
  COMPOSITE_KINDS,
  HOST_SLOTS,
};
