'use strict'; // @test area=hosts layer=recorded kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The command line keeps the SDK's own host functions but one, and that one only where it asks for it. Two parts of an apply opt in to
// the Node hash port's digest (the `hostHash` option of engine/transport/sdk-facade.js createMakerSdk): its two build bases
// (scripts/host/build-root-bases.js makeApplyBases: the solution SDK and the app folder's provision SDK) and its page backend
// (scripts/host/engine-build-parts.js `genpage`), so each of their connections is handed a null-prototype host record whose only member
// is `sha256` (engine/transport/sdk-host-digest.js). An app with no pages (`small`) binds only the bases. Every other SDK connection keeps the
// SDK's own functions and its own digest: a dry plan, which binds the same two bases with no opt-in, `solution.settings`, a download
// (app.read, scripts/host/app-read-download.js) and a teardown plan (app.teardown.plan, scripts/host/app-teardown-plan.js) hand the
// SDK no `host` option at all, and none of them loads the digest's maker (nor the Node hash port, but for the dry plan's own content
// hashes, which load it as they did before the digest). The other host functions stay
// the SDK's own everywhere: the SDK draws its GUIDs through a host's randomUUID, so handing it to the command line would change every
// GUID the command line's recorded runs hold (scripts/host/sdk-bundle.js says why for each). The four-function adapter
// (engine/transport/sdk-host.js) and the engine's URL parser (engine/support/url-parse.js) are an embedding host's (engine/index.js).
// Each route runs as the real command line in a process of its own (helpers/sdk-host-record-preload.js records what the SDK core was
// handed), so "not loaded" means the whole process; the download and the teardown plan run in helpers/cli-sdk-host-probe.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { measure } = require('../helpers/memory-budget.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');

const RECORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'sdk-host-record-preload.js');
const DIGEST_MODULES = ['engine/transport/sdk-host-digest.js', 'scripts/host/node/ports/hash.js'];

// One command of helpers/memory-budget.js over its fake environment, with the recorder preloaded into the measured run only.
async function recorded(command, input = 'small') {
  const run = await measure({
    command, input, traceGc: false,
    nodeFlags: ['--require', RECORDER],
    env: (dir) => ({ SDK_HOST_RECORD: path.join(dir, 'sdk-host-record.json') }),
    inspect: ({ run: dir }) => JSON.parse(fs.readFileSync(path.join(dir, 'sdk-host-record.json'), 'utf8')),
  });
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  return run;
}
const kinds = (connections) => [...new Set(connections.map((c) => `${c.host}:${c.keys.join(',')}:${c.prototype}`))].sort();

test('the command line\'s apply hands its two build bases\' connections - all the SDK connections it binds - a null-prototype host of the digest alone', async () => {
  const { inspected: seen } = await recorded('cold');
  assert.deepEqual(kinds(seen.connections), ['object:sha256:null'], 'every apply connection is a build base\'s, handed a host of sha256 alone, on no prototype');
  assert.ok(seen.connections.filter((c) => c.host === 'object').length >= 2, 'both bases bind a connection with the digest');
  assert.deepEqual(seen.loaded.filter((m) => DIGEST_MODULES.includes(m)), DIGEST_MODULES, 'the apply loads the maker and the Node hash port');
  assert.ok(!seen.loaded.includes('engine/transport/sdk-host.js'), 'the four-function adapter is not loaded');
});

test('the command line\'s rebuild of an app with pages hands its page backend\'s SDK connections the same host of the digest alone', async () => {
  // `small` has no pages, so the test above never opens the apply's page backend (host/engine-build-parts.js `genpage`): its SDK fetches
  // every page into a throwaway workspace and digests each baseline it stores, and opts in as the bases do.
  const { inspected: seen } = await recorded('again', 'pages3');
  assert.ok(seen.connections.length > 2, 'the page backend binds connections of its own beside the two bases');
  assert.deepEqual(kinds(seen.connections), ['object:sha256:null'], 'every connection of the rebuild, the page backend\'s included, is handed a host of sha256 alone');
});

// The page backend is one per process (host/genpage-sdk.js), shared by every page command; the opt-in is an argument of each
// makeGenpageSdk call, so a backend made without it - as every caller but the apply's makes it - keeps the SDK's own digest, before and
// after one that opted in. Run in a process of its own, so the core it records is the one the backend loads.
test('a page backend made without the opt-in hands its SDK no host, before and after one made with it', () => {
  const script = `
    const path = require('node:path');
    const PLUGIN = ${JSON.stringify(PLUGIN_ROOT)};
    require(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.node.cjs'));
    const corePath = require.resolve(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.core.cjs'));
    const core = require(corePath);
    const hosts = [];
    const copy = { ...core };
    copy.createDataverseConnection = (options) => {
      hosts.push(Object.hasOwn(options, 'host') ? Reflect.ownKeys(options.host).join(',') : 'absent');
      return core.createDataverseConnection(options);
    };
    require.cache[corePath].exports = copy;
    const genpage = require(path.join(PLUGIN, 'scripts/host/genpage-sdk.js'));
    const { hashPort } = require(path.join(PLUGIN, 'scripts/host/node/ports/hash.js'));
    const offline = async () => { throw new Error('offline'); };
    const httpClient = { get: offline, post: offline, patch: offline, put: offline, delete: offline, getAbsolute: offline };
    (async () => {
      const seen = [];
      for (const deps of [{}, { hostHash: hashPort() }, {}]) {
        hosts.length = 0;
        const backend = genpage.makeGenpageSdk('https://contoso.crm.dynamics.com', { httpClient, ...deps });
        await backend.read('00000000-0000-0000-0000-000000000001').then(() => { throw new Error('read answered offline'); }, () => undefined);
        await backend.dispose({ waitMs: 1000 });
        seen.push([...hosts]);
      }
      process.stdout.write(JSON.stringify(seen));
    })();`;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [['absent'], ['sha256'], ['absent']], 'only the opted-in backend\'s SDK is handed the digest');
});

test('the command line\'s dry plan hands the SDK no host functions and does not load the digest\'s maker', async () => {
  const run = await recorded('dry');
  assert.match(run.stdout, /"ok":true/);
  const seen = run.inspected;
  assert.ok(seen.connections.length > 0, 'the dry plan binds SDK connections (its two build bases)');
  assert.deepEqual(kinds(seen.connections), ['absent::null'], 'no dry plan connection is handed a host');
  // The Node hash port itself is the dry plan's own, as it was before the digest (scripts/host/content-hash.js; command-module-count.test.js
  // pins the dry plan's modules), so only the maker and the adapter are this test's.
  assert.deepEqual(seen.loaded.filter((m) => m !== 'scripts/host/node/ports/hash.js'), [], 'neither the digest\'s maker nor the adapter is loaded');
});

test('the command line\'s solution.settings hands the SDK no host functions and loads neither the digest\'s maker nor the Node hash port', () => {
  const dir = makeTempDir('cli-sdk-defaults-settings-');
  fs.writeFileSync(path.join(dir, 'platform.json'), JSON.stringify({ solution: { stage: { variables: [], references: [] } } }));
  const record = path.join(dir, 'sdk-host-record.json');
  const r = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js'), '--require', RECORDER,
    path.join(PLUGIN_ROOT, 'scripts', 'solution-settings.js'), 'template', '--env', 'https://contoso.crm.dynamics.com', '--solution', 'ContosoCore',
    '--out', 'settings.json'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', FAKE_PLATFORM: path.join(dir, 'platform.json'), SDK_HOST_RECORD: record },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"ok":true/);
  const seen = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.ok(seen.connections.length > 0, 'the settings run binds an SDK connection');
  assert.deepEqual(kinds(seen.connections), ['absent::null'], 'no settings connection is handed a host');
  assert.deepEqual(seen.loaded, [], 'neither the digest\'s maker, the hash port nor the adapter is loaded');
});

test('the command line\'s download and teardown plan hand the SDK no host functions and load neither the adapter nor the URL parser', () => {
  const dir = makeTempDir('cli-sdk-defaults-');
  const report = path.join(dir, 'sdk-host-probe.json');
  const run = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'cli-sdk-host-probe.js'), dir, report], { encoding: 'utf8', timeout: 60000 });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  const seen = JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.equal(seen.downloaded, true, 'the download answers');
  assert.equal(seen.planned, true, 'the teardown plan answers');
  for (const route of ['download', 'plan']) {
    assert.ok(seen.connections[route].length > 0, `the ${route} opens SDK connections`);
    assert.deepEqual([...new Set(seen.connections[route].map((c) => c.host))], ['absent'], `no ${route} connection is handed host functions`);
  }
  assert.deepEqual(seen.loaded, [], 'neither engine/transport/sdk-host.js nor engine/support/url-parse.js is loaded');
});