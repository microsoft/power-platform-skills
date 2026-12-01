'use strict';
// The Node binding of the create pin's screen: its logic is engine/gates/publication-pin-screen.js, which takes the URL parser as
// a port and keeps its per-attempt record per screen. This file makes ONE screen over Node's parser (scripts/host/node/ports.js
// `url`), so every caller shares that record as it did before the split, and reads a request body as text, which needs Node's
// Buffer. What the screen does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { makePublicationPinScreen } = require('../../engine/gates/publication-pin-screen.js');

const screen = makePublicationPinScreen({ url: nodePorts().url });
const { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf } = screen;

// A request's body as text, as the barrier reads it (scripts/lib/publication-barrier.js screenPublish, isPublish): a string as
// it is, a Buffer as UTF-8, no body as '', and anything else (a plain Uint8Array included) as null, a body that cannot be read.
function bodyText(body) {
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  return body == null ? '' : null;
}

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape.
module.exports = { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText };
