'use strict';
// The Node binding of the run-wide table publication barrier: its logic is engine/gates/publication-barrier.js, which takes the URL
// parsers, the reading of a byte body and the default transport as ports. This file makes the barrier's two constructors ONCE, when
// it loads, over the Node adapters the barrier read through before it moved into the engine — the pin screen's parser and byte
// reader (lib/publication-pin-screen-ports.js) for every address and body, the withhold-all screen's parser
// (lib/withhold-all-batch-ports.js) for each part of a `$batch` under withhold-all; made when the first of the bindings that read
// through them loads, and the same instances whichever loads first — and makeRequest (lib/dataverse-auth.js, required at each
// gateRequest() that is handed no transport, as it was). Each barrier they make has its own create-pin and withhold-all screens.
// What the barrier does, and why, is said there.
const { makePublicationBarriers, describeWithheld, describeWithheldApp, READER_FAULTS } = require('../../engine/gates/publication-barrier.js');
const pinScreenPorts = require('../lib/publication-pin-screen-ports.js');
const withholdAllPorts = require('../lib/withhold-all-batch-ports.js');

// A byte reader that throws (only for a value that is no plain body on Node), or a request whose own `body` property throws, is
// read as a body that could not be read where the barrier read it so before its fold: the hold's 409 and a refused permit
// (engine/gates/publication-barrier.js, "The host's part").
const { createPublicationBarrier, createWithholdAllBarrier } = makePublicationBarriers(
  { url: pinScreenPorts.url, batchUrl: withholdAllPorts.url, hostBytes: pinScreenPorts.hostBytes, defaultTransport: () => require('../lib/dataverse-auth.js').makeRequest },
  { readerFault: READER_FAULTS.UNREAD },
);

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { createPublicationBarrier, createWithholdAllBarrier, describeWithheld, describeWithheldApp };