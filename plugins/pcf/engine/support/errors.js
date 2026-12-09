'use strict';
// The refusals the engine's support helpers throw. Each is an Error (so a stack points at the caller that passed the bad
// input) with a closed `code` a caller branches on instead of matching message text. A support helper is pure, so a refusal
// means the input was wrong — or, for the memory storage's KIND_CONFLICT, KEY_COLLISION and QUOTA_EXCEEDED, wrong for what the
// store holds now: nothing was written and nothing was sent. Every error a support helper throws on purpose carries one of these
// codes (support-errors.test.js holds the helpers to the list); the engine's public error mapping is a later unit's work.

const SUPPORT_CODES = Object.freeze({
  // A value that had to be a Uint8Array (from any realm) was not one.
  NOT_BYTES: 'SUPPORT_NOT_BYTES',
  // A Uint8Array whose buffer is detached, or a fixed view a resizable buffer has shrunk past: it holds no bytes that can be read.
  DETACHED_BYTES: 'SUPPORT_DETACHED_BYTES',
  // A value that had to be a string was not one.
  NOT_TEXT: 'SUPPORT_NOT_TEXT',
  // A named mode or option the helper does not know.
  BAD_OPTION: 'SUPPORT_BAD_OPTION',
  // logical-path: a name the POSIX or the portable confinement check refuses (details.reason says which rule).
  BAD_LOGICAL_PATH: 'SUPPORT_BAD_LOGICAL_PATH',
  // clone: a value that is not plain data (a function, a symbol, undefined, a class instance, an accessor, a hole ...).
  NOT_PLAIN_DATA: 'SUPPORT_NOT_PLAIN_DATA',
  // clone: a value that contains itself.
  CYCLE: 'SUPPORT_CYCLE',
  // clone: nesting deeper than the bound the caller set.
  TOO_DEEP: 'SUPPORT_TOO_DEEP',
  // clone: more values (objects, arrays and leaves together) than the budget the caller set.
  TOO_LARGE: 'SUPPORT_TOO_LARGE',
  // time: a millisecond count that names no instant ECMAScript can represent.
  BAD_TIME: 'SUPPORT_BAD_TIME',
  // memory storage: a key that is not a list of plain, non-empty segments.
  BAD_KEY: 'SUPPORT_BAD_KEY',
  // memory storage: a key names a container where a file was asked for, or a file where a container was.
  KIND_CONFLICT: 'SUPPORT_KIND_CONFLICT',
  // memory storage with portableKeys: a write whose key is another spelling (case, normalization, trailing dot or space) of a key it
  // already holds. Nothing was written.
  KEY_COLLISION: 'SUPPORT_KEY_COLLISION',
  // memory storage: a write that would take the store past its byte or entry bound. Nothing was written.
  QUOTA_EXCEEDED: 'SUPPORT_QUOTA_EXCEEDED',
  // url-facts: a host's parse answered something that is not the facts object (or null) the contract names.
  BAD_URL_FACTS: 'SUPPORT_BAD_URL_FACTS',
  // url-parse: a URL, or a base, outside the engine parser's grammar (details.reason says which part). Not a verdict that the
  // text is no URL — only that this parser does not judge it.
  URL_OUTSIDE_GRAMMAR: 'SUPPORT_URL_OUTSIDE_GRAMMAR',
});

const KNOWN_CODES = Object.freeze(Object.values(SUPPORT_CODES));

/**
 * @param {string} code one of SUPPORT_CODES
 * @param {string} message
 * @param {object} [details] plain data that says what was refused (never the refused value itself when it could be large or private)
 * @returns {Error & { code: string, details?: object }}
 */
function supportError(code, message, details) {
  // A code off the list is a defect in the helper, not a refusal of its input, so it is an uncoded TypeError: no caller may branch
  // on it, and a test fails the moment a helper names a code that was never added here.
  if (!KNOWN_CODES.includes(code)) throw new TypeError(`supportError: ${typeof code === 'string' ? code : typeof code} is not a support error code`);
  const error = new Error(message);
  error.name = 'SupportError';
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

module.exports = { SUPPORT_CODES, supportError };
