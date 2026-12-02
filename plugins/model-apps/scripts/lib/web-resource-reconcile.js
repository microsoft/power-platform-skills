'use strict';
// The Node binding of the declared web-resource reconcile: its logic is engine/features/web-resources/web-resource-reconcile.js, which
// needs no port (it reads and writes only through the client, SDK and build context each call hands it, and compares bytes with the
// engine's own helpers), so this file hands on the very same functions and every caller keeps the API it had. What is planned, written
// and refused, and why, is said there.
const {
  KIND,
  WEB_RESOURCE_COMPONENT_TYPE,
  isDeclaredWebResource,
  webResourceReads,
  readWebResourceDependents,
  planWebResourceUpdate,
  applyWebResourceUpdate,
  settleWebResourceReceipt,
} = require('../../engine/features/web-resources/web-resource-reconcile.js');

// One object literal of names, in the order the module had before it was split (Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape).
module.exports = {
  KIND,
  WEB_RESOURCE_COMPONENT_TYPE,
  isDeclaredWebResource,
  webResourceReads,
  readWebResourceDependents,
  planWebResourceUpdate,
  applyWebResourceUpdate,
  settleWebResourceReceipt,
};
