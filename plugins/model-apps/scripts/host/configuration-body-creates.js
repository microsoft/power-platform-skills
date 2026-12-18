'use strict';
// The protected body's creation adapter as the library uses it: one table for this process. The logic, and why it refuses what it
// refuses, is the module required below; it keeps no table of its own, so the one the build's runtime binds a context in
// (configuration-build.js bindBodyCreates) and the one the configuration writer looks it up in (configuration-artifacts.js
// bodyCreatesOf) must be the same table, and this module is where both find it.
const { familyAnswer, createBodyCreates } = require('../../engine/features/configuration/configuration-body-creates.js');

// The exports are written out by name, so an ES-module importer of this path finds each of them.
const { bindBodyCreates, bodyCreatesOf } = createBodyCreates();

module.exports = { familyAnswer, bindBodyCreates, bodyCreatesOf };
