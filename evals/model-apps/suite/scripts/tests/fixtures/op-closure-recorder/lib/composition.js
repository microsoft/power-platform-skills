'use strict';
// A host composition loaded lazily inside an operation: at its load it calls a helper and makes a port. The port's making is the
// host's; the module and the helper are the operation's.
const util = require('./util.js');
const { cleanPort } = require('./makers.js');

util.atCompositionLoad();
const port = cleanPort();

module.exports = { port };
