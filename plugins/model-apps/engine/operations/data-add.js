'use strict';
// data.add - the build's sample-data phase as an engine operation: insert the spec's sample rows, table by table, parents first. It WRITES
// rows in the maker's environment. What an insert sends, when it is proved, and why an insert whose answer is lost is never sent again
// (SAMPLE_DATA_OUTCOME_UNKNOWN) is said in engine/transport/insert-outcome.js; the phase itself (engine/build/writer/sample-data.js) runs
// unchanged: the operation only hands it its ports.
//
// Sample rows can be many (a spec of 220,000 rows is a real one), and the engine copies its request once (the host's encoder) and keeps a
// snapshot of it. So the rows are NOT in the request: the input's spec comes without its `sampleData`, and the rows are read from the
// host's own object, by reference, through the environment port (sampleRows). Nothing here copies them; the phase reads them in place.
//
// Its I/O is the environment port, each method pinned once by the engine before run() (bindings.js pinPorts): a host that lacks one is
// refused CAPABILITY_UNAVAILABLE, naming it, before any row is read or any request is sent.
//   sampleRows()      - the spec's sample rows, `{ <table>: [row, ...] }`, the host's own object; undefined or null: none, even when the
//                     request's spec still carries some (the host's answer decides). Not snapshotted: the host keeps them unchanged
//                     until the operation settles;
//   withSampleRun(work) - runs `work({ origin, sdk, provision, dataModel, seeded, records, runner })` over the host's connection to the
//                     environment: the Maker SDK the rows are inserted with, the reads of the provisioning library, the data model the
//                     build's data-model phase answered (or the empty one when it did not run), `seeded` the keyless inserts this
//                     invocation already proved (a Map, or null), `records` the host's object each table's new ids are written into, and
//                     an optional `runner` (the build's own, so its steps keep the build's numbering) - without one the operation makes
//                     its own over emit();
//   emit(event)       - a step's progress, `{ phase, status, label, n, total }`, as the build's runner emits it;
//   line(text)        - a warning line, as the build writes it to stderr: one for each table whose rows have no key, which are added
//                     only while the table is empty (engine/features/tables/unkeyed-sample-rows.js).

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
// What only the run needs loads at its first call (lazy-functions.js): creating the engine loads the descriptor alone.
const { makeRunner } = lazyFunctions(() => require('../features/tables/entity-provision.js'));
const { sampleDataPhase } = lazyFunctions(() => require('../build/writer/sample-data.js'));
const { checkCollectionNames } = lazyFunctions(() => require('../features/tables/collection-names.js'));
const { phaseCall, sampleSteps, withRows } = lazyFunctions(() => require('../build/sample-rows.js'));

module.exports = {
  id: 'data.add',
  summary: 'Insert the spec\'s sample rows, parents first; a keyed group finds its rows already there and inserts only the missing ones.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['sampleRows', 'withSampleRun', 'emit', 'line'] },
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
  async run({ input, ports }) {
    const spec = withRows(input.spec, ports.environment.sampleRows());
    const dataModelInRun = input.dataModelInRun === true;
    return ports.environment.withSampleRun(async ({ origin, sdk, provision, dataModel, seeded, records, runner }) => {
      const steps = runner || makeRunner({ emit: (event) => ports.environment.emit(event), total: sampleSteps(spec, dataModelInRun).length });
      // The phase writes this call's new ids into an object of this call's own, then they go into the host's `records` as the phase
      // would have put them (Object.assign, at the same point: after the inserts). The answer counts this call's tables only: the host's
      // object may hold earlier entries, or members that throw when read, and neither is this run's to report.
      const own = {};
      const line = (text) => ports.environment.line(text);
      const call = phaseCall({ spec, sdk, provision, dataModelInRun, seeded, origin, line });
      // A build asked already, before it made its tables.
      if (!dataModelInRun) await checkCollectionNames({ spec, makesTables: false, addsRows: true, provision, alone: true, warn: (text) => line(`${text}\n`) });
      await sampleDataPhase(call, { runner: steps, result: { created: { records: own } }, dataModel });
      Object.assign(records, own);
      // Counts only: the ids stay in the host's `records`, which may hold as many as there are rows.
      return { tables: Object.keys(own).map((table) => ({ table, rows: Array.isArray(own[table]) ? own[table].length : 0 })) };
    });
  },
  // The answer (result-schema.js): each table that has new rows, and how many. The rows' ids are the host's (`records`), never this answer.
  result: R.object({
    tables: R.list(R.object({ table: R.authored, rows: R.count })),
  }),
};
