'use strict';
// The pure App Spec contract half of engine/contract/declared-reconcile.js, which re-exports these names.

// canonicalJson and normalizeGuid have one implementation, in canonical.js, because engine code outside the contract
// (the write gates, the journal) hashes and compares with them too and must agree with the contract byte for byte.
const { canonicalJson, normalizeGuid } = require('./canonical.js');

// An adopt: or overwrite: approval (`--authorize`, build-model-app.js authorizationKeys) is stored under its artifact's
// family-typed key, `<family>:<id>`, the same text the CLI flag carries after its verb:
//   view:<table>/<name>    a declared view          (adopt, overwrite)
//   chart:<table>/<name>   a declared chart         (adopt, overwrite)
//   quickfind:<table>      a table's Quick Find view (overwrite)
// A view, a chart and a table's Quick Find view can share one `<table>/<name>` (a view may be named "quickFind"), so an
// untyped key would approve all of them at once. A guard asks only for its own family's key, so an approval given for one
// artifact can never reach an artifact of another family.
function approvalKey(family, id) {
  return `${family}:${id}`;
}

module.exports = {
  canonicalJson,
  approvalKey,
  normalizeGuid,
};
