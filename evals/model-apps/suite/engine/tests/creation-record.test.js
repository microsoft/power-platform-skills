'use strict'; // @test area=build layer=unit kind=behaviour
// The solution's creation record (engine/build/writer/creation-record.js), driven as a build drives it (steps.js driveBuildSteps, then sendCreationRecord), over a store that keeps rows, layers and
// versions as the service was measured to: what it records and for which app, what two builds at once leave behind, what a later build from the same workspace makes up
// for, what it does with a row that is not its own, and that nothing of it reaches the build.
const test = require('node:test');
const assert = require('node:assert/strict');
const { driveBuildSteps, sendCreationRecord } = require('../../../../../plugins/model-apps/engine/build/writer/steps.js');
const { openCreationRecordFile } = require('../../../../../plugins/model-apps/engine/state/creation-record-file.js');
const { noteAnswer, noteCreation } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');
const { isEntry } = require('../../../../../plugins/model-apps/engine/contract/creation-record.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');

const guid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = guid(1);
const SOLUTION = guid(2);
const textOf = (content) => Buffer.from(content, 'base64').toString('utf8');

// One environment: `rows` by id, `sent` every request. `before(method, path)` runs before a request is answered and may answer it itself.
// A web resource as measured: its create puts the content in both layers; a PATCH changes the saved one alone, and its If-Match is held to the
// PUBLISHED version, which only a publish moves with the content; a second create of the id is refused 412 while the first is still out, and 400
// 0x8004f115 (the name) once it is there. `lose()`: the saved layer falls back to the published one, as 21 of 32 did within minutes.
function environment({ organization = ORG, before = () => undefined } = {}) {
  const rows = new Map();
  const sent = [];
  let version = 0;
  const next = () => `W/"${version += 1}"`;
  const env = { rows, sent, before, published: [] };
  env.lose = () => { for (const row of rows.values()) Object.assign(row, { saved: row.live, savedVersion: next(), version: row.savedVersion }); };
  const answer = async (view, method, path, body, options) => {
    sent.push({ method, path, view });
    const early = await env.before(method, path);
    if (early !== undefined) { if (early instanceof Error) throw early; return early; }
    if (path === '/WhoAmI()') return { status: 200, body: { OrganizationId: organization } };
    if (path.startsWith('/solutions?')) return { status: 200, body: { value: [{ solutionid: SOLUTION }] } };
    const id = (/^\/webresourceset\(([^)]+)\)/.exec(path) || [])[1];
    if (method === 'GET' && id) {
      const row = rows.get(id);
      if (!row) return { status: 404, body: { error: { code: '0x80040217' } } };
      const saved = path.includes('RetrieveUnpublished()');
      return { status: 200, body: { webresourceid: id, name: row.name, webresourcetype: row.type, ismanaged: row.ismanaged, content: saved ? row.saved : row.live, '@odata.etag': saved ? row.savedVersion : row.version } };
    }
    if (method === 'POST' && path === '/PublishXml') {
      const ids = [...body.ParameterXml.matchAll(/<webresource>([^<]+)<\/webresource>/g)].map((m) => m[1].replace(/[{}]/g, '').toLowerCase());
      env.published.push(body.ParameterXml);
      for (const one of ids) { const row = rows.get(one); const at = next(); Object.assign(row, { live: row.saved, version: at, savedVersion: at }); }
      return { status: 204, body: undefined };
    }
    if (method === 'POST' && path === '/webresourceset') {
      if (rows.has(body.webresourceid)) return env.atOnce ? { status: 412, body: { error: { code: '0x80040237' } } } : { status: 400, body: { error: { code: '0x8004f115', message: 'A webresource with the same name already exists.' } } };
      const at = next();
      rows.set(body.webresourceid, { ismanaged: false, type: body.webresourcetype, name: body.name, webresourceid: body.webresourceid, saved: body.content, live: body.content, version: at, savedVersion: at });
      return { status: 204, body: undefined };
    }
    if (method === 'PATCH' && id) {
      const row = rows.get(id);
      if (options.headers['If-Match'] !== row.version) return { status: 412, body: { error: { code: '0x80060882' } } };
      // The published version moves with every save too (two writers with one version: one of them is refused), its content does not.
      Object.assign(row, { saved: body.content, savedVersion: next(), version: next() });
      return { status: 204, body: undefined };
    }
    throw new Error(`not modelled: ${method} ${path}`);
  };
  const client = (view) => ({ get: (p, o) => answer(view, 'GET', p, undefined, o), post: (p, b, o) => answer(view, 'POST', p, b, o), patch: (p, b, o) => answer(view, 'PATCH', p, b, o) });
  env.sdk = { dataverse: client('solution') };
  env.provision = { dataverse: client('plain') };
  env.row = () => { assert.equal(rows.size, 1, 'one record in the solution'); return [...rows.values()][0]; };
  env.record = () => JSON.parse(textOf(env.row().saved));
  env.live = () => JSON.parse(textOf(env.row().live)).entries.map((e) => e.name);
  env.entries = () => Object.fromEntries(env.record().entries.map((e) => [`${e.kind} ${e.name}`, e.app]));
  return env;
}

// One workspace folder: its files by name, and the host's port over them (scripts/host/sdk-build.js), which names a file by environment, solution and app.
function workspace() {
  const files = new Map();
  const text = {
    resolve: (p) => p, join: (...parts) => parts.join('/'), safeDir: () => undefined,
    lstat: (p) => { if (p !== 'ws' && !files.has(p)) throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); return { isFile: () => true, nlink: 1 }; },
    readText: (p) => files.get(p), writeAtomic: (p, body) => { files.set(p, body); }, unlink: (p) => { files.delete(p); },
  };
  const open = ({ environment: at, solution, app, create }) => {
    const name = `creation-record.${[new URL(at).host, solution, app].join('.').toLowerCase()}.json`;
    return create || files.has(`ws/${name}`) ? openCreationRecordFile({ files: text, hash: { sha256Hex } }, { workspaceDir: 'ws', name }) : undefined;
  };
  return { files, port: { open }, held: () => { const [one] = files.values(); return one === undefined ? null : JSON.parse(one); } };
}

// One build of the app `appName` from the workspace `ws`. `makes`: a step for each thing it creates, `[kind, id, name, more]`; `app`: the app it creates (`made`) or finds;
// `fails`: what its last step stops with; `killed`: it is gone after its last publish, before the record's first request; `answered`: when the service answered its creates; `answer`: what it answered.
function build(env, ws, { appName = 'contoso_tasks', makes = [], app = null, made = false, fails, killed = false, answered, answer, warn, now = () => Date.UTC(2026, 9, 1), sleep = async () => undefined, more = {}, ...rest } = {}) {
  const solutionId = 'solutionId' in rest ? rest.solutionId : SOLUTION;
  const warnings = [];
  const waits = [];
  const callInputs = {
    spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, ...(appName && { app: { name: 'Tasks', uniqueName: appName } }) },
    opts: { warn: warn || ((m) => warnings.push(m)), env: 'https://contoso.crm.dynamics.com' },
    sdk: env.sdk, provision: env.provision,
    ports: { clock: { now, sleep: async (ms, how) => { waits.push(ms); return sleep(ms, how); } }, hash: { sha256Hex }, leases: { workspaceOf: () => 'ws' }, creationRecordFile: ws.port, ...more },
  };
  const state = { createdTables: new Set(), sol: callInputs.spec.solution, solutionId, result: { created: {} } };
  const steps = [
    ...makes.map((what) => ({ run: async () => {
      if (answered) await noteAnswer(state.createdTables, { status: 204, headers: { 'odata-entityid': `https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(${what[1]})`, date: new Date(answered).toUTCString() } });
      if (answer) await noteAnswer(state.createdTables, answer);
      noteCreation(state.createdTables, ...what);
    } })),
    ...(app ? [{ run: () => { if (made) noteCreation(state.createdTables, 'app', app, appName); state.result.created.app = app; } }] : []),
    ...(fails ? [{ run: () => { throw fails; } }] : []),
  ];
  const from = env.sent.length;
  const over = () => ({ warnings, waits, sent: METHODS(env.sent.slice(from)) });
  return driveBuildSteps(steps, callInputs, state).then(() => (killed ? undefined : sendCreationRecord(callInputs, state))).then(over, (error) => ({ ...over(), error }));
}
const METHODS = (sent) => sent.map(({ method, path }) => `${method} ${path === '/PublishXml' ? 'publish' : path.includes('RetrieveUnpublished') ? 'saved' : path.startsWith('/webresourceset') ? 'record' : path.replace(/[?(].*/, '')}`);
const READ = ['GET record', 'GET saved'];
const TASK = ['table', guid(11), 'contoso_task'];
const NOTE = ['table', guid(12), 'contoso_note'];
const TEAM = ['table', guid(13), 'contoso_team'];
const LOCKED = { status: 429, body: { error: { code: '0x80071151', message: 'Cannot start another [Publish] because there is a previous [PublishAll] running.' } } };
const onPublish = (answer) => (method, path) => (path === '/PublishXml' ? answer : undefined);
const APP = { app: guid(21) };

// An environment whose record holds the app of guid(21) and its first table.
async function withFirstBuild() {
  const env = environment();
  const ws = workspace();
  assert.deepEqual((await build(env, ws, { makes: [TASK], ...APP })).warnings, []);
  return { env, ws };
}

test('a first build: one create at its end, in the solution, with every thing it made under the app; what it only found is not in it', async () => {
  const env = environment();
  const ws = workspace();
  const seen = [];
  env.before = () => { seen.push(ws.held().entries.map((e) => e.name)); return undefined; };
  const b = await build(env, ws, { makes: [TASK, ['lookup', guid(14), 'contoso_task_project', { table: 'contoso_task', column: 'contoso_projectid' }], ['table', undefined, 'contoso_noid'], ['flow', guid(15), 'new_taskflow']], app: guid(21), made: true });
  assert.deepEqual(b.sent, ['GET /WhoAmI', 'GET record', 'POST record'], 'a create is in both layers at once');
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'lookup contoso_task_project': guid(21), 'flow new_taskflow': guid(21), 'app contoso_tasks': guid(21) });
  assert.deepEqual([env.record().organization, env.record().solution, env.sent[2].view], [ORG, SOLUTION, 'solution']);
  assert.deepEqual(seen[0], ['contoso_task', 'contoso_task_project', 'new_taskflow', 'contoso_tasks'], 'kept in the workspace before anything is sent');
  assert.deepEqual([b.warnings, ws.files.size], [[], 0]);

  const again = await build(env, ws, APP);
  assert.deepEqual([again.sent, ws.files.size], [[], 0], 'a build that makes nothing and owes nothing sends nothing');
  const more = await build(env, ws, { makes: [NOTE], ...APP });
  assert.deepEqual(more.sent, ['GET /WhoAmI', ...READ, 'PATCH record', 'POST publish', 'GET record']);
  assert.deepEqual(env.published, [`<importexportxml><webresources><webresource>{${env.row().webresourceid}}</webresource></webresources></importexportxml>`], 'this one web resource and nothing else');
  env.lose();
  assert.deepEqual(env.entries()['table contoso_note'], guid(21), 'what is published cannot fall back');
});

test('the version is read before the content: what another build writes in between is not lost', async () => {
  const { env, ws } = await withFirstBuild();
  let between = true;
  env.before = async (method, path) => {
    if (!between || !path.includes('RetrieveUnpublished')) return undefined;
    between = false; // after the version, before the content
    await build(env, workspace(), { appName: 'contoso_notes', makes: [NOTE], app: guid(22) });
    return undefined;
  };
  await build(env, ws, { makes: [TEAM], ...APP });
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(22), 'table contoso_team': guid(21) });
});

test('a data stage before its app: the next build from that workspace names the app, whether it makes or finds it', async () => {
  for (const made of [true, false]) {
    const env = environment();
    const ws = workspace();
    const b = await build(env, ws, { makes: [TASK] });
    const [{ run }] = env.record().entries;
    assert.deepEqual([env.entries(), b.warnings], [{ 'table contoso_task': null }, []]);
    assert.equal(ws.held().owed, false, 'it waits for its app only');
    assert.deepEqual((await build(env, ws)).sent, [], 'and is not sent again before there is one');
    await build(env, ws, { app: guid(21), made, solutionId: undefined }); // the app stage has no solution step
    assert.equal(env.entries()['table contoso_task'], guid(21));
    assert.equal(env.record().entries[0].run, run, 'the build that made it stays named');
    assert.deepEqual([env.live().includes('contoso_task'), ws.files.size], [true, 0]);
  }
});

test('a build that stopped sends nothing for it and tells its own error alone; the next one from that workspace writes all of it', async () => {
  const env = environment();
  const ws = workspace();
  const stop = Object.assign(new Error('the service is busy'), { statusCode: 503 });
  const b = await build(env, ws, { makes: [TASK], fails: stop });
  assert.equal(b.error, stop);
  assert.deepEqual([b.sent, b.warnings, ws.held().owed], [[], [], true]);
  await build(env, ws, APP);
  assert.deepEqual([env.entries(), ws.files.size], [{ 'table contoso_task': guid(21) }, 0]);
});

test('a build that is killed between its last publish and the record leaves it to the next one from that workspace, which writes it although it makes nothing', async () => {
  const env = environment();
  const ws = workspace();
  assert.deepEqual((await build(env, ws, { makes: [TASK], ...APP, made: true, killed: true })).sent, []);
  assert.equal(env.rows.size, 0, 'until then there is no record, which says "not known" and nothing else');
  const { sent, warnings } = await build(env, ws, APP);
  assert.deepEqual([sent, warnings], [['GET /WhoAmI', 'GET record', 'POST record'], []]);
  assert.deepEqual(env.entries(), { 'table contoso_task': APP.app, 'app contoso_tasks': APP.app });
  assert.deepEqual(env.live().length, 2, 'its create is in the published content too: no publish of its own');
  assert.deepEqual((await build(env, ws, APP)).sent, []);
});

test('a process flow has its time from the answer that names its row, and from no other: not another row, not a write that was no create, not one without a time', async () => {
  const [id, other] = [guid(41), guid(42)];
  const date = 'Tue, 05 Jan 2027 12:00:01 GMT';
  for (const [answer, want] of [
    [{ status: 201, headers: { date }, body: { workflowid: id.toUpperCase() } }, '2027-01-05T12:00:01.000Z'],
    [{ status: 201, headers: { date }, body: { workflowid: other } }, null],
    [{ status: 200, headers: { date }, body: { workflowid: id } }, null],
    [{ status: 201, headers: {}, body: { workflowid: id } }, null],
    [{ status: 201, headers: { date }, body: null }, null],
    [{ status: 201, headers: { date }, body: { workflowid: 7 } }, null],
  ]) {
    const env = environment();
    await build(env, workspace(), { makes: [['flow', id, 'contoso_flow']], ...APP, answer });
    assert.deepEqual(env.record().entries.map((e) => [e.kind, e.answeredAt]), [['flow', want]], JSON.stringify(answer));
  }
});

test('an app name is no proof: what an abandoned build made stays without an app when another workspace makes an app of that name', async () => {
  const env = environment();
  await build(env, workspace(), { makes: [TASK] });
  await build(env, workspace(), { makes: [NOTE], app: guid(22), made: true });
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'table contoso_note': guid(22), 'app contoso_tasks': guid(22) });
  // Nor does a file of another app, or of this solution's namesake before it was made again.
  for (const other of [{ appName: 'contoso_other' }, { solutionId: guid(3) }]) {
    const [there, ws] = [environment(), workspace()];
    await build(there, ws, { makes: [TASK] });
    const before = { ...there.row() };
    const b = await build(there, ws, { app: guid(23), ...other });
    assert.deepEqual([b.sent, there.row()], [[], before]);
  }
});

test('the same id created again: the newer create takes the place of the older entry, with its own time, build and app', async () => {
  const { env, ws } = await withFirstBuild();
  const [before] = env.record().entries;
  await build(env, ws, { appName: 'contoso_second', makes: [TASK], app: guid(22), now: () => Date.UTC(2026, 9, 2) });
  const { entries } = env.record();
  assert.notEqual(entries[0].run, before.run);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0], { ...before, at: '2026-10-02T00:00:00.000Z', run: entries[0].run, appName: 'contoso_second', app: guid(22) });
  // What an earlier build from a workspace still owed does not push out the newer one.
  const [there, late] = [environment(), workspace()];
  there.before = (method) => (method === 'POST' ? { status: 500, body: {} } : undefined);
  await build(there, late, { makes: [TASK], ...APP });
  there.before = () => undefined;
  await build(there, workspace(), { makes: [TASK], app: guid(22), now: () => Date.UTC(2026, 9, 2) });
  await build(there, late, APP);
  assert.deepEqual([there.record().entries.map((e) => [e.at, e.app]), late.files.size], [[['2026-10-02T00:00:00.000Z', guid(22)]], 0]);
});

test('of two creates of one id the later one stays, whichever build writes last: a delayed build does not push it out, and a time wins over none', async () => {
  const [early, late] = [Date.UTC(2026, 9, 1, 10), Date.UTC(2026, 9, 1, 11)];
  for (const [mine, other, stays] of [[early, late, 22], [late, early, 21], [undefined, late, 22], [early, undefined, 21], [early, early, 21], [undefined, undefined, 21]]) {
    const env = environment();
    let between = true;
    // The other build creates the id and writes the record while this one is about to.
    env.before = async (method, path) => {
      if (between && path.startsWith('/webresourceset')) { between = false; await build(env, workspace(), { makes: [TASK], app: guid(22), answered: other, now: () => Date.UTC(2026, 9, 2) }); }
      return undefined;
    };
    const ws = workspace();
    const b = await build(env, ws, { makes: [TASK], ...APP, answered: mine });
    assert.deepEqual([env.record().entries.map((e) => e.app), b.warnings, ws.files.size], [[guid(stays)], [], 0], `${mine} ${other}`);
  }
});
test('two first builds of two apps in one solution, at once or one shortly after the other: one row, and neither loses an entry of the other', async () => {
  for (const atOnce of [true, false]) {
    const env = environment();
    env.atOnce = atOnce; // 412 on the id while the other create is out, 400 on the name once it is there
    // Both have read that there is no record before either writes one.
    const asked = [];
    env.before = (method, path) => (asked.length < 2 && method === 'GET' && path.startsWith('/webresourceset')
      ? new Promise((go) => { asked.push(go); if (asked.length === 2) asked.forEach((answer) => answer({ status: 404, body: {} })); }) : undefined);
    const both = await Promise.all([
      build(env, workspace(), { makes: [TASK], app: guid(21), made: true }), build(env, workspace(), { appName: 'contoso_notes', makes: [NOTE], app: guid(22), made: true })]);
    assert.equal(METHODS(env.sent).filter((m) => m === 'POST record').length, 2, 'both sent the first create');
    env.lose();
    assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(22), 'app contoso_tasks': guid(21), 'app contoso_notes': guid(22) });
    assert.deepEqual(both.flatMap((b) => b.warnings), []);
  }
});

test('a row that is not this build\u2019s to write stays byte for byte, with one warning; neither is it published', async () => {
  const put = (row, text) => { row.saved = row.live = Buffer.from(text).toString('base64'); };
  const cases = {
    damaged: (row) => put(row, '{ "format": "model-apps-creation-record", "entries": ['),
    'an entry not whole': (row, record) => { delete record.entries[0].run; put(row, JSON.stringify(record)); },
    newer: (row, record) => put(row, JSON.stringify({ ...record, version: 2 })),
    'another solution\u2019s': (row, record) => put(row, JSON.stringify({ ...record, solution: guid(3) })),
    managed: (row) => { row.ismanaged = true; },
    'another name': (row) => { row.name = 'contoso_script'; },
    'another type': (row) => { row.type = 1; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const { env, ws } = await withFirstBuild();
    change(env.row(), env.record());
    const before = { ...env.row() };
    const b = await build(env, ws, { makes: [NOTE], ...APP });
    assert.deepEqual([env.row(), env.published, ws.files.size], [before, [], 0], name);
    assert.ok(!b.sent.some((m) => /^(?:PATCH|POST)/.test(m)), name);
    assert.equal(b.warnings.length, 1, name);
    assert.match(b.warnings[0], /left as it is\): entries may be missing from it\. That does not affect your app\.$/, 'no promise of a next build');
  }
});

test('a name that another web resource has is one warning and no second try; an account that may not write one is told nothing, as nothing follows', async () => {
  for (const [answer, warnings] of [[{ status: 400, body: { error: { code: '0x8004f115' } } }, 1], [{ status: 403, body: { error: { code: '0x80040220' } } }, 0]]) {
    const env = environment({ before: (method, path) => (method === 'POST' && path === '/webresourceset' ? answer : undefined) });
    const ws = workspace();
    const b = await build(env, ws, { makes: [TASK], ...APP });
    assert.deepEqual([b.sent.filter((m) => m === 'POST record').length, b.warnings.length, ws.files.size], [1, warnings, 0]);
  }
});

test('a copy that came in with an import is another row: this organization starts its own', async () => {
  const [here, there] = [environment(), environment({ organization: guid(9) })];
  await build(there, workspace(), { makes: [TASK], ...APP });
  const copy = there.row();
  here.rows.set(copy.webresourceid, copy);
  await build(here, workspace(), { makes: [NOTE], ...APP });
  const own = [...here.rows.values()].find((r) => r !== copy);
  assert.notEqual(own.name, copy.name);
  assert.deepEqual(JSON.parse(textOf(own.saved)).entries.map((e) => e.name), ['contoso_note']);
});

test('a publish refused while somebody publishes is sent once more, ten seconds later, after a look whether what was saved is still there', async () => {
  const { env, ws } = await withFirstBuild();
  let refusals = 1;
  env.before = (method, path) => (path === '/PublishXml' && (refusals -= 1) >= 0 ? LOCKED : undefined);
  const b = await build(env, ws, { makes: [NOTE], ...APP, sleep: async () => env.lose() });
  assert.deepEqual(b.sent.slice(1), [...READ, 'PATCH record', 'POST publish', ...READ, 'PATCH record', 'POST publish', 'GET record'], 'what was lost while it waited is written again');
  assert.deepEqual([b.waits, env.live(), b.warnings, ws.files.size], [[10000], ['contoso_task', 'contoso_note'], [], 0]);
});

test('not published in the end: one sentence that says what is known, and the next build from that workspace makes up for it, also where the saved content was lost', async () => {
  for (const lost of [false, true]) {
    const { env, ws } = await withFirstBuild();
    env.before = onPublish(LOCKED);
    const b = await build(env, ws, { makes: [NOTE], ...APP });
    assert.deepEqual([b.waits, b.warnings.length], [[10000], 1]);
    assert.match(b.warnings[0], /^The app builder's list of what it created in solution "ContosoTasks" \(web resource \w+\) could not be confirmed \(something else was being published\): entries may be missing from it\. That does not affect your app\. The next build from this folder tries again\.$/);
    const still = await build(env, ws, APP);
    assert.deepEqual([still.warnings, ws.files.size], [[], 1], 'still refused: it stays owed, and is not said again');

    env.before = () => undefined;
    if (lost) env.lose();
    const next = await build(env, ws, APP);
    assert.deepEqual(next.sent.slice(1), [...READ, ...(lost ? ['PATCH record'] : []), 'POST publish', 'GET record']);
    assert.deepEqual([env.live(), ws.files.size, next.warnings], [['contoso_task', 'contoso_note'], 0, []]);
    assert.deepEqual((await build(env, ws, APP)).sent, []);
  }
});

test('what somebody else changed on the record is not published for them, and what is settled or gone is not published again', async () => {
  const cases = {
    // Another build or a person: whoever saved it publishes it. This workspace asks again until it is published.
    'changed by hand, every entry still in it': [(row) => { row.saved = Buffer.from(JSON.stringify({ ...JSON.parse(textOf(row.saved)), note: 'mine' })).toString('base64'); }, READ, 1],
    'published by somebody': [(row) => { row.live = row.saved; }, READ, 0],
  };
  for (const [name, [change, sent, left]] of Object.entries(cases)) {
    const { env, ws } = await withFirstBuild();
    env.before = onPublish({ status: 500, body: {} });
    await build(env, ws, { makes: [NOTE], ...APP });
    env.before = () => undefined;
    change(env.row());
    const b = await build(env, ws, APP);
    assert.deepEqual([b.sent.slice(1), env.published.length, ws.files.size], [sent, 0, left], name);
  }
});

test('a write or publish that fails, or a list that does not read back whole, is sent once and is one warning', async () => {
  const cases = {
    'refused publish': [onPublish({ status: 500, body: { error: { code: '0x80040216' } } }), /publishing the list answered 500 0x80040216/],
    'a publish this account may not send': [onPublish({ status: 403, body: { error: { code: '0x80040220' } } }), /answered 403/],
    'published, and not there': [onPublish({ status: 204, body: undefined }), /did not read back whole/],
    'no answer': [(method) => (method === 'PATCH' ? new Error('Request failed: ECONNRESET https://contoso.crm.dynamics.com') : undefined), /\(a request for it got no answer\)/],
    'others keep winning': [(method) => (method === 'PATCH' ? { status: 412, body: {} } : undefined), /other builds kept changing the list/, 3],
  };
  for (const [name, [before, words, patches = 1]] of Object.entries(cases)) {
    const { env, ws } = await withFirstBuild();
    env.before = before;
    const b = await build(env, ws, { makes: [NOTE], ...APP });
    assert.deepEqual([b.sent.filter((m) => m === 'PATCH record').length, b.waits, b.warnings.length, ws.held().owed], [patches, [], 1, true], name);
    assert.match(b.warnings[0], words, name);
    assert.doesNotMatch(b.warnings[0], /https/, name);
  }
});

test('a lost answer to the first create is not a second record: the next build from there finds it whole', async () => {
  const env = environment();
  const ws = workspace();
  const { post } = env.sdk.dataverse;
  env.sdk.dataverse.post = async (...args) => { await post(...args); env.sdk.dataverse.post = post; throw new Error('Request failed: ECONNRESET'); };
  assert.equal((await build(env, ws, { makes: [TASK], ...APP })).warnings.length, 1);
  assert.deepEqual([(await build(env, ws, APP)).sent.slice(1), env.entries(), ws.files.size], [READ, { 'table contoso_task': guid(21) }, 0]);
});

test('no request is sent for it once the end of the run has taken thirty seconds, the wait included', async () => {
  for (const [took, sent, waits] of [[31000, ['GET /WhoAmI'], []], [6000, ['GET /WhoAmI', ...READ, 'PATCH record', 'POST publish'], []], [3000, ['GET /WhoAmI', ...READ, 'PATCH record', 'POST publish', ...READ], [10000]]]) {
    const { env, ws } = await withFirstBuild();
    let at = 0;
    env.before = (method, path) => { at += took; return onPublish(LOCKED)(method, path); };
    const b = await build(env, ws, { makes: [NOTE], ...APP, now: () => at, sleep: async (ms) => { at += ms; } });
    assert.deepEqual([b.sent.slice(0, sent.length), b.waits, b.warnings.length], [sent, waits, 1]);
    assert.ok(b.sent.length <= sent.length + 1);
  }
});

test('nothing of it reaches the build: a throwing warning, workspace file, clock or digest leaves the result, and the first error, as they are', async () => {
  const boom = () => { throw new Error('not the build\u2019s'); };
  const stop = new Error('the first error');
  const broken = { read: boom, write: boom, drop: boom };
  const hosts = {
    'a warning': { warn: boom },
    'a file that does not open': { more: { creationRecordFile: { open: boom } } },
    'a file that throws': { more: { creationRecordFile: { open: () => broken } } },
    'no workspace': { more: { leases: { workspaceOf: boom } } },
    'a clock': { now: boom },
    'a digest': { more: { hash: { sha256Hex: boom } } },
  };
  for (const [name, host] of Object.entries(hosts)) {
    for (const fails of [undefined, stop]) {
      const env = environment({ before: name === 'a warning' ? () => ({ status: 500, body: {} }) : undefined });
      const b = await build(env, workspace(), { makes: [TASK], ...APP, fails, ...host });
      assert.equal(b.error, fails, name);
      if (/file|workspace/.test(name) && !fails) assert.deepEqual(env.entries(), { 'table contoso_task': guid(21) }, `${name}: the record itself does without`);
    }
  }
  assert.equal((await build(environment(), workspace(), { ...APP, more: { creationRecordFile: { open: () => broken } } })).error, undefined, 'a build that made nothing');
});

test('a list with kinds this version does not know is whole: the build adds its own entries and keeps those as they are', async () => {
  const env = environment();
  await build(env, workspace(), { makes: [TASK], ...APP, made: true });
  const row = env.row();
  const list = JSON.parse(textOf(row.saved));
  const later = [
    { ...list.entries[0], kind: 'dashboard', id: guid(31), name: 'Overview', table: null },
    { ...list.entries[0], kind: 'something a later version records', id: guid(32), name: 'x', table: 'contoso_task', more: { of: 'it' } },
  ];
  const next = { ...list, entries: [...list.entries, ...later] };
  row.saved = row.live = Buffer.from(JSON.stringify(next, null, 2)).toString('base64');
  const { warnings } = await build(env, workspace(), { makes: [NOTE], ...APP });
  assert.deepEqual(warnings, []);
  assert.deepEqual(env.record().entries.slice(0, next.entries.length), next.entries);
  assert.deepEqual(env.record().entries.slice(next.entries.length).map((e) => [e.kind, e.id]), [['table', NOTE[1]]]);
  // What every entry has is still asked of them: without it the list is not whole.
  for (const spoil of [{ kind: '' }, { kind: 7 }, { table: 7 }, { id: 'x' }]) assert.equal(isEntry({ ...later[0], ...spoil }), false, JSON.stringify(spoil));
});

test('a workspace file that is damaged says nothing', async () => {
  for (const spoil of [() => '{', (held) => JSON.stringify({ ...held, version: 2 }), (held) => JSON.stringify({ ...held, entries: [{ kind: 'table' }] }), () => 'null']) {
    const env = environment();
    const ws = workspace();
    await build(env, ws, { makes: [TASK] });
    const [[file, text]] = ws.files;
    ws.files.set(file, spoil(JSON.parse(text)));
    const b = await build(env, ws, APP);
    assert.deepEqual([b.sent, b.error, env.entries()], [[], undefined, { 'table contoso_task': null }]);
  }
});