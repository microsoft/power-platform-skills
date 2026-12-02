'use strict';
// Runs the create pin's screen (publication-pin-screen-vectors.js) and the withhold-all screen (withhold-all-batch-vectors.js) on the
// engine's own modules inside the bare-V8 realm (helpers/hosted-realm.js): no Buffer, no URL. Each screen is made as a host without
// Node makes it — a url parse handed in from the test, and the engine's own hostBytes port (engine/ports/host-bytes.js), for which
// every Uint8Array is the host's bytes. Plain data out, compared with the goldens the Node bindings answer.
const { makePublicationPinScreen } = require('../../gates/publication-pin-screen.js');
const { makeWithholdAllBatch, MAX_BATCH_TEXT, MAX_BATCH_PARTS, MAX_XML_ELEMENTS } = require('../../gates/withhold-all-batch.js');
const { engineHostBytes } = require('../../ports/host-bytes.js');
const { screenVectors, bodyTextVectors } = require('./publication-pin-screen-vectors.js');
const { withholdVectors } = require('./withhold-all-batch-vectors.js');

// `parse(text, base)` → the url-facts of `text` resolved against `base`, or null (helpers/node-url-facts.js, handed in through realm-copy).
function hostedPublicationScreens(parse) {
  const url = { parse: (text, base) => parse(text, base) };
  const pin = makePublicationPinScreen({ url, hostBytes: engineHostBytes() });
  const { screenWithheldAll } = makeWithholdAllBatch({ url });
  const bytesOf = (numbers) => new Uint8Array(numbers);
  return {
    screen: screenVectors(pin),
    bodyText: bodyTextVectors(pin.bodyText, bytesOf, bytesOf),
    withhold: withholdVectors({ screenWithheldAll, MAX_BATCH_TEXT, MAX_BATCH_PARTS, MAX_XML_ELEMENTS }, bytesOf),
  };
}

module.exports = { hostedPublicationScreens };
