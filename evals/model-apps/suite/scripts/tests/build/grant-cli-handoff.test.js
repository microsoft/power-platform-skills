'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The stock command line hands its apply's admission binding to the engine entry it opens. main() of scripts/build-model-app.js, run as
// the process's main module, opens the command line's own pair (scripts/host/sdk-build.js commandLineEngineEntry, with its private token)
// with the binding engine/build/apply-run.js builds for the invocation: the token chooses how pages are checked, the binding what the
// invocation may grant, and neither stands for the other. Each case runs the real command line in a fresh process over the repository's
// fake environment (helpers/memory-budget.js measure), and reads what reached the fake.
//   - a cold apply of a persona sends the requests the last tree whose command-line apply admitted its grants sent, its grant included;
//   - a rebuild of the same persona, whose role still holds what it declares, needs no key and sends no privilege write;
//   - one whose role has lost it (its table made by an earlier invocation) without the key is refused with the key, by GETs alone,
//     and leaves the app and workspace folders byte for byte as they were; with the key it replaces the persona's privileges once;
//   - the native entry (app.build through the Node engine host, helpers/engine-app-build-preload.js) admits over its own binding;
//   - an adapter handed a token the command line did not mint, one that drops the binding, and a pair handed a decision another pair
//     admitted (helpers/engine-entry-variant.js) send no grant.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measure, COMMANDS } = require('../helpers/memory-budget.js');
const { setRoleAccess } = require('../helpers/role-access.js');
// Loaded at the top of the file, so its removal of the temp folders is the file's root hook, not the hook of one of the cases below.
require('../helpers/temp-dirs.js');
const { withoutCreationRecord } = require('../helpers/creation-record-requests.js');

const EXPECTED = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'stock-cli-persona-apply-requests.json'), 'utf8')).requests;
const VARIANT = path.join(SORTED_TESTS_DIR, 'helpers', 'engine-entry-variant.js');
const NATIVE = path.join(SORTED_TESTS_DIR, 'helpers', 'engine-app-build-preload.js');
// The persona of helpers/memory-budget.js `persona` reads contoso_project at business-unit depth; the app-module read the build adds
// to it needs no key.
const KEY = 'grant:role:kitchen%20planner@root/contoso_project/read=businessUnit';
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const GRANT = /PrivilegesRole$/;

// What reached the fake during the measured run, in order: method, path with query (each GUID <id>) and, for a write, its body.
function recorder() {
  const seen = [];
  return { seen, observe: (a) => { if (!a.foreign && a.complete) seen.push({ line: `${a.method} ${a.url.replace(GUID, '<id>')}`, method: a.method, url: a.url, path: a.url.split('?')[0], body: a.body.toString('utf8') }); } };
}
const ownLines = (seen) => withoutCreationRecord(seen, (r) => ({ url: r.url, body: r.body })).map((r) => r.line);
const grantsOf = (seen) => seen.filter((r) => r.method !== 'GET' && GRANT.test(r.path));

// The reads of the cold apply that are in flight together, so they reach the fake in either order (indexes into EXPECTED). Each chain
// keeps its order: its later read is sent only once the earlier one is answered. Found by recording which requests were open when
// each was sent, with every answer held back, and confirmed in the code:
//   - engine/build/apply-discovery.js checkCollisions looks the solution and the app up under one Promise.all, one read each (the
//     collection names of both tables are known to the session: engine/transport/dataverse-shim.js KNOWN_SET_NAMES);
//   - the vendored SDK's app-asset enumeration (scripts/vendor/cds-maker-sdk.core.cjs) reads a table's Main forms, public views
//     and charts under one Promise.all, before AddAppComponents.
// Every other request is sent only after the one before it was answered, so its place, and every write's, is compared exactly.
const CONCURRENT = Object.freeze([
  { why: 'checkCollisions', chains: [[7], [8]] },
  { why: 'app-asset enumeration', chains: [[37], [38], [39]] },
]);

// `lines` with each concurrent group put in the recorded order when, and only when, its place holds exactly the group's reads, each
// once and each chain in its order; anything else is left as it arrived, so the comparison with EXPECTED fails on it.
function inDeclaredOrder(lines) {
  const out = [...lines];
  for (const { chains } of CONCURRENT) {
    const members = chains.flat();
    const from = Math.min(...members);
    const block = lines.slice(from, from + members.length);
    const next = chains.map(() => 0);
    const interleaved = block.length === members.length && block.every((line) => {
      const k = chains.findIndex((chain, c) => next[c] < chain.length && EXPECTED[chain[next[c]]] === line);
      if (k < 0) return false;
      next[k] += 1;
      return true;
    });
    if (interleaved) out.splice(from, members.length, ...EXPECTED.slice(from, from + members.length));
  }
  return out;
}

test('the concurrent groups of the cold apply are its side-by-side reads, and every other place is compared in order', () => {
  for (const { chains } of CONCURRENT) {
    const members = chains.flat().sort((a, b) => a - b);
    assert.deepEqual(members, members.map((_, i) => members[0] + i), 'a group is one run of places');
    assert.ok(members.every((i) => EXPECTED[i].startsWith('GET ')), 'a group holds reads only');
    assert.equal(new Set(members.map((i) => EXPECTED[i])).size, members.length, 'a group holds each read once');
  }
  assert.match(EXPECTED[7], /^GET \/api\/data\/v9\.0\/solutions\?/);
  assert.match(EXPECTED[8], /^GET \/api\/data\/v9\.0\/appmodules\?/);
  assert.deepEqual([37, 38, 39].map((i) => EXPECTED[i].split('?')[0]), ['GET /api/data/v9.0/systemforms', 'GET /api/data/v9.0/savedqueries', 'GET /api/data/v9.0/savedqueryvisualizations']);

  // Every order a group can arrive in is accepted.
  const orders = (chains) => (chains.every((c) => !c.length) ? [[]] : chains.flatMap((c, k) => (c.length
    ? orders(chains.map((d, j) => (j === k ? d.slice(1) : d))).map((rest) => [c[0], ...rest]) : [])));
  for (const first of orders(CONCURRENT[0].chains)) {
    for (const second of orders(CONCURRENT[1].chains)) {
      const lines = [...EXPECTED];
      lines.splice(7, 2, ...first.map((i) => EXPECTED[i]));
      lines.splice(37, 3, ...second.map((i) => EXPECTED[i]));
      assert.deepEqual(inDeclaredOrder(lines), EXPECTED, `${first} ${second}`);
    }
  }
  // Two neighbours swapped are accepted only inside a group and across its chains; every write, every read relative to a write and
  // each chain's order stay compared.
  const sameGroupOtherChain = (i, j) => CONCURRENT.some(({ chains }) => {
    const a = chains.findIndex((c) => c.includes(i));
    const b = chains.findIndex((c) => c.includes(j));
    return a >= 0 && b >= 0 && a !== b;
  });
  for (let i = 0; i + 1 < EXPECTED.length; i += 1) {
    if (EXPECTED[i] === EXPECTED[i + 1]) continue;
    const lines = [...EXPECTED];
    [lines[i], lines[i + 1]] = [lines[i + 1], lines[i]];
    assert.equal(JSON.stringify(inDeclaredOrder(lines)) === JSON.stringify(EXPECTED), sameGroupOtherChain(i, i + 1), `places ${i} and ${i + 1} swapped`);
  }
  // A request dropped, sent twice, or replaced by another is never accepted, in a group or out of one.
  for (let i = 0; i < EXPECTED.length; i += 1) {
    assert.notDeepEqual(inDeclaredOrder(EXPECTED.filter((_, j) => j !== i)), EXPECTED, `place ${i} dropped`);
    assert.notDeepEqual(inDeclaredOrder([...EXPECTED.slice(0, i + 1), ...EXPECTED.slice(i)]), EXPECTED, `place ${i} sent twice`);
    const other = EXPECTED.find((l) => l !== EXPECTED[i]);
    assert.notDeepEqual(inDeclaredOrder(EXPECTED.map((l, j) => (j === i ? other : l))), EXPECTED, `place ${i} replaced`);
  }
});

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
  assert.deepEqual(inDeclaredOrder(ownLines(seen)), EXPECTED);
  const grants = grantsOf(seen);
  assert.deepEqual(grants.map((r) => r.line), ['POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
  assert.match(grants[0].body, /"Depth":"Local"/, 'the persona\'s business-unit read is granted at that depth');
});

test('the stock command line\'s cold apply of a persona sends the accepted requests when the first of its side-by-side lookups is answered last', { timeout: 300000 }, async () => {
  // The solution's lookup is answered only once the app's has arrived: the two are in flight together, and what follows them is the
  // same whichever is answered first. Were the app looked up only after the solution's answer, it could not arrive while that is held.
  let appArrived;
  const appLookup = new Promise((resolve) => { appArrived = () => resolve(true); });
  const { seen, observe } = recorder();
  const watch = (a) => { observe(a); if (/^\/api\/data\/v9\.0\/appmodules\?\$select=appmoduleid&/.test(a.url)) appArrived(); };
  let held = false;
  let together = false;
  const answer = async (request) => {
    if (!held && /\/api\/data\/v9\.0\/solutions\?/.test(request.url)) {
      held = true;
      together = await Promise.race([appLookup, new Promise((resolve) => setTimeout(resolve, 20000, false).unref())]);
    }
    return undefined;
  };
  const result = await measure({ command: 'cold', input: 'persona', traceGc: false, observe: watch, answer });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  const lines = ownLines(seen);
  assert.equal(together, true, 'the app was looked up while the solution\'s answer was held');
  assert.deepEqual(inDeclaredOrder(lines), EXPECTED);
});

// An administrator takes from the persona's role what the first build gave it.
const withdraw = (run, { org }) => setRoleAccess(org, 'Kitchen Planner');

test('the stock command line\'s unchanged rebuild of a persona needs no key and sends no privilege write', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: rebuild(), input: 'persona', traceGc: false, observe });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(grantsOf(seen), []);
});

test('the stock command line\'s rebuild of a persona whose role lost its access, without its key, is refused with the key, by GETs alone, and changes no file', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  let before;
  const result = await measure({
    command: rebuild(), input: 'persona', traceGc: false, observe,
    prepare: async (run, env) => { before = filesOf(run); await withdraw(run, env); },
    inspect: ({ run }) => filesOf(run),
  });
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  assert.ok(`${result.stdout}\n${result.stderr}`.includes(`--authorize ${KEY}`), `${result.stdout}\n${result.stderr}`.slice(-2000));
  assert.ok(seen.length > 0, 'the admission read what it decides on');
  assert.deepEqual(seen.filter((r) => r.method !== 'GET').map((r) => r.line), [], 'no write of any kind reached the environment');
  assert.equal(result.writes, 0);
  assert.deepEqual(result.inspected, before, 'no file of the app folder or its workspace was written, created or removed');
});

test('the stock command line\'s rebuild of a persona whose role lost its access, with its exact key, replaces the persona\'s privileges once', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: rebuild('--authorize', KEY), input: 'persona', traceGc: false, observe, prepare: withdraw });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(grantsOf(seen).map((r) => r.line), ['POST /api/data/v9.0/roles(<id>)/Microsoft.Dynamics.CRM.ReplacePrivilegesRole']);
});

// The first build of a new app in more than one invocation: the data stage and then the full build, as the app-builder skill runs it
// (skills/app-builder/SKILL.md, Phase 1.5), and the rerun of a first build that stopped before its roles. The tables are this workspace's own,
// so nothing is asked; a table that anything says otherwise of is asked about as an existing one (engine/build/grant-first-build.js).
const DATA_STAGE = { script: 'build-model-app.js', args: (run) => [...COMMANDS.cold.args(run), '--stage', 'data'] };
const fullBuild = (setup, ...extra) => ({ ...COMMANDS.cold, name: 'full', setup, args: (run) => [...COMMANDS.cold.args(run), '--non-interactive', ...extra] });
const PROOF = ['GET /api/data/v9.2/systemusers(<id>)/Microsoft.Dynamics.CRM.RetrieveUserSetOfPrivilegesByNames(PrivilegeNames=@names)?@names=%5B%22prvReadcontoso_project%22%5D',
  ...['v9.2', 'v9.0'].map((version) => `GET /api/data/${version}/contoso_projects?$select=contoso_projectid%2C_createdby_value%2C_modifiedby_value%2C_ownerid_value%2Ccreatedon%2Cmodifiedon&$top=1`)]; // the rows at the decision, and again right before the grant
const recordFolder = (run) => path.join(run, 'workspace', 'first-build-tables');
const asks = (result, seen) => {
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  assert.ok(`${result.stdout}\n${result.stderr}`.includes(`--authorize ${KEY}`), `${result.stdout}\n${result.stderr}`.slice(-2000));
  assert.deepEqual(seen.filter((r) => r.method !== 'GET').map((r) => r.line), []);
};

test('the data stage and then the full build of a new app with a persona: nothing is asked, for three more reads', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: fullBuild(DATA_STAGE), input: 'persona', traceGc: false, observe, inspect: ({ run }) => fs.readdirSync(recordFolder(run)).map((f) => JSON.parse(fs.readFileSync(path.join(recordFolder(run), f), 'utf8'))) });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.equal(grantsOf(seen).length, 1, 'the persona has its access');
  assert.deepEqual(seen.map((r) => r.line).filter((line) => /systemusers|contoso_projects\?/.test(line)), PROOF);
  assert.deepEqual(result.inspected.map((r) => [r.ended, r.tables]), [[true, {}]], 'the first build is over: the next change of access is asked about');
});

test('the same full build with its access approved beforehand proves nothing about the table, so it sends neither read', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  const result = await measure({ command: fullBuild(DATA_STAGE, '--authorize', KEY), input: 'persona', traceGc: false, observe });
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.deepEqual(seen.filter((r) => /systemusers|contoso_projects\?/.test(r.line)), []);
});

test('the rerun of a first build that stopped before its roles: nothing is asked, and the persona has its access', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  let stopped = false;
  const answer = async (request) => {
    if (stopped || request.method !== 'POST' || !/\/roles$/.test(request.url)) return undefined;
    stopped = true;
    return { statusCode: 403, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'not now' } } };
  };
  const result = await measure({ command: fullBuild({ ...COMMANDS.cold, stops: true }, '--allow-destructive'), input: 'persona', traceGc: false, observe, answer });
  assert.equal(stopped, true);
  assert.equal(result.status, 0, result.stderr.slice(-2000));
  assert.equal(grantsOf(seen).length, 1);
});

const ANOTHER = '22222222-0000-4000-8000-0000000000aa';
test('a row somebody else adds after the decision, as the app is made: the persona gets nothing', { timeout: 300000 }, async () => {
  const { seen, observe } = recorder();
  let added = false;
  const answer = async (request, org) => {
    if (added || request.method !== 'POST' || !/\/appmodules(\?|$)/.test(request.url)) return undefined;
    added = true;
    org.seedRow('contoso_projects', { contoso_name: 'Payroll', _createdby_value: ANOTHER, _modifiedby_value: ANOTHER });
    return undefined;
  };
  const result = await measure({ command: fullBuild(DATA_STAGE), input: 'persona', traceGc: false, observe, answer });
  assert.equal(added, true);
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  assert.match(`${result.stdout}\n${result.stderr}`, /rows were added to 'contoso_project' or changed in it since this build checked it/);
  assert.match(`${result.stdout}\n${result.stderr}`, /That run can need two approvals from the maker: .*whose rows changed, by the --authorize key it lists, and for updating the app, which is already published/);
  assert.deepEqual(grantsOf(seen), []);
});

for (const [what, prepare] of [
  ['the data stage was run by 2.30.0, which kept no record of the table\'s id', async (run) => fs.rmSync(recordFolder(run), { recursive: true })],
  ['somebody else has added a row to the table since', async (run, { org }) => { org.seedRow('contoso_projects', { contoso_name: 'Payroll', _createdby_value: ANOTHER }); }],
]) {
  test(`the full build after a data stage still asks when ${what}`, { timeout: 300000 }, async () => {
    const { seen, observe } = recorder();
    asks(await measure({ command: fullBuild(DATA_STAGE), input: 'persona', traceGc: false, observe, prepare }), seen);
  });
}

// A token in the shape the Azure CLI answers (not a credential), issued on each fetch to another user of one tenant: the number of the fetch
// is one character of the payload's base64url text, and so one letter of the user's id.
const part = (text) => Buffer.from(text).toString('base64url');
const NEW_ACCOUNT_EACH_FETCH = `${part('{"alg":"none"}')}.${part('{ "tid": "t1",  "oid": "')}dHR{{generation}}${part('" }')}.not-a-credential`;
for (const [read, url] of [
  ['its sign-in check', /\/api\/data\/v9\.2\/WhoAmI$/],
  ['its language read', /\/api\/data\/v9\.2\/organizations$/],
  ['a read of its admission', /\/api\/data\/v9\.2\/EntityDefinitions$/],
]) test(`the stock command line, its token refused once at ${read} and renewed as another account: it stops, says only that, and sends nothing more`, { timeout: 300000 }, async () => {
  const user = (n) => JSON.parse(Buffer.from(NEW_ACCOUNT_EACH_FETCH.replace('{{generation}}', String(n)).split('.')[1], 'base64url').toString()).oid;
  assert.notEqual(user(1), user(2), 'the first two fetches are for two users');
  const { seen, observe } = recorder();
  let refused = false;
  const answer = async (request) => {
    if (refused || !url.test(request.url.split('?')[0])) return undefined;
    refused = true;
    return { statusCode: 401, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80040220', message: 'The token has expired.' } } };
  };
  const result = await measure({ command: 'cold', input: 'persona', traceGc: false, observe, answer, tokenText: NEW_ACCOUNT_EACH_FETCH });
  assert.ok(refused, 'the read was refused');
  assert.equal(result.status, 1, result.stderr.slice(-2000));
  const said = `${result.stdout}\n${result.stderr}`;
  assert.match(said, /The signed-in account changed while this operation was running/);
  assert.doesNotMatch(said, /could not (be read|reach)|LANGUAGE_UNRESOLVED/);
  assert.match(seen.at(-1).path, url, 'nothing was sent after the refused read');
  assert.deepEqual(seen.filter((r) => r.method !== 'GET').map((r) => r.line), []);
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
