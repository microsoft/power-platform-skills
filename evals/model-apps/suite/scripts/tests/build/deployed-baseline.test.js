'use strict'; // @test area=build layer=unit kind=behaviour
// host/deployed-baseline.js: the last-applied/downloaded spec is a sitemap baseline ONLY for the app and
// environment it describes (AB#6726727).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { baselinePath, confinedReader, deployedIdsFor, writeBaseline, readBaseline, baselineForBuild } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { chromeByTargetKey } = require('../../../../../../plugins/model-apps/engine/features/app/sitemap-merge.js');
const { recordedContentSha } = require('../../../../../../plugins/model-apps/scripts/host/content-hash.js');

const ENV = 'https://contoso.crm.dynamics.com';
const spec = () => ({ solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A', uniqueName: 'new_a' }, pages: [{ key: 'home', name: 'Home', source: { kind: 'tsx', codeFile: 'pages/home.tsx' } }] });

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-'));

test('a baseline is returned only for the app and environment it was written for', () => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    fs.mkdirSync(path.join(dir, 'pages'));
    fs.writeFileSync(path.join(dir, 'pages', 'home.tsx'), 'export default () => null;');
    writeBaseline(ws, spec(), { appDir: dir, environment: ENV, appUniqueName: 'new_a' });
    const got = readBaseline(ws, { environment: ENV, appUniqueName: 'NEW_A' });
    assert.ok(got, 'same app (unique names are case-insensitive) and environment');
    assert.strictEqual(got.app.uniqueName, 'new_a');
    assert.match(got.pages[0].__contentSha, /^[0-9a-f]{64}$/, 'annotated like a build-written snapshot, so the dry-run diff does not over-report');
    assert.strictEqual(readBaseline(ws, { environment: 'https://fabrikam.crm.dynamics.com', appUniqueName: 'new_a' }), null, 'another environment');
    assert.strictEqual(readBaseline(ws, { environment: ENV, appUniqueName: 'new_b' }), null, 'another app');
    assert.strictEqual(readBaseline(ws, { environment: null, appUniqueName: 'new_a' }), null, 'an environment that could not be identified');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A plain write cut short by a crash or a full disk left a truncated file, which reads as no baseline — and
// without one the spec wins over every nav change made in the designer. The baseline is written atomically
// (writeFileAtomic, apply-snapshot-store.js), so a write that fails leaves the previous one, still readable.
test('a baseline write that fails leaves the previous baseline readable, and no temp file', (t) => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    const identity = { appDir: dir, environment: ENV, appUniqueName: 'new_a' };
    writeBaseline(ws, spec(), identity);
    const before = fs.readFileSync(baselinePath(ws), 'utf8');
    const next = { ...spec(), app: { name: 'Renamed', uniqueName: 'new_a' } };
    for (const step of ['fsyncSync', 'renameSync']) {
      const mock = t.mock.method(fs, step, () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); });
      assert.throws(() => writeBaseline(ws, next, identity), { code: 'ENOSPC' }, step);
      mock.mock.restore();
      assert.strictEqual(fs.readFileSync(baselinePath(ws), 'utf8'), before, `${step}: the previous baseline is untouched`);
      assert.strictEqual(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }).app.name, 'A', step);
      assert.deepStrictEqual(fs.readdirSync(ws), ['last-applied.json'], `${step}: no temp is left`);
    }
    writeBaseline(ws, next, identity);
    assert.strictEqual(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }).app.name, 'Renamed');
    assert.deepStrictEqual(fs.readdirSync(ws), ['last-applied.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a snapshot with no stamps, or one that cannot be read, is not a baseline', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(baselinePath(dir), JSON.stringify(spec()));
    assert.strictEqual(readBaseline(dir, { environment: ENV, appUniqueName: 'new_a' }), null, 'written before the stamps existed');
    fs.writeFileSync(baselinePath(dir), '{ not json');
    assert.strictEqual(readBaseline(dir, { environment: ENV, appUniqueName: 'new_a' }), null);
    fs.writeFileSync(baselinePath(dir), '[]');
    assert.strictEqual(readBaseline(dir, { environment: ENV, appUniqueName: 'new_a' }), null);
    assert.strictEqual(readBaseline(path.join(dir, 'missing'), { environment: ENV, appUniqueName: 'new_a' }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the content reader stays inside the app folder', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'in.txt'), 'x');
    const read = confinedReader(dir);
    assert.strictEqual(String(read('in.txt')), 'x');
    assert.strictEqual(read('../outside.txt'), null);
    assert.strictEqual(read(path.resolve(dir, '..', 'x.txt')), null);
    assert.strictEqual(read('missing.txt'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// AB#6726727: the sitemap baseline lines nav entries up by the ids a dashboard and page have in THIS
// environment. A spec downloaded from another one keeps that one's ids, so an apply records what IT
// resolved, and a download what it read.
const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'bbbbbbbb-0000-0000-0000-000000000002';
const F = 'ffffffff-0000-0000-0000-00000000000f';
const withIds = () => ({ ...spec(), dashboards: [{ name: 'Ops', dashboardId: F }, { name: 'Sales' }], pages: [{ key: 'home', name: 'Home', pageId: F, source: { kind: 'tsx', codeFile: 'pages/home.tsx' } }, { key: 'about', name: 'About' }] });

test('an apply records the ids it resolved, then the prior baseline\u2019s, and never the spec\u2019s own', () => {
  const ids = deployedIdsFor(withIds(), {
    created: { dashboards: { Ops: A }, pages: { home: B } },
    previous: { __deployedIds: { dashboards: { Sales: B, Ops: F }, pages: { about: A } } },
  });
  assert.deepStrictEqual(ids, { dashboards: { Ops: A, Sales: B }, pages: { home: B, about: A } });
  // Nothing resolved it and no prior baseline had it: left out, for the next build to resolve.
  assert.deepStrictEqual(deployedIdsFor(withIds(), {}), { dashboards: {}, pages: {} });
});

test('a download records the ids it read from the environment', () => {
  assert.deepStrictEqual(deployedIdsFor(withIds(), { fromSpec: true }), { dashboards: { Ops: F }, pages: { home: F } });
});

test('a name that is also an Object.prototype member is recorded as data, not as the prototype', () => {
  const s = { dashboards: [{ name: '__proto__' }, { name: 'constructor' }] };
  const ids = deployedIdsFor(s, { created: { dashboards: JSON.parse(`{"__proto__":"${A}"}`) } });
  assert.deepStrictEqual(Object.keys(ids.dashboards), ['__proto__']);
  assert.strictEqual(Object.getPrototypeOf(ids.dashboards), Object.prototype);
  assert.strictEqual(JSON.parse(JSON.stringify(ids)).dashboards.__proto__, A);
});

test('the baseline is written with its deployed ids and read back as schemaVersion 2', () => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    // A legacy (v1) download: the page is referenced from the nav by NAME, and has no key yet.
    const legacy = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A', uniqueName: 'new_a' },
      pages: [{ name: 'Home Page', pageId: A, codeFile: 'pages/home.tsx' }],
      appShell: { areas: [{ label: 'M', groups: [{ label: 'G', subAreas: [{ page: 'Home Page', title: 'Home' }] }] }] } };
    writeBaseline(ws, legacy, { appDir: dir, environment: ENV, appUniqueName: 'new_a', fromSpec: true });
    const got = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    const key = got.pages[0].key;
    assert.ok(key, 'migrated: the page has a key');
    assert.strictEqual(got.appShell.areas[0].groups[0].subAreas[0].page, key, 'and the nav references it by that key');
    assert.deepStrictEqual(got.__deployedIds, { dashboards: {}, pages: { [key]: A } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// readBaseline runs on EVERY build in a folder that has a baseline, so one the migrator cannot read must
// degrade to "no baseline" (the build then reports each nav change it makes) — never throw out of the
// build. The migrator is defensive enough that parsed JSON cannot make it throw, so the module is loaded
// here against one that does.
test('a baseline the migrator cannot read is no baseline, not a crash', () => {
  const dir = tmp();
  const modPath = require.resolve('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
  // The pure logic takes its migrator from the engine's own app-spec contract (host/app-spec.js re-exports that one), so that is the module stubbed.
  const specPath = require.resolve('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
  // The module's logic is state/deployed-baseline.js (the lib file binds it to Node's ports), so that is the module reloaded too.
  const purePath = require.resolve('../../../../../../plugins/model-apps/engine/state/deployed-baseline.js');
  const saved = { mod: require.cache[modPath], pure: require.cache[purePath], spec: require.cache[specPath] };
  try {
    const ws = path.join(dir, '.maker-workspace');
    writeBaseline(ws, { ...spec(), pages: [] }, { appDir: dir, environment: ENV, appUniqueName: 'new_a' });
    assert.ok(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }), 'readable with the real migrator');
    delete require.cache[modPath];
    delete require.cache[purePath];
    require.cache[specPath] = { ...saved.spec, exports: { ...saved.spec.exports, migrateAppSpec: () => { throw new Error('unreadable'); } } };
    const fresh = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
    assert.strictEqual(fresh.readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }), null);
  } finally {
    require.cache[specPath] = saved.spec;
    if (saved.mod) require.cache[modPath] = saved.mod; else delete require.cache[modPath];
    if (saved.pure) require.cache[purePath] = saved.pure; else delete require.cache[purePath];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A page's `__contentSha` is the source an apply SENT, and the build's Griffel check judges the next source against it (sdk-build.js griffelStanding). So it must describe what the apply
// looked at — not the file as it is when the baseline is written, which a maker can have saved over while the build ran (the baseline is written when the build ends).
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
const twoPages = () => ({ ...spec(), pages: [
  { key: 'home', name: 'Home', source: { kind: 'tsx', codeFile: 'pages/home.tsx' } },
  { key: 'about', name: 'About', source: { kind: 'tsx', codeFile: 'pages/about.tsx' } },
  { key: 'idea', name: 'Idea', source: { kind: 'intent' } },
] });
function twoPageFolder(dir, home, about) {
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pages', 'home.tsx'), home);
  fs.writeFileSync(path.join(dir, 'pages', 'about.tsx'), about);
}
const shaOf = (baseline, key) => baseline.pages.find((p) => p.key === key).__contentSha;

test('a page the apply sent is recorded as the source it sent, not as the file is when the baseline is written', () => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    const identity = { appDir: dir, environment: ENV, appUniqueName: 'new_a' };
    twoPageFolder(dir, 'export default () => "home as sent";', 'export default () => "about as sent";');
    const sent = { home: sha256('export default () => "home as sent";'), about: sha256('export default () => "about as sent";') };
    // The maker saves both pages while the build runs; the baseline is written afterwards.
    twoPageFolder(dir, 'export default () => "home saved during the build";', 'export default () => "about saved during the build";');
    writeBaseline(ws, twoPages(), { ...identity, created: { pageSourceShas: sent, pages: { home: A, about: B } } });
    const recorded = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    assert.strictEqual(shaOf(recorded, 'home'), sent.home, 'the record is the source that was sent');
    assert.strictEqual(shaOf(recorded, 'about'), sent.about);
    assert.ok(!('__contentSha' in recorded.pages.find((p) => p.key === 'idea')), 'an intent page has no source to record');
    // Without a measurement — a download, whose files ARE the deployed state, or a caller that measured nothing — the files are hashed as they are.
    writeBaseline(ws, twoPages(), { ...identity, fromSpec: true });
    const hashed = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    assert.strictEqual(shaOf(hashed, 'home'), sha256('export default () => "home saved during the build";'));
    writeBaseline(ws, twoPages(), { ...identity, created: { pages: { home: A } } });
    assert.strictEqual(shaOf(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }), 'about'), sha256('export default () => "about saved during the build";'), 'a result with no pageSourceShas is hashed from the files too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A changed-only run sends only the pages it selects. A page it did not send keeps the record it had — what was last sent is still what is deployed — and, with no earlier record to keep,
// falls back to the file as it is (as before; no record at all would be no stricter: the next build reads it as "unrecorded" and goes on with a warning).
test('a page the apply did not send keeps the record it had, and without one is recorded as the file is', () => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    const identity = { appDir: dir, environment: ENV, appUniqueName: 'new_a' };
    twoPageFolder(dir, 'export default () => "home v1";', 'export default () => "about v1";');
    writeBaseline(ws, twoPages(), identity);
    const earlier = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    twoPageFolder(dir, 'export default () => "home v2, sent";', 'export default () => "about v2, saved but never sent";');
    const sentHome = sha256('export default () => "home v2, sent";');
    writeBaseline(ws, twoPages(), { ...identity, created: { pageSourceShas: { home: sentHome } }, previous: earlier });
    const after = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    assert.strictEqual(shaOf(after, 'home'), sentHome, 'the page that was sent: what was sent');
    assert.strictEqual(shaOf(after, 'about'), sha256('export default () => "about v1";'), 'the page that was not: the record it had, whatever the file says now');
    writeBaseline(ws, twoPages(), { ...identity, created: { pageSourceShas: { home: sentHome } } });
    assert.strictEqual(shaOf(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }), 'about'), sha256('export default () => "about v2, saved but never sent";'), 'with no earlier record: the file as it is');
    // A record that was not a hash is not carried over as one: the file as it is.
    const damaged = { ...earlier, pages: earlier.pages.map((p) => (p.key === 'about' ? { ...p, __contentSha: 42 } : p)) };
    writeBaseline(ws, twoPages(), { ...identity, created: { pageSourceShas: { home: sentHome } }, previous: damaged });
    assert.strictEqual(shaOf(readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' }), 'about'), sha256('export default () => "about v2, saved but never sent";'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the build holds only what it reads of a baseline: each reader answers as it does from the whole one, and the next baseline is the same file', () => {
  const dir = tmp();
  try {
    const ws = path.join(dir, '.maker-workspace');
    fs.mkdirSync(path.join(dir, 'pages'));
    fs.writeFileSync(path.join(dir, 'pages', 'home.tsx'), 'export default () => null;');
    const deployed = {
      ...spec(),
      appShell: { areas: [{ title: 'Main', groups: [{ title: 'Work', subAreas: [{ page: 'home', title: 'Home', icon: 'home.svg' }, { entity: 'new_project', title: 'Projects' }] }] }] },
      entities: [{ schemaName: 'new_Project', description: 'Track work', primaryAttribute: { schemaName: 'new_Name', displayName: 'Name', maxLength: 120 }, columns: [{ schemaName: 'new_Code', type: 'Text', displayName: { 1033: 'Code', 1036: 'Code FR' } }] }],
      sampleData: { new_project: Array.from({ length: 50 }, (_, i) => ({ new_name: `P${i}` })) },
      webResources: [{ name: 'new_script.js', type: 'js', content: '/* long */' }],
      forms: [{ entity: 'new_project', name: 'Project', layout: { tabs: [{ name: 'long' }] }, description: 'The record.' }],
    };
    writeBaseline(ws, deployed, { appDir: dir, environment: ENV, appUniqueName: 'new_a', created: { pages: { home: 'p-1' } } });
    const whole = readBaseline(ws, { environment: ENV, appUniqueName: 'new_a' });
    assert.ok(whole && whole.sampleData && whole.webResources, 'the snapshot itself still records the whole spec');
    const held = baselineForBuild(whole);
    assert.deepStrictEqual(Object.keys(held).sort(), ['__deployedIds', 'appShell', 'forms', 'pages', 'schemaText']);
    assert.deepStrictEqual(held.schemaText, { new_project: { description: 'Track work', columns: { new_name: 'Name', new_code: { 1033: 'Code', 1036: 'Code FR' } } } });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(held.forms)), [{ entity: 'new_project', name: 'Project', description: 'The record.' }], 'what names a form and its text, never its layout');
    // Of the tables, only what names one whose entry has no title: a build called the entry so.
    const two = [{ ...whole.entities[0], displayName: 'Project', pluralName: 'Running work' }, { schemaName: 'new_Task', pluralName: 'Tasks', columns: [{ schemaName: 'new_Long' }] }];
    const bare = { ...whole, languageCode: 1033, entities: two, appShell: { areas: [{ groups: [{ subAreas: [{ entity: 'new_project', title: ' ' }, { entity: 'new_task', title: 'To do' }, { page: 'home' }] }] }] } };
    assert.deepStrictEqual(JSON.parse(JSON.stringify(baselineForBuild(bare).entities)), [{ schemaName: 'new_Project', displayName: 'Project', pluralName: 'Running work' }]);
    assert.strictEqual(held.pages, whole.pages, 'the same objects, not copies');
    assert.deepStrictEqual([...chromeByTargetKey(held, {})], [...chromeByTargetKey(whole, {})]);
    assert.ok(chromeByTargetKey(held, {}).size > 0, 'the chrome is found through the recorded page id');
    assert.strictEqual(recordedContentSha(held, 'home'), recordedContentSha(whole, 'home'));
    assert.match(recordedContentSha(held, 'home'), /^[0-9a-f]{64}$/);
    assert.deepStrictEqual(deployedIdsFor(deployed, { previous: held }), deployedIdsFor(deployed, { previous: whole }));
    // The baseline an apply writes takes from the previous one only its ids and page hashes, so it is the same bytes either way.
    const next = (previous) => {
      writeBaseline(ws, deployed, { appDir: dir, environment: ENV, appUniqueName: 'new_a', created: { pageSourceShas: {} }, previous });
      return fs.readFileSync(baselinePath(ws), 'utf8');
    };
    assert.strictEqual(next(held), next(whole));
    assert.strictEqual(baselineForBuild(null), null, 'no baseline stays none');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
