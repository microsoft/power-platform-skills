'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A read acquired as a caller acquires it - the module required and the function read off its exports - reaches no file system and
// reads no process property when it is first called in a fresh process. The engine takes the SDK's family selector lazily, so that a
// command's usage text does not load it (command-module-count.test.js); each read below is one whose first call would otherwise load the
// selector then, which a host with no disk refuses. Acquiring the read is what prepares it: its module's selector is loaded when the read
// is taken off the exports, and the function handed back is the original, the same one the module that defines it exports.
// The engine's own readModelApp is pinned in download-read-model-app.test.js (helpers/read-model-app-cold.js engine), the command line's
// beside it. Each row runs in a process of its own (helpers/acquired-read-cold.js).
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const COLD = path.join(SORTED_TESTS_DIR, 'helpers', 'acquired-read-cold.js');
const PLUGIN = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');

// Row -> the SDK member the read reaches first through its family (so a row that proves nothing is seen; null for a construction, which
// reads nothing yet), and what it answers (a sitemap row its sitemap's XML, so the read went through the app's sitemap component).
const SITEMAP_XML = '<SiteMap><Area Id="a" /></SiteMap>';
const ROWS = {
  'download:resolveAppId': 'queryRecords',
  'download:readEntityWithDescriptions': 'fetchEntityMetadata',
  'download:readDescriptionInventory': 'queryRecords',
  'download:readAppShellSettings': 'queryRecords',
  'download:iconWebResources': 'queryRecords',
  'download:readDashboards': 'fetchArtifact',
  'download:recoverAppSolution': 'queryRecords',
  'engine:sitemapXmlFor': ['queryRecords', SITEMAP_XML],
  'verify:sitemapXmlFor': ['queryRecords', SITEMAP_XML],
  'verify:appIdFor': 'queryRecords',
  'verify:appRoleIdsFor': 'queryRecords',
  'engine:createVerifyReader': [null, 'object'],
  'verify:readerFor': [null, 'object'],
  'engine:singleFlightFirstReads': 'queryRecords',
  'engine:verify-reader.singleFlightFirstReads': 'queryRecords',
  'engine:checkCollisions': ['queryRecords', 'object'],
  'build:checkCollisions': ['queryRecords', 'object'],
  'engine:findExistingColumns': ['findColumns', 'object'],
  'host:findExistingColumns': ['findColumns', 'object'],
};

for (const [row, expected] of Object.entries(ROWS)) {
  const [first, result] = Array.isArray(expected) ? expected : [expected, undefined];
  test(`in a cold process ${row} reaches no file system and reads no process property on its first call`, () => {
    const out = JSON.parse(execFileSync(process.execPath, [COLD, row], { encoding: 'utf8' }));
    assert.deepStrictEqual(out.violations, [], row);
    assert.strictEqual(out.thrown, null, row);
    if (first === null) assert.deepStrictEqual(out.reached, [], `${row} reads nothing while it is made`);
    else assert.strictEqual(out.reached[0], first, `${row} reaches the SDK through its family`);
    if (result !== undefined) assert.strictEqual(out.result, result, `${row} answers`);
  });
}

test('a read taken off an entry is the original function its defining module exports, the same each time it is taken', () => {
  const download = require(path.join(PLUGIN, 'scripts', 'download-model-app.js'));
  const verify = require(path.join(PLUGIN, 'scripts', 'verify-model-app.js'));
  const read = (file) => require(path.join(PLUGIN, 'engine', ...file.split('/')));
  const pairs = [
    [download, 'readModelApp', read('read/model-app.js')],
    [download, 'resolveAppId', read('read/app-identity.js')],
    [download, 'readEntityWithDescriptions', read('read/tables.js')],
    [download, 'readDescriptionInventory', read('read/app-inventory.js')],
    [download, 'readAppShellSettings', read('read/app-inventory.js')],
    [download, 'iconWebResources', read('read/app-assets.js')],
    [download, 'readDashboards', read('read/dashboards.js')],
    [download, 'recoverAppSolution', read('read/app-assets.js')],
    [verify, 'appIdFor', read('features/app/app-roles.js')],
    [verify, 'appRoleIdsFor', read('features/app/app-roles.js')],
    [read('verify/verify-reader.js'), 'singleFlightFirstReads', read('verify/single-flight-reads.js')],
    [require(path.join(PLUGIN, 'scripts', 'host', 'entity-provision.js')), 'findExistingColumns', read('features/tables/entity-provision.js')],
  ];
  for (const [entry, name, owner] of pairs) {
    const taken = entry[name];
    assert.strictEqual(typeof taken, 'function', name);
    assert.strictEqual(taken, owner[name], `${name} is the defining module's function`);
    assert.strictEqual(entry[name], taken, `${name} is the same function when taken again`);
  }
  const engineSitemap = read('verify/verify-reader.js').sitemapXmlFor;
  assert.strictEqual(typeof engineSitemap, 'function');
  assert.strictEqual(read('verify/verify-reader.js').sitemapXmlFor, engineSitemap);
  assert.strictEqual(typeof verify.sitemapXmlFor, 'function');
  assert.strictEqual(verify.sitemapXmlFor, verify.sitemapXmlFor);
  // A function taken off an engine module or an entry is the same function each time it is taken.
  const build = require(path.join(PLUGIN, 'scripts', 'build-model-app.js'));
  const discovery = read('build/apply-discovery.js').createOpDiffDiscovery({ appUniqueName() {}, compileFormIntent() {}, resolveExistingFormId() {}, isDeclaredForm() {}, findExistingTable() {}, entityHasLocalizedLabels() {} });
  for (const [owner, name] of [[read('verify/verify-reader.js'), 'createVerifyReader'], [read('verify/single-flight-reads.js'), 'singleFlightFirstReads'], [read('features/tables/entity-provision.js'), 'findExistingColumns'], [verify, 'readerFor'], [build, 'checkCollisions'], [discovery, 'checkCollisions']]) {
    const taken = owner[name];
    assert.strictEqual(typeof taken, 'function', name);
    assert.strictEqual(owner[name], taken, `${name} is the same function when taken again`);
  }
});

// An SDK whose every member answers: a record read by its table (else no rows), anything else empty.
const answeringSdk = (answers) => new Proxy({}, {
  get: (target, key) => (typeof key === 'string' ? async (table) => (key === 'queryRecords' && Object.hasOwn(answers, table) ? answers[table] : []) : Reflect.get(target, key)),
});

test('the command line\'s sitemap read keeps the engine read it was taken with, as the destructured binding it replaces did', async () => {
  const engineReader = require(path.join(PLUGIN, 'engine', 'verify', 'verify-reader.js'));
  const acquired = require(path.join(PLUGIN, 'scripts', 'verify-model-app.js')).sitemapXmlFor;
  const original = engineReader.sitemapXmlFor;
  let replacementCalled = false;
  engineReader.sitemapXmlFor = async () => { replacementCalled = true; return 'replaced'; };
  try {
    const xml = await acquired(answeringSdk({
      appmodule: [{ appmoduleid: '00000000-0000-0000-0000-0000000000a1', appmoduleidunique: '00000000-0000-0000-0000-0000000000a1' }],
      appmodulecomponent: [{ objectid: '00000000-0000-0000-0000-0000000000f1', componenttype: 62 }],
      sitemap: [{ sitemapxml: SITEMAP_XML }],
    }), 'contoso_app');
    assert.strictEqual(xml, SITEMAP_XML);
    assert.strictEqual(replacementCalled, false, 'a later replacement of the engine export is not followed');
  } finally {
    engineReader.sitemapXmlFor = original;
  }
});

test('the host path\'s app component read calls the engine module\'s current function, with a stderr warning when none is handed', () => {
  const engine = require(path.join(PLUGIN, 'engine', 'managed', 'app-components.js'));
  const host = require(path.join(PLUGIN, 'scripts', 'host', 'app-components.js'));
  const original = engine.appComponentEntities;
  const seen = [];
  engine.appComponentEntities = (...args) => { seen.push(args); return 'replaced'; };
  try {
    const sdk = {};
    assert.strictEqual(host.appComponentEntities(sdk, 'app-id'), 'replaced', 'a later replacement of the engine export is followed');
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0][0], sdk);
    assert.strictEqual(seen[0][1], 'app-id');
    assert.strictEqual(typeof seen[0][2], 'function', 'the stderr warning is handed when the caller hands none');
    assert.ok(!Object.hasOwn(host, 'prepareReads'), 'the engine step is not part of the host path\'s surface');
  } finally {
    engine.appComponentEntities = original;
  }
});
