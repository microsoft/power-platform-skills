'use strict'; // @test area=features layer=entry kind=behaviour
// A grant on a table this invocation did not create needs the maker's exact `--authorize grant:role:…` key, decided by the apply
// command's own admission. These run the command from its real entry (main() → runBuildCommand → runApplyCommand, engine/build/apply-run.js)
// with the production engine host over an in-memory socket answered by a stateful fake environment (helpers/engine-entry-route.js), so
// the refusal, the keys and the requests are the product's own. Each refused run is first measured by the no-write oracle — not one
// request other than a GET on the socket or at the environment, and not one byte of the app folder or its workspace written, created or
// removed — and only then by its text. A control below plants a write inside the apply, before the admission's decision, to show the
// oracle fails on it. The replay harness (helpers/lifecycle-harness.js, helpers/grant-admission-for-test.js) drives the build directly
// for the tests that need its finer seams; its refusals are its own, not the command's, and are not what these controls measure.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { mainRun, engineEntryOver, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { makeOrg, spec: orgSpec } = require('../helpers/route-oracle-org.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { setRoleAccess } = require('../helpers/role-access.js');
const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

const REFUSED = 'ROLE_GRANT_UNAUTHORIZED';
const TEAM = 'aaaaaaaa-0000-4000-8000-00000000000a';
const PROJECT_KEY = 'grant:role:dispatcher@root/contoso_project/read=user';
const TASK_KEY = 'grant:role:dispatcher@root/contoso_task/read=user';
const TASK = { schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] };
// A persona that reads the one table of the spec (two tables with `withTask`), assigned to a team the environment already has.
function personaSpec({ withTask = false, existingProject = false } = {}) {
  const base = orgSpec();
  const privileges = [{ entity: 'contoso_project', access: ['read'] }, ...(withTask ? [{ entity: 'contoso_task', access: ['read'] }] : [])];
  return orgSpec({
    entities: [...base.entities.map((e) => (existingProject ? { ...e, existing: true } : e)), ...(withTask ? [TASK] : [])],
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Assign', privileges }], assignTo: { teams: [TEAM] } }],
  });
}
const REBUILD = ['--publish', '--non-interactive', '--allow-destructive'];
const authorize = (...keys) => keys.flatMap((k) => ['--authorize', k]);

function orgWithTeam() {
  const orgOf = makeOrg();
  orgOf.seedRow('teams', { teamid: TEAM, name: 'Team A', _businessunitid_value: orgOf.IDS.businessUnit });
  return orgOf;
}
// The app as its first build left it: that build created every table it grants on, so it needed no key. Its role holds what it gave.
async function firstBuild(t, spec) {
  const orgOf = orgWithTeam();
  const folder = appFolder(spec);
  const first = await mainRun(t, spec, { folder, orgOf });
  assert.equal(first.settled.exitCode, 0, `the first build creates its tables, so it needs no key:\n${first.run.cli.stderrText()}`);
  return { orgOf, folder, spec };
}
// The same app after an administrator took from the persona's role what that build gave it, so a rebuild would grant it anew.
async function builtApp(t, options) {
  const app = await firstBuild(t, personaSpec(options));
  await setRoleAccess(app.orgOf, 'Dispatcher');
  return app;
}

// Every file under a folder with its bytes, so a file created or removed fails as well as one rewritten.
function filesOf(dir) {
  const out = {};
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}
const writesOn = (wire) => wire.filter((w) => w.method !== 'GET').map((w) => `${w.method} ${w.url.replace(/^https:\/\/[^/]+\/api\/data\/v[\d.]+/, '')}`);

// One measured run: the environment's requests from its mark, the socket's, and the app folder before and after.
async function measured(t, { orgOf, folder, spec }, options = {}) {
  const before = filesOf(folder.appDir);
  const mark = orgOf.mark();
  const run = await mainRun(t, spec, { folder, orgOf, argv: REBUILD, ...options });
  return { ...run, received: orgOf.since(mark), before, after: filesOf(folder.appDir), text: run.run.cli.stderrText(), payload: run.run.printed.payload || {} };
}
// THE NO-WRITE ORACLE: no request other than a GET left on the socket or reached the environment, and the app folder is as it was.
function assertNoWrite(run) {
  assert.deepEqual(writesOn(run.route.wire), [], 'no write of any kind on the socket');
  assert.deepEqual(run.received.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), [], 'no write of any kind reached the environment');
  assert.deepEqual(run.after, run.before, 'no file of the app folder or its workspace was written, created or removed');
}
const refusalText = (run) => String(run.payload.error || run.text);

let shared;
const refusedApp = (t) => (shared ||= builtApp(t));

test('a rebuild without its key sends no write, changes no workspace file, and prints the key it needs verbatim', async (t) => {
  const run = await measured(t, await refusedApp(t));
  assertNoWrite(run);
  assert.equal(run.settled.exitCode, 1);
  assert.equal(run.payload.code, REFUSED, JSON.stringify(run.payload));
  assert.ok(refusalText(run).includes(`--authorize ${PROJECT_KEY}`), refusalText(run));
  assert.ok(run.route.admissionReads.some((p) => /^roles\?/.test(p)) && run.route.admissionReads.some((p) => /^EntityDefinitions\(LogicalName='contoso_project'\)\?.*MetadataId/.test(decodeURIComponent(p))), 'the admission read the role and the table it decides on');
});

test('a key that differs from the one the grant needs in its depth, role, table or business unit approves nothing', async (t) => {
  const app = await refusedApp(t);
  for (const near of [
    PROJECT_KEY.replace('read=user', 'read=businessUnit'),
    PROJECT_KEY.replace('dispatcher', 'planner'),
    PROJECT_KEY.replace('contoso_project', 'contoso_task'),
    PROJECT_KEY.replace('@root', ''),
  ]) {
    const run = await measured(t, app, { argv: [...REBUILD, ...authorize(near)] });
    assertNoWrite(run);
    // Refused before the admission reads anything. A key with no business unit is not a key at all; one that matches no grant of the
    // spec names itself, and the key the build needs whenever it names the same role and table.
    assert.equal(run.settled.exitCode, 1, `${near} approves nothing`);
    const text = refusalText(run);
    if (!near.includes('@')) assert.ok(text.includes(`--authorize ${near}: does not name a role`), text);
    else if (near.includes('planner') || near.includes('contoso_task')) assert.ok(text.includes(`--authorize ${near} matched no grant in this App Spec`), text);
    else assert.ok(text.includes(`--authorize ${near} matched no grant; this build needs: --authorize ${PROJECT_KEY}`), text);
  }
});

test('one key of two approves its grant only: the rebuild is still refused whole, with the other key printed', async (t) => {
  const run = await measured(t, await builtApp(t, { withTask: true }), { argv: [...REBUILD, ...authorize(PROJECT_KEY)] });
  assertNoWrite(run);
  assert.equal(run.payload.code, REFUSED, JSON.stringify(run.payload));
  assert.ok(refusalText(run).includes(`--authorize ${TASK_KEY}`), refusalText(run));
  assert.ok(!refusalText(run).includes(`--authorize ${PROJECT_KEY}`), 'the approved key is not asked for again');
});

test('a grant on a table declared existing:true needs its key on the first build of its folder, before anything is created', async (t) => {
  const orgOf = orgWithTeam();
  const plain = orgSpec();
  assert.equal((await mainRun(t, plain, { orgOf })).settled.exitCode, 0, 'the table exists before the app that grants on it');
  const spec = personaSpec({ existingProject: true });
  const run = await measured(t, { orgOf, folder: appFolder(spec), spec });
  assertNoWrite(run);
  assert.equal(run.payload.code, REFUSED, JSON.stringify(run.payload));
  assert.ok(refusalText(run).includes(`--authorize ${PROJECT_KEY}`), refusalText(run));
});

test('a rebuild with its key replaces the persona\'s privileges once', async (t) => {
  const run = await measured(t, await builtApp(t), { argv: [...REBUILD, ...authorize(PROJECT_KEY)] });
  assert.equal(run.settled.exitCode, 0, run.text);
  assert.equal(writesOn(run.route.wire).filter((w) => /ReplacePrivilegesRole$/.test(w)).length, 1, writesOn(run.route.wire).join('\n'));
});

// --- a rebuild of access the roles already hold --------------------------------------------------------------------------------------

// A persona on both tables, one of which it only reads, and a role grant on a role this build did not make.
const HELD_SPEC = () => ({ ...personaSpec({ withTask: true }), roleGrants: [{ role: 'Basic User', privileges: [{ entity: 'contoso_task', access: ['read'], scope: 'organization' }] }] });
const SAME_COMMAND = [...REBUILD, '--sample-data'];
const privilegeWrites = (run) => writesOn(run.route.wire).filter((w) => /PrivilegesRole$/.test(w));

test('the same command run again on an app with a persona and a role grant succeeds with no --authorize and sends no privilege write', async (t) => {
  const run = await measured(t, await firstBuild(t, HELD_SPEC()), { argv: SAME_COMMAND });
  assert.equal(run.settled.exitCode, 0, run.text);
  assert.deepEqual(privilegeWrites(run), [], 'the roles hold it all already');
  assert.doesNotMatch(run.text, /--authorize/);
});

for (const [what, widen, key] of [
  ['a persona given one more access', (s) => { s.personas[0].jobs[0].privileges[0].access.push('write'); }, 'grant:role:dispatcher@root/contoso_project/read=user,write=user'],
  ['a persona given a deeper read', (s) => { s.personas[0].jobs[0].privileges[1].scope = 'businessUnit'; }, 'grant:role:dispatcher@root/contoso_task/read=businessUnit'],
  ['a role grant given one more access', (s) => { s.roleGrants[0].privileges[0].access.push('delete'); }, 'grant:role:basic%20user@root/contoso_task/read=organization,delete=organization'],
]) {
  test(`${what} is refused with exactly that key, exit 1 and no write`, async (t) => {
    const app = await firstBuild(t, HELD_SPEC());
    widen(app.spec);
    fs.writeFileSync(app.folder.specPath, JSON.stringify(app.spec));
    const run = await measured(t, app, { argv: SAME_COMMAND });
    assertNoWrite(run);
    assert.equal(run.settled.exitCode, 1);
    assert.equal(run.payload.code, REFUSED, JSON.stringify(run.payload));
    assert.deepEqual([...new Set([...refusalText(run).matchAll(/--authorize (\S+)/g)].map((m) => m[1]))], [key], 'the widened grant alone is asked for');
  });
}

// A write planted inside the apply, before the admission decides: the engine entry the apply opens (sdk-build.js openApplyEntry, the
// opener the apply hands its admission binding to) is the product's own, with its
// `admit` first sending a privilege write on the run's own socket. The refusal is still printed, and the oracle above must fail on it.
test('the no-write oracle fails on a refused rebuild whose apply sent a write before its admission decided', async (t) => {
  const app = await builtApp(t);
  const roleId = app.orgOf.find('roles', (row) => row.name === 'Dispatcher')[0].roleid;
  let route;
  const plant = () => new Promise((resolve, reject) => {
    const body = JSON.stringify({ Privileges: [] });
    const req = https.request(`${ENVIRONMENT}/api/data/v9.2/roles(${roleId})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, { method: 'POST', agent: route.socket.agents.https, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end(body);
  });
  const planted = { ...realSdkBuild, openApplyEntry: (binding) => { const pair = realSdkBuild.openApplyEntry(binding); return { ...pair, admit: async (...args) => { await plant(); return pair.admit(...args); } }; } };
  const before = filesOf(app.folder.appDir);
  const mark = app.orgOf.mark();
  route = engineEntryOver(t, { org: app.orgOf });
  const started = route.main(app.spec, { argv: REBUILD, folder: app.folder, modules: { './host/sdk-build.js': planted } });
  const settled = await started.result;
  const run = { route, settled, received: app.orgOf.since(mark), before, after: filesOf(app.folder.appDir), payload: started.run.printed.payload || {}, text: started.run.cli.stderrText() };
  assert.equal(run.payload.code, REFUSED, JSON.stringify(run.payload));
  assert.throws(() => assertNoWrite(run), /no write of any kind/);
});

// --- what the apply does once the admission has decided ------------------------------------------------------------------------------

const unavailable = (status, extra = {}) => ({ statusCode: status, headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify({ error: { code: '0x80040216', message: 'Service unavailable' } }) });
const isReplace = (req) => req.method === 'POST' && /ReplacePrivilegesRole$/.test(new URL(req.url).pathname);

for (const [what, answer] of [
  ['503', unavailable(503)],
  ['429 with Retry-After', unavailable(429, { 'retry-after': '0' })],
  ['401', { statusCode: 401, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Unauthorized' } }) }],
]) {
  test(`a keyed privilege replacement answered ${what} is sent once, though retries are left; the run ends incomplete with the key`, async (t) => {
    const app = await builtApp(t);
    let sent = 0;
    const run = await measured(t, app, { argv: [...REBUILD, ...authorize(PROJECT_KEY)], answer: async (req) => (isReplace(req) ? (sent += 1, answer) : null) });
    assert.equal(sent, 1, `the replacement was sent ${sent} times`);
    assert.equal(writesOn(run.route.wire).filter((w) => /ReplacePrivilegesRole$/.test(w)).length, 1);
    const halt = run.settled.thrown;
    assert.ok(halt, `the run does not succeed: ${JSON.stringify(run.settled)}`);
    assert.equal(halt.retry, 'never');
    assert.deepEqual([...halt.withheld[0].keys], [PROJECT_KEY]);
  });
}

test('a keyed rebuild whose table is replaced after the admission read it withholds the grant unsent', async (t) => {
  const app = await builtApp(t);
  let done = false;
  const run = await measured(t, app, { argv: [...REBUILD, ...authorize(PROJECT_KEY)], answer: async (req) => {
    if (!done && req.method !== 'GET') { done = true; app.orgOf.metadata.tables.get('contoso_project').MetadataId = '99999999-0000-4000-8000-000000000099'; }
    return null;
  } });
  const halt = run.settled.thrown;
  assert.ok(halt, JSON.stringify(run.settled));
  assert.equal(halt.withheld[0].kind, 'blocked');
  assert.match(halt.withheld[0].reason, /the table 'contoso_project' is not the one this build checked/);
  assert.deepEqual(writesOn(run.route.wire).filter((w) => /PrivilegesRole$/.test(w)), [], 'no privilege write left');
});

test('a role create whose acknowledgment is lost withholds the replacement and assignments, with the key', async (t) => {
  const orgOf = orgWithTeam();
  const spec = personaSpec();
  const folder = appFolder(spec);
  const run = await measured(t, { orgOf, folder, spec }, { argv: ['--publish', '--non-interactive'], answer: async (req, text) => {
    if (req.method === 'POST' && /\/roles$/.test(new URL(req.url).pathname)) { await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text }); return { statusCode: 204, headers: {}, body: '' }; }
    return null;
  } });
  const halt = run.settled.thrown;
  assert.ok(halt, JSON.stringify(run.settled));
  assert.equal(halt.withheld[0].kind, 'invalid-result');
  assert.match(halt.withheld[0].lines.join('\n'), /The role create was sent but could not be confirmed; replacement and assignments were withheld\./);
  assert.deepEqual(writesOn(run.route.wire).filter((w) => /PrivilegesRole$|teamroles_association|systemuserroles_association/.test(w)), []);
});

test('a flow\'s backing table replaced by another process-flow table after the build read it back: its grant is withheld unsent', async (t) => {
  const flow = { name: 'Ticket Handling', entity: 'contoso_project', status: 'Active', stages: [{ name: 'Triage', steps: [{ name: 'Name', field: 'contoso_name' }] }] };
  const spec = orgSpec({
    personas: [{ persona: 'Dispatcher', jobs: [{ name: 'Triage', privileges: [{ entity: 'contoso_project', access: ['read'] }] }] }],
    businessProcessFlows: [{ ...flow, securityRoles: { personas: ['Dispatcher'] } }],
  });
  const orgOf = makeOrg({ org: { processFlowTables: true } });
  orgOf.seedRow('workflows', { workflowid: '66666666-6666-6666-6666-666666666666', name: flow.name, category: 4, type: 1, businessprocesstype: 0, primaryentity: 'contoso_project', statecode: 1, statuscode: 2, createdon: '2020-01-01', uniquename: 'contoso_projectprocess' });
  orgOf.seedProcessFlowTable('contoso_projectprocess');
  let security = false;
  const run = await measured(t, { orgOf, folder: appFolder(spec), spec }, { argv: ['--publish', '--non-interactive'], answer: async (req, text) => {
    if (isReplace(req)) security = true;
    if (security && req.method === 'GET' && /EntityDefinitions\(LogicalName='contoso_projectprocess'\)/.test(decodeURIComponent(req.url))) {
      const res = await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
      // The flag stays true: only the table's identity shows that it is not the one the build read back.
      orgOf.metadata.tables.get('contoso_projectprocess').MetadataId = '99999999-0000-4000-8000-000000000097';
      return { statusCode: res.statusCode, headers: res.headers || {}, body: String(res.body ?? '') };
    }
    return null;
  } });
  const halt = run.settled.thrown;
  assert.ok(halt, JSON.stringify(run.settled));
  const withheld = halt.withheld.find((w) => w.call === 'flow');
  assert.ok(withheld, JSON.stringify(halt.withheld));
  assert.equal(withheld.kind, 'blocked');
  assert.match(withheld.reason, /the table 'contoso_projectprocess' is not the one this build checked/);
  assert.deepEqual(writesOn(run.route.wire).filter((w) => /AddPrivilegesRole$/.test(w)), [], 'no grant on the flow table was sent');
});

test('a changed-only rebuild whose snapshot is unreadable is refused before admission reads anything: no write, and the file is left as it was', async (t) => {
  const app = await builtApp(t);
  const changedOnly = [...REBUILD, '--changed-only', ...authorize(PROJECT_KEY)];
  assert.equal((await mainRun(t, app.spec, { folder: app.folder, orgOf: app.orgOf, argv: changedOnly })).settled.exitCode, 0);
  const snapshot = path.join(app.folder.workspaceDir, 'apply-snapshot.json');
  fs.writeFileSync(snapshot, '{not json');
  const mark = app.orgOf.mark();
  const run = await mainRun(t, app.spec, { folder: app.folder, orgOf: app.orgOf, argv: changedOnly });
  assert.deepEqual(writesOn(run.route.wire), []);
  assert.deepEqual(app.orgOf.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), []);
  assert.deepEqual(run.route.wire.filter((w) => /\/roles[?(]|EntityDefinitions/.test(w.url)).map((w) => w.url), [], 'no admission read was made');
  assert.equal(fs.readFileSync(snapshot, 'utf8'), '{not json', 'the unreadable snapshot is left as it was');
  assert.equal(run.settled.exitCode, 1);
  const printed = run.run.printed.payload || {};
  assert.equal(printed.code, 'changed-only-snapshot-unreadable', JSON.stringify(printed));
  assert.match(String(printed.error || run.run.cli.stderrText()), /The changed-only snapshot file in this workspace could not be read/);
});

test('an --authorize token that names a table by anything but its lower-case logical name is refused before any write', async (t) => {
  const orgOf = makeOrg();
  const spec = orgSpec({ roleGrants: [{ role: 'P', privileges: [{ entity: 'contoso-task', access: ['read'] }] }] });
  const run = await measured(t, { orgOf, folder: appFolder(spec), spec }, { argv: ['--publish', '--non-interactive', ...authorize('grant:role:p@root/contoso-task/read=user')] });
  assertNoWrite(run);
  assert.equal(run.settled.exitCode, 1);
  assert.match(run.text, /--authorize: .*does not name a table by its lower-case logical name/);
});

test('a live plan whose role cannot be read shows the refusal the apply would make', async (t) => {
  const orgOf = orgWithTeam();
  const route = engineEntryOver(t, { org: orgOf, answer: async (req) => (/\/roles\?/.test(req.url) ? { statusCode: 500, headers: {}, body: '' } : null) });
  const started = route.main(personaSpec(), { apply: false, argv: [] });
  await started.result;
  assert.deepEqual(writesOn(route.wire), []);
  assert.match(started.run.cli.stderrText(), /The apply refuses: The role 'Dispatcher' could not be read completely, so no approval can be applied to it\./);
});

test('rights a build takes from a role that was there are said on the command line before its first write; a rebuild that takes none prints nothing of it', async (t) => {
  const app = await firstBuild(t, personaSpec({ withTask: true }));
  const SAID = /\u26a0 Persona role 'Dispatcher' in the root business unit was there before this run, and this build takes rights from it: read on contoso_task \(user\)\. /;
  const same = await measured(t, app);
  assert.equal(same.settled.exitCode, 0, same.text);
  assert.doesNotMatch(same.text, /was there before this run/);
  const fewer = { ...app, spec: { ...app.spec, personas: personaSpec().personas } };
  fs.writeFileSync(app.folder.specPath, JSON.stringify(fewer.spec));
  const run = await measured(t, fewer);
  assert.equal(run.settled.exitCode, 0, run.text);
  assert.match(run.text, SAID);
  assert.ok(run.text.search(SAID) < run.text.search(/\[1\/\d+\]/), 'before the first step');
});
