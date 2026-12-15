'use strict';
// dataverseOperation.list — the built-in Dataverse operations a generative page may bind, exactly WhoAmI and RetrieveVersion, from the
// reviewed catalogue (engine/contract/dataverse-operations.js, checked by engine/features/pages/dataverse-operation-offer.js). It asks
// the environment nothing: no token, no request, no port. The catalogue is what is offered, not a check that an environment has an
// operation, that the page player can call it, or that the signed-in user may — the answer says so (`verification`).
//
// A catalogue that cannot be read, or is not exactly the reviewed pair, offers NOTHING: the run fails with the one reviewed sentence
// (OPERATION_FAILED, details.reason 'catalogue_unavailable'), never a partial or widened list.
//
// A local operation only: the command line (scripts/list-dataverse-operations.js) runs it behind the "dataverse-operations" feature
// flag, which it reads from its own process environment, and no host carries that switch.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { listing } = lazyFunctions(() => require('../features/pages/dataverse-operation-offer.js'));

// The sentence a run that offers nothing answers: the catalogue contract's own (engine/contract/dataverse-operations.js
// catalogue_unavailable), held here too so a catalogue that cannot be loaded cannot take the sentence with it.
const CATALOGUE_UNAVAILABLE = 'The built-in operation catalogue could not be read. No built-in operations were offered.';

module.exports = {
  id: 'dataverseOperation.list',
  summary: 'List the built-in Dataverse operations (WhoAmI, RetrieveVersion) a generative page may bind, from the reviewed catalogue.',
  mutates: false,
  capabilities: [],
  conditionalCapabilities: [],
  calls: {},
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  features: 'none',
  input: { type: 'object', required: [], properties: {} },
  async run({ failure, CODES }) {
    const body = listing();
    return body || failure(CODES.OPERATION_FAILED, CATALOGUE_UNAVAILABLE, { details: { reason: 'catalogue_unavailable' } });
  },
  // The listing as the command line prints it: the reviewed catalogue's own words, each operation's response a map of property name
  // to its Edm type.
  result: R.object({
    ok: R.boolean,
    catalogueVersion: R.count,
    verification: R.object({ mode: R.authored, environment: R.authored, runtime: R.authored, privileges: R.authored }),
    operations: R.list(R.object({
      name: R.authored,
      displayName: R.authored,
      isFunction: R.boolean,
      bindingType: R.authored,
      parameters: R.list(R.authored),
      parameterKinds: R.object({}),
      response: R.object({ typeName: R.authored, properties: R.requested }),
      outputPrivacy: R.authored,
      invocation: R.authored,
      requiresExplicitSelection: R.boolean,
    })),
  }),
  CATALOGUE_UNAVAILABLE,
};