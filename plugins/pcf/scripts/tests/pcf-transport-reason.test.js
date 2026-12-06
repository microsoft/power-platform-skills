'use strict';
// A signed-out maker is told why. When the Azure CLI has no signed-in account, the token read fails before any request is sent, and the
// bundled SDK reports that as "Transport failure reaching <url>." with the Azure CLI's reason ("Run 'az login' first.") kept in the
// error's cause, not its message (lib/pcf-error-text.js). These run each command that reads Dataverse — pcf-inventory.js, verify-pcf.js
// and the read-back of pcf-push.js — as a real process, with the real SDK bundle and HTTP client, over a signed-out `az` and a `pac` that
// succeeds (helpers/fake-cli.js), and read what reached the maker: the printed result, and for a push its receipt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fakeCliEnv } = require('./helpers/fake-cli.js');

const SCRIPTS = path.join(__dirname, '..');
const ORG = 'https://contoso.crm.dynamics.com';
const REASON = "Run 'az login' first.";

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function run(script, args, cwd = makeTempDir('pcf-signed-out-cwd-')) {
  const env = fakeCliEnv(makeTempDir('pcf-signed-out-cli-'), {
    ...process.env,
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  const result = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { cwd, env, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.error, undefined, `${script} could not be run: ${result.error}`);
  let json;
  try {
    json = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
  } catch {
    assert.fail(`${script} printed no JSON result (exit ${result.status}): ${result.stdout.slice(0, 400)} ${result.stderr.slice(0, 400)}`);
  }
  return { status: result.status, json, stderr: result.stderr };
}

// The lead the SDK writes for the failure, then the reason after a colon, once.
function assertSaysWhy(text, what) {
  assert.equal(typeof text, 'string', `${what}: no text`);
  assert.match(text, /^Transport failure reaching https:\/\/contoso\.crm\.dynamics\.com\/\S*: Failed to get Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com\S* Run 'az login' first\.$/, `${what}: ${text}`);
  assert.equal(text.split(REASON).length, 2, `${what}: the reason is said once`);
}

test('pcf-inventory.js, signed out: the result says to run az login', () => {
  const ran = run('pcf-inventory.js', ['--env', ORG]);
  assert.equal(ran.status, 1);
  assert.equal(ran.json.ok, false);
  assertSaysWhy(ran.json.error, 'error');
  assert.match(ran.stderr, /Run 'az login' first\./);
});

test('verify-pcf.js, signed out: the result says to run az login', () => {
  const ran = run('verify-pcf.js', ['--env', ORG, '--control', 'new_Contoso.StarRating', '--table', 'account', '--form', 'Information', '--column', 'name']);
  assert.equal(ran.status, 1);
  assert.equal(ran.json.ok, false);
  assertSaysWhy(ran.json.error, 'error');
  assert.equal(ran.json.runtime, 'not-checked');
});

test('pcf-push.js, signed out at the read-back: the result and the receipt say to run az login', () => {
  const project = makeTempDir('pcf-signed-out-project-');
  fs.mkdirSync(path.join(project, 'StarRating'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'signed-out', version: '1.0.0' }));
  fs.writeFileSync(path.join(project, 'StarRating.pcfproj'), '<Project Sdk="Microsoft.NET.Sdk"><Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" /><PropertyGroup><Name>StarRating</Name><PcfBuildMode>production</PcfBuildMode></PropertyGroup></Project>');
  fs.writeFileSync(path.join(project, 'StarRating', 'ControlManifest.Input.xml'), '<manifest><control namespace="Contoso.Controls" constructor="StarRating" version="1.2.3" display-name-key="StarRating" description-key="StarRating description" control-type="standard"><property name="value" display-name-key="Value" of-type="Whole.None" usage="bound" required="false" /><resources><code path="index.ts" order="1" /></resources></control></manifest>');

  const ran = run('pcf-push.js', ['--project', project, '--env', ORG, '--publisher-prefix', 'new'], project);
  assert.equal(ran.status, 1);
  assert.equal(ran.json.stage, 'done');
  assert.equal(ran.json.registered.ok, false);
  // The push's reasons go through pcf-push.js's scrubber, which cuts every URL to its host: the lead's request URL too.
  assert.match(ran.json.registered.reason, /^Transport failure reaching https:\/\/contoso\.crm\.dynamics\.com\/.*: Failed to get Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com\S* Run 'az login' first\.$/);
  assert.equal(ran.json.registered.reason.split(REASON).length, 2);
  const receipt = JSON.parse(fs.readFileSync(path.join(project, 'pcf-receipt.json'), 'utf8'));
  assert.equal(receipt.registered.reason, ran.json.registered.reason);
});
