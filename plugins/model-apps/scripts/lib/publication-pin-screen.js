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

const screen = makePublicationPinScreen({ url: urlPort(), hostBytes: hostBytesPort() });
const { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText } = screen;

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText };
