'use strict';
// Send-once scope for the configuration writes (environment variables, connection references, Custom APIs, duplicate-detection
// rules, their solution membership and the solution's version number): a mutating request sent through a configuration-write
// view is sent once. The scope itself is engine/context/configuration-transport.js, which reads nothing but what it is handed;
// this path is its binding for the Node host's importers, with nothing of its own to supply (there is no ambient scope).

// Every export is a local name written out below, so an ES-module importer finds all five (old-path-esm-exports.test.js).
const { withConfigurationWrite, withConfigurationWriteView, configurationSendOnce, inConfigurationWrite, configurationWriteFacets } = require('../../engine/context/configuration-transport.js');

module.exports = { withConfigurationWrite, withConfigurationWriteView, configurationSendOnce, inConfigurationWrite, configurationWriteFacets };
