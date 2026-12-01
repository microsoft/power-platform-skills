'use strict'; // @test area=engine-core layer=root kind=behaviour
// The bare-V8 write ports (helpers/hosted-ports.js), each loaded into a bare V8 context and held to the
// SAME conformance modules the memory host and the Node adapters pass (engine/tests/port-conformance/). A case that needs a
// fixture capability these ports do not offer (an unreadable-token clock, a second store over one folder, the owner service)
// skips by the module's own rule, so what passes here is exactly what a bare write proof may lean on.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { createRealmCopy } = require('./helpers/realm-copy.js');
const { registerRecordsConformance } = require('./port-conformance/records.js');
const { registerStorageConformance } = require('./port-conformance/storage.js');
const { registerClockConformance } = require('./port-conformance/clock.js');
const { registerEntropyConformance } = require('./port-conformance/entropy.js');
const { registerCancelConformance } = require('./port-conformance/cancel.js');

// One bare context for the whole file: every case makes fresh ports inside it, so no state crosses cases, and the engine
// modules the ports require are the bare copies — never this realm's.
const { exports: bare } = loadBare({
  ports: 'tests/helpers/hosted-ports.js',
  storage: 'transport/memory-storage-port.js',
  cancel: 'ports/cancel.js',
  records: 'ports/records.js',
});

// The conformance modules compare answers by deepStrictEqual (prototypes included) and errors by class, so each bare port is
// handed over through a copying membrane (helpers/realm-copy.js): answers arrive as this realm's values, and a lease handle
// handed back arrives as the bare original.
function recordsFixture(options = {}) {
  return async () => {
    const clock = bare.ports.createHostedClock();
    const made = bare.ports.createHostedRecords({ clock, listMax: 3, ...options });
    return {
      port: createRealmCopy().toHost(made.port),
      elapse: (ms) => clock.advance(ms),
      recordWaitMs: options.waitMs === undefined ? 1000 : options.waitMs,
      inject: (target, spec) => made.inject(target, spec),
      writeInjections: ['busy', 'unreadable', 'conflict'],
      damage: (name, kind) => made.damage(name, kind),
      plantLease: (name, family, holder) => made.plantLease(name, family, holder),
      releasePlanted: (name, family) => made.releasePlanted(name, family),
      listMax: 3,
      finish: async ({ misuse = 0 } = {}) => made.assertDone({ misuse }),
    };
  };
}
registerRecordsConformance('hosted records (bare, cas)', recordsFixture());

// The same store seen through a namespace: the run's holds and dispatch evidence live in views like this one, so a view must
// keep the whole contract, not only the happy path. Its planted holders are planted through the view's own names.
registerRecordsConformance('hosted records (bare, cas, the holds view)', async () => {
  const clock = bare.ports.createHostedClock();
  const made = bare.ports.createHostedRecords({ clock, listMax: 3 });
  return {
    port: createRealmCopy().toHost(made.view('holds')),
    elapse: (ms) => clock.advance(ms),
    recordWaitMs: 1000,
    damage: (name, kind) => made.damage(`holds/${name}`, kind),
    listMax: 3,
    finish: async ({ misuse = 0 } = {}) => made.assertDone({ misuse }),
  };
});
