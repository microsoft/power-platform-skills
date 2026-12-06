'use strict';
// The `entropy` key of the Node ports (scripts/host/node/ports.js composes it). Both calls go through the `crypto` module object when
// they run, so a test that stubs `crypto.randomUUID` after the ports exist sees its stub.
const crypto = require('node:crypto');

function entropyPort() {
  return Object.freeze({
    uuid: () => crypto.randomUUID(),
    bytes: (n) => {
      if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('entropy.bytes: n is a whole number, 0 or more');
      return new Uint8Array(crypto.randomBytes(n));
    },
  });
}

module.exports = { entropyPort };
