'use strict';
// A maker whose sign-in or connection fails is told why, in the words pcf printed before the SDK update. When the Azure CLI has no
// signed-in account the token read fails before any request is sent; when the host cannot be reached the request fails at the socket.
// The bundled SDK reports both as "Transport failure reaching <url>." with the reason ("Run 'az login' first.", the network error) kept
// in the error's cause, not its message (lib/pcf-error-text.js). These run each command that reads Dataverse — pcf-inventory.js,
// verify-pcf.js and the read-back of pcf-push.js — as a real process, with the real SDK bundle and HTTP client, over a `pac` that succeeds
// and an `az` that is signed out, or signed in with a host that does not resolve (helpers/fake-cli.js, helpers/fail-dns.js), and compare
// what reached the maker — the printed result, and for a push its receipt — with the text the plugin printed before, byte for byte.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fakeCliEnv } = require('./helpers/fake-cli.js');

const SCRIPTS = path.join(__dirname, '..');
const FAIL_DNS = path.join(__dirname, 'helpers', 'fail-dns.js');
const ORG = 'https://contoso.crm.dynamics.com';
// A token the fake `az` hands out: a JWT shape, so a leak would be plain to see; signed by nobody and valid nowhere.
const TOKEN = 'eyJhbGciOiJub25lIn0.eyJhdWQiOiJodHRwczovL2NvbnRvc28uY3JtLmR5bmFtaWNzLmNvbSJ9.c2lnbmF0dXJlLXBsYW50ZWQtZmFrZS10b2tlbg';

// What each command printed for these failures before the SDK update. inventory and verify print the request URL in full; a push cuts
// every URL it reports to its host (pcf-push.js scrubSecrets), the sign-in reason's environment URL included.
const LEAD = "Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')?$select=EntitySetName";
const PUSH_LEAD = "Transport failure reaching https://contoso.crm.dynamics.com/…'customcontrol')?$select=EntitySetName";
const SIGNED_OUT = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.";
const PUSH_SIGNED_OUT = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com./… Run 'az login' first.";
const NO_HOST = 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com';
const CASES = {
  'signed out': { env: {}, text: `${LEAD}: ${SIGNED_OUT}`, push: `${PUSH_LEAD}: ${PUSH_SIGNED_OUT}` },
  'connection fails': { env: { PCF_FAKE_AZ_TOKEN: TOKEN }, preload: true, text: `${LEAD}: ${NO_HOST}`, push: `${PUSH_LEAD}: ${NO_HOST}` },
};

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function run(script, args, { env: extra = {}, preload = false } = {}, cwd = makeTempDir('pcf-transport-cwd-')) {
  const env = fakeCliEnv(makeTempDir('pcf-transport-cli-'), {
    ...process.env,
    ...extra,
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  const argv = [...(preload ? ['--require', FAIL_DNS] : []), path.join(SCRIPTS, script), ...args];
  const result = spawnSync(process.execPath, argv, { cwd, env, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.error, undefined, `${script} could not be run: ${result.error}`);
  let json;
  try {
    json = JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
  } catch {
    assert.fail(`${script} printed no JSON result (exit ${result.status}): ${result.stdout.slice(0, 400)} ${result.stderr.slice(0, 400)}`);
  }
  return { status: result.status, json, stdout: result.stdout, stderr: result.stderr };
}

const VERIFY_ARGS = ['--env', ORG, '--control', 'new_Contoso.StarRating', '--table', 'account', '--form', 'Information', '--column', 'name'];

function makeProject() {
  const project = makeTempDir('pcf-transport-project-');
  fs.mkdirSync(path.join(project, 'StarRating'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'transport', version: '1.0.0' }));
  fs.writeFileSync(path.join(project, 'StarRating.pcfproj'), '<Project Sdk="Microsoft.NET.Sdk"><Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" /><PropertyGroup><Name>StarRating</Name><PcfBuildMode>production</PcfBuildMode></PropertyGroup></Project>');
  fs.writeFileSync(path.join(project, 'StarRating', 'ControlManifest.Input.xml'), '<manifest><control namespace="Contoso.Controls" constructor="StarRating" version="1.2.3" display-name-key="StarRating" description-key="StarRating description" control-type="standard"><property name="value" display-name-key="Value" of-type="Whole.None" usage="bound" required="false" /><resources><code path="index.ts" order="1" /></resources></control></manifest>');
  return project;
}

for (const [name, setup] of Object.entries(CASES)) {
  test(`pcf-inventory.js, ${name}: the result says why, as before`, () => {
    const ran = run('pcf-inventory.js', ['--env', ORG], setup);
    assert.equal(ran.status, 1);
    assert.equal(ran.json.ok, false);
    assert.equal(ran.json.error, setup.text);
    assert.ok(ran.stderr.includes(setup.text.slice(LEAD.length + 2)), `the reason reaches stderr: ${ran.stderr.slice(0, 400)}`);
  });

  test(`verify-pcf.js, ${name}: the result says why, as before`, () => {
    const ran = run('verify-pcf.js', VERIFY_ARGS, setup);
    assert.equal(ran.status, 1);
    assert.equal(ran.json.ok, false);
    assert.equal(ran.json.error, setup.text);
    assert.equal(ran.json.runtime, 'not-checked');
  });

  test(`pcf-push.js, ${name} at the read-back: the result and the receipt say why, as before`, () => {
    const project = makeProject();
    const ran = run('pcf-push.js', ['--project', project, '--env', ORG, '--publisher-prefix', 'new'], setup, project);
    assert.equal(ran.status, 1);
    assert.equal(ran.json.stage, 'done');
    assert.equal(ran.json.registered.ok, false);
    assert.equal(ran.json.registered.reason, setup.push);
    const receipt = JSON.parse(fs.readFileSync(path.join(project, 'pcf-receipt.json'), 'utf8'));
    assert.equal(receipt.registered.reason, setup.push);
  });
}

// The reason is cleaned by the output guard in every command: a network error that quotes the access token this process obtained prints
// the guard's placeholder in its place, as it did before.
const PLANTED = { env: { PCF_FAKE_AZ_TOKEN: TOKEN, PCF_FAKE_DNS_SUFFIX: TOKEN }, preload: true };
for (const [script, args] of [['pcf-inventory.js', ['--env', ORG]], ['verify-pcf.js', VERIFY_ARGS]]) {
  test(`${script}: a network error that quotes the obtained token prints the guard's placeholder instead`, () => {
    const ran = run(script, args, PLANTED);
    assert.equal(ran.status, 1);
    assert.equal(ran.json.error, `${LEAD}: ${NO_HOST} <token>`);
    for (const part of TOKEN.split('.')) assert.equal(`${ran.stdout}${ran.stderr}`.includes(part), false, `no part of the token is printed (${part})`);
  });
}
