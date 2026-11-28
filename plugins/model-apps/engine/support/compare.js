'use strict';
// Ordinal order for identities that must sort the same in every host: a record file name, a key list that is hashed, a list two
// runs compare. compareOrdinal orders strings by their UTF-16 code units, which is what Array.prototype.sort gives strings when it is
// given no comparator (ECMA-262 IsLessThan on strings, https://tc39.es/ecma262/#sec-islessthan). It depends on nothing but the two
// strings, unlike localeCompare, which follows the host's ICU locale and version. Note that it is code unit order, not code point
// order: an astral character (written as a surrogate pair from D800) sorts before U+E000–U+FFFF.
//
// engine/contract/compare-text.js is a different order, for lists a person reads (lower-cased first, then raw); this one does not
// fold case, so 'B' sorts before 'a'.
//
// stableSort sorts a copy and keeps equal items in their input order. Array.prototype.sort is stable since ES2019, but the index
// tie-break here makes the answer the same even in a host whose sort is not, and the input array is never reordered.

const { SUPPORT_CODES, supportError } = require('./errors.js');

/**
 * -1, 0 or 1 as `a` sorts before, with, or after `b` by UTF-16 code units.
 * @param {string} a
 * @param {string} b
 * @returns {-1|0|1}
 */
function compareOrdinal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'compareOrdinal compares two strings');
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * A new array of `items` in `compare`'s order (compareOrdinal when omitted), equal items in their input order.
 * @template T
 * @param {T[]} items
 * @param {(a: T, b: T) => number} [compare]
 * @returns {T[]}
 */
function stableSort(items, compare = compareOrdinal) {
  if (!Array.isArray(items)) throw supportError(SUPPORT_CODES.BAD_OPTION, 'stableSort sorts an array');
  if (typeof compare !== 'function') throw supportError(SUPPORT_CODES.BAD_OPTION, 'the comparator must be a function');
  const decorated = items.map((value, index) => ({ value, index }));
  decorated.sort((x, y) => {
    const order = compare(x.value, y.value);
    if (typeof order !== 'number') throw supportError(SUPPORT_CODES.BAD_OPTION, 'the comparator must answer a number');
    // NaN reads as "equal", as Array.prototype.sort reads it.
    if (order < 0) return -1;
    if (order > 0) return 1;
    return x.index - y.index;
  });
  return decorated.map((entry) => entry.value);
}

module.exports = { compareOrdinal, stableSort };
