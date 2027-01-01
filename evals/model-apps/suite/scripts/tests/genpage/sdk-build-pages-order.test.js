'use strict'; // @test area=genpage layer=unit kind=behaviour
// Failure-ordering + restart-convergence for the §9 pages protocol: the sitemap is committed ONLY
// after every resolved upload; a halt directly after the FIRST create converges on re-run without
// duplicate creates; and the descoped advisory lease refuses a fresh concurrent build.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSdkBuild, appUniqueName, acquireAppPagesLease } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { withPageType } = require('../helpers/page-component-type.js');
const { startTarget } = require('../helpers/kill-target-client.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');

// Real GUIDs for the three-authority sitemap mock. fetchSitemap(self) resolves via SELF_* to a
// page-less EMPTY sitemap — these ordering/restart tests converge on EXISTENCE (env list), not membership.
const APP_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const SELF_UNIQUE_VALUE = 'c0ffee00-0000-4000-8000-00000000dddd';
const SELF_SITEMAP_ID = '5111e0f2-0000-4000-8000-0000000000aa';
const EMPTY_SITEMAP_XML = '<SiteMap><Area><Group></Group></Area></SiteMap>';
const OVERVIEW_ID = '11111111-0000-4000-8000-000000000001';
const DETAIL_ID = '22222222-0000-4000-8000-000000000002';

// Stateful harness: the page backend's environment reflects the pages a create added; the manifest webresource persists in
// `store`/`manifestB64`; page writes are recorded in the shared `calls` sequence log.
function harness() {
  const calls = [];
  const store = {};
  let manifestB64 = null;
  const sdk = {
    queryRecords: async (e, o) => {
      const filter = (o && o.filter) || '';
      if (e === 'appmodule') {
        const m = filter.match(/uniquename eq '([^']+)'/);
        if (m) return [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, uniquename: m[1] }];
        return [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, uniquename: undefined }];
      }
      if (e === 'appmodulecomponent') return [{ objectid: SELF_SITEMAP_ID, componenttype: 62 }];
      if (e === 'sitemap') {
        if (/sitemapnameunique eq/.test(filter)) return [{ sitemapid: 'sm-1' }];
        return [{ sitemapxml: EMPTY_SITEMAP_XML }];
      }
      if (e === 'solution') return [];
      if (e === 'webresource') { if (/_pagemanifest'/.test(filter)) return manifestB64 ? [{ webresourceid: 'wr-m', content: manifestB64 }] : []; return []; }
      if (e === 'uxagentproject') return [...genpage.pages.values()].filter((p) => filter.includes(p.id)).map((p) => ({ uxagentprojectid: p.id, name: p.name }));
      if (e === 'systemform') return [];
      if (e === 'savedquery') return [{ savedqueryid: 'defview-x', isdefault: true }];
      // The organization's base language: the build resolves it before any label is written and refuses when none is reported.
      if (e === 'organization') return [{ languagecode: 1033 }];
      return [{ publisherid: 'pub-1' }];
    },
    findArtifact: async () => null,
    fetchArtifact: async (t, id) => { if (!store[`${t}:${id}`]) store[`${t}:${id}`] = { id, siteMap: { areas: [] } }; return store[`${t}:${id}`]; },
    createPublisher: async () => ({ id: 'pub-new' }), createSolution: async () => ({ id: 'sol-1' }),
    findTables: async () => [], findColumns: async () => [],
    fetchEntityMetadata: async (l) => ({ logicalName: l, entitySetName: `${l}s`, attributes: [], relationships: [] }),
    createTable: async (o) => ({ logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s`, metadataId: 't' }),
    createColumn: async (e, o) => ({ logicalName: o.schemaName.toLowerCase(), metadataId: 'c' }),
    createRelationship: async (o) => ({ schemaName: o.schemaName }),
    createWebResource: async (o) => { calls.push({ name: 'createWebResource', args: [o] }); if (/_pagemanifest$/.test(o.name)) manifestB64 = Buffer.from(o.content, 'utf8').toString('base64'); return { id: 'wr-m', name: o.name }; },
    updateWebResource: async (id, o) => { calls.push({ name: 'updateWebResource', args: [id, o] }); manifestB64 = Buffer.from(o.content, 'utf8').toString('base64'); return {}; },
    enrichDefaultViews: async () => ({ updated: [] }),
    createArtifact: (t, def) => { const id = `${t}-1`; store[`${t}:${id}`] = Object.assign({ id }, def); return JSON.parse(JSON.stringify(store[`${t}:${id}`])); },
    getArtifact: async (t, id) => { await Promise.resolve(); return store[`${t}:${id}`] || { id }; },
    addElement: async () => { await Promise.resolve(); return {}; }, updateElement: async (t, id, ptr, patch) => { await Promise.resolve(); calls.push({ name: 'updateElement', args: [t, id, ptr, patch] }); },
    removeElement: async () => { await Promise.resolve(); return {}; },
    pushArtifact: async (t, id) => ({ type: t, id, saved: true, shipped: false, publish: { kind: 'notRequested' } }),
    addSolutionComponent: async () => {}, publishArtifact: async (type, id) => ({ type, id, shipped: true, publish: { kind: 'verified' } }),
    // The shared-page scan's one read of the apps that were never published: the app is the only one, and it is published. And the page table's solution component type,
    // which the pages phase reads to add the pages to the spec's solution (helpers/page-component-type.js).
    dataverse: { get: withPageType(async (url) => (url.startsWith('/appmodules/') ? { status: 200, body: { value: [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, componentstate: 0 }] } } : { status: 404, body: null })) },
  };
  // The page backend. EXISTENCE reflects the pages a create added (env-wide). The id is fixed per name, so a restart can be told from a duplicate, and every
  // write joins the shared `calls` sequence the ordering tests read.
  const genpage = fakeGenpage({
    newId: (a) => (a.name === 'Detail' ? DETAIL_ID : OVERVIEW_ID),
    onCreate: (a) => { calls.push({ name: 'upload', args: [a.name] }); },
    onUpdate: (id, a) => { calls.push({ name: 'upload', args: [a.name] }); },
  });
  // The writes the backend received: a create has no requested id.
  const uploads = () => genpage.calls
    .filter((c) => c.method === 'create' || c.method === 'update')
    .map((c) => (c.method === 'create' ? { name: c.args[0].name, requestedId: undefined } : { name: c.args[1].name, requestedId: c.args[0] }));
  return { sdk, genpage, uploads, calls };
}

const NAV = (key) => `Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_${key}", data: {} });`;

// Overview → Detail. Detail (the nav target) is created FIRST in create-absent-first, so the "first create"
// is Detail; Overview is created (or updated) in upload-once.
function twoPageApp() {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-order-'));
  fs.writeFileSync(path.join(appDir, 'overview.tsx'), `export default function O(){ ${NAV('detail')} return null; }`, 'utf8');
  fs.writeFileSync(path.join(appDir, 'detail.tsx'), 'export default function D(){ return null; }', 'utf8');
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'PgOrd', displayName: 'Pg', publisherPrefix: 'contoso' }, app: { name: 'Order App' },
    entities: [{ schemaName: 'contoso_item', displayName: 'Item', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    pages: [
      { key: 'overview', name: 'Overview', navigatesTo: [{ targetKey: 'detail' }], source: { kind: 'tsx', codeFile: 'overview.tsx' } },
      { key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'detail.tsx' } },
    ],
    // A new app is created with its navigation minus the pages, and Dataverse refuses a navigation with nothing left
    // (engine/contract/app-navigation.js), so the app has an entry that is not a page beside its pages.
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'overview', title: 'Overview' }, { page: 'detail', title: 'Detail' }, { entity: 'contoso_item', title: 'Items' }] }] }] },
  };
  return { appDir, spec };
}
const PHASES = ['solution', 'data-model', 'app-shell', 'pages'];

test('SEQUENCE: uploads → per-create manifest persist → sitemap finalize; no manifest write after finalize', async () => {
  const { appDir, spec } = twoPageApp();
  try {
    const h = harness();
    await runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, genpage: h.genpage, phases: PHASES });
    const idxs = (pred) => h.calls.map((c, i) => (pred(c) ? i : -1)).filter((i) => i >= 0);
    const uploadIdxs = idxs((c) => c.name === 'upload');
    const manifestIdxs = idxs((c) => (c.name === 'createWebResource' && /_pagemanifest$/.test(c.args[0].name)) || c.name === 'updateWebResource');
    const finalizeIdx = h.calls.findIndex((c) => c.name === 'updateElement' && c.args[2] === '/siteMap');
    assert.ok(uploadIdxs.length >= 2 && manifestIdxs.length >= 1 && finalizeIdx >= 0);
    assert.ok(Math.min(...manifestIdxs) > Math.min(...uploadIdxs), 'the first manifest persist follows the first upload (persist-after-each-create)');
    assert.ok(manifestIdxs.every((i) => i < finalizeIdx), 'every manifest write precedes the sitemap finalize (the commit point)');
    assert.ok(uploadIdxs.every((i) => i < finalizeIdx), 'every upload precedes the finalize');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('RESTART-CONVERGENCE: a halt directly after the FIRST page CREATE re-runs with NO duplicate create', async () => {
  const { appDir, spec } = twoPageApp();
  const workspaceDir = path.join(appDir, '.maker-workspace');
  try {
    const h = harness();
    let n = 0;
    const realCreate = h.genpage.create;
    h.genpage.create = async (o) => { n += 1; if (n === 2) throw new Error('crash directly after the first page create'); return realCreate(o); };
    await assert.rejects(runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, workspaceDir, genpage: h.genpage, phases: PHASES }));
    const created1 = h.uploads().filter((u) => !u.requestedId);
    assert.strictEqual(created1.length, 1, 'exactly ONE create landed before the crash; the manifest was persisted right after it');
    const firstName = created1[0].name; // 'Detail' (the absent nav target minted first)
    // Re-run the FULL build. The local creation receipt and manifest bind the created page -> it is only
    // UPDATEd this run, and the un-created page is created once. No duplicate of the first page.
    h.genpage.create = realCreate;
    const before = h.uploads().length;
    await runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, workspaceDir, genpage: h.genpage, phases: PHASES });
    const run2 = h.uploads().slice(before);
    assert.ok(run2.filter((u) => u.name === firstName).every((u) => !!u.requestedId), 'the already-created page is only UPDATEd in run 2 (seeded from the persisted manifest + enumeration)');
    assert.strictEqual([...h.genpage.pages.values()].filter((p) => p.name === firstName).length, 1, 'the first page exists exactly once — no duplicate');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('FAILURE-ORDER: an upload failure before the finalize leaves the sitemap unwritten', async () => {
  const { appDir, spec } = twoPageApp();
  try {
    const h = harness();
    const realCreate = h.genpage.create;
    h.genpage.create = async (o) => { if (o.name === 'Overview') throw new Error('the page could not be written'); return realCreate(o); };
    await assert.rejects(runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, genpage: h.genpage, phases: PHASES }));
    assert.ok(!h.calls.some((c) => c.name === 'updateElement' && c.args[2] === '/siteMap'), 'the sitemap is NOT finalized when an upload fails before the commit point');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('CONCURRENCY: a second build HALTs (pages-locked) while a FRESH app-scoped lock is held', async () => {
  const { appDir, spec } = twoPageApp();
  try {
    const wsDir = path.join(appDir, '.maker-workspace');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, `pages-${appUniqueName(spec).replace(/[^A-Za-z0-9_-]/g, '_')}.lock`), JSON.stringify({ pid: 999999, at: Date.now() }));
    const h = harness();
    await assert.rejects(
      runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, genpage: h.genpage, phases: PHASES }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-locked'
    );
    assert.strictEqual(h.uploads().length, 0, 'no page uploaded while the lease is held by another build');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A build that was KILLED while it held the lock (a real process, ended with SIGKILL) leaves the lock behind. The next build releases it itself and says so;
// while the build that took it is still running, the lock holds and nothing is written. (The unit tests of the lock are in pages-lock-dead-owner.test.js.)
test('CONCURRENCY: the lock a KILLED build left is released by the next build, which warns, goes on and releases it again — while a RUNNING build\'s lock still HALTs it', async (t) => {
  const { appDir, spec } = twoPageApp();
  try {
    const wsDir = path.join(appDir, '.maker-workspace');
    const lockPath = path.join(wsDir, `pages-${appUniqueName(spec).replace(/[^A-Za-z0-9_-]/g, '_')}.lock`);
    const holder = startTarget(t, ['lock', wsDir, appUniqueName(spec)]);
    await holder.waitFor(/^held$/);

    const blocked = harness();
    await assert.rejects(
      runSdkBuild(spec, { sdk: blocked.sdk, apply: true, env: 'https://x', appDir, genpage: blocked.genpage, phases: PHASES }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-locked'
    );
    assert.strictEqual(blocked.uploads().length, 0, 'nothing was written while the build that holds the lock is running');

    assert.deepStrictEqual(await holder.kill({ waitForPid: false }), { code: null, signal: 'SIGKILL' });
    assert.ok(fs.existsSync(lockPath), 'the killed build\'s lock is still there');
    const { gone, files } = pinDeadLeases(wsDir, holder.pid);
    assert.equal(files.length, 2, 'the killed build owned both page locks');
    assert.ok(files.includes(lockPath));
    const warnings = [];
    const h = harness();
    const result = await runSdkBuild(spec, { sdk: h.sdk, apply: true, env: 'https://x', appDir, genpage: h.genpage, phases: PHASES, warn: (m) => warnings.push(m) });
    assert.deepStrictEqual(Object.keys(result.created.pages).sort(), ['detail', 'overview'], 'the build went on and made both pages');
    const released = warnings.filter((w) => /released the pages lock/.test(w));
    assert.strictEqual(released.length, 1, `one warning that says so: ${JSON.stringify(warnings)}`);
    assert.ok(released[0].includes(`pid ${gone}`), released[0]);
    assert.ok(!fs.existsSync(lockPath), 'and the build that took it over released it when it finished');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// Direct unit tests of the DESCOPED advisory lease: the DESCOPED advisory lease
// NEVER steals from a build that may still be running and NEVER age-reclaims — a held lock HALTs a second acquire (manual
// delete required) unless its owner is provably gone (pages-lock-dead-owner.test.js); release is owner-checked.
// Correctness rests on the convergence spine, not the lock.
test('LEASE: a FRESH lock HALTs a second acquire (never steals); release then allows re-acquire', () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-'));
  try {
    const now = () => 1000;
    const a = acquireAppPagesLease(wsDir, 'app', { now });
    assert.throws(() => acquireAppPagesLease(wsDir, 'app', { now }), (e) => e && e.code === 'pages-locked');
    a.release();
    const b = acquireAppPagesLease(wsDir, 'app', { now });
    b.release();
  } finally { fs.rmSync(wsDir, { recursive: true, force: true }); }
});

test('LEASE: a held lock is NEVER auto-reclaimed by age — a much-later acquire still HALTs (manual delete required)', () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-'));
  try {
    acquireAppPagesLease(wsDir, 'app', { now: () => 0 }); // held at t=0, never released
    assert.throws(() => acquireAppPagesLease(wsDir, 'app', { now: () => 100000000 }), (e) => e && e.code === 'pages-locked', 'no age-reclaim: an old lock still HALTs; correctness rests on the convergence spine, not the lock');
  } finally { fs.rmSync(wsDir, { recursive: true, force: true }); }
});

test('LEASE: release is owner-checked — it does NOT remove a lock a different pid now holds', () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-'));
  try {
    const lease = acquireAppPagesLease(wsDir, 'app', { now: () => 0 });
    const lockPath = path.join(wsDir, 'pages-app.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid + 1, at: Date.now() })); // another build took over
    lease.release();
    assert.ok(fs.existsSync(lockPath), 'release did not delete a lock now owned by a different pid');
  } finally { fs.rmSync(wsDir, { recursive: true, force: true }); }
});
