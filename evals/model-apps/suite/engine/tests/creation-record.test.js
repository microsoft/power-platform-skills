'use strict'; // @test area=build layer=unit kind=behaviour
// The creation record's writer (engine/build/writer/creation-record.js) over a store that keeps rows and versions as the service does: what
// it records and for which app, what two builds at once leave behind, and what it does with a row that is not its own or that it cannot write.
const test = require('node:test');
const assert = require('node:assert/strict');
const { claimForApp, finishCreations, saveCreations } = require('../../../../../plugins/model-apps/engine/build/writer/creation-record.js');
const { noteCreation, noteAppJudged, noteAppCreated } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');

const guid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = guid(1);
const SOLUTION = guid(2);

// One environment: `rows` by id, `sent` every request. `before(method, path)` runs before a request is answered and may answer it itself.
function environment({ organization = ORG, before = () => undefined } = {}) {
  const rows = new Map();
  const sent = [];
  let version = 0;
  const env = { rows, sent, before, apps: new Map() };
  const answer = async (view, method, path, body, options) => {
    sent.push({ method, path, view });
    const early = await env.before(method, path);
    if (early !== undefined) { if (early instanceof Error) throw early; return early; }
    if (path === '/WhoAmI()') return { status: 200, body: { OrganizationId: organization } };
    if (path.startsWith('/solutions?')) return { status: 200, body: { value: [{ solutionid: SOLUTION }] } };
    const id = (/^\/webresourceset\(([^)]+)\)/.exec(path) || [])[1];
    if (method === 'GET' && id) return rows.has(id) ? { status: 200, body: { ...rows.get(id) } } : { status: 404, body: { error: { code: '0x80040217' } } };
    if (method === 'POST' && path === '/webresourceset') {
      if (rows.has(body.webresourceid)) return { status: 412, body: { error: { code: '0x80040237' } } };
      rows.set(body.webresourceid, { ismanaged: false, ...body, '@odata.etag': `W/"${version += 1}"` });
      return { status: 204, body: undefined };
    }
    if (method === 'PATCH' && id) {
      if (options.headers['If-Match'] !== rows.get(id)['@odata.etag']) return { status: 412, body: { error: { code: '0x80060882' } } };
      Object.assign(rows.get(id), body, { '@odata.etag': `W/"${version += 1}"` });
      return { status: 204, body: undefined };
    }
    throw new Error(`not modelled: ${method} ${path}`);
  };
  const client = (view) => ({ get: (p, o) => answer(view, 'GET', p, undefined, o), post: (p, b, o) => answer(view, 'POST', p, b, o), patch: (p, b, o) => answer(view, 'PATCH', p, b, o) });
  env.sdk = { dataverse: client('solution') };
  env.provision = { dataverse: client('plain'), findArtifact: async (_, { uniqueName }) => env.apps.get(uniqueName) || null };
  env.record = () => { assert.equal(rows.size, 1, 'one record in the solution'); return JSON.parse(Buffer.from([...rows.values()][0].content, 'base64').toString('utf8')); };
  env.entries = () => Object.fromEntries(env.record().entries.map((e) => [`${e.kind} ${e.name}`, e.app]));
  return env;
}

let runs = 100;
// One build invocation of the app `appName`, as the driver uses the writer.
function build(env, { appName = 'contoso_tasks', phases = ['data-model', 'app-shell'], judged = null } = {}) {
  const createdTables = new Set();
  noteAppJudged(createdTables, { id: judged, approved: true });
  const warnings = [];
  const run = guid(runs += 1);
  const callInputs = {
    spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks', uniqueName: appName } },
    opts: { warn: (m) => warnings.push(m) },
    sdk: env.sdk, provision: env.provision, has: (phase) => phases.includes(phase),
    ports: { clock: { now: () => Date.UTC(2026, 9, 1) }, entropy: { uuid: () => run }, hash: { sha256Hex } },
  };
  const state = { createdTables, sol: callInputs.spec.solution, solutionId: SOLUTION, result: { created: {} } };
  return {
    warnings,
    made: (kind, id, name, more) => noteCreation(createdTables, kind, id, name, more),
    save: (at) => saveCreations(callInputs, state, at),
    // `killed`: the run ends while the create is out. `fails`: what the create is answered with instead.
    async createApp(id, { killed = false, fails = null } = {}) {
      const sent = claimForApp(callInputs, state, async () => {
        noteAppCreated(createdTables, 'sent', id);
        if (fails) throw fails;
        if (killed) await new Promise(() => {});
      });
      if (killed) { for (let i = 0; i < 50; i += 1) await null; return; }
      await sent;
      noteCreation(createdTables, 'app', id, appName);
      await saveCreations(callInputs, state, { app: id });
      state.result.created.app = id;
    },
    findApp(id) { state.result.created.app = id; },
    finish: () => finishCreations(callInputs, state),
  };
}

test('a first build: the record joins the solution with its first write, names every create under the app, and is never published', async () => {
  const env = environment();
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  b.made('lookup', guid(12), 'contoso_task_project', { table: 'contoso_task', column: 'contoso_projectid' });
  b.made('table', undefined, 'contoso_noid');
  await b.save();
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'lookup contoso_task_project': null }, 'before the app exists its id is not known');
  b.made('flow', guid(13), 'new_taskflow');
  await b.createApp(guid(21).toUpperCase());
  const { length } = env.sent;
  await b.finish();
  assert.equal(env.sent.length, length, 'nothing is left to say when the run ends');
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'lookup contoso_task_project': guid(21), 'flow new_taskflow': guid(21), 'app contoso_tasks': guid(21) });
  assert.deepEqual([env.record().organization, env.record().solution], [ORG, SOLUTION]);
  assert.ok(env.record().entries.every((e) => !('claim' in e)));
  assert.deepEqual(env.sent.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.view}`), ['POST solution', 'PATCH plain', 'PATCH plain'], 'made through the solution\u2019s client; no publish');
  assert.equal(env.sent.length, 7, 'WhoAmI, then a read and a write at each of three checkpoints');
  assert.deepEqual(b.warnings, []);
});

test('a table added to an app that exists is named under it by one read and one write', async () => {
  const env = environment();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  b.findApp(guid(21));
  await b.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21) });
  assert.deepEqual(env.sent.map((r) => r.method), ['GET', 'GET', 'POST']);
});

test('a data stage before its app: the build whose own create makes the app names it, one that finds an app does not', async () => {
  const env = environment();
  const stage = build(env, { phases: ['data-model'] });
  stage.made('table', guid(11), 'contoso_task');
  await stage.save();
  await stage.finish();
  const finds = build(env);
  finds.made('table', guid(12), 'contoso_note');
  await finds.save();
  finds.findApp(guid(20));
  await finds.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'table contoso_note': guid(20) });
  await build(env).createApp(guid(21));
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(20), 'app contoso_tasks': guid(21) });
});

test('a data stage of an app that exists names it at once', async () => {
  const env = environment();
  env.apps.set('contoso_tasks', guid(21));
  const stage = build(env, { phases: ['data-model'] });
  stage.made('table', guid(11), 'contoso_task');
  await stage.save();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21) });
});

test('an app made again under the same name takes nothing from the one before it, named or left open by a build that was killed', async () => {
  const env = environment();
  const first = build(env);
  first.made('table', guid(11), 'contoso_task');
  await first.save();
  await first.createApp(guid(21));
  const killed = build(env);
  killed.made('table', guid(12), 'contoso_note');
  await killed.save();
  await killed.createApp(guid(22), { killed: true });
  const again = build(env);
  again.made('table', guid(13), 'contoso_team');
  await again.save();
  await again.createApp(guid(23));
  assert.deepEqual(env.record().entries.map((e) => [e.name, e.app]), [
    ['contoso_task', guid(21)], ['contoso_tasks', guid(21)], ['contoso_note', null], ['contoso_team', guid(23)], ['contoso_tasks', guid(23)],
  ]);
});

test('a create the service refused leaves its app\u2019s id nowhere', async () => {
  const env = environment();
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  await b.createApp(guid(29), { killed: true });
  b.made('flow', guid(13), 'new_taskflow');
  await b.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'flow new_taskflow': null });
});

test('a create that was refused and made no app leaves the way open for the next build; one that may have made it does not', async () => {
  const refusal = Object.assign(new Error('the navigation is not valid'), { statusCode: 400 });
  const open = Object.assign(new Error('no answer'), { outcome: 'unknown' });
  for (const [fails, exists, named] of [[refusal, false, true], [refusal, true, false], [open, false, false]]) {
    const env = environment({ before: (method, path) => (path.startsWith('/appmodules(') ? { status: exists ? 200 : 404, body: {} } : undefined) });
    const b = build(env);
    b.made('table', guid(11), 'contoso_task');
    await b.save();
    await assert.rejects(b.createApp(guid(29), { fails }), fails);
    await b.finish();
    await build(env).createApp(guid(21));
    assert.equal(env.entries()['table contoso_task'], named ? guid(21) : null, `${fails.message}, ${exists ? 'a row' : 'no row'}`);
  }
});

test('two first builds at once, of two apps in one solution: one row, and neither loses an entry of the other', async () => {
  const env = environment();
  const [a, b] = [build(env, { appName: 'contoso_tasks' }), build(env, { appName: 'contoso_notes' })];
  a.made('table', guid(11), 'contoso_task');
  b.made('table', guid(12), 'contoso_note');
  // Both have read that there is no record before either writes one.
  const asked = [];
  env.before = (method, path) => (asked.length < 2 && method === 'GET' && path.startsWith('/webresourceset')
    ? new Promise((go) => { asked.push(go); if (asked.length === 2) asked.forEach((answer) => answer(undefined)); }) : undefined);
  await Promise.all([a.save(), b.save()]);
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'table contoso_note': null });
  await Promise.all([a.createApp(guid(21)), b.createApp(guid(22))]);
  await Promise.all([a.finish(), b.finish()]);
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(22), 'app contoso_tasks': guid(21), 'app contoso_notes': guid(22) });
  assert.ok(env.sent.filter((r) => r.method === 'POST').length === 2, 'both sent the first create');
  assert.deepEqual([...a.warnings, ...b.warnings], []);
});

test('a record that is not this build\u2019s to write stays byte for byte, with one warning', async () => {
  const seed = async () => { const env = environment(); const b = build(env); b.made('table', guid(11), 'contoso_task'); await b.save(); return env; };
  const cases = {
    damaged: (row) => { row.content = Buffer.from('{ "format": "model-apps-creation-record", "entries": [').toString('base64'); },
    'an entry not whole': (row, record) => { delete record.entries[0].run; row.content = Buffer.from(JSON.stringify(record)).toString('base64'); },
    newer: (row, record) => { row.content = Buffer.from(JSON.stringify({ ...record, version: 2 })).toString('base64'); },
    'another solution\u2019s': (row, record) => { row.content = Buffer.from(JSON.stringify({ ...record, solution: guid(3) })).toString('base64'); },
    managed: (row) => { row.ismanaged = true; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const env = await seed();
    const row = [...env.rows.values()][0];
    change(row, env.record());
    const before = { ...row };
    const b = build(env);
    b.made('table', guid(12), 'contoso_note');
    const from = env.sent.length;
    await b.save();
    await b.createApp(guid(21));
    await b.finish();
    assert.deepEqual(row, before, name);
    assert.equal(env.sent.slice(from).filter((r) => r.path.startsWith('/webresourceset')).length, 1, `${name}: read once, then left alone`);
    assert.equal(b.warnings.length, 1, name);
    assert.match(b.warnings[0], /left as it is|left as it was/);
  }
});

test('a copy that came in with an import is another row: this organization starts its own', async () => {
  const [here, there] = [environment(), environment({ organization: guid(9) })];
  for (const env of [here, there]) { const b = build(env); b.made('table', guid(11), 'contoso_task'); await b.save(); }
  const [copy] = there.rows.values();
  here.rows.clear();
  here.rows.set(copy.webresourceid, copy);
  const b = build(here);
  b.made('table', guid(12), 'contoso_note');
  await b.save();
  assert.equal(here.rows.size, 2);
  const own = [...here.rows.values()].find((r) => r !== copy);
  assert.notEqual(own.name, copy.name);
  assert.deepEqual(JSON.parse(Buffer.from(own.content, 'base64')).entries.map((e) => e.name), ['contoso_note']);
});

test('a write that fails is tried again at the next checkpoint, and warned of once only when the run ends without it', async () => {
  let refuse = true;
  const env = environment({ before: (method) => (refuse && method === 'POST' ? { status: 403, body: { error: { code: '0x80040220' } } } : undefined) });
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  assert.deepEqual(b.warnings, [], 'the run is not over');
  refuse = false;
  await b.createApp(guid(21));
  await b.finish();
  assert.deepEqual(b.warnings, []);
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'app contoso_tasks': guid(21) });

  const never = environment({ before: (method) => (method === 'POST' ? new Error('Request failed: ECONNRESET') : undefined) });
  const c = build(never);
  c.made('table', guid(11), 'contoso_task');
  await c.save();
  await c.createApp(guid(21));
  await c.finish();
  await c.finish();
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0], /The app itself is not affected/);
});

test('a lost answer to the first create is not a second record', async () => {
  let lose = true;
  const env = environment();
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  const post = env.sdk.dataverse.post;
  env.sdk.dataverse.post = async (...args) => { const answer = await post(...args); if (lose) { lose = false; throw new Error('Request failed: ECONNRESET'); } return answer; };
  await b.save();
  await b.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': null });
  assert.deepEqual(b.warnings, []);
});

test('writes that others keep winning end after three tries; a version the service never takes ends after one', async () => {
  const busy = environment();
  const seed = build(busy);
  seed.made('table', guid(11), 'contoso_task');
  await seed.save();
  const [row] = busy.rows.values();
  let moves = true;
  busy.before = (method) => { if (method !== 'PATCH') return undefined; if (moves) row['@odata.etag'] += 'x'; return { status: 412, body: {} }; };
  for (const [name, move, tries] of [['others win', true, 3], ['the version is not taken', false, 1]]) {
    moves = move;
    const b = build(busy);
    b.made('table', guid(12), 'contoso_note');
    const from = busy.sent.length;
    await b.save();
    assert.equal(busy.sent.slice(from).filter((r) => r.method === 'PATCH').length, tries, name);
  }
});
