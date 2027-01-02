'use strict'; // @test area=build layer=unit kind=behaviour
// The configuration recovery pins of one group (helpers/configuration-recover-cases.js GROUPS) run again, unchanged, over the recovery
// rules and the operation configuration.recover loaded with every global a fresh V8 context lacks shadowed (helpers/bare-engine-swap.js),
// in a child of their own, and pass. This group: configuration-recovery-pins-redaction.test.js and
// configuration-recover-dispatch-redaction.test.js, the unit prepared and never sent, which cancel-unsent resolves, and the redaction
// scan on both routes. The other groups, the planted failure and the guard that the split lost nothing:
// configuration-recover-bare-v8*.test.js.
const test = require('node:test');
const { bareGroupProof } = require('../helpers/configuration-recover-cases.js');

test('the recovery pins and the dispatcher pins of the unit never sent and the redaction scan pass over the swapped modules', () => bareGroupProof('redaction'));
