'use strict'; // @test area=architecture layer=entry kind=guard
// The one-route list (architecture-baselines/one-route.json, measured by helpers/one-route.js): what is left of the old build route
// and of the constructions beside the engine's, held at today's truth so it can only shrink, and the read / write table of the
// transport-only entry scripts. When the old route is gone, its groups are empty and this stays as the rule that keeps them so.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { tokenize } = require('./helpers/architecture.js');
const fold = require('./helpers/fold-switch.js');
const { measureOneRoute, readOneRoute, compareOneRoute, GONE, NO_OWN_CONSTRUCTION } = require('./helpers/one-route.js');

test('the one-route list matches the code and the recordings: nothing new, and nothing gone that the list still names', () => {
  const { worse, stale } = compareOneRoute(measureOneRoute(), readOneRoute());
  assert.deepEqual(worse, [], `got worse:\n${worse.join('\n')}`);
  // While the fold is in progress (helpers/fold-switch.js) a gain passes until the integrator takes it out; worse always fails.
  if (!fold.relaxed()) assert.deepEqual(stale, [], `got better; take these out of scripts/tests/architecture-baselines/one-route.json by hand:\n${stale.join('\n')}`);
});

test('while relaxed, a site a split carries into a product it recorded passes; a new site, one that grew, or one in a file the split did not record still fails', () => {
  // The unit's record: { "splits": { "scripts/lib/a.js": ["scripts/lib/state/a.js"] } }, read by fold.readSplits() as below.
  const splits = new Map([['scripts/lib/a.js', 'scripts/lib/a.js'], ['scripts/lib/state/a.js', 'scripts/lib/a.js']]);
  const baseline = { groups: { construction: { 'scripts/lib/a.js createMakerSdk': 2 } }, transportOnly: {} };
  const split = { groups: { construction: { 'scripts/lib/state/a.js createMakerSdk': 2 } }, transportOnly: {} };
  const grew = { groups: { construction: { 'scripts/lib/state/a.js createMakerSdk': 3 } }, transportOnly: {} };
  const other = { groups: { construction: { 'scripts/lib/a.js createMakerSdk': 2, 'scripts/lib/b.js createMakerSdk': 1 } }, transportOnly: {} };
  assert.deepEqual(compareOneRoute(split, baseline, undefined, { relaxed: true, splits }).worse, []);
  assert.deepEqual(compareOneRoute(split, baseline, undefined, { relaxed: false }).worse, ['construction › scripts/lib/state/a.js createMakerSdk: 2 (new)']);
  assert.deepEqual(compareOneRoute(grew, baseline, undefined, { relaxed: true, splits }).worse, ['construction › scripts/lib/state/a.js createMakerSdk: 3 (new)']);
  assert.deepEqual(compareOneRoute(other, baseline, undefined, { relaxed: true, splits }).worse, ['construction › scripts/lib/b.js createMakerSdk: 1 (new)']);
  // A drop in the split's source never pays for a site in a file the split did not record.
  const stranger = { groups: { construction: { 'scripts/lib/b.js createMakerSdk': 2 } }, transportOnly: {} };
  assert.deepEqual(compareOneRoute(stranger, baseline, undefined, { relaxed: true, splits }).worse, ['construction › scripts/lib/b.js createMakerSdk: 2 (new)']);
});

test('the read / write table lists every transport-only entry script once, a writer with the line that writes', () => {
  const { transportOnly } = readOneRoute();
  const rows = Object.entries(transportOnly);
  assert.ok(rows.length > 0);
  for (const [rel, row] of rows) {
    assert.ok(row.mode === 'R' || row.mode === 'W', rel);
    assert.equal(row.mode === 'W', typeof row.site === 'string' && row.site.length > 0, `${rel}: a writer, and only a writer, cites its write site`);
  }
});

// A plugin-shaped folder holding one of each thing the list counts, so the scanner is shown to see each.
function shapedPlugin() {
  const root = makeTempDir('one-route-');
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write('scripts/host/node-transport.js', 'module.exports = {};\n');
  write('scripts/host/ambient-build-host.js', 'module.exports = { ambientBuildHost: {} };\n');
  write('scripts/host/engine-build-host.js', 'module.exports = { engineBuildHost: {} };\n');
  write('scripts/tests/seam-user.test.js', "useOldRouteSeam('a reason'); // useOldRouteSeam in a comment is not a use\n");
  // A way onto the seam that skips its opt-in: one of its exports taken directly, or its preload or host named as a path to run.
  write('scripts/tests/direct-export.test.js', 'const seam = require(SEAM);\nseam.seamBuildHostOf({});\nseam.makeAmbientBuild();\n');
  write('scripts/tests/path-only.test.js', "spawn(process.execPath, ['--require', path.join(__dirname, 'helpers', 'old-route-seam-preload.js')]);\n");
  write('scripts/tests/helpers/old-route-seam.js', 'function useOldRouteSeam() {}\nmodule.exports = { useOldRouteSeam };\n');
  write('scripts/lib/sdk-build.js', 'function runSdkBuild() {}\nmodule.exports = { runSdkBuild };\n');
  write('scripts/reader.js', "require('./host/node-transport.js');\n");
  write('scripts/old.js', [
    "const { ambientBuildHost } = require('./host/ambient-build-host.js'); const { engineBuildHost } = require('./host/engine-build-host.js');",
    "const own = deps.route === 'engine' || host.testSeam ? seamEdges() : null;",
    "// selectBuildHost in a comment is not a use, nor is 'createMakerSdk(' in a string.",
    "const pick = selectBuildHost({ route: 'ambient' });",
    "const sdk = createMakerSdk({}); function createAzHttpClient() {}",
    "const { runSdkBuild } = require('./lib/sdk-build.js'); buildModelApp(spec, sdk);",
    '',
  ].join('\n'));
  return root;
}

test('the scanner counts names in code (not in comments or strings), constructions (not definitions), callers and importers', () => {
  const { groups, transportOnly } = measureOneRoute(shapedPlugin());
  assert.deepEqual(groups.oldRouteNames, {
    'scripts/host/ambient-build-host.js ambientBuildHost': 1,
    'scripts/old.js ambientBuildHost': 1,
    'scripts/old.js ambient-build-host': 1,
    'scripts/old.js selectBuildHost': 1,
    "scripts/old.js route: 'ambient'": 1,
    'scripts/old.js deps.route': 1,
  });
  assert.deepEqual(groups.testSeam, { 'scripts/old.js testSeam': 1, 'scripts/old.js seamEdges': 1 });
  assert.deepEqual(groups.seamUsers, { 'scripts/tests/seam-user.test.js': 1, 'scripts/tests/direct-export.test.js': 2, 'scripts/tests/path-only.test.js': 1 });
  assert.deepEqual(groups.construction, { 'scripts/old.js createMakerSdk': 1 });
  assert.deepEqual(groups.bodyEntry, { 'scripts/old.js runSdkBuild': 1, 'scripts/old.js buildModelApp(': 1 });
  assert.deepEqual(groups.hostImporters, { 'scripts/host/engine-build-host.js <- scripts/old.js': 1 });
  assert.deepEqual(transportOnly, { 'scripts/reader.js': { reachesWriteRoot: false } });
});

test('a planted regression fails the list: a new name, a higher count, an unlisted script, a reader turned writer, a lost write site', () => {
  const baseline = readOneRoute();
  const measured = measureOneRoute();
  const plant = (change) => { const m = structuredClone(measured); const b = structuredClone(baseline); change(m, b); return compareOneRoute(m, b); };
  const [writer] = Object.keys(baseline.transportOnly).filter((rel) => baseline.transportOnly[rel].mode === 'W');
  const [reader] = Object.keys(baseline.transportOnly).filter((rel) => baseline.transportOnly[rel].mode === 'R');
  const cases = [
    [(m) => { m.groups.construction['scripts/apps.js createMakerSdk'] = 1; }, /construction › scripts\/apps\.js createMakerSdk: 1 \(new\)/],
    [(m) => { m.groups.oldRouteNames['scripts/lib/somewhere.js selectBuildHost'] = 1; }, /oldRouteNames › scripts\/lib\/somewhere\.js selectBuildHost: 1 /],
    [(m) => { m.groups.testSeam['scripts/build-model-app.js testSeam'] = 99; }, /testSeam › scripts\/build-model-app\.js testSeam: (\d+ -> 99|99 \(new\))/],
    [(m) => { m.groups.seamUsers['scripts/tests/new-seam-user.test.js'] = 1; }, /seamUsers › scripts\/tests\/new-seam-user\.test\.js: 1 \(new\)/],
    [(m) => { m.groups.ambientRecordings.build = 1; }, /ambientRecordings › build: 1 \(no recording is replayed on the old route any more\)/],
    [(m) => { m.transportOnly['scripts/new-writer.js'] = { reachesWriteRoot: false }; }, /new-writer\.js: a transport-only entry script the table does not list/],
    [(m, b) => { b.transportOnly[reader].mode = 'X'; }, /mode is R or W, not X/],
    [(m, b) => { b.transportOnly[writer].site = 'no such line in the script'; }, /its write site is not in the script any more/],
  ];
  for (const [change, why] of cases) {
    const { worse } = plant(change);
    assert.ok(worse.some((w) => why.test(w)), `${why}: ${worse.join(' | ')}`);
  }
  // Better is not silently kept: a lower count, or a script gone, must be taken out of the JSON.
  const { stale } = plant((m, b) => { b.groups.ambientRecordings.build = 1; delete m.transportOnly[reader]; });
  assert.ok(stale.some((s) => /ambientRecordings › build: gone \(was 1\)/.test(s)) && stale.some((s) => s.includes(`${reader}: no longer`)), stale.join(' | '));
});

test('what is removed for good stays removed even if the list is edited to allow it back', () => {
  const plant = (change) => { const m = measureOneRoute(); const b = readOneRoute(); change(m, b); return compareOneRoute(m, b).worse; };
  for (const name of GONE) {
    const key = `scripts/lib/somewhere.js ${name}`;
    const worse = plant((m, b) => { m.groups.oldRouteNames[key] = 1; b.groups.oldRouteNames[key] = 1; });
    assert.ok(worse.some((w) => w.includes(key) && /removed for good/.test(w)), `${name}: ${worse.join(' | ')}`);
  }
  for (const rel of NO_OWN_CONSTRUCTION) {
    const key = `${rel} createMakerSdk`;
    const worse = plant((m, b) => { m.groups.construction[key] = 1; b.groups.construction[key] = 1; });
    assert.ok(worse.some((w) => w.includes(key) && /no SDK or client of its own/.test(w)), worse.join(' | '));
  }
  const worse = plant((m, b) => { m.groups.ambientRecordings.build = 1; b.groups.ambientRecordings.build = 1; });
  assert.ok(worse.some((w) => /ambientRecordings › build/.test(w)), worse.join(' | '));
});

test('the download entry makes no SDK of its own and exports no handed-SDK read: its read is the engine\'s, through scripts/host', () => {
  const download = require('../download-model-app.js');
  for (const name of ['runDownload', 'downloadApp', 'makeDownloadSdk']) assert.equal(Object.hasOwn(download, name), false, name);
  const { groups } = measureOneRoute();
  assert.deepEqual(Object.keys(groups.construction).filter((key) => NO_OWN_CONSTRUCTION.has(key.split(' ')[0])), []);
});

// The product has one build route. No product module names the old build host, its installer, a selector between two hosts or the
// build body's route choice (every old-route name is now removed for good, so the group is empty); the old host is not a product file
// any more; the host choice module exports no selector; and the only host a product module imports is the engine's. The old host lives
// on as test code (helpers/old-route-host.js), reached only by the tests listed in `seamUsers` through the one product injection point
// counted in `testSeam` (build-model-app.js runBuildCommand hands a host that says it is the seam the entry's own edges).
test('the product has one build route: no old host, no selector, no route choice, and the old host is a test seam', () => {
  const { groups } = measureOneRoute();
  assert.deepEqual(groups.oldRouteNames, {}, 'a product module names the old route again');
  assert.deepEqual(Object.keys(groups.hostImporters), ['scripts/host/engine-build-host.js <- scripts/build-model-app.js']);
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'host', 'ambient-build-host.js')), false, 'the old build host is a product file again');
  assert.ok(fs.existsSync(path.join(__dirname, 'helpers', 'old-route-host.js')), 'the old build host lives on as test code');
  const select = require('../host/build-host-select.js');
  assert.equal(Object.hasOwn(select, 'selectBuildHost'), false, 'the host choice exports a selector between two routes again');
  assert.deepEqual(Object.keys(groups.testSeam).sort(), Object.keys(readOneRoute().groups.testSeam).sort());
  for (const key of Object.keys(groups.testSeam)) assert.match(key, /^scripts\/build-model-app\.js /, `${key}: the seam's injection point is in the build command alone`);
  // Each file-wide opt-in onto the seam says why the file cannot run on the engine route yet. Read from the code's tokens, so a call
  // named in a comment, a string or a pattern (as this file's own checks name it) is not taken for one.
  const isText = (t) => !!t && (t.type === 'string' || t.type === 'template');
  let opted = 0;
  for (const rel of Object.keys(groups.seamUsers)) {
    const tokens = tokenize(fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8'));
    let calls = 0;
    let reasoned = 0;
    tokens.forEach((t, k) => {
      if (t.type !== 'name' || t.value !== 'useOldRouteSeam' || tokens[k + 1]?.type !== 'punct' || tokens[k + 1].value !== '(') return;
      calls += 1;
      const why = tokens[k + 2];
      if (isText(why) && String(why.value).length >= 12 && tokens[k + 3]?.type === 'punct' && tokens[k + 3].value === ')') reasoned += 1;
    });
    assert.equal(reasoned, calls, `${rel}: a useOldRouteSeam call names no reason`);
    opted += calls;
  }
  assert.ok(opted > 0, 'no useOldRouteSeam call was read: the check above would pass on nothing');
});