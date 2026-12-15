'use strict';
// The `utf8` key of the Node ports (scripts/host/node/ports.js composes it): bytes read as UTF-8 by the runtime's own decoder, in ONE
// native call — what scripts/host/translation-labels.js did before its reader moved into the engine. A large workbook is then held once,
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

// The bytes are taken through engine/support/bytes.js bytesView, as the engine's decoder takes them: a Uint8Array of any realm, a
// Buffer, any view of any buffer, refused with the same coded error when they are not bytes or cannot be read; and read by the length
// it read, not the view's own.
const { bytesView } = require('../../../../engine/support/bytes.js');

// Whether every byte is below 0x80, read four at a time over the words that lie wholly inside the view (Uint32Array needs a start
// that is a multiple of four), and byte by byte before and after them. A view with no whole word in it is read byte by byte. The
// bounds are plain arithmetic on safe integers (no `&`, which would cut an offset to 32 signed bits). Node's own buffer.isAscii
// would do, but this port keeps to the globals: the host's ports do not reach for the `buffer` module.
function allAscii(view, length) {
  const offset = view.byteOffset;
  const head = Math.min(length, (4 - (offset % 4)) % 4);
  const words = Math.floor((length - head) / 4);
  for (let i = 0; i < head; i++) if (view[i] & 0x80) return false;
  if (words > 0) {
    const middle = new Uint32Array(view.buffer, offset + head, words);
    for (let i = 0; i < words; i++) if (middle[i] & 0x80808080) return false;
  }
  for (let i = head + words * 4; i < length; i++) if (view[i] & 0x80) return false;
  return true;
}

function decodeReplace(bytes) {
  const { view, length } = bytesView(bytes, 'the bytes to decode');
  const text = Buffer.from(view.buffer, view.byteOffset, length);
  return allAscii(view, length) ? text.toString('latin1') : text.toString('utf8');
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
