'use strict';
// The protected create driver of the configuration families at the path the released plugin loaded it from. Its rules live in
// engine/features/configuration/configuration-create-bindings.js, made here once, when this module loads (so the private inputs it
// holds against each planned row are one table per process, as they always were), over what the module has always used on Node,
// each as this module loaded it and called with no receiver as the module called it:
//   artifacts            configuration-artifacts.js, the module itself (its members are read off it at each use, as they were)
//   apiPath, headerValue workflow-effect-context.js's
//   sentProjection       managed-create-transport.js's
//   CODES, acceptSaved   managed-create-context.js's
//   createIntentCatalog  creates-port.js's
//   parseUrl             new URL(produce()) for a page link and new URL(produce(), base) for a request, the URL of this realm
//                        read at each call before its text is produced, with the arguments the module passed it
//   bytesText            a Buffer's UTF-8 text, undefined for anything else (a string is read as text by the rules)
//   cloneStructured      structuredClone(produce()), the global read at each call before its argument is produced, as the module read it
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { apiPath, headerValue } = require('../lib/workflow-effect-context.js');
const { sentProjection } = require('../lib/managed-create-transport.js');
const { CODES, acceptSaved } = require('../lib/managed-create-context.js');
// The rules load before creates-port.js: they reach creates-capabilities.js first, the order this module always loaded them in.
const { createConfigurationCreateBindings } = require('../../engine/features/configuration/configuration-create-bindings.js');
const { createIntentCatalog } = require('../lib/creates-port.js');
const A = require('../lib/configuration-artifacts.js');

const {
  NOT_FOUND_CODE, DELETE_CODE, PRIVATE_MISMATCH, KINDS, planOf, declarationSha256Of, artifactFor, acceptResultFor, postPlannedVariableValue,
  createClassifier, classifyConstituent, createSetClassifier, readConfigurationRow, readDefaultConfigurationRow, DEFAULT_READ_COLUMNS,
  decodeSelectedRow, decodeConfigurationRow, pinApiLabels, EV_TYPES, API_BINDINGS, API_STEPS, PARAM_TYPES, MATCH_CODES,
  readConfigurationConflicts, readAllPages, readComponentTypes, observe, editShapeOf, projectionOf, semanticOf, readMembers, ruleStateOf,
} = createConfigurationCreateBindings({
  artifacts: A,
  apiPath: (...args) => apiPath(...args),
  headerValue: (...args) => headerValue(...args),
  sentProjection: (...args) => sentProjection(...args),
  CODES,
  acceptSaved: (...args) => acceptSaved(...args),
  createIntentCatalog: (...args) => createIntentCatalog(...args),
  // A function, not an arrow: it tells a page link's one argument from a request's two (`arguments.length`), so the URL
  // constructor is never handed an explicitly undefined base it was not handed before.
  parseUrl: function parseUrl(produce, base) { return arguments.length < 2 ? new URL(produce()) : new URL(produce(), base); },
  bytesText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : undefined),
  cloneStructured: (produce) => structuredClone(produce()),
});

module.exports = {
  NOT_FOUND_CODE, DELETE_CODE, PRIVATE_MISMATCH, KINDS, planOf, declarationSha256Of, artifactFor, acceptResultFor, postPlannedVariableValue,
  createClassifier, classifyConstituent, createSetClassifier, readConfigurationRow, readDefaultConfigurationRow, DEFAULT_READ_COLUMNS,
  decodeSelectedRow, decodeConfigurationRow, pinApiLabels, EV_TYPES, API_BINDINGS, API_STEPS, PARAM_TYPES, MATCH_CODES,
  readConfigurationConflicts, readAllPages, readComponentTypes, observe, editShapeOf, projectionOf, semanticOf, readMembers, ruleStateOf,
};
