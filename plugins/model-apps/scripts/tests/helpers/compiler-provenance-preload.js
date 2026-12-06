'use strict';
// Preloaded (`--require`) into a spawned command line: the optional page compiler's provenance
// (scripts/vendor/typescript/PROVENANCE.json) is unavailable as PROVENANCE_FAULT says, as on an install that lost, denied or
// half-wrote that one file: `missing` (ENOENT), `denied` (EACCES), `invalid-json` (not JSON), `no-minified` (JSON without the
// `minified` hashes the loader checks the compiler's bytes against). Every other file reads as it does.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

// MANIFEST_ROOT: another plugin folder whose provenance to change instead of this one's (a command line exported from another commit
// reads its own, record-download-oracle.js --scripts).
const ROOT = process.env.MANIFEST_ROOT ? path.resolve(process.env.MANIFEST_ROOT) : path.resolve(PLUGIN_ROOT);
const PROVENANCE = path.join(ROOT, 'scripts', 'vendor', 'typescript', 'PROVENANCE.json').toLowerCase();
const FAULT = process.env.PROVENANCE_FAULT;
const readFileSync = fs.readFileSync;

function refused(code, verb, file) {
  const error = new Error(`${code}: ${verb}, open '${file}'`);
  error.code = code;
  error.syscall = 'open';
  error.path = file;
  return error;
}

fs.readFileSync = function unavailableProvenance(file, ...rest) {
  if (typeof file !== 'string' || path.resolve(file).toLowerCase() !== PROVENANCE) return readFileSync.call(this, file, ...rest);
  if (FAULT === 'missing') throw refused('ENOENT', 'no such file or directory', file);
  if (FAULT === 'denied') throw refused('EACCES', 'permission denied', file);
  const read = readFileSync.call(this, file, ...rest);
  let text;
  if (FAULT === 'invalid-json') text = '{ "package": "typescript", ';
  else if (FAULT === 'no-minified') {
    const provenance = JSON.parse(Buffer.isBuffer(read) ? read.toString('utf8') : read);
    delete provenance.minified;
    text = JSON.stringify(provenance, null, 2);
  } else throw new Error(`compiler-provenance-preload: unknown PROVENANCE_FAULT ${JSON.stringify(FAULT)}`);
  return Buffer.isBuffer(read) ? Buffer.from(text) : text;
};
