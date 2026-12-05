'use strict';
// The `hostBytes` key of the Node ports (engine/ports/host-bytes.js defines it): a Buffer is Node's byte body, read as UTF-8 by
// Buffer#toString in ONE native call, as scripts/host/publication-pin-screen.js read it before its screen moved into the engine (a
// malformed sequence replaced, a byte order mark kept). Anything else, a plain Uint8Array included, is not: undefined.
// scripts/host/node/ports.js composes this key. The create pin's Node binding still requires this module alone: the composed factory
// would charge that binding with every other key's adapter (the import-graph measure counts each), for the same port.
// `owns` is Buffer.isBuffer and `adopt` a Buffer view of the bytes' own memory (Buffer.from(arrayBuffer, offset, length) copies nothing), each
// looking `Buffer` up when it runs, as the library code they replace did. Reads nothing when made.

function hostBytesPort() {
  return Object.freeze({
    text(body) {
      return Buffer.isBuffer(body) ? body.toString('utf8') : undefined;
    },
    owns: (body) => Buffer.isBuffer(body),
    adopt: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  });
}

module.exports = { hostBytesPort };
