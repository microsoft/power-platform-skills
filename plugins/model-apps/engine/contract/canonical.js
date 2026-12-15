'use strict';
// Pure value helpers that both the engine and the Node host need. They live here so engine code can use them without
// reaching into scripts/lib; engine/contract/declared-reconcile.js re-exports them under their old names.

/**
 * JSON with object keys in sorted order and `undefined` members dropped, so two structurally equal
 * values hash the same whatever order their keys were built in. Arrays keep their order: in every
 * place this is used (columns, tiles, conditions) the order is part of the meaning.
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * A GUID in lower case without braces, or '' when the value is not one.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeGuid(value) {
  const s = String(value == null ? '' : value).trim().replace(/^\{|\}$/g, '').toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : '';
}

module.exports = { canonicalJson, normalizeGuid };
