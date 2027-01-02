'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle's --check over the verify-dispatch-retries part of the verify recordings (helpers/route-oracle-check-parts.js);
// route-oracle-build.test.js holds the parts whole.
require('../helpers/route-oracle-check-parts.js').checkPart('verify-dispatch-retries');
