'use strict';
// solution.provision — create a Dataverse solution under a publisher: the one named, else the environment's default. Writes one
// solution row; reads publishers and the Default solution first.
//
// The environment is the maker SDK's client surface: queryRecords and createSolution. On the command line that is the SDK itself
// (scripts/provision-solution.js builds it and hands it in as `environment`), so the requests are the ones the script always sent;
// a host supplies its own port with those two methods. A host that supplies none is refused CAPABILITY_UNAVAILABLE, naming the
// port, before any request.
//
// Refusals: an invalid unique name (INVALID_INPUT, before any request), and no publisher to make it under (INVALID_INPUT, after the
// reads only), each naming its input field as a finding — what the safe envelope keeps of an INVALID_INPUT, whose text it drops.
// A failed request is the thrown error, which the dispatcher reports as OPERATION_FAILED with its text.
const { R } = require('../contract/result-schema.js');
const uniqueNameProblem = (...args) => require('../features/solution/provision.js').uniqueNameProblem(...args);
const findPublisher = (...args) => require('../features/solution/provision.js').findPublisher(...args);
const noPublisher = (...args) => require('../features/solution/provision.js').noPublisher(...args);
const solutionRequest = (...args) => require('../features/solution/provision.js').solutionRequest(...args);

module.exports = {
  id: 'solution.provision',
  summary: 'Create a Dataverse solution under a named publisher, or the environment\'s default publisher.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['queryRecords', 'createSolution'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['uniqueName', 'friendlyName'],
    properties: {
      uniqueName: { type: 'string', description: 'the solution\'s unique name: a letter, then letters, digits or underscores' },
      friendlyName: { type: 'string', description: 'its display name' },
      description: { type: 'string', description: 'its description (default: "<friendlyName> (created by Power Platform model-apps)")' },
      version: { type: 'string', description: 'its version (default 1.0.0.0)' },
      publisherUniqueName: { type: 'string', description: 'the publisher to make it under (default: the environment\'s default publisher)' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    const problem = uniqueNameProblem(input.uniqueName);
    if (problem) return failure(CODES.INVALID_INPUT, problem, { details: { field: 'uniqueName' }, safe: { findings: [{ code: 'invalid', path: ['uniqueName'] }] } });
    const publisher = await findPublisher((table, options) => ports.environment.queryRecords(table, options), input.publisherUniqueName || null);
    if (!publisher) return failure(CODES.INVALID_INPUT, noPublisher(input.publisherUniqueName), { details: { field: 'publisherUniqueName' }, safe: { findings: [{ code: 'invalid', path: ['publisherUniqueName'] }] } });
    const created = await ports.environment.createSolution(solutionRequest(input, publisher));
    return {
      solutionId: created.id,
      uniqueName: input.uniqueName,
      friendlyName: input.friendlyName,
      publisherUniqueName: publisher.uniquename,
      publisherPrefix: publisher.customizationprefix,
    };
  },
  // The new row's id is the environment's; the names are the caller's, and the publisher's are read from the environment.
  result: R.object({
    solutionId: R.presence,
    uniqueName: R.authored,
    friendlyName: R.authored,
    publisherUniqueName: R.presence,
    publisherPrefix: R.presence,
  }),
};
