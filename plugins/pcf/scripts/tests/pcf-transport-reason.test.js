'use strict'; // @test area=hosts layer=entry kind=behaviour
// A failed Dataverse read prints what pcf printed before the SDK update, and nothing more. These run each command that reads Dataverse —
// pcf-inventory.js, verify-pcf.js and the read-back of pcf-push.js — as a real process, with the real SDK bundle and HTTP client, over
// stand-ins for `az` and `pac` (helpers/fake-cli.js) and a network that only the test answers (helpers/fake-net.js: nothing leaves the
// machine, in any case). Every expected text — stdout, stderr, a push's receipt — and every request count was captured by running the
// earlier pcf (1.0.x) on the same failure; none is derived from the code under test. One thing was changed since, on purpose: the address of a
// failed connection is printed without its query, which can name what a maker looked for, so a cut reason shows more of the reason.
//   signed out        `az` has no account: the token read fails before any request is sent
//   connection fails  `az` signs in; the host does not resolve
//   token in reason   as above, with the token this process obtained quoted in the network error: the output guard withholds it
//   FormXML 404       verify reads the form and Dataverse answers 404 with a body: only the status is printed, never the body
//   FormXML no host   the form read cannot reach the host: the SDK's failure is printed as it is
//   where-used        inventory --where-used: a transport failure is cut to 200 characters; an HTTP failure keeps the message of a JSON
//                     body's `error`, `Error` or `message` (after retries for a 500) and nothing of a text body; an encoded obtained
//                     token at the cut is withheld whole (the earlier pcf showed its first characters: the one case that differs)
//   isolation         a run writes nothing outside the test's folder, even when started outside node --test or under coverage
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fakeCliEnv, resolveOnPath, spawnFakeCli, writeFakeNetRoutes } = require('./helpers/fake-cli.js');

const SCRIPTS = path.join(__dirname, '..');
const FAKE_NET = path.join(__dirname, 'helpers', 'fake-net.js');
const ORG = 'https://contoso.crm.dynamics.com';
// A token the fake `az` hands out: a JWT shape, so a leak would be plain to see; signed by nobody and valid nowhere.
const TOKEN = 'eyJhbGciOiJub25lIn0.eyJhdWQiOiJodHRwczovL2NvbnRvc28uY3JtLmR5bmFtaWNzLmNvbSJ9.c2lnbmF0dXJlLXBsYW50ZWQtZmFrZS10b2tlbg';
const CONTROL = { customcontrolid: '11111111-1111-4111-8111-111111111111', name: 'new_Contoso.StarRating', version: '1.0.0', componentstate: 0, ismanaged: false };
const FORM_ID = '22222222-2222-4222-8222-222222222222';
const MARK = 'BODY-MARKER-7f3a systemform With Id = 22222222 Does Not Exist';
// Answers for the reads before the one a case fails: the two entity-set lookups, the control, and the form row.
const META = [
  { match: "EntityDefinitions\\(LogicalName='customcontrol'\\)", body: { EntitySetName: 'customcontrols' } },
  { match: "EntityDefinitions\\(LogicalName='systemform'\\)", body: { EntitySetName: 'systemforms' } },
  { match: '/customcontrols\\?', body: { value: [CONTROL] } },
  { match: '/systemforms\\?', body: { value: [{ formid: FORM_ID, name: 'Information', type: 2 }] } },
];

const LEAD = "Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='customcontrol')";
const PUSH_LEAD = "Transport failure reaching https://contoso.crm.dynamics.com/…'customcontrol')";
const SIGNED_OUT = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.";
const PUSH_SIGNED_OUT = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com./… Run 'az login' first.";
const NO_HOST = 'Request failed: getaddrinfo ENOTFOUND contoso.crm.dynamics.com';
const VERIFY_ARGS = ['--env', ORG, '--control', 'new_Contoso.StarRating', '--table', 'account', '--form', 'Information', '--column', 'name'];
const NOT_REGISTERED = { registered: { ok: false, version: null, expected: null, componentState: null } };
const REGISTERED = { registered: { ok: true, version: '1.0.0', expected: null, componentState: 0 } };
const CAVEAT = "registered solution dependencies only — not proof of Liquid or text references; an empty result is not 'safe to delete'";

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// `base` (optional) is the environment the child's is made from (helpers/fake-cli.js); `roots` (optional) receives the run's folder.
function run(script, args, { token = false, suffix, routes = [], base, roots } = {}, cwd) {
  const root = makeTempDir('pcf-transport-');
  if (roots) roots.push(root);
  const log = path.join(root, 'requests.log');
  const { env, cli } = fakeCliEnv(root, {
    PCF_FAKE_NET_LOG: log,
    PCF_FAKE_NET_ROUTES_FILE: writeFakeNetRoutes(root, routes),
    ...(token ? { PCF_FAKE_AZ_TOKEN: TOKEN } : {}),
    ...(suffix ? { PCF_FAKE_NET_SUFFIX: suffix } : {}),
  }, base);
  for (const name of ['az', 'pac']) {
    const resolved = resolveOnPath(env, name);
    assert.equal(resolved && path.dirname(resolved), cli, `${name} resolves to the test's stand-in, not ${resolved}`);
  }
  const workdir = cwd || path.join(root, 'cwd');
  fs.mkdirSync(workdir, { recursive: true });
  const result = spawnFakeCli(['--require', FAKE_NET, path.join(SCRIPTS, script), ...args], { cwd: workdir, env, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.error, undefined, `${script} could not be run: ${result.error}`);
  const requests = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).length : 0;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, requests };
}

test('fixture launches reject oversized environment strings, arguments and totals before spawning', () => {
  const env = { FIXTURE: 'é'.repeat(65536) };
  assert.throws(() => spawnFakeCli([], { env }), /environment variable FIXTURE is 131081 bytes, exceeding 131072 bytes/);
  assert.throws(() => spawnFakeCli(['x'.repeat(131072)], { env: {} }), /argument 1 is 131073 bytes, exceeding 131072 bytes/);
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`FIXTURE${i}`, 'x'.repeat(110000)]));
  assert.throws(() => spawnFakeCli([], { env: many }), /arguments and environment total \d+ bytes, exceeding 1048576 bytes \(largest: environment variable FIXTURE0, 110010 bytes\)/);
});

// The printed result is one JSON line: built here from the captured value, so the bytes compared include the key order.
const line = (value) => `${JSON.stringify(value)}\n`;

function makeProject() {
  const project = makeTempDir('pcf-transport-project-');
  fs.mkdirSync(path.join(project, 'StarRating'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'transport', version: '1.0.0' }));
  fs.writeFileSync(path.join(project, 'StarRating.pcfproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Name>StarRating</Name><PcfBuildMode>production</PcfBuildMode></PropertyGroup></Project>');
  fs.writeFileSync(path.join(project, 'StarRating', 'ControlManifest.Input.xml'), '<manifest><control namespace="Contoso.Controls" constructor="StarRating" version="1.2.3" display-name-key="StarRating" description-key="d" control-type="standard"><property name="value" display-name-key="Value" of-type="Whole.None" usage="bound" required="false" /><resources><code path="index.ts" order="1" /></resources></control></manifest>');
  return project;
}

const READ_CASES = {
  'signed out': { setup: {}, reason: `${LEAD}: ${SIGNED_OUT}`, push: `${PUSH_LEAD}: ${PUSH_SIGNED_OUT}`, requests: 0 },
  'connection fails': { setup: { token: true }, reason: `${LEAD}: ${NO_HOST}`, push: `${PUSH_LEAD}: ${NO_HOST}`, requests: 1 },
  'the network error quotes the obtained token': { setup: { token: true, suffix: TOKEN }, reason: `${LEAD}: ${NO_HOST} <token>`, push: `${PUSH_LEAD}: ${NO_HOST} <token>`, requests: 1 },
};

for (const [name, { setup, reason, push, requests }] of Object.entries(READ_CASES)) {
  test(`pcf-inventory.js, ${name}: prints what it printed before`, () => {
    const ran = run('pcf-inventory.js', ['--env', ORG], setup);
    assert.deepEqual(ran, { status: 1, stdout: line({ ok: false, controls: [], error: reason }), stderr: `${reason}\n`, requests });
  });

  test(`verify-pcf.js, ${name}: prints what it printed before`, () => {
    const ran = run('verify-pcf.js', VERIFY_ARGS, setup);
    const result = { ok: false, error: reason, control: NOT_REGISTERED, bindings: [], runtime: 'not-checked' };
    assert.deepEqual(ran, { status: 1, stdout: line(result), stderr: `${reason}\n`, requests });
  });

  test(`pcf-push.js, ${name} at the read-back: prints and records what it did before`, () => {
    const project = makeProject();
    const receiptFile = path.join(project, 'pcf-receipt.json');
    const ran = run('pcf-push.js', ['--project', project, '--env', ORG, '--publisher-prefix', 'new'], setup, project);
    const registered = { ok: false, reason: push };
    const result = { ok: false, stage: 'done', control: 'new_Contoso.Controls.StarRating', version: '1.2.3', registered, receipt: receiptFile };
    assert.deepEqual(ran, { status: 1, stdout: line(result), stderr: 'Operation failed with an unstructured error; see stdout JSON\n', requests });
    const receipt = fs.readFileSync(receiptFile, 'utf8');
    const pushedAt = /"pushedAt": "([^"]+)"/.exec(receipt);
    assert.ok(pushedAt && !Number.isNaN(Date.parse(pushedAt[1])), `the receipt is dated: ${receipt.slice(0, 200)}`);
    const expected = {
      schemaVersion: 1, pushedAt: pushedAt[1], envOrigin: ORG, control: 'new_Contoso.Controls.StarRating', version: '1.2.3',
      publisherPrefix: 'new', incremental: false, tool: { pac: 'pac pcf push', node: process.version }, registered,
    };
    assert.equal(receipt, `${JSON.stringify(expected, null, 2)}\n`);
  });
}

test('pcf-inventory.js, verify-pcf.js and pcf-push.js print no part of an obtained token quoted in a reason', () => {
  for (const [script, args] of [['pcf-inventory.js', ['--env', ORG]], ['verify-pcf.js', VERIFY_ARGS]]) {
    const ran = run(script, args, READ_CASES['the network error quotes the obtained token'].setup);
    for (const part of TOKEN.split('.')) assert.equal(`${ran.stdout}${ran.stderr}`.includes(part), false, `${script} prints no part of the token (${part})`);
  }
});

test('verify-pcf.js, FormXML answered 404 with a body: the status only, as before', () => {
  const routes = [...META, { match: 'systemforms\\(', status: 404, body: { error: { code: '0x80040217', message: MARK } } }];
  const ran = run('verify-pcf.js', VERIFY_ARGS, { token: true, routes });
  const error = `FormXML for ${FORM_ID} (draft) could not be read (HTTP 404)`;
  assert.deepEqual(ran, { status: 1, stdout: line({ ok: false, error, control: REGISTERED, bindings: [], runtime: 'not-checked' }), stderr: `${error}\n`, requests: 5 });
});

test('verify-pcf.js, FormXML read cannot reach the host: the SDK\'s failure as it is, as before', () => {
  const routes = [...META, { match: 'systemforms\\(', fail: true }];
  const ran = run('verify-pcf.js', VERIFY_ARGS, { token: true, routes });
  const error = `Transport failure reaching ${ORG}/api/data/v9.0/systemforms(${FORM_ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished(): ${NO_HOST}`;
  assert.deepEqual(ran, { status: 1, stdout: line({ ok: false, error, control: REGISTERED, bindings: [], runtime: 'not-checked' }), stderr: `${error}\n`, requests: 5 });
});

for (const [name, route, reason, requests] of [
  ['cannot reach the host: the reason cut to 200 characters, as before', { fail: true },
    `Transport failure reaching ${ORG}/api/data/v9.0/RetrieveDependentComponents(ObjectId=@o,ComponentType=@t): ${NO_HOST}`, 3],
  ['answered 500: the status and the service\'s message, as before', { status: 500, body: { error: { code: '0x80040216', message: MARK } } }, `HTTP 500: ${MARK}`, 8],
  ['answered 403 with a text body: the status only, as before', { status: 403, text: `Forbidden ${MARK}` }, 'HTTP 403', 3],
  ['answered 403 with `Error.message`: the status and that message, as before', { status: 403, body: { Error: { code: '0x80040220', message: MARK } } }, `HTTP 403: ${MARK}`, 3],
  ['answered 403 with `Message` only: the status only, as before', { status: 403, body: { Message: MARK } }, 'HTTP 403', 3],
  // The earlier pcf printed "…ppp ZXlKaGJHY": the first 9 characters of the token's base64, which no guard can tell from text.
  ['answered 403 quoting the obtained token in base64 at the cut: as before up to the token, which is withheld whole', { status: 403, body: { error: { message: `${'p'.repeat(190)} ${Buffer.from(TOKEN).toString('base64')} tail` } } },
    `HTTP 403: ${'p'.repeat(190)} <token>`, 3],
]) {
  test(`pcf-inventory.js --where-used, the dependency read ${name}`, () => {
    const ran = run('pcf-inventory.js', ['--env', ORG, '--where-used'], { token: true, routes: [...META, { match: 'RetrieveDependentComponents', ...route }] });
    const control = { name: CONTROL.name, version: '1.0.0', isManaged: false, componentState: 0, whereUsed: { ok: false, reason } };
    assert.deepEqual(ran, { status: 0, stdout: line({ ok: true, controls: [control], whereUsedCaveat: CAVEAT }), stderr: '', requests });
  });
}

test('a run writes nothing outside its own folder, even when started outside node --test or under coverage', async () => {
  // The environment a run outside node --test with coverage on would hand down: no NODE_TEST_CONTEXT (telemetry would start its
  // dispatcher, which writes a local mirror into the home folder), and a NODE_V8_COVERAGE folder outside the test's own.
  const outside = makeTempDir('pcf-transport-outside-');
  const base = { ...process.env, NODE_V8_COVERAGE: outside };
  for (const name of Object.keys(base)) if (/^NODE_TEST_CONTEXT$/i.test(name)) delete base[name];
  const probe = fakeCliEnv(makeTempDir('pcf-transport-env-'), {}, base).env;
  assert.equal(probe.NODE_TEST_CONTEXT, 'child');
  assert.equal(Object.keys(probe).some((name) => /^NODE_V8_COVERAGE$/i.test(name)), false);

  const roots = [];
  const project = makeProject();
  const ran = run('pcf-push.js', ['--project', project, '--env', ORG, '--publisher-prefix', 'new'], { token: true, base, roots }, project);
  assert.equal(ran.status, 1);
  // A dispatcher, had one started, writes its mirror within a few hundred milliseconds of the push's exit.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()) : []);
  assert.deepEqual({ home: files(path.join(roots[0], 'home')), temp: files(path.join(roots[0], 'tmp')), coverage: files(outside) }, { home: [], temp: [], coverage: [] });
  assert.deepEqual(files(project).sort(), ['StarRating.pcfproj', path.join('StarRating', 'ControlManifest.Input.xml'), 'package.json', 'pcf-receipt.json'].sort());
});