'use strict'; // @test area=build layer=root kind=behaviour
// The life of the address an ordinary view create keeps once its outcome was lost (host/ordinary-view-continuation.js), across
// separate maker commands: every run below — the stopped create, its rerun, a teardown, the next build — is a command in an OS
// process of its own (helpers/ordinary-view-processes.js), over one organisation and one folder, on the engine route (the real entry,
// main()) or today's route, and each sequence is run from one route into the other as well.
//
// A view the rerun proved stays recorded until a later build either finds it by its name at that same id (then the record is done) or
// reads, at that id, that the row is gone from both its saved and its published layer (the organisation's documented "Does Not Exist",
// 0x80040217, for each): a view deleted after its rerun is then created afresh, once. Any other answer is no proof of deletion and
// stops the build, creating nothing. A rerun whose create landed but whose confirmation could not be saved is confirmed by the next
// build from reads alone — never sent again, never under a new id.
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder } = require('../helpers/build-command-harness.js');
const { PROJECT } = require('../helpers/engine-entry-route.js');
const org = require('../helpers/route-oracle-org.js');
const { inProcess } = require('../helpers/ordinary-view-processes.js');

const NAME = 'Open Projects';
const SPEC = () => org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: NAME, columns: ['contoso_name', 'contoso_status'] }] });
const CREATE = /\/savedqueries(\?|$)/;
const idOf = (body) => JSON.parse(body).savedqueryid;
const PAIRS = [['engine', 'engine'], ['today', 'today'], ['engine', 'today'], ['today', 'engine']];
// The organisation does not model the languages a build reads; its base language only.
//   GET /api/data/v9.2/RetrieveProvisionedLanguages  ->  { "RetrieveProvisionedLanguages": [1033] }
const LANGUAGES = (req) => (req.method === 'GET' && /\/RetrieveProvisionedLanguages$/.test(req.url)
  ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ RetrieveProvisionedLanguages: [1033] }) } : null);
const GATEWAY = { statusCode: 502, headers: {}, body: 'Bad Gateway' };
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// The organisation's answer for a row it does not hold:  404 { "error": { "code": "0x80040217", "message": "savedquery With Id = <id> Does Not Exist" } }
const ABSENT = (id) => json(404, { error: { code: '0x80040217', message: `savedquery With Id = ${id} Does Not Exist` } });

const SAFE_RERUN = (id) => `The create of view '${NAME}' returned HTTP 502. It may exist at ${id}; no second create was sent. Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.`;
const UNSAVED = (id) => `View '${NAME}' was confirmed at ${id}, but the build could not save that confirmation. Keep this workspace and definition. Once the workspace is writable and no other build is using it, run the build again; it will check this ID.`;
const UNCONFIRMED = (id, reason) => `The build could not confirm view '${NAME}' at ${id}: ${reason}`;
const UNCONFIRMED_TAIL = 'It did not change the view. Keep this workspace. Compare that ID and the saved view definition in the environment; resolve the reported difference or read-access problem before rebuilding.';

const read = async (orgOf, url) => {
  const res = await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/${url}`, headers: {} });
  return res.statusCode === 200 ? JSON.parse(res.body) : null;
};
// The ids of the views of that name in each layer: the saved one (unpublished rows included) and the published one.
const views = async (orgOf) => ({
  saved: (await read(orgOf, 'savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name')).value.filter((v) => v.name === NAME).map((v) => v.savedqueryid),
  published: (await read(orgOf, 'savedqueries?$select=savedqueryid,name')).value.filter((v) => v.name === NAME).map((v) => v.savedqueryid),
});
const LOCATOR = /^ordinary-view-create\.[0-9a-f]{64}\.json$/;
const locators = (folder) => (fs.existsSync(folder.workspaceDir) ? fs.readdirSync(folder.workspaceDir).filter((f) => LOCATOR.test(f)) : []);
const record = (folder) => {
  const [file, more] = locators(folder);
  assert.strictEqual(more, undefined, 'one record');
  return file ? JSON.parse(fs.readFileSync(path.join(folder.workspaceDir, file), 'utf8')) : null;
};
const recordPath = (folder) => path.join(folder.workspaceDir, locators(folder)[0]);
// What the SDK keeps locally of the views of that name (the build also keeps the table's default views): the draft files
// (<workspace>/views/<id>.json) and the ids its manifest lists.
function local(folder) {
  const dir = path.join(folder.workspaceDir, 'views');
  const manifest = path.join(folder.workspaceDir, 'manifest.json');
  return {
    drafts: fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).name === NAME).map((f) => f.replace(/\.json$/i, '').toLowerCase()).sort() : [],
    listed: fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, 'utf8')).artifacts.filter((a) => a.type === 'view' && a.name === NAME).map((a) => a.id.toLowerCase()).sort() : [],
  };
}

// A first run whose create of the view was answered 502 — the row applied (`applied`: true), not applied (false), or applied only
// when the caller calls `commitLate` ('late') — and stopped with that id kept.
async function stop(route, applied) {
  const spec = SPEC();
  const folder = appFolder(spec);
  const orgOf = org.makeOrg();
  let sent = null;
  let late = null;
  const answer = async (req, text) => {
    const languages = LANGUAGES(req);
    if (languages) return languages;
    if (req.method !== 'POST' || !CREATE.test(req.url) || sent !== null) return null;
    sent = text;
    const create = { url: req.url, method: req.method, headers: req.headers, body: text };
    if (applied === 'late') late = create;
    else if (applied) await orgOf.request(create);
    return GATEWAY;
  };
  const run = await inProcess({ kind: 'build', route, spec, folder }, { orgOf, answer });
  const id = idOf(sent);
  const what = `a view create on ${route} answered 502 (${applied === 'late' ? 'applied late' : applied ? 'applied' : 'not applied'})`;
  assert.strictEqual(run.exit, 1, `${what}: ${run.stderr.slice(-900)}`);
  assert.ok(run.stderr.includes(SAFE_RERUN(id)), `${what}: ${run.stderr.slice(-1500)}`);
  assert.strictEqual(record(folder).phase, 'sent', `${what}: the id is kept`);
  assert.deepStrictEqual(local(folder), { drafts: [id], listed: [id] }, `${what}: one draft, at that id`);
  const commitLate = async () => { const pending = late; late = null; if (pending) await orgOf.request(pending); };
  return { spec, folder, orgOf, id, route, what, commitLate, sent };
}

// A build of `at`'s app on `route`, every create of a view it sends noted; `answer` sees each request before the organisation does.
async function build(at, route, { answer = LANGUAGES, argv } = {}) {
  const creates = [];
  const run = await inProcess({ kind: 'build', route, spec: at.spec, folder: at.folder, argv }, { orgOf: at.orgOf, answer: async (req, text, from) => {
    if (req.method === 'POST' && CREATE.test(req.url)) creates.push(idOf(text));
    return answer(req, text, from);
  } });
  return { ...run, creates, adds: run.wire.filter((w) => w.method === 'POST' && /AddSolutionComponent/.test(w.url) && String(w.body || '').toLowerCase().includes(at.id)).length, writes: run.wire.filter((w) => w.method !== 'GET' && /savedqueries|AddSolutionComponent|PublishXml/i.test(w.url)).map((w) => `${w.method} ${w.url.replace(/^.*\/api\/data\/v[\d.]+\//, '')}`) };
}

// A stopped create continued by a rerun: the view stands at the original id, its create proved and recorded as such.
async function continued(route, rerun, applied = true) {
  const at = await stop(route, applied);
  const next = await build(at, rerun);
  const what = `${at.what} → its rerun on ${rerun}`;
  assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-1500)}`);
  assert.deepStrictEqual(next.creates, [at.id], `${what}: the kept create, once`);
  assert.deepStrictEqual(await views(at.orgOf), { saved: [at.id], published: [at.id] }, `${what}: one view, at the original id`);
  assert.strictEqual(record(at.folder).phase, 'proved', `${what}: the create is recorded as proved, not forgotten`);
  assert.deepStrictEqual(local(at.folder), { drafts: [at.id], listed: [at.id] }, `${what}: still the one draft`);
  return { ...at, what };
}
const deleteView = async (at) => {
  const res = await at.orgOf.request({ method: 'DELETE', url: `${at.orgOf.origin}/api/data/v9.0/savedqueries(${at.id})`, headers: {} });
  assert.ok(res.statusCode < 300, `the view is deleted: ${res.statusCode} ${res.body}`);
};

// The next build after the proved view was deleted takes the build's ordinary path: one fresh view, under a new id, the record gone.
async function freshAfterDelete(at, route) {
  assert.deepStrictEqual(await views(at.orgOf), { saved: [], published: [] }, `${at.what}: the view is gone`);
  const next = await build(at, route);
  const what = `${at.what} → deleted → a build on ${route}`;
  assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-1500)}`);
  assert.strictEqual(next.creates.length, 1, `${what}: one create`);
  assert.notStrictEqual(next.creates[0], at.id, `${what}: a fresh id`);
  assert.deepStrictEqual(await views(at.orgOf), { saved: next.creates, published: next.creates }, `${what}: one view of that name`);
  assert.strictEqual(record(at.folder), null, `${what}: the record is done`);
  return next;
}

test('a proved view deleted after its rerun is created afresh by the next build, once, on either route', async () => {
  for (const [route, rerun] of PAIRS) {
    const at = await continued(route, rerun);
    await deleteView(at);
    await freshAfterDelete(at, route);
  }
});

test('a proved view deleted by a real teardown is created afresh by the next build; a teardown that clears the workspace is not refused', async () => {
  for (const [route, rerun, down] of [['engine', 'today', 'engine'], ['today', 'engine', 'engine']]) {
    const at = await continued(route, rerun);
    const torn = await inProcess({ kind: 'teardown', route: down, folder: at.folder, spec: at.spec }, { orgOf: at.orgOf, answer: LANGUAGES });
    assert.strictEqual(torn.exit, 0, `${at.what} → a teardown on ${down}: ${torn.stderr.slice(-1500)}`);
    assert.strictEqual(record(at.folder).phase, 'proved', `${at.what} → a teardown on ${down}: a teardown never reads or removes the record`);
    await freshAfterDelete(at, rerun);
  }
  // The record of a proved create is nothing a later build needs to stop a second view, so --clear-workspace drops it, silently.
  for (const [route, rerun, down] of [['today', 'engine', 'engine'], ['engine', 'today', 'engine']]) {
    const at = await continued(route, rerun);
    const torn = await inProcess({ kind: 'teardown', route: down, folder: at.folder, spec: at.spec, argv: ['--clear-workspace'] }, { orgOf: at.orgOf, answer: LANGUAGES });
    const what = `${at.what} → a teardown on ${down} with --clear-workspace`;
    assert.strictEqual(torn.exit, 0, `${what}: ${torn.stderr.slice(-1500)}`);
    assert.doesNotMatch(torn.stderr, /skipped --clear-workspace|view create/, `${what}: ${torn.stderr.slice(-1500)}`);
    assert.strictEqual(fs.existsSync(at.folder.workspaceDir), false, `${what}: the workspace is cleared`);
    await freshAfterDelete(at, route);
  }
});

// A build run while another holds the record's lock (another build of the workspace): nothing the run decides about the record can be saved.
async function whileHeld(at, run) {
  const { acquireLease, releaseLease } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
  const lease = acquireLease(at.folder.workspaceDir, { file: `${locators(at.folder)[0]}.lock` });
  assert.ok(lease.ok, 'the lock is held');
  try {
    return await run();
  } finally {
    releaseLease(lease);
  }
}
const OTHER_VIEW = '0f0f0f0f-0000-4000-8000-0000000000aa';

test('a proved view found by its name at its id is done with; at another id the build stops; a record it cannot retire stops it too', async () => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    const done = await continued(route, rerun);
    const next = await build(done, route);
    assert.strictEqual(next.exit, 0, `${done.what} → a build on ${route}: ${next.stderr.slice(-1500)}`);
    assert.deepStrictEqual(next.creates, [], `${done.what} → a build on ${route}: nothing created`);
    assert.strictEqual(record(done.folder), null, `${done.what} → a build on ${route}: the record is done`);
    assert.deepStrictEqual(await views(done.orgOf), { saved: [done.id], published: [done.id] }, `${done.what} → a build on ${route}: one view`);

    const held = await continued(route, rerun);
    const bytes = fs.readFileSync(recordPath(held.folder));
    const stopped = await whileHeld(held, () => build(held, rerun));
    const what = `${held.what} → a build on ${rerun} while another holds the record`;
    assert.strictEqual(stopped.exit, 1, `${what}: ${stopped.stderr.slice(-1500)}`);
    assert.ok(stopped.stderr.includes(held.id), `${what}: names the id: ${stopped.stderr.slice(-1500)}`);
    assert.deepStrictEqual([stopped.creates, stopped.writes], [[], []], `${what}: nothing sent`);
    assert.deepStrictEqual(fs.readFileSync(recordPath(held.folder)), bytes, `${what}: the record is kept`);

    const moved = await continued(route, rerun);
    await deleteView(moved);
    await moved.orgOf.seedRow('savedqueries', { ...JSON.parse(moved.sent), savedqueryid: OTHER_VIEW }, { published: true });
    const refused = await build(moved, route);
    const said = `${moved.what} → deleted, another view of that name at another id → a build on ${route}`;
    assert.strictEqual(refused.exit, 1, `${said}: ${refused.stderr.slice(-1500)}`);
    assert.ok(refused.stderr.includes(`another view named '${NAME}' exists at ${OTHER_VIEW}`), `${said}: ${refused.stderr.slice(-1500)}`);
    assert.deepStrictEqual([refused.creates, refused.writes], [[], []], `${said}: nothing sent`);
    assert.strictEqual(record(moved.folder).phase, 'proved', `${said}: the record is kept`);
  }
});

// What a build reads at the proved id once the name finds nothing: the saved layer, then the published one. Only the organisation's
// complete "Does Not Exist" for both is proof the view was deleted; each answer below is not, and the build stops creating nothing.
//   GET savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryid   (the saved layer)
//   GET savedqueries(<id>)?$select=savedqueryid                                               (the published layer)
const SAVED_LAYER = (id) => (req) => req.method === 'GET' && req.url.toLowerCase().includes(`savedqueries(${id})/microsoft.dynamics.crm.retrieveunpublished()`);
const PUBLISHED_LAYER = (id) => (req) => req.method === 'GET' && req.url.toLowerCase().includes(`savedqueries(${id})?$select=savedqueryid`) && !/[?&]\$select=savedqueryid[,%]/i.test(req.url);
const PLANTS = {
  'a 404 with no Dataverse code': { at: SAVED_LAYER, res: () => json(404, { message: 'Not Found' }) },
  "a gateway's HTML 404": { at: SAVED_LAYER, res: () => ({ statusCode: 404, headers: { 'content-type': 'text/html' }, body: '<html><body>404 Not Found</body></html>' }) },
  'another Dataverse code': { at: SAVED_LAYER, res: (id) => json(404, { error: { code: '0x80040216', message: `savedquery ${id}` } }) },
  'a row that names another id': { at: SAVED_LAYER, res: () => json(200, { savedqueryid: OTHER_VIEW }) },
  'access refused': { at: SAVED_LAYER, res: () => json(403, { error: { code: '0x80040220', message: 'Principal user is missing prvReadSavedQuery privilege' } }) },
  'the published layer still answering the row': { at: PUBLISHED_LAYER, res: (id) => json(200, { savedqueryid: id }) },
  'the published layer refused': { at: PUBLISHED_LAYER, res: () => json(401, { error: { code: '0x80040220', message: 'unauthorized' } }) },
  'the published layer with no Dataverse code': { at: PUBLISHED_LAYER, res: () => json(404, {}) },
};

test('a proved view the name no longer finds is not taken as deleted on any answer but two complete "Does Not Exist": the build stops, creating nothing', async () => {
  let turn = 0;
  for (const [plant, p] of Object.entries(PLANTS)) {
    const [route, rerun] = PAIRS[turn++ % PAIRS.length];
    const at = await continued(route, rerun);
    await deleteView(at);
    const bytes = fs.readFileSync(recordPath(at.folder));
    const planted = [];
    const next = await build(at, route, { answer: async (req) => {
      if (p.at(at.id)(req)) { planted.push(req.url); return p.res(at.id); }
      return LANGUAGES(req);
    } });
    const what = `${at.what} → deleted → a build on ${route} reading ${plant}`;
    assert.ok(planted.length >= 1, `${what}: the read was made`);
    assert.strictEqual(next.exit, 1, `${what}: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(UNCONFIRMED(at.id, '')), `${what}: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(UNCONFIRMED_TAIL), `${what}: ${next.stderr.slice(-1500)}`);
    assert.deepStrictEqual([next.creates, next.writes], [[], []], `${what}: nothing sent`);
    assert.deepStrictEqual(fs.readFileSync(recordPath(at.folder)), bytes, `${what}: the record is kept as it was`);
    assert.deepStrictEqual(await views(at.orgOf), { saved: [], published: [] }, `${what}: no view minted`);
  }
});

test('a proved record another build replaced while the two reads ran is not retired: the build stops, creating nothing', async () => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    const at = await continued(route, rerun);
    await deleteView(at);
    const file = recordPath(at.folder);
    let replaced = null;
    const next = await build(at, route, { answer: async (req) => {
      if (PUBLISHED_LAYER(at.id)(req) && !replaced) {
        replaced = `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), revision: 'replaced-by-another-build' })}\n`;
        fs.writeFileSync(file, replaced);
      }
      return LANGUAGES(req);
    } });
    const what = `${at.what} → deleted → a build on ${route} whose record was replaced meanwhile`;
    assert.ok(replaced, `${what}: the record was replaced`);
    assert.strictEqual(next.exit, 1, `${what}: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(at.id), `${what}: names the id: ${next.stderr.slice(-1500)}`);
    assert.deepStrictEqual([next.creates, next.writes], [[], []], `${what}: nothing sent`);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), replaced, `${what}: the other build's record is kept`);
  }
});

test('a proved view the name does not find while the saved layer holds it is reconciled at its id; a create that lands late while kept never gets a second id', async () => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    // The rerun proves the view but stops before it is in the solution; the next build's lookup by name answers nothing (scripted: the
    // service lists a view at once), and it reads the saved row.
    const at = await stop(route, true);
    let refused = 0;
    const half = await build(at, rerun, { answer: async (req) => (req.method === 'POST' && /AddSolutionComponent/.test(req.url) && String(req.body || '').toLowerCase().includes(at.id) && !refused++
      ? json(400, { error: { code: '0x80040203', message: 'Invalid argument.' } }) : LANGUAGES(req)) });
    assert.strictEqual(half.exit, 1, `${at.what} → a rerun refused its membership: ${half.stderr.slice(-1500)}`);
    assert.strictEqual(record(at.folder).phase, 'proved', `${at.what} → a rerun refused its membership: proved`);
    assert.deepStrictEqual(await views(at.orgOf), { saved: [at.id], published: [at.id] }, `${at.what}: the one view`);
    let missed = 0;
    const next = await build(at, route, { answer: async (req) => (req.method === 'GET' && /\/savedqueries\?/.test(req.url) && /name eq '/.test(decodeURIComponent(req.url)) && !missed++ ? json(200, { value: [] }) : LANGUAGES(req)) });
    const what = `${at.what} → proved, not found by name → a build on ${route}`;
    assert.ok(missed, `${what}: looked up by name`);
    assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-1500)}`);
    assert.deepStrictEqual(next.creates, [], `${what}: nothing created`);
    assert.deepStrictEqual(await views(at.orgOf), { saved: [at.id], published: [at.id] }, `${what}: the one view, at its id`);
    assert.deepStrictEqual(local(at.folder), { drafts: [at.id], listed: [at.id] }, `${what}: the one draft`);

    // Sent, its first create landing only as the rerun sends it again: the platform's 412 meets it, never a second id.
    const late = await stop(route, 'late');
    const again = await build(late, rerun, { answer: async (req) => {
      if (req.method === 'POST' && CREATE.test(req.url)) await late.commitLate();
      return LANGUAGES(req);
    } });
    const said = `${late.what} → a rerun on ${rerun} as the first create lands`;
    assert.strictEqual(again.exit, 0, `${said}: ${again.stderr.slice(-1500)}`);
    assert.deepStrictEqual(again.creates, [late.id], `${said}: the kept create, once`);
    assert.deepStrictEqual(await views(late.orgOf), { saved: [late.id], published: [late.id] }, `${said}: one view, at the original id`);
    assert.deepStrictEqual(local(late.folder), { drafts: [late.id], listed: [late.id] }, `${said}: the one draft`);
  }
});

// The rerun's create at the original id succeeded — answered 201, or met by the platform's 412 and adopted as the exact view sent — but
// its confirmation could not be saved. The next build confirms the view from reads alone (the SDK's create judge, over a private
// in-memory copy) and then only finishes what the rerun left: the solution membership and the publication.
async function unsaved(route, rerun, applied) {
  const at = await stop(route, applied);
  const next = await whileHeld(at, () => build(at, rerun));
  const what = `${at.what} → a rerun on ${rerun} that could not save its confirmation`;
  assert.strictEqual(next.exit, 1, `${what}: ${next.stderr.slice(-1500)}`);
  assert.ok(next.stderr.includes(UNSAVED(at.id)), `${what}: ${next.stderr.slice(-1500)}`);
  assert.doesNotMatch(next.stderr, /retrying \(attempt/, `${what}: no whole-run retry`);
  assert.deepStrictEqual(next.creates, [at.id], `${what}: the kept create, once`);
  assert.strictEqual(record(at.folder).phase, 'sent', `${what}: still sent`);
  assert.deepStrictEqual(await views(at.orgOf), { saved: [at.id], published: [at.id] }, `${what}: the one view, at its id`);
  assert.deepStrictEqual(local(at.folder), { drafts: [at.id], listed: [at.id] }, `${what}: the one draft`);
  return { ...at, what };
}
// A view whose membership was refused after its confirmation is an existing view to a later build, which (as for any view it finds by name)
// reconciles it without adding it to the solution again: that later build adds nothing and creates nothing.
const confirmedBy = async (at, route, opts, adds = 1) => {
  const next = await build(at, route, opts);
  const what = `${at.what} → a build on ${route}`;
  assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-1500)}`);
  assert.deepStrictEqual(next.creates, [], `${what}: nothing created`);
  assert.deepStrictEqual(next.writes.filter((w) => /savedqueries/.test(w) && w.includes(at.id)), [], `${what}: the view is not written`);
  assert.strictEqual(next.adds, adds, `${what}: added to the solution ${adds ? 'once' : 'by no later build'}`);
  // The build that confirms the view keeps its record as proved; a later one finds the view by its name and is done with the record.
  if (adds) assert.strictEqual(record(at.folder).phase, 'proved', `${what}: proved`);
  else assert.strictEqual(record(at.folder), null, `${what}: found by its name, the record done with`);
  assert.deepStrictEqual(await views(at.orgOf), { saved: [at.id], published: [at.id] }, `${what}: one view, at its id`);
  assert.deepStrictEqual(local(at.folder), { drafts: [at.id], listed: [at.id] }, `${what}: the one draft`);
  return next;
};

test('a rerun whose create succeeded but whose confirmation could not be saved is confirmed by the next build from reads alone', async () => {
  for (const [route, rerun] of PAIRS) {
    for (const applied of [false, true]) {
      const at = await unsaved(route, rerun, applied);
      await confirmedBy(at, route);
    }
  }
});

// Each finding below leaves the view unconfirmed: the build stops with the id and the reason, sending nothing and keeping the record.
const DOUBTS = {
  'the saved view edited in the environment': {
    before: async (at) => {
      const res = await at.orgOf.request({ method: 'PATCH', url: `${at.orgOf.origin}/api/data/v9.0/savedqueries(${at.id})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: 'edited elsewhere' }) });
      assert.ok(res.statusCode < 300, `the edit elsewhere applied: ${res.statusCode} ${res.body}`);
    },
    says: /saved view differs|not the view/,
  },
  'the local copy edited': {
    before: (at) => { const p = path.join(at.folder.workspaceDir, 'views', `${at.id}.json`); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(NAME, `${NAME} (mine)`)); },
    says: (at) => `${at.id}.json`,
  },
  'the local copy removed': { before: (at) => fs.rmSync(path.join(at.folder.workspaceDir, 'views', `${at.id}.json`)), says: /local copy/ },
  'the read refused': { answer: (at) => (req) => (req.method === 'GET' && /savedqueries/.test(req.url) && req.url.includes(at.id) ? json(403, { error: { code: '0x80040220', message: 'missing privilege' } }) : null), says: /HTTP 403|read/ },
};

test('a view whose confirmation was not saved is not taken from a doubtful read or copy, and a confirmation that again cannot be saved changes nothing', async () => {
  let turn = 0;
  for (const [doubt, d] of Object.entries(DOUBTS)) {
    const [route, rerun] = PAIRS[turn++ % PAIRS.length];
    const at = await unsaved(route, rerun, turn % 2 === 0);
    if (d.before) await d.before(at);
    const bytes = fs.readFileSync(recordPath(at.folder));
    const drafts = local(at.folder);
    const next = await build(at, route, { answer: async (req) => (d.answer && d.answer(at)(req)) || LANGUAGES(req) });
    const what = `${at.what} → ${doubt} → a build on ${route}`;
    assert.strictEqual(next.exit, 1, `${what}: ${next.stderr.slice(-1500)}`);
    assert.ok(next.stderr.includes(UNCONFIRMED(at.id, '')) && next.stderr.includes(UNCONFIRMED_TAIL), `${what}: ${next.stderr.slice(-1500)}`);
    const says = typeof d.says === 'function' ? d.says(at) : d.says;
    assert.ok(typeof says === 'string' ? next.stderr.includes(says) : says.test(next.stderr), `${what}: the reason: ${next.stderr.slice(-1500)}`);
    assert.deepStrictEqual([next.creates, next.writes], [[], []], `${what}: nothing sent`);
    assert.deepStrictEqual(fs.readFileSync(recordPath(at.folder)), bytes, `${what}: the record is kept as it was`);
    assert.deepStrictEqual(local(at.folder), drafts, `${what}: the local copy is left as it was`);
  }
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    const at = await unsaved(route, rerun, true);
    const again = await whileHeld(at, () => build(at, route));
    const what = `${at.what} → a build on ${route} that again cannot save it`;
    assert.strictEqual(again.exit, 1, `${what}: ${again.stderr.slice(-1500)}`);
    assert.ok(again.stderr.includes(UNSAVED(at.id)), `${what}: ${again.stderr.slice(-1500)}`);
    assert.deepStrictEqual([again.creates, again.writes], [[], []], `${what}: nothing sent`);
    assert.strictEqual(record(at.folder).phase, 'sent', `${what}: still sent`);
    // The membership refused once the view is confirmed: the confirmation stands, and the next build finishes it.
    let refused = 0;
    const half = await build(at, rerun, { answer: async (req) => (req.method === 'POST' && /AddSolutionComponent/.test(req.url) && String(req.body || '').toLowerCase().includes(at.id) && !refused++
      ? json(400, { error: { code: '0x80040203', message: 'Invalid argument.' } }) : LANGUAGES(req)) });
    assert.strictEqual(half.exit, 1, `${what} → a build whose membership is refused: ${half.stderr.slice(-1500)}`);
    assert.deepStrictEqual(half.creates, [], `${what} → a build whose membership is refused: nothing created`);
    assert.strictEqual(record(at.folder).phase, 'proved', `${what} → a build whose membership is refused: proved`);
    await confirmedBy({ ...at, what: `${what} → membership refused` }, route, undefined, 0);
  }
});

// The record of a create still owed keeps the workspace whole at --clear-workspace after a build on either route: it names the id and the way on.
test('a teardown that clears the workspace keeps one whose view create is still owed, naming its id', async () => {
  for (const [route, down] of [['engine', 'engine'], ['today', 'engine']]) {
    const at = await stop(route, true);
    const bytes = fs.readFileSync(recordPath(at.folder));
    const torn = await inProcess({ kind: 'teardown', route: down, folder: at.folder, spec: at.spec, argv: ['--clear-workspace'] }, { orgOf: at.orgOf, answer: LANGUAGES });
    const what = `${at.what} → a teardown on ${down} with --clear-workspace`;
    assert.strictEqual(torn.exit, 0, `${what}: ${torn.stderr.slice(-1500)}`);
    assert.match(torn.stderr, /skipped --clear-workspace/, `${what}`);
    assert.ok(torn.stderr.includes(at.id) && /run the build again to finish that view at that ID, then clear/.test(torn.stderr), `${what}: ${torn.stderr.slice(-1500)}`);
    assert.deepStrictEqual(fs.readFileSync(recordPath(at.folder)), bytes, `${what}: the record is kept`);
  }
});
