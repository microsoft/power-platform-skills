'use strict';
// The configuration create writer's bridge as the library uses it: one table for this process. The logic is the module required
// below; it keeps no table of its own, so the one a bridge is attached in and the one the writer reads it from
// (configuration-create-writer.js) must be the same table, and this module is where both find it. Like that module it loads
// nothing else, so attaching a bridge still never loads the create writer or the modules it rests on.
const { createConfigurationCreateBridges } = require('../../engine/features/configuration/configuration-create-bridge.js');

// The exports are written out by name, so an ES-module importer of this path finds each of them.
const { attachConfigurationCreateBridge, configurationCreateBridgeOf } = createConfigurationCreateBridges();

module.exports = { attachConfigurationCreateBridge, configurationCreateBridgeOf };
