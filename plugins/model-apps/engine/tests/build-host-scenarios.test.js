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

// The selector writes a failure that cannot be kept on the run's error to stderr; each call is played with stderr routed to the
// scenario's own report, so the trace holds the exact line.
function routedToReport(settleNet) {
  return (built, { report }) => {
    const net = settleNet(built);
    const routed = (fn) => async (...args) => {
      const write = process.stderr.write;
      process.stderr.write = (line) => { report(String(line)); return true; };
      try {
        return await fn(...args);
      } finally {
        process.stderr.write = write;
      }
    };
    return Object.freeze({ closing: net.closing, complete: routed(net.complete), ok: routed(net.ok), thrown: routed(net.thrown) });
  };
}

test('the build host decides, informs and ends a run as the golden recorded (Node)', async () => {
  const select = require('../../scripts/host/build-host-select.js');
  const trace = await traceWith({ ...select, settleNet: routedToReport(select.settleNet) });
  assert.deepEqual(JSON.parse(trace), JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
});
