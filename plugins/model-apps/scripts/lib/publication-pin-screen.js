'use strict';
// The Node binding of the create pin's screen: its logic is engine/gates/publication-pin-screen.js, which takes the URL parser and
// the reading of a byte body as ports and keeps its per-attempt record per screen. This file makes ONE screen when it loads, over
// Node's parser (scripts/host/node/ports/url.js) and Buffer (scripts/host/node/ports/hostBytes.js), so every caller shares that
// record as every caller shared the module's own record before it was split — lib/publication-barrier.js screens a write with
// screenPinnedWrite and hands the teller out with answerTo, and the two must meet in one record. What the screen does, and why,
// is said there.
const { urlPort } = require('../host/node/ports/url.js');
const { hostBytesPort } = require('../host/node/ports/hostBytes.js');
const { makePublicationPinScreen } = require('../../engine/gates/publication-pin-screen.js');

// The parser this screen reads an address with: Node's (scripts/host/node/url.js), and, for an address read with no base (the
// screen's pathnameOf, the publish screen's classifier), the address's own text where Node's URL cannot parse it — a relative or
// malformed address — as the module read it before its parser was taken from its caller:
//   try { return new URL(String(url)).pathname; } catch { return String(url || ''); }
// The engine screen itself reads such an answer as one the host could not classify and halts the request; on this route Node's
// parser answers a pathname text for every address, so the local route reads each address exactly as it did. Resolved against a
// base (the create pin's reader, engine/gates/publication-pin-screen.js pinPathReader) Node's null stays "not a URL".
const nodeUrl = urlPort();
const url = Object.freeze({
  parse(text, base) {
    if (base !== undefined) return nodeUrl.parse(text, base);
    return nodeUrl.parse(text) || { pathname: text };
  },
});
const screen = makePublicationPinScreen({ url, hostBytes: hostBytesPort() });
const { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText } = screen;

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText };
