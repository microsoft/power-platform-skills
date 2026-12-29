'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { verifyDataverseServices } = require('../verify-dataverse-services');

const environmentId = process.env.POWER_APPS_LIVE_DATAVERSE_ENVIRONMENT_ID;
const environmentUrl = process.env.POWER_APPS_LIVE_DATAVERSE_URL;
const cliBin = process.env.POWER_APPS_LIVE_CLI_BIN || '';
const explicitCliVersion = process.env.POWER_APPS_LIVE_CLI_VERSION || '';
const acquiredAppManifest = process.env.POWER_APPS_LIVE_APP_MANIFEST || '';
const skipReason = environmentId && environmentUrl && cliBin && fs.existsSync(cliBin)
  ? false
  : 'set Dataverse environment variables and POWER_APPS_LIVE_CLI_BIN';

function resolveExpectedCliVersion() {
  if (explicitCliVersion) return explicitCliVersion.trim();
  if (acquiredAppManifest) {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(acquiredAppManifest), 'utf8'));
    return String(manifest?.devDependencies?.['@microsoft/power-apps-cli'] || '').trim();
  }
  return null;
}

function runCli(cwd, args) {
  const result = spawnSync(
    cliBin,
    args,
    { cwd, encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL' },
  );
  assert.equal(
    result.status,
    0,
    `${args[0]} failed: ${result.stderr || result.stdout}`,
  );
  return result;
}

test('pinned Power Apps CLI emits a verifiable Dataverse service contract', {
  skip: skipReason,
  timeout: 210000,
}, (testContext) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'power-apps-dataverse-contract-'));
  testContext.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reportedVersion = runCli(root, ['--version']).stdout.trim();
  assert.match(reportedVersion, /^\d+\.\d+\.\d+$/);
  const expectedVersion = resolveExpectedCliVersion();
  if (expectedVersion) {
    assert.match(expectedVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(reportedVersion, expectedVersion);
  }

  runCli(root, [
    'init',
    '--non-interactive',
    '--environment-id',
    environmentId,
    '--app-type',
    'MobileApp',
    '--display-name',
    'Power Apps Dataverse Contract Probe',
    '--build-path',
    './dist',
    '--file-entry-point',
    'index.html',
    '--app-url',
    'http://localhost:8081',
    '--json',
  ]);
  runCli(root, [
    'add-data-source',
    '--non-interactive',
    '--api-id',
    'dataverse',
    '--org-url',
    environmentUrl,
    '--resource-name',
    'systemuser',
    '--json',
  ]);

  const services = verifyDataverseServices(root, ['systemuser']);
  assert.equal(services.length, 1);
  assert.equal(services[0].logicalName, 'systemuser');
  assert.equal(services[0].entitySetName, 'systemusers');
  assert.equal(services[0].serviceFile, 'SystemusersService.ts');
});
