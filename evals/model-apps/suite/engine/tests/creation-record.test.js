'use strict'; // @test area=build layer=unit kind=behaviour
// The creation record's writer (engine/build/writer/creation-record.js) over a store that keeps rows, layers and versions as the service was
// measured to: what it records and for which app, what two builds at once leave behind, what is left when the service loses a saved change,
// and what it does with a row that is not its own or that it cannot write.
const test = require('node:test');
const assert = require('node:assert/strict');
const { claimForApp, finishCreations, madeApp, publishSaved, saveCreations } = require('../../../../../plugins/model-apps/engine/build/writer/creation-record.js');
const { noteCreation, noteAppJudged, noteAppCreated } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');

const guid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = guid(1);
const SOLUTION = guid(2);

// One environment: `rows` by id, `sent` every request. `before(method, path)` runs before a request is answered and may answer it itself.
// A web resource as measured: its create puts the content in both layers; a PATCH changes the saved one alone, and its If-Match is held to the
// PUBLISHED version, which only a publish moves with the content; a second create of the id is refused 412 while the first is still out, and 400
// 0x8004f115 (the name) once it is there. `lose()`: the saved layer falls back to the published one, as 21 of 32 did within minutes.
function environment({ organization = ORG, before = () => undefined } = {}) {
  const rows = new Map();
  const sent = [];
  let version = 0;
  const next = () => `W/"${version += 1}"`;
  const env = { rows, sent, before, apps: new Map(), published: [], waits: [], notes: new Map() };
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
      return { status: 200, body: { webresourceid: id, name: row.name, webresourcetype: 3, ismanaged: row.ismanaged, content: saved ? row.saved : row.live, '@odata.etag': saved ? row.savedVersion : row.version } };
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
      rows.set(body.webresourceid, { ismanaged: false, name: body.name, webresourceid: body.webresourceid, displayname: body.displayname, saved: body.content, live: body.content, version: at, savedVersion: at });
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
  env.provision = { dataverse: client('plain'), findArtifact: async (_, { uniqueName }) => env.apps.get(uniqueName) || null };
  env.record = () => { assert.equal(rows.size, 1, 'one record in the solution'); return JSON.parse(Buffer.from([...rows.values()][0].saved, 'base64').toString('utf8')); };
  // One workspace's note, as engine/state/unpublished-record.js keeps it.
  env.note = { keep: (place) => { env.notes.set('note', { organization: place.organization, solution: place.solution }); return true; }, drop: () => env.notes.delete('note'), read: () => env.notes.get('note') || null };
  env.live = () => JSON.parse(Buffer.from([...rows.values()][0].live, 'base64').toString('utf8')).entries.map((e) => e.name);
  env.entries = () => Object.fromEntries(env.record().entries.map((e) => [`${e.kind} ${e.name}`, e.app]));
  return env;
}

let runs = 100;
// One build invocation of the app `appName`, as the driver uses the writer.
function build(env, { appName = 'contoso_tasks', phases = ['data-model', 'app-shell'], judged = null, now = () => Date.UTC(2026, 9, 1) } = {}) {
  const createdTables = new Set();
  noteAppJudged(createdTables, { id: judged, approved: true });
  const warnings = [];
  const run = guid(runs += 1);
  const callInputs = {
    spec: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks', uniqueName: appName } },
    opts: { warn: (m) => warnings.push(m), env: 'https://contoso.crm.dynamics.com' },
    sdk: env.sdk, provision: env.provision, has: (phase) => phases.includes(phase),
    ports: {
      clock: { now, sleep: async (ms) => { env.waits.push(ms); if (env.whileWaiting) env.whileWaiting(); } }, entropy: { uuid: () => run }, hash: { sha256Hex },
      leases: { workspaceOf: () => 'workspace' }, unpublishedRecord: { open: () => env.note },
    },
  };
  const state = { createdTables, sol: callInputs.spec.solution, solutionId: SOLUTION, result: { created: {} } };
  return {
    warnings,
    made: (kind, id, name, more) => noteCreation(createdTables, kind, id, name, more),
    save: () => saveCreations(callInputs, state),
    // `killed`: the run ends while the create is out. `fails`: what the create is answered with instead.
    async createApp(id, { killed = false, fails = null } = {}) {
      const sent = claimForApp(callInputs, state, async () => {
        noteAppCreated(createdTables, 'sent', id);
        if (fails) throw fails;
        if (killed) await new Promise(() => {});
      });
      if (killed) { for (let i = 0; i < 80; i += 1) await null; return; }
      await sent;
      noteCreation(createdTables, 'app', id, appName);
      madeApp(state, id);
      state.result.created.app = id;
    },
    findApp(id) { state.result.created.app = id; },
    finish: (how) => finishCreations(callInputs, state, how),
    // A finished build that created nothing, where the workspace has the note.
    finishIdle: (solutionId = SOLUTION) => publishSaved(callInputs, { ...state, solutionId }, env.note),
  };
}
const METHODS = (sent) => sent.map(({ method, path }) => `${method} ${path === '/PublishXml' ? 'publish' : path.includes('RetrieveUnpublished') ? 'saved' : path.startsWith('/webresourceset') ? 'record' : path.replace(/[?(].*/, '')}`);
const READ = ['GET record', 'GET saved'];

test('a first build: the record joins the solution with its first write, names every create under the app, and is published alone, once, at the end', async () => {
  const env = environment();
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  b.made('lookup', guid(12), 'contoso_task_project', { table: 'contoso_task', column: 'contoso_projectid' });
  b.made('table', undefined, 'contoso_noid');
  await b.save();
  assert.deepEqual(env.entries(), { 'table contoso_task': null, 'lookup contoso_task_project': null }, 'before the app exists its id is not known');
  b.made('flow', guid(13), 'new_taskflow');
  await b.createApp(guid(21).toUpperCase());
  await b.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'lookup contoso_task_project': guid(21), 'flow new_taskflow': guid(21), 'app contoso_tasks': guid(21) });
  assert.deepEqual([env.record().organization, env.record().solution], [ORG, SOLUTION]);
  assert.ok(env.record().entries.every((e) => !('claim' in e)));
  assert.deepEqual(METHODS(env.sent), ['GET /WhoAmI', 'GET record', 'POST record', ...READ, 'PATCH record', ...READ, 'PATCH record', 'POST publish', 'GET record']);
  assert.equal(env.sent.find((r) => r.method === 'POST').view, 'solution', 'made through the solution\u2019s client');
  assert.deepEqual(env.published, [`<importexportxml><webresources><webresource>{${[...env.rows.keys()][0]}}</webresource></webresources></importexportxml>`], 'this one web resource and nothing else');
  const [row] = env.rows.values();
  assert.equal(row.live, row.saved);
  const { length } = env.sent;
  await b.finish();
  assert.equal(env.sent.length, length, 'nothing is left to say');
  assert.deepEqual(b.warnings, []);
});

test('the version is read before the content: what another build writes in between is not lost', async () => {
  const env = environment();
  const first = build(env, { judged: guid(20) });
  first.made('table', guid(11), 'contoso_task');
  await first.save();
  const other = build(env, { appName: 'contoso_notes', judged: guid(22) });
  other.made('table', guid(12), 'contoso_note');
  const b = build(env, { judged: guid(20) });
  b.made('table', guid(13), 'contoso_team');
  let between = true;
  env.before = async (method, path) => {
    if (!between || !path.includes('RetrieveUnpublished')) return undefined;
    between = false; // after the version, before the content
    await other.save();
    return undefined;
  };
  await b.save();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(20), 'table contoso_note': guid(22), 'table contoso_team': guid(20) });
});

test('a saved change the service loses on its own: this run writes it again, and what a finished build left cannot fall back', async () => {
  const env = environment();
  const first = build(env, { judged: guid(21) });
  first.made('table', guid(11), 'contoso_task');
  await first.save();
  await first.finish();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(12), 'contoso_note');
  await b.save();
  env.lose();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21) }, 'the loss as measured');
  b.findApp(guid(21));
  await b.finish();
  env.lose();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(21) });
  assert.deepEqual([...first.warnings, ...b.warnings], []);
});

test('a table added to an app that exists is named under it at once', async () => {
  const env = environment();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  assert.deepEqual(env.entries(), { 'table contoso_task': guid(21) });
  b.findApp(guid(21));
  await b.finish();
  // Made whole by its create, which is in both layers, so there is nothing to publish.
  assert.deepEqual(METHODS(env.sent), ['GET /WhoAmI', 'GET record', 'POST record']);
  const c = build(env, { judged: guid(21) });
  c.made('table', guid(12), 'contoso_note');
  const from = env.sent.length;
  await c.save();
  c.findApp(guid(21));
  await c.finish();
  assert.deepEqual(METHODS(env.sent.slice(from)), ['GET /WhoAmI', ...READ, 'PATCH record', ...READ, 'POST publish', 'GET record']);
});

test('what this run saved is published at its end also when somebody published it in between', async () => {
  const env = environment();
  const first = build(env, { judged: guid(21) });
  first.made('table', guid(11), 'contoso_task');
  await first.save();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(12), 'contoso_note');
  await b.save();
  for (const row of env.rows.values()) row.live = row.saved;
  await b.finish();
  assert.equal(env.published.length, 1);
  assert.deepEqual(b.warnings, []);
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
  const makes = build(env);
  await makes.createApp(guid(21));
  await makes.finish();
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
  await first.finish();
  const killed = build(env);
  killed.made('table', guid(12), 'contoso_note');
  await killed.save();
  await killed.createApp(guid(22), { killed: true });
  const again = build(env);
  again.made('table', guid(13), 'contoso_team');
  await again.save();
  await again.createApp(guid(23));
  await again.finish();
  assert.deepEqual(env.record().entries.map((e) => [e.name, e.app]), [
    ['contoso_task', guid(21)], ['contoso_tasks', guid(21)], ['contoso_note', null], ['contoso_team', guid(23)], ['contoso_tasks', guid(23)],
  ]);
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
    b.made('flow', guid(13), 'new_taskflow');
    await b.finish();
    assert.deepEqual(env.entries(), { 'table contoso_task': null, 'flow new_taskflow': null }, 'the id of an app that was not made is nowhere');
    const next = build(env);
    await next.createApp(guid(21));
    await next.finish();
    assert.equal(env.entries()['table contoso_task'], named ? guid(21) : null, `${fails.message}, ${exists ? 'a row' : 'no row'}`);
  }
});

test('two first builds of two apps in one solution, at once or one shortly after the other: one row, and neither loses an entry of the other', async () => {
  for (const atOnce of [true, false]) {
    const env = environment();
    env.atOnce = atOnce; // 412 on the id while the other create is out, 400 on the name once it is there
    const [a, b] = [build(env, { appName: 'contoso_tasks' }), build(env, { appName: 'contoso_notes' })];
    a.made('table', guid(11), 'contoso_task');
    b.made('table', guid(12), 'contoso_note');
    // Both have read that there is no record before either writes one.
    const asked = [];
    env.before = (method, path) => (asked.length < 2 && method === 'GET' && path.startsWith('/webresourceset')
      ? new Promise((go) => { asked.push(go); if (asked.length === 2) asked.forEach((answer) => answer({ status: 404, body: {} })); }) : undefined);
    await Promise.all([a.save(), b.save()]);
    assert.equal(METHODS(env.sent).filter((m) => m === 'POST record').length, 2, 'both sent the first create');
    assert.deepEqual(env.entries(), { 'table contoso_task': null, 'table contoso_note': null });
    await Promise.all([a.createApp(guid(21)), b.createApp(guid(22))]);
    await Promise.all([a.finish(), b.finish()]);
    env.lose();
    assert.deepEqual(env.entries(), { 'table contoso_task': guid(21), 'table contoso_note': guid(22), 'app contoso_tasks': guid(21), 'app contoso_notes': guid(22) });
    assert.deepEqual([...a.warnings, ...b.warnings], []);
  }
});

test('a record that is not this build\u2019s to write stays byte for byte, with one warning', async () => {
  const seed = async () => { const env = environment(); const b = build(env); b.made('table', guid(11), 'contoso_task'); await b.save(); return env; };
  const put = (row, text) => { row.saved = row.live = Buffer.from(text).toString('base64'); };
  const cases = {
    damaged: (row) => put(row, '{ "format": "model-apps-creation-record", "entries": ['),
    'an entry not whole': (row, record) => { delete record.entries[0].run; put(row, JSON.stringify(record)); },
    newer: (row, record) => put(row, JSON.stringify({ ...record, version: 2 })),
    'another solution\u2019s': (row, record) => put(row, JSON.stringify({ ...record, solution: guid(3) })),
    managed: (row) => { row.ismanaged = true; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const env = await seed();
    const [row] = env.rows.values();
    change(row, env.record());
    const before = { ...row };
    const b = build(env);
    b.made('table', guid(12), 'contoso_note');
    const from = env.sent.length;
    await b.save();
    await b.createApp(guid(21));
    await b.finish();
    assert.deepEqual(row, before, name);
    assert.deepEqual(METHODS(env.sent.slice(from)), ['GET /WhoAmI', ...READ], `${name}: read once, then left alone`);
    assert.equal(b.warnings.length, 1, name);
    assert.match(b.warnings[0], /left as it is|left as it was/);
  }
});

test('a name that another web resource has ends it with one warning and no second try; an account that may not write one is told nothing, as nothing follows', async () => {
  for (const [answer, words] of [
    [{ status: 400, body: { error: { code: '0x8004f115' } } }, [/another web resource has the name/]],
    [{ status: 403, body: { error: { code: '0x80040220' } } }, []],
  ]) {
    const env = environment({ before: (method, path) => (method === 'POST' && path === '/webresourceset' ? answer : undefined) });
    const b = build(env);
    b.made('table', guid(11), 'contoso_task');
    await b.save();
    await b.createApp(guid(21));
    await b.finish();
    assert.equal(METHODS(env.sent).filter((m) => m === 'POST record').length, 1);
    assert.deepEqual([b.warnings.length, env.rows.size], [words.length, 0]);
    words.forEach((w, i) => assert.match(b.warnings[i], w));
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
  assert.deepEqual(JSON.parse(Buffer.from(own.saved, 'base64')).entries.map((e) => e.name), ['contoso_note']);
});

test('a write that fails is tried again at the next checkpoint, and warned of once only when the run ends without it', async () => {
  let refuse = true;
  const env = environment({ before: (method) => (refuse && method === 'POST' ? { status: 500, body: {} } : undefined) });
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
  assert.match(c.warnings[0], /^The app builder's list of what it created in solution "ContosoTasks" \(web resource \w+\) could not be completed \(a request for it got no answer\); that does not affect your app and needs nothing from you\.$/);
});

// A second build of the app of guid(21), with one new table saved and not yet published; `before` answers from here on.
async function withSavedTable(before) {
  const env = environment();
  const first = build(env, { judged: guid(21) });
  first.made('table', guid(11), 'contoso_task');
  await first.save();
  await first.finish();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(12), 'contoso_note');
  await b.save();
  b.findApp(guid(21));
  assert.equal(env.notes.size, 1, 'noted at once: the run may be killed before its end');
  env.before = before;
  return { env, b, from: env.sent.length };
}
const LOCKED = { status: 429, body: { error: { code: '0x80071151', message: 'Cannot start another [Publish] because there is a previous [PublishAll] running.' } } };

test('a publish refused while somebody publishes is sent once more, ten seconds later, after a look whether what was saved is still there', async () => {
  let refusals = 1;
  const { env, b, from } = await withSavedTable((method, path) => (path === '/PublishXml' && (refusals -= 1) >= 0 ? LOCKED : undefined));
  env.whileWaiting = env.lose;
  await b.finish();
  assert.deepEqual(METHODS(env.sent.slice(from)), [...READ, 'POST publish', ...READ, 'PATCH record', 'POST publish', 'GET record'], 'what was lost while it waited is written again');
  assert.deepEqual(env.waits, [10000]);
  assert.deepEqual([env.live(), b.warnings, env.notes.size], [['contoso_task', 'contoso_note'], [], 0]);
});

test('refused twice it is left, with one sentence; the next build that makes nothing publishes it, and the one after that sends nothing', async () => {
  const { env, b } = await withSavedTable((method, path) => (path === '/PublishXml' ? LOCKED : undefined));
  await b.finish();
  await b.finish();
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /^The app builder's list of what it created in solution "ContosoTasks" \(web resource \w+\) is saved but not published \(something else was being published\); that does not affect your app, and the next build from this folder publishes it\.$/);
  assert.deepEqual([env.live(), env.notes.size, env.waits], [['contoso_task'], 1, [10000]], 'one wait, also when the build starts again');

  const still = build(env, { judged: guid(21) });
  await still.finishIdle();
  assert.deepEqual([env.live(), env.notes.size, still.warnings], [['contoso_task'], 1, []], 'still refused: it stays owed, and is not said again');

  env.before = () => undefined;
  const next = build(env, { judged: guid(21) });
  const from = env.sent.length;
  await next.finishIdle();
  assert.deepEqual(METHODS(env.sent.slice(from)), [...READ, 'POST publish', 'GET record']);
  assert.deepEqual([env.live(), env.notes.size, next.warnings], [['contoso_task', 'contoso_note'], 0, []]);
  const { length } = env.sent;
  await build(env).finishIdle();
  assert.equal(env.sent.length, length);
});

test('what the note speaks of may be settled or gone: then it is dropped, and nothing is published', async () => {
  const cases = {
    'somebody published it': [(env) => { for (const row of env.rows.values()) row.live = row.saved; }, READ],
    'somebody deleted it': [(env) => env.rows.clear(), ['GET record']],
    'it is managed now': [(env) => { for (const row of env.rows.values()) row.ismanaged = true; }, READ],
    'the solution was made again': [() => {}, [], guid(3)],
  };
  for (const [name, [change, sent, solutionId]] of Object.entries(cases)) {
    const { env, from } = await withSavedTable();
    env.before = () => undefined;
    change(env);
    const b = build(env, { judged: guid(21) });
    await b.finishIdle(solutionId);
    assert.deepEqual([METHODS(env.sent.slice(from)), env.notes.size, b.warnings], [sent, 0, []], name);
  }
});

test('a build that makes something publishes what an earlier one left, also from another folder', async () => {
  const { env, b } = await withSavedTable((method, path) => (path === '/PublishXml' ? LOCKED : undefined));
  await b.finish();
  env.notes.clear();
  env.before = () => undefined;
  const other = build(env, { judged: guid(21) });
  other.made('table', guid(13), 'contoso_team');
  await other.save();
  other.findApp(guid(21));
  await other.finish();
  assert.deepEqual(env.live(), ['contoso_task', 'contoso_note', 'contoso_team']);
});

test('a publish that fails otherwise, or after which the list does not read back, is sent once and is one warning; one this account may not send is none', async () => {
  for (const [answer, warnings, owed] of [[{ status: 500, body: { error: { code: '0x80040216' } } }, 1, 1], [{ status: 204, body: undefined }, 1, 1], [{ status: 403, body: { error: { code: '0x80040220' } } }, 0, 0]]) {
    const { env, b, from } = await withSavedTable((method, path) => (path === '/PublishXml' ? answer : undefined));
    await b.finish();
    await b.finish();
    assert.deepEqual([METHODS(env.sent.slice(from)).filter((m) => m === 'POST publish').length, env.waits], [answer.status === 403 ? 1 : 2, []], 'once each time the run asks for it, with no wait');
    assert.deepEqual([b.warnings.length, env.notes.size], [warnings, owed]);
    if (warnings) assert.match(b.warnings[0], /is saved but not published/);
  }
});
test('a run that ends on a stop after which nothing may be sent sends nothing for it, and says that the list may be incomplete', async () => {
  const env = environment();
  const b = build(env, { judged: guid(21) });
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  b.made('flow', guid(13), 'new_taskflow');
  const { length } = env.sent;
  await b.finish({ send: false });
  assert.deepEqual([env.sent.length, b.warnings.length], [length, 1]);
  assert.match(b.warnings[0], /could not be completed \(the build stopped first\)/);
});

test('the record never holds a build up: once its requests have taken twenty seconds together, no more are sent', async () => {
  let at = 0;
  const env = environment({ before: (method) => { at += method === 'GET' ? 1000 : 25000; return undefined; } });
  const b = build(env, { now: () => at });
  b.made('table', guid(11), 'contoso_task');
  await b.save();
  const { length } = env.sent;
  await b.createApp(guid(21));
  await b.finish();
  assert.equal(env.sent.length, length);
  assert.equal(b.warnings.length, 1);
  assert.match(b.warnings[0], /took too long/);
});

test('a lost answer to the first create is not a second record', async () => {
  let lose = true;
  const env = environment();
  const b = build(env);
  b.made('table', guid(11), 'contoso_task');
  const { post } = env.sdk.dataverse;
  env.sdk.dataverse.post = async (...args) => { const answer = await post(...args); if (lose) { lose = false; throw new Error('Request failed: ECONNRESET'); } return answer; };
  await b.save();
  await b.finish();
  assert.deepEqual(env.entries(), { 'table contoso_task': null });
  assert.deepEqual(b.warnings, []);
});

test('writes that others keep winning end after three tries', async () => {
  const busy = environment();
  const seed = build(busy);
  seed.made('table', guid(11), 'contoso_task');
  await seed.save();
  busy.before = (method) => (method === 'PATCH' ? { status: 412, body: {} } : undefined);
  const b = build(busy);
  b.made('table', guid(12), 'contoso_note');
  const from = busy.sent.length;
  await b.save();
  assert.equal(busy.sent.slice(from).filter((r) => r.method === 'PATCH').length, 3);
});
