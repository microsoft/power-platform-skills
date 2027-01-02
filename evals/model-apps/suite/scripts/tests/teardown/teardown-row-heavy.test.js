'use strict'; // @test area=teardown layer=entry kind=guard
// The teardown command line over a spec with many sample rows (helpers/teardown-row-heavy-scenarios.js), run end to end on the engine
// apply route by helpers/teardown-socket-run.js: the 220,000-row apply, held to a heap, does what the same run with no limit does —
// it ends by itself with status 0, sends the same requests, prints the same, leaves the same files, and nothing in temp.
//
// A heap limit is a measurement, not an output: near it, whether a run ends out of memory depends on the Node version and the platform
// (a scenario at 80 MB ended so on Linux Node 22 and not on Windows). So this is kept out of the text golden
// (teardown-entry-golden.test.js), and its limit has head-room: the least heap the apply completed in, measured on Windows, was
// 70 MB on Node 26 and 72 MB on Node 20 and 22; HEAP_MB is about 1.5 times the worst.
//
// The 128,000-row preview is not in the default run: it hands the engine the whole spec, rows and all, which copies it object by object
// (engine/support/clone.js exoticBrand), so a run takes some 15 s on Node 26 and 60–140 s on Node 20 and 22, on the entry before the
// apply moved into the engine and after alike. It runs with MODEL_APPS_ROW_HEAVY_PREVIEW=1, under PREVIEW_HEAP_MB: about 1.5 times the
// least heap it completed in (80 MB on Node 20 and 26, 88 MB on Node 22).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runOn } = require('../helpers/teardown-socket-run.js');
const { scenarios, ENVIRONMENT } = require('../helpers/teardown-row-heavy-scenarios.js');

const SCENARIOS = require.resolve('../helpers/teardown-row-heavy-scenarios.js');
const HEAP_MB = 108;
const PREVIEW_HEAP_MB = 132;

// What a run did, apart from how it was run: two runs of one scenario (one seed) under different heaps must read the same.
const outcome = (run) => ({
  status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr, requests: run.requests, calls: run.calls,
  workspace: run.workspace, temp: run.temp, home: run.home, refused: run.refused,
});

function filesIn(tree) {
  if (!tree) return 0;
  return Object.entries(tree).reduce((n, [name, value]) => n + (name.endsWith('/') ? filesIn(value) : 1), 0);
}

async function sameUnderHeap(name, heapMb) {
  const root = makeTempDir('teardown-row-heavy-');
  const start = fs.mkdtempSync(path.join(root, 'start-'));
  scenarios[name].setup({ runDir: start, environment: ENVIRONMENT });
  const free = await runOn(SCENARIOS, name, start, { root, execArgv: [] });
  const held = await runOn(SCENARIOS, name, start, { root, execArgv: [`--max-old-space-size=${heapMb}`] });
  assert.equal(free.status, 0, `${name} with no heap limit:\n${String(free.stderr).slice(-2000)}`);
  assert.ok(free.requests.length > 0, `${name} sent its requests`);
  assert.deepEqual({ status: held.status, signal: held.signal }, { status: 0, signal: null },
    `${name} under a ${heapMb} MB heap ended by itself:\n${String(held.stderr).slice(-2000)}`);
  assert.deepEqual(outcome(held), outcome(free));
  assert.equal(filesIn(held.temp), 0, 'no scratch left in temp');
  assert.deepEqual(held.refused, []);
  return held;
}

test(`a teardown of 220,000 sample rows applies within a ${HEAP_MB} MB heap as it does with none: the same requests, output and files, no scratch`, { timeout: 300000 }, async () => {
  const run = await sameUnderHeap('row-heavy-apply', HEAP_MB);
  assert.ok(run.requests.some((req) => req.method === 'DELETE'), 'the apply deleted');
});

test(`a preview of 128,000 sample rows reads within a ${PREVIEW_HEAP_MB} MB heap as it does with none`, {
  timeout: 900000,
  skip: process.env.MODEL_APPS_ROW_HEAVY_PREVIEW === '1' ? false : 'slow (up to some 140 s on Node 20): run with MODEL_APPS_ROW_HEAVY_PREVIEW=1',
}, async () => {
  const run = await sameUnderHeap('row-heavy-preview', PREVIEW_HEAP_MB);
  assert.ok(run.requests.every((req) => req.method === 'GET'), 'the preview only read');
});
