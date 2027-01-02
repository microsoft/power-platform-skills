'use strict'; // @test area=download layer=root kind=behaviour
// The download keeps the output folder's own workspace out of its reads: on its one route (the engine's read session, here over the fake environment of
// helpers/app-sitemap-org.js) it writes only last-applied.json there and makes no throwaway SDK workspace. The makeDownloadSdk tests are of the older
// read's SDK factory, which no product path takes any more.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  main,
} = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { makeDownloadSdk } = require('../helpers/handed-sdk-download.js');
const { writeBaseline } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { workspaceParent } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const { createSitemapOrg, sitemapXml, json, DASH, APP_UNIQUE: SITEMAP_APP } = require('../helpers/app-sitemap-org.js');

const BUNDLE = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js');
const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE_ID = '22222222-2222-2222-2222-222222222222';
const APP_UNIQUE = 'new_workspaceprobe';
const SITEMAP_ID = '33333333-3333-3333-3333-333333333333';
const TABLE_METADATA_ID = '44444444-4444-4444-4444-444444444444';
const ENV = 'https://contoso.crm.dynamics.com';

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function listRelativeFiles(root) {
  if (!fs.existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else out.push(path.relative(root, abs));
    }
  };
  walk(root);
  return out.sort();
}

// The download as the command line runs it, on its one route (the engine's read session), over the fake environment of
// helpers/app-sitemap-org.js: one app, one table, one dashboard. `answer` replaces what the fake answers for a read (see there).
const XML = sitemapXml({ area: { 1033: 'Work' }, group: { 1033: 'Cases' }, dashboard: { 1033: 'Overview' } });
// The app's dashboard is gone: its subarea cannot be round-tripped, and the read names why.
const DASHBOARD_GONE = (where) => (where.startsWith(`/api/data/v9.0/systemforms(${DASH})`) ? json(404, { error: { code: '0x80040217', message: 'systemform does not exist' } }) : undefined);
const NO_APP = (where) => (/\/appmodules\?/.test(where) ? json(200, { value: [] }) : undefined);
// The app asked for by its display name: no app has that as its unique name.
const BY_DISPLAY_NAME = (where) => (/uniquename eq 'Case Management'/.test(where) ? json(200, { value: [] }) : undefined);

function engineDeps({ outDir, emitResults, stderr, answer, app = SITEMAP_APP, argv = [], auth = { ok: true }, request }) {
  const org = createSitemapOrg({ xml: XML, answer });
  return {
    argv: ['--env', ENV, '--app', app, '--out', outDir, ...argv],
    stderr: stderr || { write: () => {} },
    emitResult: (ok, payload) => emitResults.push({ ok, payload }),
    // The download only uses the verdict, so it must not pay the success-path `az account show`.
    preflightAuth: async (url, opts) => { assert.strictEqual(opts && opts.identityOnSuccess, false); return auth; },
    transport: { request: request ? request(org.request) : org.request, getToken: () => 'token', sleep: async () => {} },
  };
}

// Every throwaway workspace this process holds: one loose in the temp folder under the download's prefix, or one in the plugin's own
// temp folder (host/temp-workspace.js). Each name carries the pid of the process that made it, so a test file running beside this one
// in another process cannot move the count. Only the plugin's folder THIS process would use (workspaceParent) is opened: listing every
// `power-platform-skills-model-apps*` folder in the temp folder read ones that other runs make and remove (an empty one is removed as a
// run ends), so a folder listed a moment before could be gone at its stat or its read (ENOENT) and fail this file while another ran.
function workspacesNow() {
  const root = os.tmpdir();
  const mine = (name) => name.includes(`-${process.pid}-`);
  const loose = fs.readdirSync(root).filter((name) => name.startsWith('model-app-download-') && mine(name));
  const parent = workspaceParent();
  let own = [];
  // Missing: no workspace of this process is in it (another run removes it only when it is empty).
  try { own = fs.readdirSync(parent).filter(mine).map((name) => `${path.basename(parent)}/${name}`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return [...loose, ...own].sort();
}

const nothingSent = () => ({ sent: [], request: async (req) => { throw new Error(`nothing may be sent: ${req.method} ${req.url}`); } });

// The real result printer ends the process (emitResult calls process.exit), so nothing after it runs. The older read made a throwaway
// SDK workspace and had to remove it BEFORE the result was printed (a cleanup in a `finally` the printer never returned to left one temp
// workspace behind per download). The engine's read session keeps the SDK's storage in memory and makes no workspace: this holds it to that.
// The fake printer throws where the real one exits, so it cannot hide a cleanup that comes after it the way a returning fake did.
test('a download makes no throwaway workspace, so none is there when the result is printed — the real printer ends the process', async () => {
  for (const [scenario, answer] of [['success', undefined], ['a download that fails', DASHBOARD_GONE], ['an app that cannot be resolved', NO_APP]]) {
    const before = workspacesNow();
    const EXIT = new Error('process.exit');
    let printed = 0;
    let printedOk = null;
    let atPrint = null;
    const deps = engineDeps({ outDir: tmp('download-exit-'), emitResults: [], answer });
    deps.emitResult = (ok) => { printed += 1; printedOk = ok; atPrint = workspacesNow(); throw EXIT; };
    await assert.rejects(main(deps), (e) => e === EXIT, scenario);
    assert.strictEqual(printed, 1, `${scenario}: the result is printed once`);
    assert.strictEqual(printedOk, scenario === 'success', `${scenario}: the printed outcome`);
    assert.deepStrictEqual(atPrint, before, `${scenario}: a workspace was there when the result was printed`);
  }
});

test('makeDownloadSdk constructs the real bundle through its default import path, in a temp workspace it then removes', async () => {
  const made = await makeDownloadSdk(ENV, { httpClient: realBundleHttp({ etag: 'W/"1"', description: 'Server description' }) });
  try {
    assert.strictEqual((await made.sdk.fetchArtifact('app', APP_ID)).description, 'Server description');
    assert.ok(path.resolve(made.workspaceDir).startsWith(path.resolve(os.tmpdir())), `the workspace is a temp directory: ${made.workspaceDir}`);
    assert.ok(fs.existsSync(path.join(made.workspaceDir, 'manifest.json')), 'the SDK initialized the throwaway workspace');
  } finally {
    made.cleanup();
  }
  assert.ok(!fs.existsSync(made.workspaceDir), 'cleanup removes it');
});

test('constructs the download SDK on a temp workspace outside the output folder, never on the folder workspace', async () => {
  const outDir = tmp('download-out-');
  const constructed = [];
  const made = await makeDownloadSdk(ENV, {
    mkdtempSync: (prefix) => {
      assert.match(prefix, /model-app-download-\d+-$/, 'the maker is asked for a name in the plugin\u2019s folder: the prefix, then the pid of this process');
      return tmp('model-app-download-');
    },
    createHttpClient: () => ({ get: async () => ({ status: 200, headers: {}, body: { value: [] } }) }),
    createNodeWorkspaceStorage: (workspaceDir) => {
      constructed.push(workspaceDir);
      return { workspaceDir };
    },
    createMakerSdk: ({ workspaceStorage }) => ({
      workspaceStorage,
      initWorkspace: async () => {},
    }),
  });
  try {
    assert.strictEqual(constructed.length, 1);
    assert.ok(!constructed[0].startsWith(outDir), `SDK workspace must be outside output folder: ${constructed[0]}`);
    assert.notStrictEqual(constructed[0], path.join(outDir, '.maker-workspace'));
    assert.ok(fs.existsSync(constructed[0]), 'temp workspace exists while the download SDK is in use');
  } finally {
    made.cleanup();
  }
  assert.ok(!fs.existsSync(constructed[0]), 'cleanup removes the temp workspace after a successful download');
});

test('a transport that fails part-way is a failure printed once: nothing is written to the output folder and no workspace is left', async () => {
  const outDir = tmp('download-main-');
  const emitResults = [];
  const before = workspacesNow();
  await main(engineDeps({
    outDir,
    emitResults,
    request: (answer) => async (req) => { if (/\/appmodulecomponents/.test(req.url)) throw new Error('mid-download failure'); return answer(req); },
  }));
  assert.strictEqual(emitResults.length, 1);
  assert.strictEqual(emitResults[0].ok, false);
  assert.match(emitResults[0].payload.error, /Transport failure reaching .*appmodulecomponents/);
  assert.deepStrictEqual(listRelativeFiles(outDir), [], 'nothing is written to the output folder');
  assert.deepStrictEqual(workspacesNow(), before, 'no workspace is left');
});

test('CLI argument errors exit before anything is sent', async () => {
  for (const [argv, pattern] of [
    [['--env'], /--env requires a value/],
    [['--app', SITEMAP_APP], /^Usage:/],
  ]) {
    let exited = 0;
    let text = '';
    const transport = nothingSent();
    await main({
      argv,
      stderr: { write: (s) => { text += s; } },
      exit: (code) => { exited = code; },
      preflightAuth: async () => { throw new Error('preflight should not run'); },
      transport: { request: transport.request, getToken: () => 'token', sleep: async () => {} },
    });
    assert.strictEqual(exited, 1);
    assert.match(text, pattern);
  }
});

test('auth failure reports through emitResult before anything is sent', async () => {
  const emitResults = [];
  const transport = nothingSent();
  await main({
    argv: ['--env', ENV, '--app', SITEMAP_APP, '--out', tmp('download-auth-')],
    stderr: { write: () => {} },
    emitResult: (ok, payload) => emitResults.push({ ok, payload }),
    preflightAuth: async () => ({ ok: false, error: 'not authorized' }),
    transport: { request: transport.request, getToken: () => 'token', sleep: async () => {} },
  });
  assert.deepStrictEqual(emitResults, [{ ok: false, payload: { ok: false, error: 'not authorized' } }]);
});

// The steps after the read over a read result a test chooses — a subarea dropped with no per-dashboard reason, a spec that fails validation,
// pages whose directEntry was defaulted, an empty list of nav ids left — are engine/tests/app-read-op.test.js ("the steps after the read").
test('CLI keeps its messages for inconclusive auth, display-name resolution, and a lossy download refused or allowed', async () => {
  async function runCase(options) {
    const outDir = tmp('download-main-branches-');
    const emitResults = [];
    let text = '';
    await main(engineDeps({ outDir, emitResults, stderr: { write: (s) => { text += s; } }, ...options }));
    return { emitResults, text, outDir };
  }

  const inconclusiveDisplay = await runCase({ app: 'Case Management', answer: BY_DISPLAY_NAME, auth: { ok: false, inconclusive: true, error: 'auth probe timed out' } });
  assert.match(inconclusiveDisplay.text, /auth probe timed out/);
  assert.match(inconclusiveDisplay.text, /resolved display name 'Case Management' to app unique name 'contoso_casemanagement'/);
  assert.strictEqual(inconclusiveDisplay.emitResults[0].ok, true);

  const lossyBlocked = await runCase({ answer: DASHBOARD_GONE });
  assert.match(lossyBlocked.text, /Pass --allow-lossy-download/);
  assert.match(lossyBlocked.text, new RegExp(`ERROR: 1 sitemap subarea\\(s\\) could not be round-tripped: DashBoard:${DASH} \\(Overview\\)\\. Cause: dashboard 'Overview' \\(${DASH}\\) could not be read: HTTP 404`), 'a per-dashboard reason is named');
  assert.strictEqual(lossyBlocked.emitResults[0].ok, false);
  assert.deepStrictEqual(lossyBlocked.emitResults[0].payload.droppedSubareaDetails, [{ type: 'DashBoard', id: DASH, title: 'Overview' }]);
  assert.strictEqual(lossyBlocked.emitResults[0].payload.dashboardWarnings.length, 1);
  assert.match(lossyBlocked.emitResults[0].payload.dashboardWarnings[0], /^dashboard 'Overview' .* could not be read: HTTP 404/);
  assert.strictEqual(fs.existsSync(path.join(lossyBlocked.outDir, 'app-spec.json')), false, 'a refused download writes no spec');

  const lossyAllowed = await runCase({ answer: DASHBOARD_GONE, argv: ['--allow-lossy-download'] });
  assert.match(lossyAllowed.text, /WARNING: 1 sitemap subarea/);
  assert.strictEqual(lossyAllowed.emitResults[0].ok, true);
  assert.strictEqual(lossyAllowed.emitResults[0].payload.droppedSubareas, 1);
});

test('baseline write remains best-effort when the folder workspace path cannot be a directory', async () => {
  const outDir = tmp('download-baseline-fails-');
  fs.writeFileSync(path.join(outDir, '.maker-workspace'), 'not a directory');
  const emitResults = [];
  await main(engineDeps({ outDir, emitResults }));
  assert.strictEqual(emitResults[0].ok, true);
  assert.strictEqual(fs.readFileSync(path.join(outDir, '.maker-workspace'), 'utf8'), 'not a directory');
});

test('removes the temp workspace when SDK construction or initWorkspace throws', async () => {
  for (const [what, createMakerSdk] of [
    ['constructor throws', () => { throw new Error('constructor failed'); }],
    ['initWorkspace throws', () => ({ initWorkspace: async () => { throw new Error('init failed'); } })],
  ]) {
    let tempWorkspace;
    await assert.rejects(
      makeDownloadSdk(ENV, {
        mkdtempSync: () => {
          tempWorkspace = tmp('model-app-download-');
          return tempWorkspace;
        },
        createHttpClient: () => ({}),
        createNodeWorkspaceStorage: (workspaceDir) => ({ workspaceDir }),
        createMakerSdk,
      }),
      /failed/,
      what
    );
    assert.ok(tempWorkspace, `${what}: precondition`);
    assert.ok(!fs.existsSync(tempWorkspace), `${what}: temp workspace must not be stranded`);
  }
});

test('writes the deployed baseline to the folder workspace with the content writeBaseline gives the spec the download wrote', async () => {
  const outDir = tmp('download-baseline-');
  const emitResults = [];
  await main(engineDeps({ outDir, emitResults }));
  assert.deepStrictEqual(emitResults.map((r) => r.ok), [true]);

  const actual = fs.readFileSync(path.join(outDir, '.maker-workspace', 'last-applied.json'), 'utf8');
  const spec = JSON.parse(fs.readFileSync(path.join(outDir, 'app-spec.json'), 'utf8'));
  const controlWorkspace = tmp('download-baseline-control-');
  writeBaseline(controlWorkspace, spec, {
    appDir: outDir,
    environment: ENV,
    appUniqueName: SITEMAP_APP,
    fromSpec: true,
  });
  const expected = fs.readFileSync(path.join(controlWorkspace, 'last-applied.json'), 'utf8');
  assert.strictEqual(actual, expected);
});

test('leaves the folder workspace untouched except for last-applied.json when it already exists', async () => {
  const outDir = tmp('download-existing-workspace-');
  const workspace = path.join(outDir, '.maker-workspace');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'keep.txt'), 'keep');
  const before = listRelativeFiles(workspace);

  const emitResults = [];
  await main(engineDeps({ outDir, emitResults }));

  assert.strictEqual(emitResults[0].ok, true);
  assert.deepStrictEqual(listRelativeFiles(workspace), [...before, 'last-applied.json'].sort());
  assert.ok(!fs.existsSync(path.join(workspace, 'manifest.json')), 'download must not create an SDK manifest in the folder workspace');
  assert.ok(!fs.existsSync(path.join(workspace, '.metadata')), 'download must not create SDK metadata in the folder workspace');
});

test('creates only last-applied.json in the folder workspace when none existed, and makes no SDK workspace anywhere else', async () => {
  const outDir = tmp('download-no-workspace-');
  const before = workspacesNow();
  const emitResults = [];
  await main(engineDeps({ outDir, emitResults }));
  assert.strictEqual(emitResults[0].ok, true);
  assert.deepStrictEqual(listRelativeFiles(path.join(outDir, '.maker-workspace')), ['last-applied.json']);
  assert.deepStrictEqual(workspacesNow(), before, 'no SDK workspace in the temp folder either');
});

function realBundleHttp(state) {
  const appRow = () => ({
    appmoduleid: APP_ID,
    appmoduleidunique: APP_UNIQUE_ID,
    name: 'Workspace Probe',
    uniquename: APP_UNIQUE,
    description: state.description,
    componentstate: 0,
    '@odata.etag': state.etag,
  });
  const sitemapRow = () => ({
    sitemapid: SITEMAP_ID,
    sitemapnameunique: APP_UNIQUE,
    sitemapxml: '<SiteMap><Area><Group><SubArea Entity="new_ticket" /></Group></Area></SiteMap>',
    '@odata.etag': state.etag,
  });
  return {
    get: async (url) => {
      const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
      if (meta) return { status: 200, headers: {}, body: { LogicalName: meta[1], MetadataId: TABLE_METADATA_ID, EntitySetName: `${meta[1]}s` } };
      if (/\/appmodulecomponents/.test(url)) {
        const wantsSitemap = /componenttype(%20| )eq(%20| )62/.test(url);
        return { status: 200, headers: {}, body: { value: wantsSitemap ? [{ objectid: SITEMAP_ID, componenttype: 62 }] : [{ objectid: TABLE_METADATA_ID, componenttype: 1 }] } };
      }
      if (/\/sitemaps/.test(url)) {
        const multi = /RetrieveUnpublishedMultiple/i.test(url) || /\/sitemaps\?/.test(url);
        return { status: 200, headers: { etag: state.etag }, body: multi ? { value: [sitemapRow()] } : sitemapRow() };
      }
      if (/\/appmodules/.test(url)) {
        const multi = /RetrieveUnpublishedMultiple/i.test(url) || /\/appmodules\?/.test(url);
        return { status: 200, headers: { etag: state.etag }, body: multi ? { value: [appRow()] } : appRow() };
      }
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async () => ({ status: 204, headers: {}, body: {} }),
    patch: async () => ({ status: 204, headers: { etag: state.etag }, body: {} }),
    delete: async () => ({ status: 204, headers: {}, body: {} }),
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
}

async function realSdk(workspaceDir, state) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const sdk = createMakerSdk({
    workspaceStorage: createNodeWorkspaceStorage(workspaceDir),
    instanceUrl: ENV,
    httpClient: realBundleHttp(state),
  });
  await sdk.initWorkspace();
  return sdk;
}

test('REAL BUNDLE: moved server makes the old folder workspace throw, while the isolated download reads deployed content', async () => {
  const outDir = tmp('download-real-moved-');
  const workspace = path.join(outDir, '.maker-workspace');
  const state = { etag: 'W/"1"', description: 'Server description v1' };
  const oldSdk = await realSdk(workspace, state);
  await oldSdk.fetchArtifact('app', APP_ID);
  await oldSdk.updateElement('app', APP_ID, '/description', 'Local unpushed edit');
  Object.assign(state, { etag: 'W/"2"', description: 'Server description v2' });

  await assert.rejects(oldSdk.fetchArtifact('app', APP_ID), (err) => err && err.code === 'LOCAL_EDITS_WOULD_BE_LOST');

  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const isolated = await makeDownloadSdk(ENV, {
    createMakerSdk,
    createNodeWorkspaceStorage,
    createHttpClient: () => realBundleHttp(state),
  });
  try {
    const deployed = await isolated.sdk.fetchArtifact('app', APP_ID);
    assert.strictEqual(deployed.description, 'Server description v2');
    assert.ok(!isolated.workspaceDir.startsWith(outDir), 'download workspace must be outside the output folder');
  } finally {
    isolated.cleanup();
  }
  assert.ok(!fs.existsSync(isolated.workspaceDir), 'real-bundle isolated workspace is removed');
});

test('REAL BUNDLE: unchanged server makes the old folder workspace return local edits, while the isolated download reads deployed content', async () => {
  const outDir = tmp('download-real-clean-');
  const workspace = path.join(outDir, '.maker-workspace');
  const state = { etag: 'W/"1"', description: 'Server description' };
  const oldSdk = await realSdk(workspace, state);
  await oldSdk.fetchArtifact('app', APP_ID);
  await oldSdk.updateElement('app', APP_ID, '/description', 'Local unpushed edit');

  const oldPath = await oldSdk.fetchArtifact('app', APP_ID);
  assert.strictEqual(oldPath.description, 'Local unpushed edit', 'old download path would silently read the unpushed local copy');

  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const isolated = await makeDownloadSdk(ENV, {
    createMakerSdk,
    createNodeWorkspaceStorage,
    createHttpClient: () => realBundleHttp(state),
  });
  try {
    const deployed = await isolated.sdk.fetchArtifact('app', APP_ID);
    assert.strictEqual(deployed.description, 'Server description');
  } finally {
    isolated.cleanup();
  }
  assert.ok(!fs.existsSync(isolated.workspaceDir), 'real-bundle isolated workspace is removed');
});
