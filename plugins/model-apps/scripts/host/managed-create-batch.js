'use strict';
// The one `$batch` a protected create set may send, at the path the released plugin loaded it from. The rules live in
// engine/managed/managed-create-batch.js and read the request URL and the answer's bytes through a host; this module is that
// host on Node:
//   batchConfig          parseUrl = new URL(text), made once when the module loads; it reads no URL classifier
//   readChangesetAnswer  at each call, as this path always did, reads managed-create-transport.js `answerOf` (the identity rule
//                        the transport made over the URL classifier it took when IT loaded), then reads the answer through it, with
//                        bytesText = a Buffer's UTF-8 text, and undefined for anything else (a plain Uint8Array is read as the
//                        object it is, as this module always read it)
// The transport is required at that call, never when this module loads: it requires this module, and this path never loaded it
// at load.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { MAX_BATCH_PARTS, ROLES, parseCustomApiChangeset, constituentFault, createManagedCreateBatch, createChangesetReader } = require('../../engine/managed/managed-create-batch.js');

const { batchConfig } = createManagedCreateBatch({ parseUrl: (text) => new URL(text) });
const bytesText = (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : undefined);

function readChangesetAnswer(res, admitted) {
  const { answerOf } = require('../lib/managed-create-transport.js');
  return createChangesetReader({ bytesText, answerOf: (r, e) => answerOf(r, e) }).readChangesetAnswer(res, admitted);
}

module.exports = {
  MAX_BATCH_PARTS,
  ROLES,
  batchConfig,
  parseCustomApiChangeset,
  constituentFault,
  readChangesetAnswer,
};