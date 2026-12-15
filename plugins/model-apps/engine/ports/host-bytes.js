'use strict';
// The `hostBytes` port: the text of a request body the host holds as its own bytes. A request body reaches the publication barrier
// as the host's transport carries it — text, or the host's byte type (a Buffer on Node) — and the create pin's screen reads it as
// text (engine/gates/publication-pin-screen.js `bodyText`). Which values are the host's bytes is the host's to say: on Node a
// Buffer is and a plain Uint8Array is not (the screen refuses that body as unreadable), and the engine may not ask for Buffer.
//
//   text(body)  the body's text as UTF-8, each malformed sequence replaced with U+FFFD and a leading byte order mark kept (as
//               Buffer#toString('utf8') reads it), or undefined when `body` is not bytes of the host's. Synchronous; never throws
//               for a value that is not bytes.
//   owns(body)  whether `body` is bytes of the host's own byte type: what the host's transport sends as bytes it holds (a Buffer on Node).
//               Synchronous; never throws.
//   adopt(bytes) `bytes`, a plain Uint8Array of the engine's, as the host's byte type over the same memory, not a copy (on Node a
//               Buffer view of it), for a body the engine copied from one the host owned and sends on as the host's again
//               (engine/features/app/app-component-scope.js). Synchronous.
//
// engineHostBytes is the port for a host with no byte type of its own: every Uint8Array is its bytes, read by the engine's own
// decoder (engine/support/utf8.js, REPLACE mode). The Node port is scripts/host/node/ports/hostBytes.js.
// See: https://encoding.spec.whatwg.org/#utf-8-decoder

const { isBytes } = require('../support/bytes.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');

/**
 * @typedef {{ text(body: unknown): string | undefined, owns(body: unknown): boolean, adopt(bytes: Uint8Array): Uint8Array }} HostBytesPort
 */

/**
 * The `hostBytes` port of a host whose byte bodies are Uint8Arrays. A view that can no longer be read (its buffer detached) is
 * not bytes it can read: undefined, so the screen refuses the body.
 * @returns {Readonly<HostBytesPort>}
 */
function engineHostBytes() {
  return Object.freeze({
    text(body) {
      if (!isBytes(body)) return undefined;
      try {
        return decodeUtf8(body, UTF8_MODES.REPLACE);
      } catch {
        return undefined;
      }
    },
    owns: (body) => isBytes(body),
    adopt: (bytes) => bytes,
  });
}

module.exports = { engineHostBytes };
