'use strict';
// The `entropy` port: the engine's only source of randomness (ids, the jitter that spreads retries).
//   uuid() -> a version-4 (random) UUID in canonical lower-case text (8-4-4-4-12 hexadecimal digits, RFC 9562 variant);
//   bytes(n) -> a Uint8Array of exactly n bytes.
// Both SYNCHRONOUS: the engine allocates ids inside synchronous callbacks. A host whose randomness is asynchronous fills a pool
// before the run. Secure in every real host; seeded only in tests.

const { PORT_PROBLEMS, problem, portObject, takeMethod, readableBytes, taking, takingPort, trusted } = require('./shape.js');
const { bytesView, ownedCopy } = require('../support/bytes.js');
const { encodeHex } = require('../support/hex.js');

/**
 * @typedef {{ uuid(): string, bytes(n: number): Uint8Array }} EntropyPort
 */

// RFC 9562 section 5.4: a random UUID has version 4 in the 13th digit and variant 10xx (8, 9, a, b) in the 17th. Only version 4 is
// accepted: an id the engine mints must be unguessable, and every other version carries a time, a counter or a name instead.
// https://www.rfc-editor.org/rfc/rfc9562#section-5.4
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Take an `entropy` port: `uuid` and `bytes`, each read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<EntropyPort> | null }>}
 */
function takeEntropy(port) {
  return takingPort('entropy', (problems) => {
    if (!portObject(port, 'entropy', problems)) return null;
    const uuid = takeMethod(port, 'uuid', 'entropy', problems);
    const bytes = takeMethod(port, 'bytes', 'entropy', problems);
    return Object.freeze({ uuid, bytes });
  });
}

/** Check an `entropy` port's shape. */
const checkEntropy = (port) => takeEntropy(port).problems;

/** Take what `uuid()` answered. */
function takeUuid(value) {
  return taking('uuid', (problems) => {
    if (typeof value !== 'string' || !UUID.test(value)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'uuid'));
    return value;
  });
}

/** Check what `uuid()` answered. */
const checkUuid = (value) => takeUuid(value).problems;

/**
 * Take what `bytes(n)` answered: exactly `n` readable bytes, copied. `n` is the engine's own request - trusted, and a wrong one
 * (not a non-negative safe integer) throws TypeError.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Uint8Array | null }>}
 */
function takeEntropyBytes(value, n) {
  trusted(Number.isSafeInteger(n) && n >= 0, 'takeEntropyBytes: n must be a non-negative safe integer');
  return taking('bytes', (problems) => {
    if (!readableBytes(value) || bytesView(value).length !== n) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'bytes'));
      return null;
    }
    return ownedCopy(value);
  });
}

/** Check what `bytes(n)` answered. */
const checkEntropyBytes = (value, n) => takeEntropyBytes(value, n).problems;

/**
 * A version-4 UUID from 16 random bytes (RFC 9562 section 5.4): the version and variant bits are set, the rest is the bytes. For a host
 * that draws its own bytes (a seeded test host, a pool) and must answer uuid() from them.
 * @param {Uint8Array} random sixteen bytes
 * @returns {string}
 */
function uuidV4FromBytes(random) {
  const { view, length } = bytesView(random);
  if (length !== 16) throw new TypeError('uuidV4FromBytes: sixteen bytes are needed');
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) b[i] = view[i];
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = encodeHex(b);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

module.exports = { checkEntropy, takeEntropy, checkUuid, takeUuid, checkEntropyBytes, takeEntropyBytes, uuidV4FromBytes };
