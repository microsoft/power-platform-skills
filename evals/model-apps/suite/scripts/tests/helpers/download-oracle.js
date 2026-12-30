'use strict';
// The DIFFERENTIAL ORACLE of the command line's download: what `node scripts/download-model-app.js` does, run as a maker runs it — a
// process of its own, its own argument parsing, sign-in probe, Azure CLI token and socket — against a fake environment on a loopback
// TLS server, recorded whole so that another implementation of the download (the engine's app.read behind the same command line) can
// be held against it request for request and byte for byte.
//
// One case (CASES) is: an app built into a fresh stateful fake environment (fake-lifecycle-org.js, by the lifecycle's own build), the
// environment changed after the build if the case says so (a theme put in place, a read paged or failing), an output folder as the case
// leaves it before the download (an earlier app-spec.json, ordinary, a symbolic link or a hard link), and the command line's arguments.
// runCase(case) answers its RECORD:
//   exit       the process's exit code;
//   stdout     what it printed, whole, as bytes: its text when it is exact UTF-8, else { base64 };
//   stderr     likewise;
//   files      every entry of the work folder after the run, by path: a text file's text (any other file's size, SHA-256 and, up to
//              FILE_BYTES_LIMIT, its bytes in base64), how many names a file has when it has more than one, a link's target, a folder;
//   requests   every request the environment received, in the order the process DISPATCHED them (the spy, socket-spy-preload.js, sees
//              each `https.request` call and the server answers each in turn), one line each: method, the authority the process
//              addressed (the spy's, before the request was forwarded to loopback) and path, its headers by reference, and its body
//              as bytes (exact UTF-8 text, else base64);
//   headerSets each distinct list of header pairs a request carried, exactly as it arrived (raw names with their casing, in order,
//              repeats kept), named h1, h2, … in order of first use; a request line names its list;
//   sockets    which socket each request left on (the Node http adapter or the built-in one), run-length encoded — one dispatch per
//              request (assertConsistent).
// The sign-in probe (WhoAmI) is a request like any other, and the token the fake `az` prints is in every Authorization header.
//
// What the record does NOT cover: one schedule only — the one-socket order with every answer given at once. No answer is held back
// so that a later one completes first, and no page read is held. Those orders are held by the schedule replays (record-schedule-
// replays.js: the theme downloads in order and seeded) and by the engine's replays of app.read, not here.
//
// DETERMINISM. The process's https agent is limited to ONE socket (ORACLE_ONE_SOCKET, set by the preload below), so one request is on
// the wire at a time and the server answers it before the next is dispatched: the order requests are dispatched in is then decided by
// the code alone — which await answered first — and not by which of two concurrent answers won the loopback race. The fake environment
// answers every request at once. What still varies from run to run is predeclared here, and only that, in NORMALIZE: the work folder's
// path, the loopback port, and the Node version in a user agent. Nothing else is masked: a GUID the environment or the build makes comes
// from a seeded stream (below), and one that still varies is a bug.
// (Two ids are exchanged: exchangeDrawn.)
//
// The goldens are written by record-download-oracle.js only (evals/model-apps/engine/recordings/download-oracle/<case>.json) and are IMMUTABLE: the recorder writes a
// missing one and refuses to change one that exists. They were recorded from the command line's own download before its switch to the
// engine; the switch must answer every case exactly as its golden, except the cases an approved difference names (APPROVED), which it
// must answer exactly as that difference's expected record (matchesApproved). The theme's two approved strengthenings (a continuation
// to another collection is refused; the capture waits for its reads in flight and a settled failure stays) are already the command
// line's, so its goldens carry them and the switch must keep them.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// The fake environment mints a GUID for each row it creates (`randomUUID`, as Dataverse would), and so does the lifecycle's build. The
// oracle SEEDS that stream instead of masking GUIDs in the record: each case starts it again (runCase), so a GUID is the same in every
// run of the case and an id the download moves, drops or invents is a difference like any other. This must run before the fakes are
// loaded: they take `randomUUID` from node:crypto when they load.
let minted = 0;
function seededUUID() { minted += 1; return `00000000-0000-4000-8000-${minted.toString(16).padStart(12, '0')}`; }
crypto.randomUUID = seededUUID;
crypto.webcrypto.randomUUID = seededUUID;
// Another oracle over the same fakes (teardown-plan-oracle.js) starts the stream again per case, as runCase here does. `at` starts it at
// a position `guidPosition()` answered (a plan replayed over one build per process takes up the stream where that build left it).
function restartGuids(at = 0) { minted = at; }
function guidPosition() { return minted; }
// The build draws its app's navigation id before it sends the app, so one draw before the environment draws the app's layer id (`appmoduleidunique`);
// the build the goldens were recorded over drew it one draw after. Those two ids, and no others, are exchanged in a record, each everywhere it
// stands: an id the command moves, drops or invents is still a difference.
let exchanged = null;
function exchangeDrawn(org, uniqueName) {
  const [app] = [...org.rowsOf('appmodules').values()].filter((row) => row.data.uniquename === uniqueName);
  const [map] = [...org.rowsOf('sitemaps').values()].filter((row) => row.data.sitemapnameunique === uniqueName);
  exchanged = null;
  if (!app || !map) return;
  const [layer, navigation] = [app.data.appmoduleidunique, map.id];
  // Only over the seeded stream, where the two are drawn one after the other.
  if (parseInt(layer.slice(-12), 16) - parseInt(navigation.slice(-12), 16) === 1) exchanged = { [layer]: navigation, [navigation]: layer };
}
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');
const { seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ } = require('./app-theme-seed.js');
const { makeTestCertificate } = require('./test-certificate.js');
const { installFakePac, envWithOnlyOnPath } = require('./fake-pac.js');
const { recordingsDir } = require('./recordings-dir.js');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const DOWNLOAD = path.join(SCRIPTS, 'download-model-app.js');
const SPY = path.join(__dirname, 'socket-spy-preload.js');
const ONE_SOCKET = path.join(__dirname, 'download-oracle-preload.js');
const GOLDEN_DIR = recordingsDir('download-oracle');
const ORG = 'https://contoso.crm.dynamics.com';
// A JWT-shaped synthetic token (not a credential): what the fake `az` prints, and what each request carries.
const TOKEN = [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from('{"aud":"download-oracle","exp":4102444800}').toString('base64url'),
  'synthetic-signature-not-a-credential',
].join('.');

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
// A file that is not text is kept whole in the record up to this size (its size and digest always).
const FILE_BYTES_LIMIT = 64 * 1024;

// Bytes as the record keeps them: text when they are exact UTF-8 with no NUL (normalized, so that a difference is readable), else
// their base64 (not normalized: a path or a port in bytes that are not text is not one the record can name).
function bytesRecord(bytes, normalize) {
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) && !text.includes('\0') ? normalize(text) : { base64: bytes.toString('base64') };
}

// What may differ between two runs of the same case on the same code, and nothing more.
// The work folder is named as the process may name it: as made, and as resolved (macOS's temporary folder is reached through a link,
// /var → /private/var; a Windows one may be made under a short 8.3 name), each with either separator and as JSON escapes it. A path
// under it is then written with '/', so a record made on one system is the record on every other.
function normalizer({ work, port }) {
  const names = new Set([work, fs.realpathSync(work), fs.realpathSync.native(work)]);
  const forms = [...names].flatMap((name) => [name, name.replace(/\\/g, '/'), name.replace(/\\/g, '\\\\')]).sort((a, b) => b.length - a.length);
  const ids = exchanged;
  return (text) => {
    let out = String(text);
    if (ids) out = out.replace(new RegExp(Object.keys(ids).join('|'), 'g'), (id) => ids[id]);
    for (const form of forms) out = out.split(form).join('<work>');
    // `<work>\out\app-spec.json` in a message, `<work>\\out\\app-spec.json` in JSON: each separator after <work>, up to the end of
    // the path (a space, a quote, a comma, a colon, a closing bracket or the end of the line).
    out = out.replace(/<work>((?:(?:\\\\|\\|\/)[^\\/\s"',:;()[\]{}]+)+)/g, (_, tail) => `<work>${tail.replace(/\\\\|\\/g, '/')}`);
    return out.split(`127.0.0.1:${port}`).join('127.0.0.1:<port>').replace(/\bnode\/v?\d+\.\d+\.\d+/gi, 'node/<version>');
  };
}

// A link's target as the case wrote it. Node 20's libuv (1.46) reads a Windows junction's target back with a separator after it
// (`C:\work\real\` for a junction made to `C:\work\real`); later ones do not, so that one separator is not kept, unless it is
// a drive's own (`C:\`).
function linkTarget(full) {
  const target = fs.readlinkSync(full);
  return process.platform === 'win32' ? target.replace(/([^:\\])\\$/, '$1') : target;
}

// Every entry under `dir`, by its path from `dir` with '/': a folder, a file (its text, or its size, digest and bytes; how many names it has), or a
// symbolic link (its target as the case wrote it).
function filesOf(dir, normalize) {
  const out = {};
  const walk = (at, prefix) => {
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name);
      const rel = `${prefix}${name}`;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) out[rel] = { link: normalize(linkTarget(full)).replace(/\\/g, '/') };
      else if (stat.isDirectory()) { out[`${rel}/`] = { folder: true }; walk(full, `${rel}/`); } else {
        const bytes = fs.readFileSync(full);
        const names = stat.nlink > 1 ? { names: stat.nlink } : {};
        // A file that is UTF-8 text is kept whole (normalized as the streams are), so that a difference is readable in the record; any
        // other file by its size and digest, and its bytes when it is not large.
        const kept = bytesRecord(bytes, normalize);
        out[rel] = typeof kept === 'string' ? { text: kept, ...names }
          : { size: bytes.length, sha256: sha256(bytes), ...(bytes.length <= FILE_BYTES_LIMIT ? kept : {}), ...names };
      }
    }
  };
  walk(dir, '');
  return out;
}

// The fake environment on loopback TLS: each request answered by the fake's own transport (or by the case's `answer`, which may change
// that answer), and recorded as it arrived.
async function serve(org, answer = (req, ask) => ask()) {
  const certificate = makeTestCertificate();
  const received = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      // rawHeaders: the pairs as they arrived, [name, value, name, value, …], names in the casing sent, in order, repeats kept.
      received.push({ method: req.method, path: req.url, headers: req.headers, rawHeaders: req.rawHeaders, body });
      const asked = { url: `${ORG}${req.url}`, method: req.method, headers: { ...req.headers }, body: body.length ? body.toString('utf8') : undefined };
      let answered;
      try {
        answered = await answer(asked, () => org.request(asked));
      } catch (error) {
        answered = { statusCode: 599, headers: { 'content-type': 'text/plain' }, body: `download-oracle: the fake threw: ${error && error.message}` };
      }
      // A case may answer with no answer at all: the connection reset before any header, as a dropped socket resets it.
      if (answered && answered.reset === true) { req.socket.destroy(); return; }
      const bytes = Buffer.isBuffer(answered.body) ? answered.body : Buffer.from(answered.body === undefined || answered.body === null ? '' : typeof answered.body === 'string' ? answered.body : JSON.stringify(answered.body), 'utf8');
      const headers = { ...(answered.headers || {}) };
      for (const name of Object.keys(headers)) if (name.toLowerCase() === 'content-length') delete headers[name];
      res.writeHead(answered.statusCode, { ...headers, 'Content-Length': bytes.length });
      res.end(bytes);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    port: server.address().port, received, ca: path.join(certificate.dir, 'cert.pem'),
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

// The requests as the record keeps them, one line each: `<METHOD> https://<authority><path> [h<n>]`, then its body if it has one
// (` body "<text>"`, or ` body64 <base64>` when it is not exact UTF-8). The authority is the one the process addressed, as the spy saw
// it (`spied`, one entry per dispatch, in dispatch order — the order the one socket delivered them in, which is checked here request by
// request). The headers are the raw pairs (`Name: value`, the token masked); each distinct list is kept once, in headerSets, and named
// by the lines that carry it: the record is then a third of the size and says exactly as much — casing, order and repeats included.
function requestRecord(received, normalize, spied) {
  assert.equal(spied.length, received.length, 'one dispatch the spy saw for each request the environment received');
  const sets = new Map();
  const requests = received.map(({ method, path: where, rawHeaders, body }, i) => {
    const sent = spied[i];
    assert.ok(sent.method === method && sent.path === where, `request ${i + 1}: the spy saw ${sent.method} ${sent.path}, the environment ${method} ${where}`);
    const pairs = [];
    for (let k = 0; k < rawHeaders.length; k += 2) pairs.push(`${rawHeaders[k]}: ${normalize(rawHeaders[k + 1]).split(TOKEN).join('<token>')}`);
    const key = JSON.stringify(pairs);
    if (!sets.has(key)) sets.set(key, { name: `h${sets.size + 1}`, pairs });
    const kept = body.length ? bytesRecord(body, normalize) : null;
    const said = kept === null ? '' : typeof kept === 'string' ? ` body ${JSON.stringify(kept)}` : ` body64 ${kept.base64}`;
    return `${method} https://${sent.authority}${normalize(where)} [${sets.get(key).name}]${said}`;
  });
  return { headerSets: Object.fromEntries([...sets.values()].map(({ name, pairs }) => [name, pairs])), requests };
}

// A record's requests with each header reference replaced by its pairs: two records' requests compared without their numbering.
function expandedRequests(record) {
  return record.requests.map((line) => line.replace(/ \[(h\d+)\]/, (_, name) => ` {${record.headerSets[name].join('; ')}}`));
}

// What every record holds whatever the case: one socket dispatch per request, and a header list for every request that names one.
function assertConsistent(record, label) {
  const dispatches = record.sockets.reduce((n, line) => n + Number(/^(\d+) × /.exec(line)[1]), 0);
  assert.equal(dispatches, record.requests.length, `${label}: one socket dispatch per request`);
  for (const line of record.requests) {
    const named = / \[(h\d+)\]/.exec(line);
    assert.ok(named && Array.isArray(record.headerSets[named[1]]), `${label}: the headers of ${line.slice(0, 120)}`);
  }
}

// Which socket each request left on, run-length encoded: `<count> × <socket> <method> <host>`.
function socketRecord(spied) {
  const runs = [];
  for (const s of spied) {
    const line = `${s.socket} ${s.method} ${s.host}`;
    if (runs.length && runs[runs.length - 1].line === line) runs[runs.length - 1].n += 1;
    else runs.push({ line, n: 1 });
  }
  return runs.map(({ line, n }) => `${n} × ${line}`);
}
// ---- the apps and the environments --------------------------------------------------------------------------------------------------

// The kitchen-sink app with its page given a navigation the lexer can read alone (`plain`) or one it must hand to the parser.
function withPage(org, { guessed }) {
  const [page] = [...org.pageServer.state.projects.values()];
  const lead = guessed ? 'const count = {valueOf(){return 12;}}/2; const half = count / 2;' : 'const half = 3;';
  org.pageServer.otherWorkspaceDraft(page.id, 'src/pages/page.tsx', `${lead}\nexport default () => { navigateTo({pageType:"generative", pageId:"${page.id}"}); return half; };\n`);
  org.pageServer.otherWorkspacePublishes(page.id);
}

// Built environments, by app: each case downloads from a fresh one (the fake counts its page links, so one download changes the next).
// `request` is what the loopback server answers with: the organisation's own, or — for an app that declares business rules or process
// flows (`workflows`) — the workflow table served beside it (workflow-wire.js), as the route oracle serves it, because the lifecycle
// organisation does not model a declared rule's or flow's WFOM rows. `store` is the build's managed binding store, when it wrote one.
async function builtEnvironment(root, app) {
  const org = createLifecycleOrg(app.orgOptions || {});
  assert.equal(org.origin, ORG);
  // Loaded only for an app that asks for it, so a case that does not is run exactly as it was recorded.
  const wire = app.workflows ? require('./workflow-wire.js').createWorkflowWire() : null;
  const served = wire ? (req) => (WORKFLOWS.test(dataPath(req.url)) ? wire.request(req) : org.request(req)) : org.request;
  const request = app.backingTables ? withBackingTables(org, wire, served) : served;
  const harness = createLifecycleHarness(org, path.join(root, 'build'), wire ? { observer: { transport: () => request } } : {});
  const spec = app.spec ? app.spec() : kitchenSinkSpec();
  const built = await withSeededRandom(app.seededRandom, () => harness.build(spec, app.buildOptions ? app.buildOptions(spec) : {}));
  assert.ok(built.result && built.result.ok, `the app is built: ${JSON.stringify(built.result && (built.result.steps || built.result))}`);
  exchangeDrawn(org, appUniqueName(spec));
  const appRow = [...org.rowsOf('appmodules').values()].find((row) => row.data.uniquename === appUniqueName(spec));
  const stores = fs.readdirSync(harness.workspaceDir).filter((name) => name.startsWith(STORE_PREFIX));
  const store = stores.length === 1 ? path.join(harness.workspaceDir, stores[0]) : null;
  return { org, request, store, appUnique: appUniqueName(spec), appDisplay: spec.app.name, appId: appRow && appRow.id };
}
// The bundled maker SDK mints a form's header and footer ids from Math.random (its classic form model's NewGuid), not from the
// seeded GUID stream, so a build that writes a form would store other ids, and so other proof hashes, each run. An app that builds a
// form (seededRandom) runs its build on a fixed sequence instead (mulberry32), put back as soon as the build ends.
async function withSeededRandom(seeded, run) {
  if (!seeded) return run();
  const random = Math.random;
  let state = 0x2f6b1d3a;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  try { return await run(); } finally { Math.random = random; }
}
// The workflow table's paths (route-oracle-org.js routes the same ones), matched on the path after `/api/data/v9.x`.
const WORKFLOWS = /^\/workflows(?:\(|\?|$)/i;
// Activating a process flow makes the platform create its backing table: an organization-owned table whose logical name is the
// flow's stored `uniquename`, which a persona's flow grant is made on. The workflow table is served by the wire, which models no
// table, so for an app that asks (`backingTables`) the organisation holds each active flow's table from the answer that activated it.
function withBackingTables(org, wire, request) {
  return async (req) => {
    const answer = await request(req);
    for (const row of wire.rows.values()) {
      const name = String(row.uniquename || '').toLowerCase();
      if (row.kind !== 'bpf' || Number(row.statecode) !== 1 || !name || org.metadata.tables.has(name)) continue;
      const table = org.metadata.makeTable({ SchemaName: name, OwnershipType: 'OrganizationOwned', DisplayName: row.name, DisplayCollectionName: row.name, Attributes: [] });
      // The platform marks a flow's backing table as one (IsBPFEntity), which is what tells it from an ordinary table of that name.
      table.IsBPFEntity = true;
      org.metadata.tables.set(name, table);
      for (const p of table.Privileges) {
        org.seedRow('privileges', { privilegeid: p.PrivilegeId, name: p.Name, accessright: p.PrivilegeType, canbebasic: p.CanBeBasic, canbelocal: p.CanBeLocal, canbedeep: p.CanBeDeep, canbeglobal: p.CanBeGlobal });
      }
    }
    return answer;
  };
}
const dataPath = (url) => { const at = url.indexOf('/api/data/'); return at < 0 ? url : decodeURIComponent(url.slice(url.indexOf('/', at + '/api/data/'.length))); };
// The binding store's file name prefix (host/managed-bindings.js PREFIX): `managed-bindings.<hash>.json` in the build's workspace.
const STORE_PREFIX = 'managed-bindings.';

// `kitchen` declares an extra table (app.tables), so its download carries app membership; `bare` is the same app without it, so its
// download carries none unless a theme is captured; `forms` is `bare` with one of its Main forms taken out of the app after the build,
// so the app shows a subset of its table's Main forms and the download pins that subset (app.mainForms).
function bareSpec() { const spec = kitchenSinkSpec(); delete spec.app.tables; return spec; }
function withoutMainForm(org, table, name) {
  const form = org.find('systemforms', (f) => f.objecttypecode === table && f.name === name && Number(f.type) === 2);
  assert.equal(form.length, 1, `the Main form ${table}.${name}`);
  const components = org.rowsOf('appmodulecomponents');
  const held = [...components.values()].filter((c) => String(c.data.objectid).toLowerCase() === String(form[0].formid).toLowerCase());
  assert.equal(held.length, 1, `the app holds the Main form ${table}.${name}`);
  components.delete(held[0].id);
}
const APPS = {
  kitchen: { prepare: (org) => withPage(org, { guessed: true }) },
  plain: { prepare: (org) => withPage(org, { guessed: false }) },
  bare: { spec: bareSpec, prepare: (org) => withPage(org, { guessed: false }) },
  forms: { spec: bareSpec, prepare: (org) => { withPage(org, { guessed: false }); withoutMainForm(org, 'contoso_project', 'Project'); } },
  pageless: { spec: pagelessSpec, prepare: () => {} },
};
// `kitchen` with no page at all (nor the sitemap entry that opens it): nothing in its download ever asks for the page compiler.
function pagelessSpec() {
  const spec = kitchenSinkSpec();
  delete spec.pages;
  for (const area of spec.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((sub) => !sub.page);
  return spec;
}

// ---- the earlier spec in the output folder ------------------------------------------------------------------------------------------

// An earlier app-spec.json that pins a language (the environment's own, so that the app reads in it) and a floor above any the download
// writes and not above the running plugin (a higher one would fail the download's validation, which is not what these cases are about).
const EARLIER_SPEC = `${JSON.stringify({ languageCode: 1033, minimumPluginVersion: '2.27.0', entities: [] }, null, 2)}\n`;
const EARLIER_SPEC_NO_LANGUAGE = `${JSON.stringify({ minimumPluginVersion: '2.27.0', entities: [] }, null, 2)}\n`;

// The output folder as the case leaves it: `ordinary` writes the spec there; `symlink` writes it beside the folder and links it in;
// `hardlink` gives the folder's spec a second name beside the folder.
function placeEarlierSpec(work, earlier) {
  if (!earlier) return { linked: false };
  const out = path.join(work, 'out');
  fs.mkdirSync(out, { recursive: true });
  const at = path.join(out, 'app-spec.json');
  const aside = path.join(work, 'elsewhere-app-spec.json');
  if (earlier.form === 'ordinary') fs.writeFileSync(at, earlier.text);
  else if (earlier.form === 'hardlink') { fs.writeFileSync(aside, earlier.text); fs.linkSync(aside, at); } else if (earlier.form === 'symlink') {
    fs.writeFileSync(aside, earlier.text);
    try {
      fs.symlinkSync(aside, at, 'file');
    } catch (error) {
      // Windows without Developer Mode or elevation refuses to make a symbolic link (EPERM): the case cannot be made here.
      if (error && (error.code === 'EPERM' || error.code === 'EACCES')) return { skipped: `a symbolic link cannot be made here (${error.code})` };
      throw error;
    }
  } else throw new Error(`download-oracle: unknown earlier-spec form ${earlier.form}`);
  return { linked: earlier.form !== 'ordinary' };
}

// ---- the cases ----------------------------------------------------------------------------------------------------------------------

const ARGV = (appUnique, extra = []) => ['--env', ORG, '--app', appUnique, '--out', 'out', ...extra];
const THEMED = (org) => seedAppTheme(org);
const CASES = {};
function add(name, def) { CASES[name] = Object.freeze({ name, app: 'kitchen', extra: [], ...def }); }

add('kitchen', {});
add('plain', { app: 'plain' });
add('kitchen-lossy', { extra: ['--allow-lossy-download'] });
add('bare', { app: 'bare' });
add('forms', { app: 'forms' });
add('bare-theme', { app: 'bare', environment: THEMED, extra: ['--include-capabilities'] });
add('theme-off', { environment: THEMED });
add('theme', { environment: THEMED, extra: ['--include-capabilities'] });
add('theme-logo', { environment: (org) => { THEMED(org); pointThemeAtLogo(org); }, extra: ['--include-capabilities'] });
add('theme-paged', { environment: (org) => { THEMED(org); pointThemeAtLogo(org); org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1 }); }, extra: ['--include-capabilities'] });
const FAILED_PAGE = (org) => { THEMED(org); pointThemeAtLogo(org); org.pageReads({ match: THEME_DEFINITIONS_READ, size: 1, fail: { page: 2, status: 400 } }); };
add('theme-failed-page', { environment: FAILED_PAGE, extra: ['--include-capabilities'] });
add('theme-failed-page-lossy', { environment: FAILED_PAGE, extra: ['--include-capabilities', '--allow-lossy-download'] });
// The theme's setting definitions answered as a first page with no rows and a continuation link to ANOTHER collection, which answers the
// rows. The command line refuses that link before it is fetched (an approved strengthening that is already its own, pinned with its
// control in download-theme-route.test.js): a strict download writes nothing, a lossy one leaves the theme out. Real services do not
// send such links; the cases hold the switch to the same refusal.
const CROSS_CONTINUATION = '/webresourceset?$select=settingdefinitionid,uniquename,displayname&$skiptoken=cross-2';
function crossCollection() {
  let crossPage = null;
  return async (req, ask) => {
    if (req.url.endsWith(CROSS_CONTINUATION)) return crossPage;
    const res = await ask();
    if (!req.url.includes('/settingdefinitions?') || req.url.includes('$skiptoken=')) return res;
    const body = typeof res.body === 'string' ? JSON.parse(res.body) : res.body;
    crossPage = { ...res, body: JSON.stringify({ value: body.value }) };
    return { ...res, body: JSON.stringify({ value: [], '@odata.nextLink': `${req.url.split('/settingdefinitions?')[0]}${CROSS_CONTINUATION}` }) };
  };
}
const LOGO_THEME = (org) => { THEMED(org); pointThemeAtLogo(org); };
add('theme-cross', { environment: LOGO_THEME, answers: crossCollection, extra: ['--include-capabilities'] });
add('theme-cross-lossy', { environment: LOGO_THEME, answers: crossCollection, extra: ['--include-capabilities', '--allow-lossy-download'] });

// The earlier spec, for each reason the download reads it. The download never writes a languageCode of its own, so it always reads the
// earlier spec for one (`language`: the bare app, nothing else to take); app membership makes it take the earlier floor as well, for
// each kind of membership on its own: an extra table (`tables`), pinned Main forms (`mainForms`), a captured theme (`theme`); and
// `no-language` is an earlier spec with a floor and no language. Each in the three forms the output folder can hold it in.
for (const [suffix, app, earlier, environment, extra] of [
  ['language', 'bare', EARLIER_SPEC, undefined, []],
  ['tables', 'kitchen', EARLIER_SPEC, undefined, []],
  ['mainForms', 'forms', EARLIER_SPEC, undefined, []],
  ['theme', 'bare', EARLIER_SPEC, THEMED, ['--include-capabilities']],
  ['no-language', 'kitchen', EARLIER_SPEC_NO_LANGUAGE, undefined, []],
]) {
  for (const form of ['ordinary', 'symlink', 'hardlink']) {
    add(`earlier-${form}-${suffix}`, { app, environment, extra, earlier: { form, text: earlier } });
  }
}

// This plugin's own version as an install may hold it: unreadable (no manifest the command line can read), empty, not a version at all,
// or digits with text after them ('9oops', which the contract compares as 9). Each with the app's download writing a floor and no
// earlier spec (`kitchen`), writing none (`bare`), and taking an earlier spec's floor below the digits (2.27.0) or above them (9.1.0).
// Recorded from the last release before the download moved onto the engine (bf424bee), which validated the downloaded spec with the
// version as it stood: a floor it could not check refused the write; one it met, or no floor, wrote the spec.
const UNREADABLE_MANIFEST = path.join(__dirname, 'unreadable-manifest-preload.js');
const MANIFEST_VERSION = path.join(__dirname, 'manifest-version-preload.js');
const EARLIER_SPEC_ABOVE = `${JSON.stringify({ languageCode: 1033, minimumPluginVersion: '9.1.0', entities: [] }, null, 2)}\n`;
for (const [label, manifest] of [
  ['unreadable', { preloads: [UNREADABLE_MANIFEST] }],
  ['empty', { preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '""' } }],
  ['not-a-version', { preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '"not-a-version"' } }],
  ['9oops', { preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: '"9oops"' } }],
]) {
  add(`version-${label}`, { ...manifest });
  add(`version-${label}-bare`, { ...manifest, app: 'bare' });
  add(`version-${label}-earlier-below`, { ...manifest, earlier: { form: 'ordinary', text: EARLIER_SPEC } });
  add(`version-${label}-earlier-above`, { ...manifest, earlier: { form: 'ordinary', text: EARLIER_SPEC_ABOVE } });
}
// Digits too many for a number, with text after them (helpers/huge-versions.js): the contract reads each dotted part as a Number
// (1e21; 310 digits are Infinity), so each meets the floor the app's download writes (`kitchen`, 2.13.0) as before, and the bare
// app's writes none.
const { HUGE_VERSIONS } = require('./huge-versions.js');
for (const [label, version] of Object.entries(HUGE_VERSIONS)) {
  const manifest = { preloads: [MANIFEST_VERSION], env: { MANIFEST_VERSION: JSON.stringify(version) } };
  add(`version-${label}`, { ...manifest });
  add(`version-${label}-bare`, { ...manifest, app: 'bare' });
}

// The optional page compiler's provenance (scripts/vendor/typescript/PROVENANCE.json) unavailable as an install may hold it: missing,
// unreadable, not JSON, or without the hashes the loader checks the compiler against. An app with no pages (`pageless`) for each, so
// nothing would ever load the compiler; and the missing file with a page whose navigation only the parser reads (`kitchen`), with the
// lexer-alone switch on and off. Recorded from the same release as the version cases (bf424bee), which read that file only when a
// page asked for the parser and, when it could not, left the lexer's reading standing.
const PROVENANCE_FAULT = path.join(__dirname, 'compiler-provenance-preload.js');
for (const fault of ['missing', 'denied', 'invalid-json', 'no-minified']) {
  add(`provenance-${fault}-pageless`, { app: 'pageless', preloads: [PROVENANCE_FAULT], env: { PROVENANCE_FAULT: fault } });
}
add('provenance-missing', { preloads: [PROVENANCE_FAULT], env: { PROVENANCE_FAULT: 'missing' } });
add('provenance-missing-lexer-alone', { preloads: [PROVENANCE_FAULT], env: { PROVENANCE_FAULT: 'missing', MODEL_APPS_LEXER_ALONE: '1' } });

// ---- the managed download -----------------------------------------------------------------------------------------------------------

// `--include-managed --managed-manifest <store>`: each family a stable build settles in its binding store, restored by the command
// line's own process from the store the build wrote. `<store>` in a case's arguments is that store, copied into the work folder
// before the run (so the record names it `<work>/store/…`, keeps its bytes, and the build's folder is never read), or, for
// `store: 'unusable'`, a file in its place that is not a store. Recorded from the command line before its managed read moved onto the engine's app.read.
const MANAGED_TABLE = {
  schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [
    { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] },
    { schemaName: 'contoso_notes', displayName: 'Notes', type: 'Memo' },
  ],
};
function managedSpec(extra = {}) {
  return {
    schemaVersion: 2, minimumPluginVersion: '2.25.0', createIdentity: 'stable-v1',
    solution: { uniqueName: 'ContosoManaged', displayName: 'Contoso Managed', publisherPrefix: 'contoso' },
    app: { name: 'Managed', uniqueName: 'contoso_managed' },
    entities: [MANAGED_TABLE],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
    ...extra,
  };
}
const DECLARED_VIEW = { entity: 'contoso_item', name: 'Items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] };
const DECLARED_CHART = { entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' };
const DECLARED_FORM = { entity: 'contoso_item', name: 'Item', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name', 'contoso_kind'] }] }] };
// A form whose load handler is a script the spec declares: once that script is managed, the download cannot bring it, so the form is
// proved and left out only for it, and goes to the fragments file.
const HANDLER = 'contoso_/scripts/item.js';
const HANDLED_FORM = { ...DECLARED_FORM, events: [{ event: 'onload', library: HANDLER, function: 'Item.onLoad' }] };
const HANDLER_RESOURCE = { name: HANDLER, type: 'js', content: 'var Item = { onLoad: function () {} };\n' };
const DECLARED_DASHBOARD = { name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] };
const DECLARED_RULE = {
  entity: 'contoso_item', name: 'Hide notes for B', reconcile: 'declared',
  conditions: [{ key: 'b', field: 'contoso_kind', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
  actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'contoso_notes', visible: false }],
};
const DECLARED_BPF = { name: 'Item flow', entity: 'contoso_item', status: 'Active', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'notes', name: 'Notes', field: 'contoso_notes' }] }] };
// Protected configuration: values and the connection come from the build's settings, never from the spec, and none is written back.
const SP = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const configuredSpec = () => managedSpec({
  configurationIdentity: 'stable-v1',
  environmentVariables: [
    { schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' },
    { schemaName: 'contoso_Shape', type: 'json', defaultValue: '{"k":"v"}', valueSchema: '{"type":"object"}' },
  ],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SP, name: 'SharePoint' }],
});
const CONFIGURATION_SETTINGS = {
  EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'https://value.contoso.example' }],
  ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: 'contoso-connection-1', ConnectorId: SP }],
};
function configurationBuild(spec) {
  const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const configurationBindings = readDeploymentBindings(CONFIGURATION_SETTINGS, spec);
  assert.deepEqual(configurationBindings.errors, [], 'the settings bind the spec');
  return { configurationBindings, connections: [{ connectionId: 'contoso-connection-1', connectorId: SP, displayName: 'SharePoint' }] };
}
// The one row of `set` whose `column` is `value`, as the organisation holds it (after the build).
function onlyRow(org, set, column, value) {
  const rows = [...org.rowsOf(set).values()].filter((row) => String(row.data[column]).toLowerCase() === String(value).toLowerCase());
  assert.equal(rows.length, 1, `one ${set} row with ${column} ${value}`);
  return rows[0];
}
// A declared rule or flow is sent only through the workflow effect gate the command line makes for it (lifecycle-harness.js workflowGate).
const WORKFLOW_GATE = () => ({ workflowGate: true });
// A Custom API: protected configuration with no value to bind, so the build is given no settings. Recorded, like every case above,
// from the command line's own managed read before it moved onto the engine's app.read.
const DECLARED_API = { uniqueName: 'contoso_Ping', binding: 'global', requestParameters: [{ uniqueName: 'In', type: 'string' }], responseProperties: [{ uniqueName: 'Out', type: 'string' }] };
function customApiBuild(spec) {
  const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const configurationBindings = readDeploymentBindings({}, spec);
  assert.deepEqual(configurationBindings.errors, [], 'no settings bind the spec');
  return { configurationBindings };
}
// A flow whose securityRoles name a persona: the download proves the persona from the role the build made for it and writes it.
// Recorded, like every case above, from the command line's own managed read before it moved onto the engine's app.read.
const DISPATCHER = { persona: 'Dispatcher', jobs: [{ name: 'Triage items', privileges: [{ entity: 'contoso_item', access: ['read', 'write'] }] }] };
const personaSpec = () => managedSpec({ personas: [DISPATCHER], businessProcessFlows: [{ ...DECLARED_BPF, securityRoles: { personas: ['Dispatcher'] } }] });
Object.assign(APPS, {
  'managed-views': { spec: () => managedSpec({ views: [DECLARED_VIEW], charts: [DECLARED_CHART] }), prepare: () => {} },
  'managed-form': { spec: () => managedSpec({ forms: [DECLARED_FORM] }), seededRandom: true, prepare: () => {} },
  'managed-handled-form': { spec: () => managedSpec({ webResources: [HANDLER_RESOURCE], forms: [HANDLED_FORM] }), seededRandom: true, prepare: () => {} },
  'managed-dashboard': { spec: () => managedSpec({ dashboards: [DECLARED_DASHBOARD] }), prepare: () => {} },
  'managed-rule': { spec: () => managedSpec({ businessRules: [DECLARED_RULE] }), workflows: true, buildOptions: WORKFLOW_GATE, prepare: () => {} },
  'managed-bpf': { spec: () => managedSpec({ businessProcessFlows: [DECLARED_BPF] }), workflows: true, buildOptions: WORKFLOW_GATE, prepare: () => {} },
  'managed-configuration': { spec: configuredSpec, orgOptions: { configuration: true }, buildOptions: configurationBuild, prepare: () => {} },
  'managed-custom-api': { spec: () => managedSpec({ configurationIdentity: 'stable-v1', customApis: [DECLARED_API] }), orgOptions: { configuration: true }, buildOptions: customApiBuild, prepare: () => {} },
  'managed-persona': { spec: personaSpec, workflows: true, backingTables: true, buildOptions: WORKFLOW_GATE, prepare: () => {} },
});
const MANAGED = ['--include-managed', '--managed-manifest', '<store>'];
// The fragments file's name carries the time and random digits (host/managed-fragments.js): this pins both in the command line's process.
const FRAGMENTS_NAME = path.join(__dirname, 'fragments-name-preload.js');
add('managed-views-charts', { app: 'managed-views', managed: {}, extra: MANAGED });
add('managed-form', { app: 'managed-form', managed: {}, extra: MANAGED });
add('managed-dashboard', { app: 'managed-dashboard', managed: {}, extra: MANAGED });
add('managed-rule', { app: 'managed-rule', managed: {}, extra: MANAGED });
add('managed-bpf', { app: 'managed-bpf', managed: {}, extra: MANAGED });
add('managed-configuration', { app: 'managed-configuration', managed: {}, extra: MANAGED });
add('managed-custom-api', { app: 'managed-custom-api', managed: {}, extra: MANAGED });
add('managed-persona', { app: 'managed-persona', managed: {}, extra: MANAGED });
// A maker gave the persona's role a privilege no table carries (prvExportToExcel is one): the download names it, from the
// `privileges` table, in why the persona is left out, and still writes the rest. Recorded from the command line's own managed read.
const EXPORT_PRIVILEGE = '7a1c0e55-0000-4000-8000-00000000e0e1';
add('managed-persona-refused', { app: 'managed-persona', managed: {}, extra: MANAGED, preloads: [FRAGMENTS_NAME], environment: (org) => {
  const role = onlyRow(org, 'roles', 'name', 'Dispatcher');
  org.seedRow('privileges', { privilegeid: EXPORT_PRIVILEGE, name: 'prvExportToExcel', accessright: 0, canbebasic: false, canbelocal: false, canbedeep: false, canbeglobal: true });
  org.seedRow('roleprivilegescollection', { roleid: role.id, privilegeid: EXPORT_PRIVILEGE, privilegedepthmask: 8 });
} });
// Stale and omitted: a maker's edit after the build, so a fresh read no longer shows what the last proof saw.
add('managed-stale-view', { app: 'managed-views', managed: {}, extra: MANAGED, environment: (org) => {
  const view = onlyRow(org, 'savedqueries', 'name', 'Items');
  view.data.layoutxml = String(view.data.layoutxml).replace(/<\/row>/, '<cell name="createdon" width="100" /></row>');
} });
add('managed-stale-form', { app: 'managed-form', managed: {}, extra: MANAGED, environment: (org) => {
  const form = onlyRow(org, 'systemforms', 'name', 'Item');
  // A published edit (so on both layers, as the restore reads the published one): the Kind control now shows Notes.
  for (const layer of [form.data, form.published]) {
    const edited = String(layer.formxml).split('datafieldname="contoso_kind"').join('datafieldname="contoso_notes"');
    assert.notEqual(edited, layer.formxml, 'the form holds the Kind control');
    layer.formxml = edited;
  }
} });
// The fragments file: the handler's script made managed after the build (a managed solution took it over).
add('managed-fragments', { app: 'managed-handled-form', managed: {}, extra: MANAGED, preloads: [FRAGMENTS_NAME], environment: (org) => {
  onlyRow(org, 'webresourceset', 'name', HANDLER).data.ismanaged = true;
} });
// The store rewritten while the download reads (a build in another terminal settling it again): one byte added at its first view read.
add('managed-store-changed', { app: 'managed-views', managed: {}, extra: MANAGED, answers: ({ store }) => {
  let touched = false;
  return async (req, ask) => {
    if (!touched && req.url.includes('/savedqueries(')) { touched = true; fs.appendFileSync(store, ' '); }
    return ask();
  };
} });
add('managed-unusable', { app: 'managed-views', managed: { store: 'unusable' }, extra: MANAGED });
add('managed-flag-alone', { app: 'managed-views', extra: ['--include-managed'] });

// The store a managed case names, in a folder of its own in the work folder: the build's (`store: 'copy'`, the default) under its own
// name, since the download refuses a store that is not this app's on this environment and the name is part of that; or a file in its
// place that is JSON but not a store (`'unusable'`).
function placeStore(dir, built, { store = 'copy' }) {
  assert.ok(built, 'the build wrote a binding store');
  fs.mkdirSync(dir, { recursive: true });
  const at = path.join(dir, path.basename(built));
  if (store === 'copy') fs.copyFileSync(built, at);
  else if (store === 'unusable') fs.writeFileSync(at, '{}\n');
  else throw new Error(`download-oracle: unknown store form ${store}`);
  return at;
}

// `scripts`: the scripts folder of the command line to run (a plugin's, exported from another commit to record from it); this one's by
// default. A case that is not recorded may also name its app by its display name (`byDisplayName`) or its id (`byId`), have the fake `az` print another
// token (`token`), and reach the fake `az` from its answers (`answers({ az, bin, store })`, `store` a managed case's store file): to sign another account in, or to take the Azure
// CLI away, while the download runs; and run with more `--require`d files (`preloads`) and environment variables (`env`), as a recorded
// case may too (the version cases: this plugin's manifests as an install may hold them).
async function runCase(def, { root, scripts = SCRIPTS, preloads: extra = [], env: more = {} }) {
  minted = 0;
  // A case's own preloads come first; a case that changes this plugin's manifests changes those of the command line it runs.
  const preloads = [...(def.preloads || []), ...extra];
  const work = fs.mkdtempSync(path.join(root, `${def.name}-`));
  const { org, request, store: built, appUnique, appDisplay, appId } = await builtEnvironment(`${work}-env`, APPS[def.app]);
  APPS[def.app].prepare(org);
  if (def.environment) def.environment(org);
  const placed = placeEarlierSpec(work, def.earlier);
  if (placed.skipped) return { skipped: placed.skipped };
  const store = def.managed ? placeStore(path.join(work, 'store'), built, def.managed) : null;
  const bin = `${work}-bin`;
  fs.mkdirSync(bin, { recursive: true });
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token', '--resource', ORG],   stdout: `${def.token || TOKEN}\n` }] });
    const server = await serve({ request }, def.answers ? def.answers({ az, bin, store }) : undefined);
  const log = `${work}-spy.json`;
  // The command line gets a temp folder of the case's own. A download sweeps the plugin's folder in its temp folder for the workspaces of runs
  // that are gone and names each one on stderr (host/temp-workspace.js): in a temp folder shared with other processes — test files run side by
  // side, and one may kill a child or have its removal refused by Windows — a case swept and named another process's leftovers, and its stderr
  // depended on what else was running.
  const temp = `${work}-tmp`;
  // os.tmpdir() reads TEMP, then TMP, on Windows and TMPDIR elsewhere (https://nodejs.org/api/os.html#ostmpdir). Windows names are not case
  // sensitive and Node forwards only one of two spellings, so every inherited spelling is dropped before the case's own is set.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['TEMP', 'TMP', 'TMPDIR'].includes(key.toUpperCase())));
  try {
    fs.mkdirSync(temp);
    const env = envWithOnlyOnPath(inherited, bin, {
      TEMP: temp, TMP: temp, TMPDIR: temp,
      FAKE_PAC_CONFIG: az.configPath, SOCKET_SPY_PORT: String(server.port), SOCKET_SPY_CA: server.ca, SOCKET_SPY_LOG: log,
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', MANIFEST_ROOT: path.resolve(scripts, '..'), ...(def.env || {}), ...more,
    });
    // The command line is not a test: a test runner's context, inherited, would make Node treat it as one of the runner's own.
    delete env.NODE_TEST_CONTEXT;
    const ran = await new Promise((resolve) => {
      execFile(process.execPath, ['--require', SPY, '--require', ONE_SOCKET, ...preloads.flatMap((file) => ['--require', file]), path.join(scripts, path.basename(DOWNLOAD)), ...ARGV(def.byId ? appId : def.byDisplayName ? appDisplay : appUnique, def.extra.map((arg) => (arg === '<store>' ? store : arg)))], { cwd: work, timeout: 180000, env, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (error, stdout, stderr) => {
        resolve({ exit: error ? (typeof error.code === 'number' ? error.code : String(error.code || error.signal)) : 0, stdout, stderr });
      });
    });
    const normalize = normalizer({ work, port: server.port });
    const spied = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
    assert.deepEqual(org.unexpected, [], `${def.name}: the fake was asked what it does not model`);
    const record = {
      case: def.name,
      argv: ['download-model-app.js', ...ARGV('<app>', def.extra)],
      exit: ran.exit,
      stdout: bytesRecord(ran.stdout, normalize),
      stderr: bytesRecord(ran.stderr, normalize),
      files: filesOf(work, normalize),
      ...requestRecord(server.received, normalize, spied),
      sockets: socketRecord(spied),
    };
    assertConsistent(record, def.name);
    return { record };
  } finally {
    await server.close();
  }
}

const goldenFile = (name) => path.join(GOLDEN_DIR, `${name}.json`);
const approvedFile = (name) => path.join(GOLDEN_DIR, `${name}.approved.json`);
const recordText = (record) => `${JSON.stringify(record, null, 2)}\n`;

// ---- the approved difference --------------------------------------------------------------------------------------------------------

// The one approved difference the switch shows here: an earlier app-spec.json that is a symbolic link or a hard link is not read through
// at all. The command line today refuses it for the page keys (a warning) but reads the language it pins through the link before sign-in
// (so it does not ask the environment for its base language) and would take the language and the floor from it at the end; the engine's
// download reads nothing through it, preserves nothing from it, and says so in ONE warning right after the page-keys one, and otherwise
// goes on as with no earlier spec (it asks for the environment's language). What the final write does with the linked file is today's
// replaceability check on both routes: it refuses to replace a link, so neither route writes anything.
// Each linked case's expected record on the new route (approvedRecord, pinned by <case>.approved.json) is DERIVED from goldens alone: the linked
// case's own golden, with the requests of its TWIN (the same app, environment and arguments with no earlier spec) — their header lists
// and the sockets they left on with them, so that the record stays one dispatch per request — and that one warning added to stderr. The
// warning is pinned WHOLE: the line the command line words it with (host/app-read-download.js), its folder normalized as every path in
// the record is (<work>/out), and nothing else about it left open.
const PAGE_KEYS_WARNING = /^WARNING: the app-spec\.json in .* could not be read \(it is not a regular file with one name \((?:link|hard-link)\)\), so the page keys of an earlier download were not kept/;
const NOT_PRESERVED_LINE = 'WARNING: the app-spec.json in <work>/out was not read (it is not a regular file with one name), so its languageCode and minimumPluginVersion were not preserved.';
const TWINS = { language: 'bare', tables: 'kitchen', mainForms: 'forms', theme: 'bare-theme', 'no-language': 'kitchen' };
const APPROVED = {};
for (const name of Object.keys(CASES)) {
  const m = /^earlier-(symlink|hardlink)-(.+)$/.exec(name);
  if (m) APPROVED[name] = Object.freeze({ difference: 'PRIOR_SPEC_UNSAFE_NOT_PRESERVED', twin: TWINS[m[2]], control: `earlier-ordinary-${m[2]}` });
}

function approvedRecord(name, golden, twin) {
  assert.equal(typeof golden.stderr, 'string', `${name}: the golden's stderr is text`);
  const lines = golden.stderr.split('\n');
  const at = lines.findIndex((line) => PAGE_KEYS_WARNING.test(line));
  assert.ok(at >= 0, `${name}: the golden warns that the earlier spec's page keys were not kept`);
  const approved = {
    case: name,
    difference: APPROVED[name].difference,
    twin: APPROVED[name].twin,
    insertedLine: NOT_PRESERVED_LINE,
    record: {
      ...golden,
      stderr: [...lines.slice(0, at + 1), NOT_PRESERVED_LINE, ...lines.slice(at + 1)].join('\n'),
      headerSets: twin.headerSets,
      requests: twin.requests,
      sockets: twin.sockets,
    },
  };
  assertConsistent(approved.record, `${name}.approved`);
  return approved;
}

// What <case>.approved.json keeps: the derivation's inputs and the digest of the record it derives (the record itself would be a copy of
// two goldens), so a change to the goldens or to the derivation is seen.
function approvedPin(approved) {
  const { record, ...rest } = approved;
  return { ...rest, recordSha256: sha256(recordText(record)) };
}

// Whether a record of the new route answers as an approved record: every field exactly, the inserted warning line included.
function matchesApproved(record, approved) {
  return recordText(record) === recordText(approved.record);
}

module.exports = {
  CASES, APPROVED, runCase, approvedRecord, approvedPin, matchesApproved, goldenFile, approvedFile, recordText,
  GOLDEN_DIR, ORG, TOKEN, EARLIER_SPEC, PAGE_KEYS_WARNING, NOT_PRESERVED_LINE, requestRecord, bytesRecord, filesOf, expandedRequests, assertConsistent,
  restartGuids, guidPosition, exchangeDrawn, serve, normalizer, socketRecord,
};
