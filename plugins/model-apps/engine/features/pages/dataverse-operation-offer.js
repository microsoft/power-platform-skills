'use strict';
// The built-in Dataverse operations a generative page may bind — exactly WhoAmI and RetrieveVersion — as the engine's
// `dataverseOperation.list` offers them (engine/operations/dataverse-operation-list.js), checked against the reviewed catalogue in
// engine/contract/dataverse-operations.js. Pure: no port, no request and no Node built-in; the catalogue is the engine's own module.
// Moved here unchanged from scripts/list-dataverse-operations.js, which prints what this answers.

// The pair this listing may offer, held here as well as in the catalogue: a catalogue that answers anything else — a third operation, another
// order or spelling, a weakened contract — is a failure of the producer, and the listing offers NOTHING rather than a partial or widened list.
const REVIEWED_PAIR = ['WhoAmI', 'RetrieveVersion'];
const DESCRIPTOR_KEYS = ['name', 'displayName', 'isFunction', 'bindingType', 'parameters', 'parameterKinds', 'response', 'outputPrivacy', 'invocation', 'requiresExplicitSelection'];
const VERIFICATION_KEYS = ['mode', 'environment', 'runtime', 'privileges'];

const isEntry = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (value, keys) => isEntry(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));

// The operation as the listing offers it — its own copy, members in the documented order — or null when it is not a reviewed, unbound,
// zero-input Function offered for a user-triggered call that the maker must select.
function offered(operation, name) {
  if (!sameKeys(operation, DESCRIPTOR_KEYS) || operation.name !== name) return null;
  const { response } = operation;
  if (operation.isFunction !== true || operation.bindingType !== 'Global' || operation.invocation !== 'user-triggered' || operation.requiresExplicitSelection !== true) return null;
  if (!Array.isArray(operation.parameters) || operation.parameters.length !== 0 || !sameKeys(operation.parameterKinds, [])) return null;
  if (typeof operation.displayName !== 'string' || !operation.displayName || typeof operation.outputPrivacy !== 'string' || !operation.outputPrivacy) return null;
  if (!sameKeys(response, ['typeName', 'properties']) || typeof response.typeName !== 'string' || !isEntry(response.properties)) return null;
  const properties = Object.entries(response.properties);
  if (!properties.length || properties.some(([, type]) => typeof type !== 'string' || !/^Edm\.[A-Za-z]+$/.test(type))) return null;
  return {
    name: operation.name,
    displayName: operation.displayName,
    isFunction: true,
    bindingType: 'Global',
    parameters: [],
    parameterKinds: {},
    response: { typeName: response.typeName, properties: Object.fromEntries(properties) },
    outputPrivacy: operation.outputPrivacy,
    invocation: 'user-triggered',
    requiresExplicitSelection: true,
  };
}

// The success body, or null when the catalogue cannot be loaded or is not exactly the reviewed pair. The module is loaded here, when the
// listing is asked for (after the command line's gate and its arguments), so a disabled run never depends on it, and a catalogue whose load
// throws is a listing of nothing rather than a failed run.
function listing() {
  let catalogue;
  try {
    catalogue = require('../../contract/dataverse-operations.js').getDataverseOperationCatalogue();
  } catch {
    return null;
  }
  if (!sameKeys(catalogue, ['catalogueVersion', 'verification', 'operations']) || catalogue.catalogueVersion !== 1) return null;
  const { verification, operations } = catalogue;
  if (!sameKeys(verification, VERIFICATION_KEYS) || verification.mode !== 'catalogue-only'
    || ['environment', 'runtime', 'privileges'].some((key) => verification[key] !== 'not-checked')) return null;
  if (!Array.isArray(operations) || operations.length !== REVIEWED_PAIR.length) return null;
  const listed = operations.map((operation, index) => offered(operation, REVIEWED_PAIR[index]));
  if (listed.some((operation) => operation === null)) return null;
  return {
    ok: true,
    catalogueVersion: 1,
    verification: { mode: 'catalogue-only', environment: 'not-checked', runtime: 'not-checked', privileges: 'not-checked' },
    operations: listed,
  };
}

module.exports = { REVIEWED_PAIR, listing };
