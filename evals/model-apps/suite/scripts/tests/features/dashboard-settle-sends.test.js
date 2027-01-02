'use strict'; // @test area=features layer=entry kind=golden
// The dashboard paths that SEND (host/dashboard-reconcile.js settleDeclaredDashboard and host/dashboard-plain-publication.js
// openPlainDashboardPublication with its recovery of a recorded dashboard), run as a maker runs them and compared with what the code
// before the dashboard modules moved into the engine did: every request in order, each exit and stop, the binding store each build left,
// and the creation record as the disk held it when each create left (helpers/dashboard-settle-record.js; the fixture was recorded by that
// helper from the code before the move).
const test = require('node:test');
const assert = require('node:assert');
const { settleRecord } = require('../helpers/dashboard-settle-record.js');
const RECORDED = require('../fixtures/dashboard-settle-sends.json');

test('the dashboard creates, lost answers, reopens, other-form and duplicate answers send and record what they did before the move', async () => {
  assert.deepStrictEqual(await settleRecord(), RECORDED);
});
