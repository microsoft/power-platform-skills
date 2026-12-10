'use strict'; // @test area=build layer=entry kind=behaviour
// The stock command line hands its apply's admission binding to the engine entry it opens. main() of scripts/build-model-app.js, run as
// the process's main module, opens the command line's own pair (scripts/host/sdk-build.js commandLineEngineEntry, with its private token)
// with the binding engine/build/apply-run.js builds for the invocation: the token chooses how pages are checked, the binding what the
// invocation may grant, and neither stands for the other. Each case runs the real command line in a fresh process over the repository's
// fake environment (helpers/memory-budget.js measure), and reads what reached the fake.
//   - a cold apply of a persona sends the requests the last tree whose command-line apply admitted its grants sent, its grant included;
//   - a rebuild of the same persona (its table made by an earlier invocation) without the key is refused with the key, by GETs alone,
//     and leaves the app and workspace folders byte for byte as they were; with the key it replaces the persona's privileges once;
//   - the native entry (app.build through the Node engine host, helpers/engine-app-build-preload.js) admits over its own binding;
//   - an adapter handed a token the command line did not mint, one that drops the binding, and a pair handed a decision another pair
//     admitted (helpers/engine-entry-variant.js) send no grant.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure, COMMANDS } = require('./helpers/memory-budget.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook, not the hook of one of the cases below.
require('./helpers/temp-dirs.js');

const EXPECTED = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'stock-cli-persona-apply-requests.json'), 'utf8')).requests;
const VARIANT = path.join(__dirname, 'helpers', 'engine-entry-variant.js');
const NATIVE = path.join(__dirname, 'helpers', 'engine-app-build-preload.js');
// The persona of helpers/memory-budget.js `persona` reads contoso_project at business-unit depth; the app-module read the build adds
// to it needs no key.
const KEY = 'grant:role:kitchen%20planner@root/contoso_project/read=businessUnit';
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const GRANT = /PrivilegesRole$/;

// What reached the fake during the measured run, in order: method, path with query (each GUID <id>) and, for a write, its body.
function recorder() {
  const seen = [];
  return { seen, observe: (a) => { if (!a.foreign && a.complete) seen.push({ line: `${a.method} ${a.url.replace(GUID, '<id>')}`, method: a.method, path: a.url.split('?')[0], body: a.body.toString('utf8') }); } };
}
const grantsOf = (seen) => seen.filter((r) => r.method !== 'GET' && GRANT.test(r.path));

// Every file under the run's app and workspace folders with its bytes, so a file created or removed fails as well as one rewritten.
function filesOf(run) {
  const out = {};
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(run, p)] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(path.join(run, 'app'));
  walk(path.join(run, 'workspace'));
  return out;
}

// A rebuild of `persona` after an apply of it in an earlier invocation (COMMANDS.again), with more arguments.
const rebuild = (...extra) => ({ ...COMMANDS.again, name: 'rebuild', args: (run) => [...COMMANDS.again.args(run), ...extra] });

test('the stock command line\'s cold apply of a persona sends the accepted requests, its privilege replacement included', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: 'cold', input: 'persona', traceGc: false, observe });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(seen.map((r) => r.line), EXPECTED);
  const grants = grantsOf(seen);
  assert.deepEqual(grants.map((r) => r.line), ['POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
  assert.match(grants[0].body, /"Depth":"Local"/, 'the persona\'s business-unit read is granted at that depth');
});

test('the stock command line\'s rebuild of a persona without its key is refused with the key, by GETs alone, and changes no file', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  let before;
  const result = await measure({
    command: rebuild(), input: 'persona', traceGc: false, observe,
    prepare: (run) => { before = filesOf(run); },
    inspect: ({ run }) => filesOf(run),
  });
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  assert.ok(`${result.stdout}\n${result.stderr}`.includes(`--authorize ${KEY}`), `${result.stdout}\n${result.stderr}`.slice(-2000));
  assert.ok(seen.length > 0, 'the admission read what it decides on');
  assert.deepEqual(seen.filter((r) => r.method !== 'GET').map((r) => r.line), [], 'no write of any kind reached the environment');
  assert.equal(result.writes, 0);
  assert.deepEqual(result.inspected, before, 'no file of the app folder or its workspace was written, created or removed');
});

test('the stock command line\'s rebuild of a persona with its exact key replaces the persona\'s privileges once', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: rebuild('--authorize', KEY), input: 'persona', traceGc: false, observe });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(grantsOf(seen).map((r) => r.line), ['POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
});

test('the native entry\'s apply of a persona admits over its own binding and replaces the persona\'s privileges once', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: 'cold', input: 'persona', traceGc: false, observe, nodeFlags: ['--require', NATIVE] });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(grantsOf(seen).map((r) => r.line), ['POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
});

for (const [variant, why] of [
  ['bogus-token', /this pair was opened without what it admits over, so it admits nothing/],
  ['no-binding', /this pair was opened without what it admits over, so it admits nothing/],
  ['foreign-decision', /this apply grants security privileges, and its grants were not admitted/],
]) {
  test(`the stock command line sends no grant when its engine entry adapter is replaced: ${variant}`, { timeout: 300000 }, async () => {
    const { seen, observe } = recorder();
    const result = await measure({ command: 'cold', input: 'persona', traceGc: false, observe, nodeFlags: ['--require', VARIANT], env: { ENGINE_ENTRY_VARIANT: variant } });
    assert.notEqual(result.status, 0, 'the apply does not succeed');
    assert.match(`${result.stdout}\n${result.stderr}`, why);
    assert.deepEqual(grantsOf(seen).map((r) => r.line), [], 'no privilege write reached the environment');
    assert.deepEqual(seen.filter((r) => r.method !== 'GET').map((r) => r.line), [], 'refused before any write');
    assert.equal(result.writes, 0);
  });
}
