'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const SCRIPT = path.resolve(__dirname, '../open-wrap-url.js');
const ENV_GUID = '00000000-0000-0000-0000-000000000001';
const APP_GUID = '00000000-0000-0000-0000-000000000002';

function run(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

test('builds the app-registration creation URL without requiring --app-id', () => {
  const prod = run('--env-id', ENV_GUID, '--create-registration', '--dry-run');
  assert.equal(prod.status, 0);
  assert.equal(prod.stdout.trim(), `https://make.powerapps.com/environments/${ENV_GUID}/wraps#create-app-registration`);

  const defEnv = run('--env-id', `Default-${ENV_GUID}`, '--create-registration', '--env', 'Test', '--dry-run');
  assert.equal(defEnv.status, 0);
  assert.equal(defEnv.stdout.trim(), `https://make.test.powerapps.com/environments/Default-${ENV_GUID}/wraps#create-app-registration`);

  const badEnv = run('--env-id', 'not-a-guid', '--create-registration', '--dry-run');
  assert.equal(badEnv.status, 1);
  assert.match(badEnv.stderr, /Environment ID does not look valid/);
});

test('standard wrap URL still requires --app-id and builds mobileAppId query', () => {
  const missingApp = run('--env-id', ENV_GUID, '--dry-run');
  assert.equal(missingApp.status, 1);
  assert.match(missingApp.stderr, /Missing required --app-id/);

  const ok = run('--env-id', ENV_GUID, '--app-id', APP_GUID, '--dry-run');
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), `https://make.powerapps.com/environments/${ENV_GUID}/wrap?mobileAppId=${APP_GUID}`);
});
