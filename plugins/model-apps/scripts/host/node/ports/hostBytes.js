'use strict';
// The `hostBytes` key of the Node ports (engine/ports/host-bytes.js defines it): a Buffer is Node's byte body, read as UTF-8 by
// Buffer#toString in ONE native call, as scripts/lib/publication-pin-screen.js read it before its screen moved into the engine (a
// malformed sequence replaced, a byte order mark kept). Anything else, a plain Uint8Array included, is not: undefined.
// scripts/host/node/ports.js does not compose this key: its one user, the create pin's Node binding, requires this module.
// Reads nothing when made.

function hostBytesPort() {
  return Object.freeze({
    text(body) {
      return Buffer.isBuffer(body) ? body.toString('utf8') : undefined;
    },
  });
}

module.exports = { hostBytesPort };
