'use strict';
// The one `$batch` a protected create set may send, at the path the released plugin loaded it from. The rules live in
// engine/managed/managed-create-batch.js and read the request URL and the answer's bytes through a host; this module is that
// host on Node, made once when the module loads:
//   parseUrl   new URL(text)
//   bytesText  a Buffer's UTF-8 text, and undefined for anything else (a plain Uint8Array is read as the object it is,
//              as this module always read it)
//   apiPath    workflow-effect-context.js apiPath, as this module loaded it
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { apiPath } = require('./workflow-effect-context.js');
const { MAX_BATCH_PARTS, ROLES, parseCustomApiChangeset, constituentFault, createManagedCreateBatch } = require('../../engine/managed/managed-create-batch.js');

const { batchConfig, readChangesetAnswer } = createManagedCreateBatch({
  parseUrl: (text) => new URL(text),
  bytesText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : undefined),
  apiPath: (url) => apiPath(url),
});

module.exports = {
  MAX_BATCH_PARTS,
  ROLES,
  batchConfig,
  parseCustomApiChangeset,
  constituentFault,
  readChangesetAnswer,
};
