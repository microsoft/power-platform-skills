'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle's --check over the verify-dispatch-retries recordings replayed with each async write held back (helpers/route-oracle-check-parts.js);
// route-oracle-build.test.js holds the parts whole.
const { checkPart, checkSlowTurns } = require('../helpers/route-oracle-check-parts.js');
checkPart('verify-slow-disk-dispatch-retries');
checkSlowTurns('verify', 'dispatch-read-429');
