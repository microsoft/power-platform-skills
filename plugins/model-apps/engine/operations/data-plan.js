'use strict';
// data.plan — the build's sample-data dry run as an engine operation: the sample-data steps a build would run for a spec, in its order —
// securing the seeded columns first when the data-model phase does not run in the same build, then one step per table with rows and how
// many. It reads nothing from the environment and writes nothing.
//
// The rows are not in the request (data-add.js says why: the engine copies its request, and sample rows can be many): the input's spec
// comes without its `sampleData`, and the rows are read from the host's own object, by reference, through the environment port:
//   sampleRows() — the spec's sample rows, `{ <table>: [row, …] }` (undefined or null: none, even when the request's spec still
//                  carries some: the host's answer decides). Pinned once by the engine before run()
//                  (bindings.js pinPorts): a host that lacks it is refused CAPABILITY_UNAVAILABLE, naming it.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
// What only the run needs loads at its first call (lazy-functions.js): creating the engine loads the descriptor alone.
const { sampleSteps, withRows } = lazyFunctions(() => require('../build/sample-rows.js'));

module.exports = {
  id: 'data.plan',
  summary: 'Preview the sample-data steps a build would run: securing the seeded columns, then each table\'s rows and how many.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['sampleRows'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'object', description: 'the App Spec, without its sampleData (the rows are read through environment.sampleRows)' },
      dataModelInRun: { type: 'boolean', description: 'true when the build\'s data-model phase runs before this one (it then secures the seeded columns itself)' },
    },
  },
  run({ input, ports }) {
    const spec = withRows(input.spec, ports.environment.sampleRows());
    return { steps: sampleSteps(spec, input.dataModelInRun === true).map(({ phase, label }) => ({ phase, label })) };
  },
  // The answer (result-schema.js): the steps, each the build's own plan line.
  result: R.object({
    steps: R.list(R.object({ phase: R.engine(['sample-data']), label: R.authored })),
  }),
};
