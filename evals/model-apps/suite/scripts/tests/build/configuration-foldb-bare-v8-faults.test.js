'use strict'; // @test area=build layer=unit kind=behaviour
// The fault pins of the protected configuration write modules (configuration-foldb-faults*.test.js: a lost answer, 400, 401, 412, 429
// and 500 at each protected write in turn, then the rerun) run again, unchanged, over the moved modules loaded with every global a
// fresh V8 context lacks shadowed (helpers/bare-engine-swap.js), and pass. One group of configuration-foldb-bare-v8.test.js's proof,
// in a file and a child process of its own (helpers/configuration-foldb-bare.js SUITE_GROUPS).
require('../helpers/configuration-foldb-bare.js').bareGroupProof('faults');
