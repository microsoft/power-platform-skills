'use strict';
// The Node binding of the binding-group openers (openBuildBindingGroups, protectedConfigurationInPlay): their logic is
// engine/build/writer/binding-groups.js, which makes the binding store's rules over the writer's `stores.managedBindings` file store and
// reads the target's URL through its `url` port; this file hands it the Node file store (scripts/host/node/ports/managedBindings.js,
// the object the writer's Node port is: host/sdk-build.js nodeWriterPorts) and the Node url port, so every caller keeps the API it had,
// the opener's contract on the workspace and lease port included. What the openers do, and why, is said there.
// Made here, before the url port and the openers are required, where the store module loaded before the cut: its helpers load in
// the same order as they did.
const { managedBindingsPort } = require('../../host/node/ports/managedBindings.js');
const managedBindingsStore = managedBindingsPort();
const { nodePorts } = require('../../host/node/ports.js');
const { createBindingGroupOpeners } = require('../../../engine/build/writer/binding-groups.js');

const { openBuildBindingGroups, protectedConfigurationInPlay } = createBindingGroupOpeners({
  stores: { managedBindings: managedBindingsStore },
  url: nodePorts().url,
});

module.exports = { openBuildBindingGroups, protectedConfigurationInPlay };
