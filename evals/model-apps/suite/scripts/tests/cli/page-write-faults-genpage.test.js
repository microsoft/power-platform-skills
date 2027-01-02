'use strict'; // @test area=cli layer=entry kind=pin
// genpage.js with one write failing — lost, 401, 412, 429, 500 — at each write in turn, and the same command line run again after it: pinned in
// golden/page-write-faults-genpage.json (helpers/page-write-faults.js). Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const { checkFaults } = require('../helpers/page-write-faults.js');

test('genpage.js answers and sends what its pin recorded when each write in turn fails, and when run again after it', { timeout: 10 * 60 * 1000 }, () => checkFaults('genpage', 'genpage.js'));