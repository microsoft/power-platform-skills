'use strict';
// A leaf alias: SHA-256 lives in engine/support/sha256.js. This old path stays for the importers that still name it (scripts/lib's page
// modules and the tests that pin them), so moving the helper changed nothing they load or compute. It re-exports; it holds no code of its own.
// The promise is the surface and what today's importers hash (text, and this realm's Uint8Array or Buffer), not every old edge result.
// Three inputs answer differently now, and safely: a Uint8Array from another realm is hashed as its bytes (the old code hashed it as
// the text String() gave, '1,2,3' for [1, 2, 3]); a view of a detached buffer is SUPPORT_DETACHED_BYTES, and a value String() cannot
// convert (Object.create(null)) is SUPPORT_NOT_TEXT, where both were bare TypeErrors.
module.exports = require('../support/sha256.js');
