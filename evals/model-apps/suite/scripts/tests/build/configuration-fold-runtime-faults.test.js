'use strict'; // @test area=build layer=unit kind=golden
// A 401, 412, 429 and 500 answer at each write of a first build of the build runtime (host/configuration-build.js) with the build's
// default create writer, in turn, and the next build after it. Pinned at the old paths against answers recorded from the code before
// it moved into the engine (fixtures/configuration-fold-runtime-faults.json); the library route and the runtime's lost answers are
// pinned in configuration-fold-faults.test.js. What a case records: helpers/configuration-fold-faults-suite.js.
//
// CONFIGURATION_FOLD_FAULTS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const { faultSuite } = require('../helpers/configuration-fold-faults-suite.js');

faultSuite({
  fixture: 'configuration-fold-runtime-faults.json',
  record: process.env.CONFIGURATION_FOLD_FAULTS_RECORD === '1',
  plan: [['runtime', ['401', '412', '429', '500']]],
});
