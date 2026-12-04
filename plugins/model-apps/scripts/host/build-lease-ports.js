'use strict';
// The ports of one build lease at the path the released plugin loaded them from. Their rules live in engine/build/apply-lease-ports.js;
// this path forwards them, so a caller that still requires (or ES-module imports) it finds the same nine functions and values, in the
// order the module exported them. The exports are written out by name, not spread: Node reads a CommonJS module's named exports from
// its source, and a spread would hide them from an ES-module importer.
const {
  createPlainFacet, createTerminalOpener, createLeasePublication, createLeaseThemes, createLeaseWorkflow, readerClient, createPageAcquirer,
  createIsolatedReader, READER_CODES,
} = require('../../engine/build/apply-lease-ports.js');

module.exports = { createPlainFacet, createTerminalOpener, createLeasePublication, createLeaseThemes, createLeaseWorkflow, readerClient, createPageAcquirer, createIsolatedReader, READER_CODES };
