'use strict';
// The Node binding of the withhold-all screen: its logic is engine/gates/withhold-all-batch.js, which takes the URL parser as a port.
// This file makes ONE screen when it loads, over Node's parser as lib/withhold-all-batch-ports.js makes it, as the module read every
// batch part's address with Node's URL before it was split. What the screen does, and why, is said there.
const { url } = require('../lib/withhold-all-batch-ports.js');
const { makeWithholdAllBatch, MAX_BATCH_TEXT, MAX_BATCH_PARTS, MAX_XML_ELEMENTS } = require('../../engine/gates/withhold-all-batch.js');

const { screenWithheldAll } = makeWithholdAllBatch({ url });

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { screenWithheldAll, MAX_BATCH_TEXT, MAX_BATCH_PARTS, MAX_XML_ELEMENTS };