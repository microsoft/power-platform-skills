'use strict';
// The `entropy` port for a Node host (engine/ports/entropy.js defines it), over Node's cryptographically strong generator:
// uuid() is crypto.randomUUID (RFC 9562 version 4, lower case) and bytes(n) is crypto.randomBytes, both synchronous.
// See https://nodejs.org/api/crypto.html#cryptorandomuuidoptions and https://nodejs.org/api/crypto.html#cryptorandombytessize-callback

const { randomUUID, randomBytes } = require('node:crypto');

function createNodeEntropy() {
  return Object.freeze({
    uuid: () => randomUUID(),
    bytes(n) {
      if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('entropy.bytes: n is a whole number, 0 or more');
      // A plain Uint8Array of exactly n bytes: a Buffer may be a view into Node's shared pool, and the engine owns what it gets.
      return new Uint8Array(randomBytes(n));
    },
  });
}

module.exports = { createNodeEntropy };
