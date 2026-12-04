'use strict';
// The Node adapters the create pin's screen reads through, made ONCE, when this module first loads: Node's URL parser
// (scripts/host/node/ports/url.js), then its byte reader (scripts/host/node/ports/hostBytes.js). Two bindings read through these
// same two adapters — the pin screen's (host/publication-pin-screen.js) and the publication barrier's (host/publication-barrier.js),
// whose every address and body went through the pin screen's before the barrier moved into the engine — so whichever of them a
// process loads first makes them, at that moment, and the other takes the same ones. The module cache keeps them: nothing here
// changes after load.
const { urlPort } = require('../host/node/ports/url.js');
const { hostBytesPort } = require('../host/node/ports/hostBytes.js');

// The parser an address is read with: Node's, and, for an address read with no base (the screen's pathnameOf, the publish
// screen's classifier), the address's own text where Node's URL cannot parse it — a relative or malformed address — as the
// screen read it before its parser was taken from its caller:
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
const hostBytes = hostBytesPort();

module.exports = { url, hostBytes };
