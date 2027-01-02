'use strict'; // @test area=build layer=unit kind=golden
// A fault at each write of a first configuration build, in turn (an answer lost after the org committed the request, 401, 412, 429,
// 500) and the next build after it, through the library route (plan, apply) with a stable create port; and an answer lost at each
// write of the build runtime (host/configuration-build.js) with the build's default create writer. Pinned at the old paths against
// answers recorded from the code before it moved into the engine (fixtures/configuration-fold-faults.json); the runtime's refusals
// are pinned in configuration-fold-runtime-faults.test.js. What a case records: helpers/configuration-fold-faults-suite.js.
//
// CONFIGURATION_FOLD_FAULTS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const { faultSuite } = require('../helpers/configuration-fold-faults-suite.js');

faultSuite({
  fixture: 'configuration-fold-faults.json',
  record: process.env.CONFIGURATION_FOLD_FAULTS_RECORD === '1',
  plan: [['library', ['lost', '401', '412', '429', '500']], ['runtime', ['lost']]],
});
