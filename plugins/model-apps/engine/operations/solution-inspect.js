'use strict';
// solution.inspect - a solution's unique name, display name, version, managed state and publisher, and with `includeArtifacts` the
// artifacts the SDK can read of it, by kind, and what it could not read (engine/read/solution-inventory.js says what the inventory
// leaves out, and why the answer can be `ok: false` while the operation succeeds: a read that failed is reported in the answer as its
// code, HTTP status and fixed words, never the service's text). Read-only, and held to it: every request goes through
// readOnlyHttpClient, which counts the GETs and refuses a write before it is sent.
// Its port is the environment's two methods: `sdkHttpClient()`, the SDK HttpClient (get/post/patch/delete...) of the environment, and
// `makeSdk(client)`, a Maker SDK over the client handed to it (the read-only wrapper) and a throwaway workspace the host removes when
// the run ends - the SDK's fetchSolution copies every artifact it reads into one. The command line (scripts/solutions.js) binds its
// az-token client and throwaway SDK; a hosted host binds its own. A host that binds no environment port, or one without these methods,
// is refused CAPABILITY_UNAVAILABLE naming the port before any read.
const { R } = require('../contract/result-schema.js');
const { SUPPORTED_KINDS, LIMITS } = require('../contract/solution-inventory-kinds.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { inspectSolution } = lazyFunctions(() => require('../read/solution-inventory.js'));

module.exports = {
  id: 'solution.inspect',
  summary: 'Inspect a solution, read-only: its names, version, managed state and publisher, and optionally the artifacts the SDK can read of it, by kind.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['makeSdk', 'sdkHttpClient'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      solution: { type: 'string', description: 'the solution\'s unique name or id' },
      includeArtifacts: { type: 'boolean', description: 'also list the artifacts the SDK can read of it, by kind, and what it could not read' },
    },
  },
  async run({ input, ports }) {
    return inspectSolution({
      httpClient: ports.environment.sdkHttpClient(),
      makeSdk: (client) => ports.environment.makeSdk(client),
      solution: input.solution,
      includeArtifacts: input.includeArtifacts === true,
    });
  },
  // The solution, its artifacts and its publisher are the environment's: a safe answer says whether the read was whole, counts what it
  // found and keeps the request counts. The kinds it reads and the limits it states are the engine's own words, kept whole; the count
  // by kind is keyed by kind names the environment answered (an unknown kind among them), so it is only said to be there.
  result: R.object({
    ok: R.boolean,
    solution: R.presence,
    error: R.presence,
    inventory: R.object({
      supportedKinds: R.list(R.engine(SUPPORTED_KINDS)),
      byKind: R.presence,
      artifacts: R.counted,
      notExpanded: R.counted,
      skipped: R.counted,
      unknownKinds: R.counted,
      complete: R.boolean,
      limits: R.list(R.engine(LIMITS)),
    }),
    cost: R.object({ gets: R.count, refusedWrites: R.count }),
  }),
};
