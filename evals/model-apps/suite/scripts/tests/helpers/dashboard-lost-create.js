'use strict';
// A declared dashboard whose create reached the organisation and whose answer was lost, and the builds after it, run as a maker runs
// them: each build an OS process of its own (helpers/ordinary-view-processes.js) on the engine route or today's, sharing only the app
// folder on disk and the organisation this process holds. What the stopped create leaves for the next run reaches it through the disk.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const org = require('./route-oracle-org.js');
const { appFolder } = require('./build-command-harness.js');
const { inProcess } = require('./ordinary-view-processes.js');
const { RESUME_ARGV, bindingStore } = require('./engine-entry-route.js');

const KEY = 'status board';
const ADOPT = [...RESUME_ARGV, '--authorize', `adopt:dashboard:${KEY}`];
const ROUTES = ['engine', 'today'];
// Every direction across the two routes, and each route back to itself.
const PAIRS = [['engine', 'today'], ['today', 'engine'], ['engine', 'engine'], ['today', 'today']];
const spec = (url = 'https://contoso.example/status') => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
  dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url, name: 'Status' }] }] });

const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
// Dataverse's answer for a row that is not there (systemform-published.js reads both layers for it):
//   404 { "error": { "code": "0x80040217", "message": "systemform With Id = <id> Does Not Exist" } }
const notFound = (id) => json(404, { error: { code: '0x80040217', message: `systemform With Id = ${id} Does Not Exist` } });
const isCreate = (req) => req.method === 'POST' && /\/systemforms(\?|$)/.test(req.url);
const rootRead = (req) => (req.method === 'GET' ? (/\/systemforms\(([0-9a-f-]{36})\)/i.exec(req.url) || [])[1] : undefined);

/**
 * The organisation's answers a run gets, before the organisation's own. The languages a dashboard's tiles are captioned in, which the
 * organisation does not model, are its base language only (GET RetrieveProvisionedLanguages -> { "RetrieveProvisionedLanguages":
 * [1033] }). `lose`: the first create is cut — it reaches the organisation unless `deliver` is false — and its answer is lost, as
 * Node reports a reset connection on either route. `row(id, req)`: a read of systemform `id`, answered by what it returns.
 */
function answers(orgOf, { lose = false, deliver = true, row = null } = {}) {
  let cut = !lose;
  return async (req, text, route) => {
    if (req.method === 'GET' && /\/RetrieveProvisionedLanguages(\(\))?$/.test(req.url)) return json(200, { RetrieveProvisionedLanguages: [1033] });
    const id = rootRead(req);
    if (id && row) { const own = row(id.toLowerCase(), req); if (own) return own; }
    if (cut || !isCreate(req)) return null;
    cut = true;
    if (deliver) await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    return route === 'engine' ? { reset: true } : { error: 'socket hang up', code: 'ECONNRESET' };
  };
}

// `clock: 'virtual'` runs the build on helpers/virtual-clock.js (its result's `waits` then lists the waits it took).
const build = (route, { app, folder, orgOf, argv, answer, clock }) => inProcess({ kind: 'build', route, spec: app, folder, argv, ...(clock ? { clock } : {}) }, { orgOf, answer: answer || answers(orgOf) });

// How many of a case's sequences run side by side: half the processors, at most four. Each sequence (a pair of routes, a chain) has
// a folder and an organisation of its own and its builds stay one after the other, each an OS process of its own, so running
// sequences together changes nothing a build sees; it only stops a case from waiting on each module load and build in turn.
const SIDE_BY_SIDE = Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));
// Runs `run(item)` for every item, SIDE_BY_SIDE at a time, every one to its end; then fails with the failure of the first item, in
// list order, that failed (as a loop over the items would have), the others named beside it.
async function each(items, run) {
  const failed = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      try { await run(items[at]); } catch (error) { failed.push([at, error]); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SIDE_BY_SIDE, items.length) }, worker));
  if (!failed.length) return;
  failed.sort((a, b) => a[0] - b[0]);
  const [, first] = failed[0];
  if (failed.length > 1) {
    const note = `\n(${failed.length - 1} more sequence(s) of this case failed too: ${failed.slice(1).map(([at, e]) => `#${at + 1} ${String(e.message).split('\n')[0]}`).join('; ')})`;
    first.message += note;
    if (typeof first.stack === 'string') first.stack += note;
  }
  throw first;
}

// A first build, on `route`, whose dashboard create is cut: answers its run, the reserved id and what the run left on disk.
async function lostCreate(route, { deliver = true } = {}) {
  const app = spec();
  const folder = appFolder(app);
  const orgOf = org.makeOrg();
  const left = await build(route, { app, folder, orgOf, answer: answers(orgOf, { lose: true, deliver }) });
  const creates = left.wire.filter(isCreate).map((w) => JSON.parse(w.body).formid);
  return { app, folder, orgOf, left, id: creates[0], creates };
}

// Every dashboard write a run sent: a create, an edit or a delete of a systemform.
const systemformWrites = (wire) => wire.filter((w) => w.method !== 'GET' && /\/systemforms(\(|\?|$)/.test(w.url)).map((w) => `${w.method} ${w.url}`);
// Every request but a read that names dashboard `id`: a write of it, a solution membership, a publish.
const sentFor = (wire, id) => wire.filter((w) => w.method !== 'GET' && `${w.url} ${w.body || ''}`.toLowerCase().includes(id)).map((w) => `${w.method} ${w.url}`);
const dashboardsOn = async (orgOf) => JSON.parse((await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/systemforms?$select=formid,name&$filter=type%20eq%200`, headers: {} })).body).value;

// The maker's workspace copy of dashboard `id` and the SDK's own record of it: the copy's bytes, its manifest entry, and every
// metadata file that names it. A recovery must leave all three as they were.
function localState(folder, id) {
  const dir = folder.workspaceDir;
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p).toString('base64') : null);
  const manifest = fs.existsSync(path.join(dir, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) : { artifacts: [] };
  const meta = {};
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.includes(id)) meta[path.relative(dir, p)] = read(p); } };
  walk(path.join(dir, '.metadata'));
  return { copy: read(path.join(dir, 'dashboards', `${id}.json`)), entry: manifest.artifacts.filter((a) => a.id === id), meta };
}

// The dashboard groups of the binding store, as [root id, root origin, root digest]; and its attempts, as [family, phase].
const DIGEST = 'workspace:retainedDashboardCreate';
const bound = (folder) => (bindingStore(folder).groups || []).filter((g) => g.family === 'dashboard').map((g) => {
  const root = g.records.find((r) => r.kind === 'dashboard');
  return [g.root.id, root.origin, root.partsSha256[DIGEST] || null];
});
const owed = (folder) => bindingStore(folder).attempts.map((a) => [a.family, a.phase]);

// The binding store's file (managed-bindings.<fingerprint>.json), its bytes, and an edit of it as a damaged or foreign store would read.
const storeFile = (folder) => path.join(folder.workspaceDir, fs.readdirSync(folder.workspaceDir).find((n) => /^managed-bindings\..+\.json$/.test(n)));
const storeBytes = (folder) => fs.readFileSync(storeFile(folder)).toString('base64');
function editStore(folder, edit) {
  const store = JSON.parse(fs.readFileSync(storeFile(folder), 'utf8'));
  edit(store);
  fs.writeFileSync(storeFile(folder), JSON.stringify(store, null, 2));
}
// The maker's copy of dashboard `id` edited in place: its display name changed, every other byte kept.
function editCopy(folder, id) {
  const file = path.join(folder.workspaceDir, 'dashboards', `${id}.json`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Status board"', '"Status boarD"'));
}
// The maker SDK over the organisation, its requests counted in `sent`.
function makerSdk({ folder, orgOf }, sent = []) {
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const own = answers(orgOf);
  const request = async (req) => { sent.push(`${req.method} ${req.url}`); return (await own(req, req.body, 'today')) || orgOf.request(req); };
  return createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(folder.workspaceDir), instanceUrl: org.ENVIRONMENT,
    httpClient: createAzHttpClient(org.ENVIRONMENT, { getToken: () => 'x'.repeat(40), request, sleep: async () => {} }), languageCode: 1033 });
}
// The maker refreshes the copy of dashboard `id` from the organisation with the maker SDK (the copy becomes a synced one, with its
// .metadata record), then edits it: the SDK reports it dirty.
async function refreshAndEdit(lost, id) {
  const sdk = makerSdk(lost);
  await sdk.initWorkspace();
  await sdk.fetchArtifact('dashboard', id, { overwrite: true });
  editCopy(lost.folder, id);
}
// The maker discards only the local copy of dashboard `id` with the maker SDK: the requests it sent.
async function discardCopy(lost, id) {
  const sent = [];
  await makerSdk(lost, sent).deleteArtifact('dashboard', id);
  return sent;
}

module.exports = { KEY, ADOPT, ROUTES, PAIRS, DIGEST, spec, answers, notFound, build, each, lostCreate, systemformWrites, sentFor, dashboardsOn, localState, bound, owed, bindingStore,
  storeBytes, editStore, editCopy, refreshAndEdit, discardCopy };
