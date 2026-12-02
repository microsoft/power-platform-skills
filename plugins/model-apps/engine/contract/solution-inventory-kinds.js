'use strict';
// What solution.inspect (read/solution-inventory.js) reads and what it does not claim: data only, so the operation's descriptor
// (operations/solution-inspect.js) can declare its input and result without loading the inventory reader.

// ArtifactType of the bundled SDK (scripts/vendor/cds-maker-sdk.v2.d.ts): the kinds fetchSolution() can return.
const SUPPORTED_KINDS = Object.freeze([
  'form', 'view', 'businessRule', 'app', 'command', 'chart', 'dashboard', 'genPage', 'bpf',
  'environmentVariable', 'connectionReference', 'fieldSecurityProfile', 'customApi', 'duplicateRule',
]);

// What the inventory is not, said in every answer.
const LIMITS = Object.freeze([
  'Lists only the artifact kinds in supportedKinds; a component of any other kind is not read and not counted.',
  'An unmanaged table held with all its subcomponents is expanded into its forms, views, charts and business rules; a managed one, or one with managed members, is listed in notExpanded and its members are not listed.',
  'This is not a list of everything the solution owns, and not a set of artifacts that can be moved on their own.',
]);

module.exports = { SUPPORTED_KINDS, LIMITS };
