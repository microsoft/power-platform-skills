'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What one dispatcher process saves over a process per step: the Azure CLI is started once per signed-in identity and environment for a
// whole batch (engine/tokens.js through host/node/engine-node-tokens.js), where five processes start it five times. Real child processes, a fake
// `az` alone on PATH (helpers/fake-pac.js) that counts its starts, and the real HTTP client talking to a fake Dataverse
// (helpers/auth-transport-preload.js) that records the bearer each request carried.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { installFakePac, envWithOnlyOnPath } = require('../helpers/fake-pac.js');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const SAMPLE = path.resolve(SCRIPTS, '..', 'samples', 'app-spec.project-tracker.json');
const PRELOAD = path.resolve(SORTED_TESTS_DIR, 'helpers', 'auth-transport-preload.js');
const CONTOSO = 'https://contoso.crm.dynamics.com';
const FABRIKAM = 'https://fabrikam.crm.dynamics.com';

// JWT-shaped synthetic tokens (not credentials), one per environment, so the bearer each environment received says which read it came from.
const jwt = (label) => [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'synthetic', exp: 4102444800, test: label })).toString('base64url'),
  `synthetic-signature-${label}-not-a-credential`,
].join('.');
const TOKEN = { [CONTOSO]: jwt('contoso'), [FABRIKAM]: jwt('fabrikam') };

function machine({ profile = true } = {}) {
  const dir = makeTempDir('ma-dispatcher-auth-');
  const azDir = path.join(dir, 'bin');
  const azureConfig = path.join(dir, 'azure');
  fs.mkdirSync(azDir);
  fs.mkdirSync(azureConfig);
  if (profile) {
    // The Azure CLI's profile file as `az login` leaves it (with its byte-order mark): who the dispatcher's token cache says is signed in.
    fs.writeFileSync(path.join(azureConfig, 'azureProfile.json'), '\uFEFF' + JSON.stringify({
      subscriptions: [{ id: 'sub-1', isDefault: true, tenantId: 'tenant-1', user: { name: 'maker@contoso.com', type: 'user' } }],
    }));
  }
  const az = installFakePac(azDir, {
    name: 'az',
    responses: Object.entries(TOKEN).map(([env, token]) => ({ match: ['account', 'get-access-token', '--resource', env], stdout: `${token}\n` })),
  });
  fs.copyFileSync(SAMPLE, path.join(dir, 'app-spec.json'));
  const env = envWithOnlyOnPath(process.env, azDir, {
    FAKE_PAC_CONFIG: az.configPath,
    AZURE_CONFIG_DIR: azureConfig,
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  let runs = 0;
  const run = (script, args) => {
    const log = path.join(dir, `transport-${++runs}.json`);
    const r = spawnSync(process.execPath, ['--require', PRELOAD, path.join(SCRIPTS, script), ...args], {
      cwd: dir, encoding: 'utf8', env: { ...env, AUTH_TRANSPORT_LOG: log },
    });
    assert.strictEqual(r.status, 0, r.stderr);
    return { stdout: r.stdout, transport: JSON.parse(fs.readFileSync(log, 'utf8')) };
  };
  return { dir, az, run };
}

const ENVS = [CONTOSO, CONTOSO, FABRIKAM, CONTOSO, FABRIKAM];
const docLine = (env) => ['spec.render', '--view', 'doc', '--env', env, '--spec', '@app-spec.json'];
const resources = (az) => az.calls().map((c) => c.args[3]);

test('(a) a batch of five environment reads starts az once per identity and environment; five processes start it five times', () => {
  const batch = machine();
  fs.writeFileSync(path.join(batch.dir, 'batch.json'), JSON.stringify(ENVS.map(docLine)));
  const { stdout, transport } = batch.run('modelapps.js', ['--batch', '@batch.json']);
  const envelopes = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepStrictEqual(envelopes.map((e) => e.ok), Array(5).fill(true));
  assert.deepStrictEqual(resources(batch.az), [CONTOSO, FABRIKAM], 'one start per environment for the one identity');
  // Each environment was sent its own token, and only it.
  assert.ok(transport.sent.length >= 5);
  for (const { url, bearer } of transport.sent) assert.strictEqual(bearer, TOKEN[url.startsWith(CONTOSO) ? CONTOSO : FABRIKAM], url);
  // No operation ended the process; the output guard's crash handler IS installed (by the HTTP client's process-wide noteToken), which is
  // one of the things still standing between this dispatcher and a hosted service (see host/output-redaction.js guardFatalErrors).
  assert.strictEqual(transport.exits, 0);
  assert.strictEqual(transport.crashHandlers, 1);

  // Today, a process per step: write-app-spec-doc.js --env, five times.
  const separate = machine();
  for (const env of ENVS) separate.run('write-app-spec-doc.js', ['--spec', '@app-spec.json', '--env', env, '--out', path.join(separate.dir, 'doc.md')]);
  assert.deepStrictEqual(resources(separate.az), ENVS);
});

test('(a) a batch on a machine whose signed-in account cannot be read reuses nothing across operations: one start per operation, as before', () => {
  const batch = machine({ profile: false });
  fs.writeFileSync(path.join(batch.dir, 'batch.json'), JSON.stringify(ENVS.map(docLine)));
  batch.run('modelapps.js', ['--batch', '@batch.json']);
  assert.deepStrictEqual(resources(batch.az), ENVS);
});
