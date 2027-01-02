'use strict'; // @test area=build layer=unit kind=behaviour
// The configuration recovery pins of one group (helpers/configuration-recover-cases.js GROUPS) run again, unchanged, over the recovery
// rules and the operation configuration.recover loaded with every global a fresh V8 context lacks shadowed (helpers/bare-engine-swap.js),
// in a child of their own, and pass. This group: configuration-recovery-pins.test.js and configuration-recover-dispatch.test.js, every
// fault kind, the dispatcher's sampled faults, the argument forms, an unreadable receipt moved aside, a second process holding the
// lease and a lease whose owner is gone. The other groups, the planted failure and the guard that the split lost nothing:
// configuration-recover-bare-v8*.test.js.
const test = require('node:test');
const { bareGroupProof } = require('../helpers/configuration-recover-cases.js');

test('the recovery pins and the dispatcher pins of the sampled faults, argument forms, quarantine and lease pass over the swapped modules', () => bareGroupProof('sample'));
