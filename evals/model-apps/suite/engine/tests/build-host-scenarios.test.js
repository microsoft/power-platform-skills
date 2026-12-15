'use strict'; // @test area=build layer=root kind=behaviour
// Golden vectors of the build host's decision tables (helpers/build-host-scenarios.js): which host an invocation runs on, what the
// engine is told, how its bootstrap reads are shared, and the order in which a run is ended and where a failure met while ending is
// kept. The golden was recorded from the code before it moved into the engine (engine/build/host-select.js, root-settle.js), and the
// same trace must come out of it wherever it now runs: on Node, and on the hosted realm with nothing of the host in reach.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { traceWith } = require('./helpers/build-host-scenarios.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

const GOLDEN = path.join(__dirname, 'fixtures', 'build-host-scenarios.golden.json');
const golden = () => JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));

test('the build host decides, informs and ends a run as the golden recorded (Node)', async () => {
  const select = require('../../../../../plugins/model-apps/engine/build/host-select.js');
  assert.equal(select.settleNet, require('../../../../../plugins/model-apps/engine/build/root-settle.js').settleNet, 'the selection hands on the root end\'s own net');
  assert.deepEqual(JSON.parse(await traceWith(select)), golden());
});

test('the build host decides, informs and ends a run as the golden recorded (hosted realm)', async () => {
  const hosted = createHostedRealm({ entries: { select: 'build/host-select.js', settle: 'build/root-settle.js' }, helpers: { scenarios: 'build-host-scenarios.js' } });
  const { select } = hosted.engine;
  const trace = await hosted.helpers.scenarios.traceWith(select);
  assert.equal(typeof trace, 'string');
  assert.deepEqual(JSON.parse(trace), golden());
  assert.deepEqual(hosted.trespass(), []);
});

test('the build modules moved into the engine load on the hosted realm without touching the host', () => {
  const entries = Object.fromEntries(['create-port', 'dashboard-facet', 'dry-opener', 'lease-makers', 'root-bootstrap', 'root-settle', 'row-proof', 'js-scopes', 'host-select', 'managed-lifecycle']
    .map((name) => [name, `build/${name}.js`]));
  const hosted = createHostedRealm({ entries });
  for (const name of Object.keys(entries)) {
    const exported = hosted.engine[name];
    assert.ok(exported && typeof exported === 'object' && Object.keys(exported).length > 0, `${name} exports something on the hosted realm`);
  }
  assert.deepEqual(hosted.trespass(), []);
});

test('a net made without a report port is refused by name, before the root is touched', () => {
  const { settleNet } = require('../../../../../plugins/model-apps/engine/build/root-settle.js');
  const touched = [];
  const built = new Proxy({}, { get: (_, key) => { touched.push(key); return async () => {}; } });
  for (const ports of [undefined, null, {}, { report: 'stderr' }]) {
    assert.throws(() => settleNet(built, ports), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === 'report');
  }
  assert.deepEqual(touched, []);
});
test('a report port behind an accessor is read once, as the net is made, and that one read is the report used', async () => {
  const { settleNet } = require('../../../../../plugins/model-apps/engine/build/root-settle.js');
  let reads = 0;
  const lines = [];
  const ports = { get report() { reads += 1; if (reads > 1) throw new Error('second read of report'); return (line) => { lines.push(line); }; } };
  const secondary = new Error('the outer end failed');
  const built = Object.freeze({ settle: async () => ({ status: 'ok' }), settleOuter: async () => { throw secondary; } });
  const net = settleNet(built, ports);
  assert.equal(reads, 1);
  assert.equal(await net.thrown('frozen'), 'frozen');
  assert.equal(reads, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /the outer end failed/);
  let thrice = 0;
  const throwing = { get report() { thrice += 1; throw new Error('no report here'); } };
  assert.throws(() => settleNet(built, throwing), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === 'report');
  assert.equal(thrice, 1);
});
