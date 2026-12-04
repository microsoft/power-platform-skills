'use strict';
// The default build's writer for NEW configuration rows (#807), at the path the released plugin loaded it from. Its rules live in
// engine/features/configuration/configuration-create-writer.js, made here once, when this module loads, over what the module
// has always used on Node, each as this module loaded it:
//   plan                         configuration-create-plan.js, the module itself (its members are read off it at each use, as they were)
//   bindings                     configuration-create-bindings.js, the module itself, the same way
//   state                        configuration-create-state.js, the module itself, the same way
//   withConfigurationWriteView   configuration-transport.js's, called with no receiver as the module called it
//   wait                         the Node wait port (setTimeout looked up at each wait, as the module's default sleep did)
// The bridge (build-model-app.js makeSdk attaches it to every build's SDK) lives in its own module with no requires, so a
// build without configuration never loads this one: lib/configuration-create-bridge.js. Its two functions are re-exported
// as themselves, taken after the rules have read the plan's tables, as the module took them.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const P = require('../lib/configuration-create-plan.js');
const B = require('../lib/configuration-create-bindings.js');
const S = require('../lib/configuration-create-state.js');
const { withConfigurationWriteView } = require('../lib/configuration-transport.js');
const { waitPort } = require('./node/ports/wait.js');
const { createConfigurationCreateWriter } = require('../../engine/features/configuration/configuration-create-writer.js');

const { createDefaultConfigurationWriter, classifyCreateAcknowledgment, classifyNewRulePublicationAcknowledgment } = createConfigurationCreateWriter({
  plan: P,
  bindings: B,
  state: S,
  withConfigurationWriteView: (...args) => withConfigurationWriteView(...args),
  ...waitPort(),
});
const { attachConfigurationCreateBridge, configurationCreateBridgeOf } = require('../lib/configuration-create-bridge.js');

module.exports = {
  attachConfigurationCreateBridge,
  configurationCreateBridgeOf,
  createDefaultConfigurationWriter,
  classifyCreateAcknowledgment,
  classifyNewRulePublicationAcknowledgment,
};
