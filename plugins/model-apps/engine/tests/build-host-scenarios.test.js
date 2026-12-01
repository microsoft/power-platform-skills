'use strict'; // @test area=build layer=root kind=behaviour
// Golden vectors of the build host's decision tables (helpers/build-host-scenarios.js): which host an invocation runs on, what the
// engine is told, how its bootstrap reads are shared, and the order in which a run is ended and where a failure met while ending is
// kept. The golden was recorded from the code before it moved, and the same trace must come out of it wherever it now runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { traceWith } = require('./helpers/build-host-scenarios.js');

const GOLDEN = path.join(__dirname, 'fixtures', 'build-host-scenarios.golden.json');
const golden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

test('the build host decides, informs and ends a run as the golden recorded (Node)', async () => {
  const select = require('../../scripts/host/build-host-select.js');
  assert.deepEqual(JSON.parse(await traceWith(select)), golden());
});

test('a net made without a report port is refused by name, before the root is touched', () => {
  const { settleNet } = require('../../scripts/host/build-host-select.js');
  const touched = [];
  const built = new Proxy({}, { get: (_, key) => { touched.push(key); return async () => {}; } });
  for (const ports of [undefined, null, {}, { report: 'stderr' }]) {
    assert.throws(() => settleNet(built, ports), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === 'report');
  }
  assert.deepEqual(touched, []);
});