'use strict';
// The Node binding of the run-wide table publication barrier: its logic is engine/gates/publication-barrier.js, which takes the URL
// parser, the reading of a byte body and the default transport as ports. This file makes the barrier's two constructors ONCE, when
// it loads, over Node's parser (scripts/host/node/ports/url.js), Buffer (scripts/host/node/ports/hostBytes.js) and makeRequest
// (lib/dataverse-auth.js, required at each gateRequest() that is handed no transport, as it was), and each barrier they make has its
// own create-pin and withhold-all screens. What the barrier does, and why, is said there.
const { urlPort } = require('../host/node/ports/url.js');
const { hostBytesPort } = require('../host/node/ports/hostBytes.js');
const { makePublicationBarriers, describeWithheld, describeWithheldApp, READER_FAULTS } = require('../../engine/gates/publication-barrier.js');

// The parser the barrier reads an address with: Node's, and, for an address read with no base (the publish screen's pathnameOf),
// the address's own text where Node's URL cannot parse it — a relative or malformed address — as the barrier read it before its
// parser was taken from its caller:
//   try { return new URL(String(url)).pathname; } catch { return String(url || ''); }
// The same reading as the create pin's binding (lib/publication-pin-screen.js) gives its screen. Resolved against a base (the create
// pin's and the withhold-all screen's reader) Node's null stays "not a URL".
const nodeUrl = urlPort();
const url = Object.freeze({
  parse(text, base) {
    if (base !== undefined) return nodeUrl.parse(text, base);
    return nodeUrl.parse(text) || { pathname: text };
  },
});
// A byte reader that throws (only for a value that is no plain body on Node) is read as a body that could not be read where the
// barrier read it so before its fold: the hold's 409 and a refused permit (engine/gates/publication-barrier.js, "The host's part").
const { createPublicationBarrier, createWithholdAllBarrier } = makePublicationBarriers(
  { url, hostBytes: hostBytesPort(), defaultTransport: () => require('./dataverse-auth.js').makeRequest },
  { readerFault: READER_FAULTS.UNREAD },
);

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { createPublicationBarrier, createWithholdAllBarrier, describeWithheld, describeWithheldApp };