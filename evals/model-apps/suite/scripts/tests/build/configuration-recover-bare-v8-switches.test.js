'use strict'; // @test area=build layer=unit kind=behaviour
// The configuration recovery pins of one group (helpers/configuration-recover-cases.js GROUPS) run again, unchanged, over the recovery
// rules and the operation configuration.recover loaded with every global a fresh V8 context lacks shadowed (helpers/bare-engine-swap.js),
// in a child of their own, and pass. This group: configuration-recover-dispatch-switches.test.js, an accepted unit settled with a switch
// given false or a whitespace value, the lines the command line refuses as a usage error, and every switch spelling on every command,
// on both routes. The other groups, the planted failure and the guard that the split lost nothing:
// configuration-recover-bare-v8*.test.js.
const test = require('node:test');
const { bareGroupProof } = require('../helpers/configuration-recover-cases.js');

test('the dispatcher pins of every switch spelling and usage refusal pass over the swapped modules', () => bareGroupProof('switches'));
