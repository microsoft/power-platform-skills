'use strict';
// The `utf8` key of the Node ports (scripts/host/node/ports.js composes it): bytes read as UTF-8 by the runtime's own decoder, in ONE
// native call — what scripts/lib/translation-labels.js did before its reader moved into the engine. A large workbook is then held once,
// as the text it is; the engine's own decoder (engine/support/utf8.js), for a host with no decoder, builds the same text in JavaScript
// and needs about twice its size while it does. Its results are the same: one leading byte order mark dropped, and null (where
// TextDecoder's fatal mode throws) for bytes that are not UTF-8 (scripts/tests/translation-labels-golden.test.js). Reads nothing when
// made; the decoder is made per call, as it was.
// See: https://encoding.spec.whatwg.org/#dom-textdecoder-decode
//
// `decodeReplace(bytes)` is the engine's `utf8` service (engine/services.js): the REPLACE mode of engine/support/utf8.js, as
// Buffer#toString('utf8') answers it (each ill-formed subpart one U+FFFD, a leading byte order mark kept — what
// fs.readFileSync(path, 'utf8') read the earlier spec as). Bytes that are all ASCII are read as latin1 instead: each such byte is
// the same one code unit either way, so the text is the same, but Node 20 and 22 build a UTF-8 decode on the JavaScript heap and a
// large latin1 one outside it, so a spec of many megabytes is not held on the heap the run is limited by.

// Whether every byte is below 0x80, read four at a time over the aligned middle. Node's own buffer.isAscii would do, but this port
// keeps to the globals: the host's ports do not reach for the `buffer` module.
function allAscii(bytes) {
  const { buffer, byteOffset, byteLength } = bytes;
  const end = byteOffset + byteLength;
  const head = Math.min(end, (byteOffset + 3) & ~3);
  const tail = Math.max(head, end & ~3);
  const all = new Uint8Array(buffer);
  for (let i = byteOffset; i < head; i++) if (all[i] & 0x80) return false;
  const words = new Uint32Array(buffer, head, (tail - head) / 4);
  for (let i = 0; i < words.length; i++) if (words[i] & 0x80808080) return false;
  for (let i = tail; i < end; i++) if (all[i] & 0x80) return false;
  return true;
}

function decodeReplace(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('decodeReplace: bytes must be a Uint8Array');
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return allAscii(bytes) ? view.toString('latin1') : view.toString('utf8');
}
function utf8Port() {
  return Object.freeze({
    decodeReplace,
    decodeFatal(bytes) {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return null;
      }
    },
  });
}

module.exports = { utf8Port };
