'use strict';
// customApi.list — the Custom APIs a generative page can bind to: { customApis: [{ name, displayName, isFunction, bindingType,
// boundEntityLogicalName?, parameterKinds, lookupParameters? }] } — Global ones, plus those bound to `entities` (the page's tables),
// sorted by name (engine/read/custom-apis.js says what is kept and why). Read-only. Its port is the environment's three methods:
// `customApiQuery(path)` sends one GET of `path` under the Web API root and answers the body, having refused an answer that is not
// a success with the host's own error; `origin()` is the environment's origin, asked only when an API carries a relationship link
// to compare; and `compareNames(a, b)` is the host's collation, called synchronously — the order the command line has always given
// names is its host's locale (String#localeCompare), which the engine does not reach, so the host hands it in (a hosted host binds
// its own, compare-text.js's code-unit order for one). The command line (scripts/list-custom-apis.js) binds its Dataverse request;
// a hosted host binds its own. A host that binds no environment port, or one without these methods, is refused
// CAPABILITY_UNAVAILABLE naming the port before any read. A failed read, or metadata the listing cannot trust, is the thrown error,
// reported as OPERATION_FAILED and kept whole under full diagnostics, so the command line prints its own words.
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { listCustomApis } = lazyFunctions(() => require('../read/custom-apis.js'));

module.exports = {
  id: 'customApi.list',
  summary: 'List the Custom APIs a generative page can bind to: Global ones and those bound to the given tables, with their declared parameter kinds.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['compareNames', 'customApiQuery', 'origin'] },
  services: ['url'],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      entities: { type: 'array', description: 'the page\'s tables (logical names) whose entity-bound APIs are listed too; none = Global APIs only' },
    },
  },
  async run({ input, ports, facts }) {
    const customApis = await listCustomApis(input.entities || [], {
      query: (path) => ports.environment.customApiQuery(path),
      origin: () => ports.environment.origin(),
      parseUrl: facts.parseUrl,
      compareNames: (a, b) => ports.environment.compareNames(a, b),
    });
    return { customApis };
  },
  // Every API is the environment's: a safe answer counts them and hands none of their names out.
  result: R.object({
    customApis: R.counted,
  }),
};
