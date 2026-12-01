'use strict';
// The `utf8` key of the Node ports (scripts/host/node/ports.js composes it): bytes read as UTF-8 by the runtime's own decoder, in ONE
// native call — what scripts/lib/translation-labels.js did before its reader moved into the engine. A large workbook is then held once,
// as the text it is; the engine's own decoder (engine/support/utf8.js), for a host with no decoder, builds the same text in JavaScript
// and needs about twice its size while it does. Its results are the same: one leading byte order mark dropped, and null (where
// TextDecoder's fatal mode throws) for bytes that are not UTF-8 (scripts/tests/translation-labels-golden.test.js). Reads nothing when
// made; the decoder is made per call, as it was.
// See: https://encoding.spec.whatwg.org/#dom-textdecoder-decode

function utf8Port() {
  return Object.freeze({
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
