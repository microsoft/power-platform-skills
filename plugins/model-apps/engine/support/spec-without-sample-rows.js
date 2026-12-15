'use strict';
// An App Spec without its sample rows, for a command whose engine operation reads no part of them. The rows are the one member a
// spec can make wide (a table's sample records, row by row: a 220,000-row table is ~13 MiB parsed), and the Node host copies a
// request object by object before the engine sees it (scripts/host/engine-node-core.js encode), so a row-heavy spec handed whole is
// copied whole for nothing. Each caller says why its operation never reads the rows (scripts/host/teardown-app-run.js,
// scripts/preview-app.js). Pure: no I/O and no host API, so a host of any kind may use it.
//
// The members are copied as own data properties in the spec's order (an own `__proto__` key stays a key, as JSON.parse made it). A
// spec without rows, or a value that is not a plain object, is handed as it is, so the engine judges it exactly as before.
function withoutSampleRows(spec) {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec) || !Object.prototype.hasOwnProperty.call(spec, 'sampleData')) return spec;
  const handed = {};
  for (const key of Object.keys(spec)) {
    if (key !== 'sampleData') Object.defineProperty(handed, key, { value: spec[key], enumerable: true, writable: true, configurable: true });
  }
  return handed;
}

module.exports = { withoutSampleRows };
