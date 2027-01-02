'use strict'; // @test area=engine-core layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Promotion planning (engine/read/promotion-plan.js, scripts/plan-app-promotion.js): plan only. Pinned here: the SDK input is
// built from the maker's explicit choices (the non-atomic-import acknowledgement only when granted, deployment-settings
// values and connections mapped, empty ones left for the SDK to report missing); the result lists every refusal and
// requirement and echoes no value or connection id; a refused or unknown plan is never followed by an import or a
// promote; a write attempt during planning is refused before it is sent and fails the result; and over the REAL bundle an
// unreadable package is refused before either environment is read.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const pp = require('../../../../../../plugins/model-apps/engine/read/promotion-plan.js');
const { planFromFlags } = require('../../../../../../plugins/model-apps/scripts/plan-app-promotion.js');
const { NODE_CODEC } = require('../../../../../../plugins/model-apps/scripts/host/node/promotion-codec.js');

const SOURCE = 'https://contoso-dev.crm.dynamics.com';
const TARGET = 'https://contoso-test.crm.dynamics.com';
const SECRET = 'SENTINEL-secret-value';
const settings = {
  EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: SECRET }, { SchemaName: 'contoso_Empty', Value: '' }],
  ConnectionReferences: [{ LogicalName: 'contoso_sql', ConnectionId: 'conn-SENTINEL-id', ConnectorId: '/providers/x' }, { LogicalName: 'contoso_unmapped', ConnectionId: '' }],
};

function refusedPlan(intent) {
  return {
    schemaVersion: 1, planId: 'p', planDigest: 'd'.repeat(64), outcome: 'refused', importKind: 'undetermined',
    package: { sha256: 'a'.repeat(64), solutionUniqueName: 'ContosoTickets', version: '1.0.0.0', managed: true, publisherUniqueName: 'contoso', publisherPrefix: 'contoso', projectionVersion: '1' },
    intent: { settingOverrides: [], ...intent },
    coverage: [
      { id: 'c1', coverageId: 'c1', subject: { kind: 'table', logicalName: 'contoso_ticket' }, relevance: 'namedApp', delivery: 'refused', required: true, checks: [], complete: false },
      { id: 'c2', coverageId: 'c2', subject: { kind: 'app', uniqueName: 'contoso_Tickets' }, relevance: 'namedApp', delivery: 'solution', required: true, checks: [], complete: true },
    ],
    steps: [], checks: [], observations: [],
    problems: [
      { code: 'PROMOTION_COVERAGE_GAP', phase: 'preflight', blocking: true, message: 'A table cannot be promoted by this version.', subject: { kind: 'table', logicalName: 'contoso_ticket' } },
      { code: 'PROMOTION_NON_ATOMIC_IMPORT_NOT_ACKNOWLEDGED', phase: 'preflight', blocking: true, message: 'The import is not atomic; acknowledge it.' },
    ],
    reads: { getAttempts: 7, layerLookups: 0, layerPages: 0, components: 2, elapsedMs: 5, complete: true },
  };
}

function stubSdks({ write } = {}) {
  const seen = { inputs: [], promoted: 0 };
  const makeSdk = (client, side) => ({
    side,
    async planPromotion(source, input) {
      assert.equal(side, 'target');
      assert.equal(source.side, 'source');
      seen.inputs.push(input);
      if (write) await client.post(`${TARGET}/api/data/v9.2/ImportSolution`, {}).catch(() => {});
      await client.get(`${TARGET}/api/data/v9.2/WhoAmI`);
      return refusedPlan({ appUniqueName: input.appUniqueName, mode: 'managed', values: input.values, connections: input.connections, requirements: input.requirements, overwriteUnmanagedCustomizations: input.overwriteUnmanagedCustomizations, publishWorkflows: input.publishWorkflows, acknowledgeNonAtomicImport: input.acknowledgeNonAtomicImport, publishApp: input.publishApp });
    },
    promote() { seen.promoted += 1; throw new Error('promote must never be called'); },
    importSolution() { seen.promoted += 1; throw new Error('import must never be called'); },
  });
  const http = () => ({ calls: [], async get(url) { this.calls.push(['GET', url]); return { status: 200, body: {} }; }, async post(url) { this.calls.push(['POST', url]); return { status: 204 }; } });
  return { seen, makeSdk, source: http(), target: http() };
}

test('the SDK input carries only what the maker chose; the result lists refusals and echoes no value', async () => {
  const s = stubSdks();
  const result = await pp.planAppPromotion({ sourceHttpClient: s.source, targetHttpClient: s.target, makeSdk: s.makeSdk, input: { codec: NODE_CODEC, packageBytes: Buffer.from('zip'), appUniqueName: 'contoso_Tickets', settings } });
  const input = s.seen.inputs[0];
  assert.equal(input.acknowledgeNonAtomicImport, false, 'never acknowledged on the maker\'s behalf');
  assert.equal(input.overwriteUnmanagedCustomizations, false);
  assert.deepEqual(input.values, [{ schemaName: 'contoso_ApiBase', value: SECRET }]);
  assert.deepEqual(input.connections, [{ logicalName: 'contoso_sql', connectionId: 'conn-SENTINEL-id' }]);
  assert.deepEqual(input.requirements, []);
  assert.equal(typeof input.codec.inflateRaw, 'function');
  assert.equal(input.codec.sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(result.ok, false);
  assert.equal(result.applied, false);
  assert.equal(result.fallbackImport, false);
  assert.equal(result.plan.outcome, 'refused');
  assert.deepEqual(result.plan.refusals.map((p) => p.code), ['PROMOTION_COVERAGE_GAP', 'PROMOTION_NON_ATOMIC_IMPORT_NOT_ACKNOWLEDGED']);
  assert.deepEqual(result.plan.coverage.refused, [{ kind: 'table', logicalName: 'contoso_ticket' }]);
  assert.deepEqual(result.plan.coverage.byDelivery, { refused: 1, solution: 1 });
  assert.equal(result.plan.intent.values, 1);
  assert.equal(JSON.stringify(result).includes('SENTINEL'), false, 'no value or connection id in the result');
  assert.equal(s.seen.promoted, 0);
  assert.deepEqual([...s.source.calls, ...s.target.calls].filter(([m]) => m !== 'GET'), []);
});

test('the acknowledgement and the other switches are sent only when granted', async () => {
  const s = stubSdks();
  await pp.planAppPromotion({ sourceHttpClient: s.source, targetHttpClient: s.target, makeSdk: s.makeSdk, input: { codec: NODE_CODEC, packageBytes: Buffer.from('zip'), appUniqueName: 'a', acknowledgeNonAtomicImport: true, publishWorkflows: true, publishApp: 'yes' } });
  const input = s.seen.inputs[0];
  assert.equal(input.acknowledgeNonAtomicImport, true);
  assert.equal(input.publishWorkflows, true);
  assert.equal(input.publishApp, false, 'only a real true grants a switch');
  assert.throws(() => pp.promotionInputOf({ codec: NODE_CODEC, packageBytes: Buffer.alloc(0), appUniqueName: 'a' }), { code: 'PROMOTION_PLAN_INPUT_INVALID' });
  assert.throws(() => pp.promotionInputOf({ codec: NODE_CODEC, packageBytes: Buffer.from('z'), appUniqueName: 'a', mode: 'both' }), { code: 'PROMOTION_PLAN_INPUT_INVALID' });
  assert.throws(() => pp.deploymentSettingsOf({ EnvironmentVariables: {} }), { code: 'PROMOTION_PLAN_INPUT_INVALID' });
});

// The codec is the host's (engine/ports/promotion-codec.js): the package's base64 is the codec's, the SDK plans with the codec's own
// inflateRaw and sha256 (and only those: the SDK's codec is those two), and a planning input without all three is refused by name
// before either SDK is made or either environment is read.
test('the host codec handed in encodes the package and is what the SDK plans with; without one nothing is read', async () => {
  const s = stubSdks();
  const calls = [];
  const codec = {
    inflateRaw: (b) => { calls.push(['inflateRaw', b.length]); return new Uint8Array(0); },
    sha256: (b) => { calls.push(['sha256', b.length]); return '0'.repeat(64); },
    encodeBase64: (b) => { calls.push(['encodeBase64', Buffer.from(b).toString('latin1')]); return 'ENCODED'; },
  };
  await pp.planAppPromotion({ sourceHttpClient: s.source, targetHttpClient: s.target, makeSdk: s.makeSdk, input: { codec, packageBytes: Buffer.from('zip'), appUniqueName: 'a' } });
  const given = s.seen.inputs[0];
  assert.equal(given.packageBase64, 'ENCODED');
  assert.deepEqual(Object.keys(given.codec).sort(), ['inflateRaw', 'sha256']);
  given.codec.inflateRaw(new Uint8Array(2));
  given.codec.sha256(new Uint8Array(3));
  assert.deepEqual(calls, [['encodeBase64', 'zip'], ['inflateRaw', 2], ['sha256', 3]]);
  const all = ['codec.inflateRaw', 'codec.sha256', 'codec.encodeBase64'];
  for (const [without, missing] of [[undefined, all], [{}, all], [{ inflateRaw: codec.inflateRaw }, ['codec.sha256', 'codec.encodeBase64']], [{ inflateRaw: codec.inflateRaw, sha256: codec.sha256 }, ['codec.encodeBase64']]]) {
    const bare = stubSdks();
    let made = 0;
    const makeSdk = (...a) => { made += 1; return bare.makeSdk(...a); };
    await assert.rejects(pp.planAppPromotion({ sourceHttpClient: bare.source, targetHttpClient: bare.target, makeSdk, input: { codec: without, packageBytes: Buffer.alloc(0), appUniqueName: '' } }),
      { code: 'PORT_MISSING', ports: missing });
    assert.deepEqual([made, bare.source.calls, bare.target.calls, bare.seen.inputs], [0, [], [], []]);
  }
});

test('a write attempted while planning is refused before it is sent and fails the result', async () => {
  const s = stubSdks({ write: true });
  const result = await pp.planAppPromotion({ sourceHttpClient: s.source, targetHttpClient: s.target, makeSdk: s.makeSdk, input: { codec: NODE_CODEC, packageBytes: Buffer.from('zip'), appUniqueName: 'a' } });
  assert.equal(result.writeAttempts, 1);
  assert.equal(result.ok, false);
  assert.deepEqual(s.target.calls.filter(([m]) => m !== 'GET'), [], 'the POST never reached the transport');
});

test('real bundle: an unreadable package is refused before either environment is read, and nothing is written', async () => {
  const requests = [];
  const request = async ({ url, method }) => { requests.push(`${method} ${url}`); return { statusCode: 501, headers: {}, body: '' }; };
  const token = 'x'.repeat(48);
  const dir = makeTempDir('promotion-plan-');
  const pkg = path.join(dir, 'not-a-solution.zip');
  fs.writeFileSync(pkg, 'this is not a zip file');
  const result = await planFromFlags({ 'source-env': SOURCE, 'target-env': TARGET, package: pkg, app: 'contoso_Tickets' }, {
    source: createAzHttpClient(SOURCE, { getToken: () => token, request, sleep: async () => {} }),
    target: createAzHttpClient(TARGET, { getToken: () => token, request, sleep: async () => {} }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'PROMOTION_PACKAGE_UNREADABLE');
  assert.equal(result.applied, false);
  assert.deepEqual(requests, []);
});

test('a missing package, settings or requirements file is refused before any throwaway folder is made, as it always was', async () => {
  // The throwaway folders are made with fs.mkdtempSync (host/temp-workspace.js reads it from `fs` at call time): count the ones asked for.
  const dir = makeTempDir('promotion-plan-');
  const pkg = path.join(dir, 'package.zip');
  fs.writeFileSync(pkg, 'zip');
  const made = [];
  const mkdtempSync = fs.mkdtempSync;
  fs.mkdtempSync = (prefix, ...rest) => {
    if (/promotion-(source|target)-/.test(String(prefix))) made.push(String(prefix));
    return mkdtempSync.call(fs, prefix, ...rest);
  };
  try {
    const s = stubSdks();
    for (const files of [{ package: path.join(dir, 'missing.zip') }, { package: pkg, settings: path.join(dir, 'missing.json') }, { package: pkg, requirements: path.join(dir, 'missing.json') }]) {
      await assert.rejects(planFromFlags({ 'source-env': SOURCE, 'target-env': TARGET, app: 'contoso_Tickets', ...files }, { source: s.source, target: s.target }), { code: 'PROMOTION_PLAN_INPUT_INVALID' });
      assert.deepEqual(made, [], `no throwaway folder for ${JSON.stringify(Object.keys(files))}`);
    }
    assert.deepEqual([...s.source.calls, ...s.target.calls], []);
  } finally {
    fs.mkdtempSync = mkdtempSync;
  }
});

test('the CLI has no apply: an extra argument or an unknown flag is refused', () => {
  const script = path.join(PLUGIN_ROOT, 'scripts', 'plan-app-promotion.js');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const base = ['--source-env', SOURCE, '--target-env', TARGET, '--package', 'x.zip', '--app', 'a'];
  for (const args of [['apply', ...base], [...base, '--apply'], [...base, '--acknowledge-non-atomic-import', 'yes'], base.slice(2)]) {
    const r = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 1, args.join(' '));
  }
});

test('CLI: a malformed environment URL and an unreadable package are refused in the plugin\'s own words', () => {
  const script = path.join(PLUGIN_ROOT, 'scripts', 'plan-app-promotion.js');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const bad = spawnSync(process.execPath, [script, '--source-env', 'https://contoso.crm.dynamics.com/x', '--target-env', TARGET, '--package', 'x.zip', '--app', 'a'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /--source-env: .*is not a Dataverse environment URL/);
  const missing = path.join(SORTED_TESTS_DIR, 'no-such-dir-SENTINEL', 'missing.zip');
  const r = spawnSync(process.execPath, [script, '--source-env', SOURCE, '--target-env', TARGET, '--package', missing, '--app', 'a'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.code, 'PROMOTION_PLAN_INPUT_INVALID');
  assert.equal(out.error, '--package must name a readable file.');
  assert.doesNotMatch(r.stdout + r.stderr, /SENTINEL|ENOENT/);
});
