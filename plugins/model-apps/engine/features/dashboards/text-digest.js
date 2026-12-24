'use strict';
// The hash and the UTF-8 length of a TEXT, refused for anything else exactly as the Node calls the dashboard modules made before the
// fold refused it: `crypto.createHash('sha256').update(x)` and `Buffer.byteLength(x, 'utf8')`. The engine's own helpers
// (engine/support/sha256.js, utf8.js) String() a non-string and hash or count that text, which is right for their other callers but not
// here: a create body that serializes to nothing (`JSON.stringify` answers undefined for a symbol or a function) used to be refused
// BEFORE its receipt was written; hashed as the text "undefined" it would be receipted and then refused as a changed draft, leaving a
// receipt behind. So a non-string is a TypeError with Node's `code` and message, thrown before anything is recorded or sent.
// See: https://nodejs.org/api/errors.html#err_invalid_arg_type
const { sha256Hex } = require('../../support/sha256.js');
const { utf8ByteLength } = require('../../support/utf8.js');

// The "Received ..." tail Node writes for a wrong argument (its internal determineSpecificType), for the values a JSON text read can be:
//   undefined | null                 -> 'undefined' | 'null'
//   a function                       -> 'function <name>'
//   an object                        -> 'an instance of <constructor name>' (Object, Array)
//   a symbol, number, boolean, bigint-> 'type <typeof> (<value>)', a long string cut at 25
function received(value) {
  if (value === undefined || value === null) return ` Received ${value}`;
  if (typeof value === 'function') return ` Received function ${value.name}`;
  // Node reads the object's constructor for its name; the engine never reaches for a constructor (one leads to Function, which makes
  // code from text), so the built-in tag names it instead: the same word for a plain object and an array, in any realm. Only a JSON text
  // or undefined reaches these helpers from the dashboard modules (canonicalJson), so an instance of a class of its own never does.
  if (typeof value === 'object') return ` Received an instance of ${Object.prototype.toString.call(value).slice(8, -1)}`;
  let shown;
  if (typeof value === 'number') shown = Object.is(value, -0) ? '-0' : String(value);
  else if (typeof value === 'bigint') shown = `${value}n`;
  else if (typeof value === 'string') shown = JSON.stringify(value.length > 28 ? `${value.slice(0, 25)}...` : value).replace(/^"|"$/g, "'");
  else shown = String(value);
  return ` Received type ${typeof value} (${shown})`;
}

function invalidArgType(name, expected, value) {
  const err = new TypeError(`The "${name}" argument must be ${expected}.${received(value)}`);
  Object.defineProperty(err, 'code', { value: 'ERR_INVALID_ARG_TYPE', enumerable: true, writable: true, configurable: true });
  // Node prints such an error as 'TypeError [ERR_INVALID_ARG_TYPE]: ...'; its stack's first line says the same.
  Object.defineProperty(err, 'toString', { value() { return `TypeError [ERR_INVALID_ARG_TYPE]: ${this.message}`; }, writable: true, configurable: true });
  return err;
}

/** sha256 hex of a text; throws ERR_INVALID_ARG_TYPE (crypto's "data" argument) for anything else. */
function textSha256(text) {
  if (typeof text !== 'string') throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', text);
  return sha256Hex(text);
}

/** The UTF-8 byte length of a text; throws ERR_INVALID_ARG_TYPE (Buffer.byteLength's "string" argument) for anything else. */
function textByteLength(text) {
  if (typeof text !== 'string') throw invalidArgType('string', 'of type string or an instance of Buffer or ArrayBuffer', text);
  return utf8ByteLength(text);
}

module.exports = { textSha256, textByteLength };
