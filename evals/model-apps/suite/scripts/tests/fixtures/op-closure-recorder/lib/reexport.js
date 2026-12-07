'use strict';
// Re-exports the library's function and class: under the recorder both must stay the same objects as the library's own exports.
const util = require('./util.js');

module.exports = { used: util.used, Box: util.Box };
