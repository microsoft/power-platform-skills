'use strict';
// The Node binding of the binding-group openers (openBuildBindingGroups, protectedConfigurationInPlay): their logic is
// engine/build/writer/binding-groups.js, which takes the binding store of record as the writer's `stores.managedBindings` port and the target's
// URL parse as its `url` port; this file hands it the Node store — lib/managed-bindings.js openManagedContext and discoverManagedStore,
// the functions the writer's Node port is (lib/sdk-build.js nodeWriterPorts) — and the Node url port, so every caller keeps the API it
// had, the opener's contract on the workspace and lease port included. What the openers do, and why, is said there.
const { openManagedContext, discoverManagedStore } = require('../managed-bindings.js');
const { nodePorts } = require('../../host/node/ports.js');
const { createBindingGroupOpeners } = require('../../../engine/build/writer/binding-groups.js');

const { openBuildBindingGroups, protectedConfigurationInPlay } = createBindingGroupOpeners({
  stores: { managedBindings: { open: openManagedContext, discover: discoverManagedStore } },
  url: nodePorts().url,
});

module.exports = { openBuildBindingGroups, protectedConfigurationInPlay };
