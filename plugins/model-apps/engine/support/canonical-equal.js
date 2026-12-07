'use strict';
// Whether a value a caller hands in is structurally the same as a CANONICAL value the engine holds: a tree of plain objects
// (Object.prototype), arrays, strings, booleans, finite numbers and null, as a reviewed catalogue entry is written. It answers what
// Node's util.isDeepStrictEqual(value, canonical) answers for such a canonical value, so a module that judged a descriptor with it
// can run where there is no node:util; scripts/tests/canonical-equal-parity.test.js holds the two to the same answer over a corpus of
// odd inputs. It is not a general deep-equal: `canonical` is never a Map, a Date, a class instance or a cycle, so none is compared.
//
// What isDeepStrictEqual takes into account, and so this does (https://nodejs.org/api/util.html#utilisdeepstrictequalval1-val2-options):
//   - primitives by Object.is: -0 is not 0, NaN is NaN;
//   - the [[Prototype]] and the Object.prototype.toString tag: a null-prototype object, a class instance or an object from another realm
//     is not a plain object, and neither is an arguments object, a Date, an Error, a RegExp or a boxed number, string or boolean even
//     when given Object.prototype (the tag still names its internal slot), nor an object whose Symbol.toStringTag names something else;
//   - own ENUMERABLE properties only, strings and symbols alike: a non-enumerable extra is ignored, an enumerable one (or an enumerable
//     symbol) is a difference;
//   - an array by its length and its elements: an element is compared whether or not its index is enumerable (a hole reads as
//     `undefined`, which no canonical value holds); any other enumerable key on the array is a difference.
// A getter is read as a value; one that throws throws here as it throws there.
//
// Where Node versions disagree this keeps Node 20's answer (the oldest runtime the plugin is tested on), so the catalogue's decision no longer
// depends on the runtime: a prototype that differs but has the same constructor is refused (Node 22 and later accept it), and an object
// whose tag says Object is not probed for a hidden slot (Node 26 refuses, say, a Map re-prototyped to Object.prototype with an own
// Symbol.toStringTag of 'Object'). Neither shape can come from JSON, and the catalogue returns its own values either way.

const tagOf = (value) => Object.prototype.toString.call(value);
const isEnumerableOwn = (value, key) => Object.prototype.propertyIsEnumerable.call(value, key);

/**
 * @param {unknown} value what a caller handed in
 * @param {unknown} canonical a plain-data tree (see above)
 * @returns {boolean}
 */
function equalsCanonical(value, canonical) {
  if (canonical === null || typeof canonical !== 'object') return Object.is(value, canonical);
  if (value === null || typeof value !== 'object') return false;
  if (Object.getPrototypeOf(value) !== Object.getPrototypeOf(canonical) || tagOf(value) !== tagOf(canonical)) return false;
  if (Array.isArray(value) !== Array.isArray(canonical)) return false;
  if (Object.getOwnPropertySymbols(value).some((symbol) => isEnumerableOwn(value, symbol))) return false;
  if (Array.isArray(canonical)) {
    if (value.length !== canonical.length || Object.keys(value).some((key) => !isIndexBelow(key, canonical.length))) return false;
    return canonical.every((item, index) => equalsCanonical(value[index], item));
  }
  const keys = Object.keys(canonical);
  if (Object.keys(value).length !== keys.length || !keys.every((key) => isEnumerableOwn(value, key))) return false;
  return keys.every((key) => equalsCanonical(value[key], canonical[key]));
}

// An array index is a key in canonical integer form: '0', '7', never '07' or '-0'.
function isIndexBelow(key, length) {
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < length && String(index) === key;
}

module.exports = { equalsCanonical };
