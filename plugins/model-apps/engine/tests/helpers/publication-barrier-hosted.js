'use strict';
// Runs the publication barrier's decision matrix (publication-barrier-matrix.js) on the engine's own barrier inside the bare-V8 realm
// (helpers/hosted-realm.js): no Buffer, no URL. The barriers are made as a host without Node makes them — a url parse handed in from
// the test, the engine's own hostBytes port (engine/ports/host-bytes.js), for which every Uint8Array is the host's bytes, and the
// engine's default reader fault ('halt'). The realm has one kind of bytes, so the matrix's three byte forms are each a Uint8Array of
// this realm. Plain data out, compared with the golden the Node binding answers (scripts/tests/publication-barrier-matrix.test.js).
const { makePublicationBarriers } = require('../../gates/publication-barrier.js');
const { engineHostBytes } = require('../../ports/host-bytes.js');
const { barrierMatrix } = require('./publication-barrier-matrix.js');

// `parse(text, base)` → the url-facts of `text` resolved against `base`, or null (helpers/node-url-facts.js, handed in through realm-copy).
function hostedBarrierMatrix(parse) {
  // Read with no base, an address the parse cannot read is its own text, as the Node binding's parser answers it (scripts/lib/
  // publication-barrier.js): the golden is the local route's, which reads every address so.
  const url = { parse: (text, base) => (base !== undefined ? parse(text, base) : parse(text) || { pathname: text }) };
  const defaultTransport = () => { throw new Error('the matrix hands each barrier its transport'); };
  const barriers = makePublicationBarriers({ url, hostBytes: engineHostBytes(), defaultTransport });
  const same = (u8) => u8;
  return barrierMatrix(barriers, { host: same, plain: same, foreign: same });
}

module.exports = { hostedBarrierMatrix };
