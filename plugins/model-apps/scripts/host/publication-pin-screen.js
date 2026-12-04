'use strict';
// The Node binding of the create pin's screen: its logic is engine/gates/publication-pin-screen.js, which takes the URL parser and
// the reading of a byte body as ports and keeps its per-attempt record per screen. This file makes ONE screen when it loads, over
// Node's parser and Buffer as lib/publication-pin-screen-ports.js makes them (the address read as its own text where Node's URL
// cannot parse it, as the module read it before its split), so every caller of this module shares that record as every caller
// shared the module's own record before it was split. The publication barrier no longer screens through this one: each barrier
// makes its own screen in the engine (engine/gates/publication-barrier.js), over the same two adapters. What the screen does, and
// why, is said there.
const { url, hostBytes } = require('../lib/publication-pin-screen-ports.js');
const { makePublicationPinScreen } = require('../../engine/gates/publication-pin-screen.js');

const screen = makePublicationPinScreen({ url, hostBytes });
const { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText } = screen;

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText };