'use strict';
// The send permit records of the publication barrier: their logic is engine/gates/publication-permits.js, which reads nothing of
// its host. This path keeps the module's exports for its callers.
const { permitRecord, permitFor, permitFacets } = require('../../engine/gates/publication-permits.js');

// One object literal of names, as before the split (scripts/tests/old-path-esm-exports.test.js).
module.exports = { permitRecord, permitFor, permitFacets };