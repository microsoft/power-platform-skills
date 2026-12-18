'use strict';
// The `managedBindings` key of the Node ports: the file store the writer's `stores.managedBindings` port is on a Node host
// (engine/ports/writer.js declares it; scripts/host/node/managed-bindings-store.js is the store and says what each member does).
// Not composed in ports.js: the store takes its lease over the Node ports (it requires ports.js), so composing it there would close a
// require cycle through the factory and charge every importer of ports.js with the store's reach. The three bindings that hand it —
// host/managed-bindings.js, host/build-writer/binding-groups.js and host/sdk-build.js — require this module.
//
// Answers the one store the module made when it loaded, not a new one per call: the store takes its helpers when it loads, as the
// store module took them before the cut, and every binding hands the same object (by identity) to the writer's port.
function managedBindingsPort() {
  return require('../managed-bindings-store.js').managedBindingsStore;
}

module.exports = { managedBindingsPort };
