'use strict'; // @test area=hosts layer=recorded kind=behaviour
// The command line keeps the SDK's own host functions: its composition root (scripts/host/engine-node-core.js composeNodeEngine)
// hands the engine no SDK host adapter, so the SDK core makes every connection of a download (app.read, scripts/host/app-read-download.js)
// and of a teardown plan (app.teardown.plan, scripts/host/app-teardown-plan.js) with no `host` option, and neither the adapter
// (engine/transport/sdk-host.js) nor the engine's URL parser (engine/support/url-parse.js) is loaded. The adapter is an embedding
// host's (engine/index.js createEngine): the SDK draws its GUIDs through a host's randomUUID, so handing it to the command line would
// change every GUID the command line's recorded runs hold.
// The routes run in a process of their own (helpers/cli-sdk-host-probe.js), where "not loaded" means the whole process.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');

test('the command line\'s download and teardown plan hand the SDK no host functions and load neither the adapter nor the URL parser', () => {
  const dir = makeTempDir('cli-sdk-defaults-');
  const run = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'cli-sdk-host-probe.js'), dir], { encoding: 'utf8', timeout: 60000 });
  assert.equal(run.status, 0, run.stderr);
  const seen = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.equal(seen.downloaded, true, 'the download answers');
  assert.equal(seen.planned, true, 'the teardown plan answers');
  for (const route of ['download', 'plan']) {
    assert.ok(seen.connections[route].length > 0, `the ${route} opens SDK connections`);
    assert.deepEqual([...new Set(seen.connections[route].map((c) => c.host))], ['absent'], `no ${route} connection is handed host functions`);
  }
  assert.deepEqual(seen.loaded, [], 'neither engine/transport/sdk-host.js nor engine/support/url-parse.js is loaded');
});
