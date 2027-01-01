'use strict'; // @test area=genpage layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The pure helpers of host/genpage-sdk.js that the build writer uses are given an engine home with their answers unchanged: the same
// words, the same tables, and the same verdict on a page's source hash (a create records the SHA-256 of what it sent and a later
// build compares it, so a digest that moved would refuse a page this plugin wrote). The vectors (helpers/genpage-sdk-vectors.js)
// were run on the code as it was before, and fixtures/genpage-sdk-goldens.json is what it answered. Here they run again over the
// library module every importer still requires, and each answer must be that fixture byte for byte.
//
// `node scripts/tests/genpage/genpage-sdk-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE, before the
// change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { helperVectors } = require('../helpers/genpage-sdk-vectors.js');
const { createBareRealm, moduleTexts } = require('../helpers/bare-commonjs.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'genpage-sdk-goldens.json');

if (process.argv.includes('--write')) {
  fs.writeFileSync(FIXTURE, `${JSON.stringify(JSON.parse(helperVectors(require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js'))), null, 1)}\n`);
  process.stdout.write(`wrote ${path.relative(path.resolve(PLUGIN_ROOT), FIXTURE)}\n`);
} else {
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

  test('Node: the library helpers answer as they did before they were given an engine home', () => {
    assert.deepStrictEqual(JSON.parse(helperVectors(require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js'))), golden);
    assert.deepStrictEqual(JSON.parse(helperVectors(require('../../../../../../plugins/model-apps/engine/features/app/genpage-sdk.js'))), golden);
  });

  // The engine half in a vm context with nothing of Node in it: a require of a Node built-in, or of a file not handed in, is refused
  // there and recorded.
  test('bare V8: the engine half answers the goldens with nothing of Node', () => {
    const root = 'engine/features/app/genpage-sdk.js';
    const realm = createBareRealm({ texts: moduleTexts([root]) });
    assert.deepStrictEqual(JSON.parse(realm.run(`(${helperVectors})`)(realm.require(root))), golden);
    assert.deepStrictEqual([...realm.refused], [], 'requires the realm refused (a reach for Node)');
    assert.deepStrictEqual(realm.injected, []);
  });

  // The same in the strict realm a hosting worker's V8 is: no Date, Math.random, crypto or Node global is reached for.
  test('hosted V8: the engine half answers the goldens and reaches for nothing the realm does not offer', () => {
    const { realm, engine, trespass } = createHostedRealm({ entries: { sdk: 'features/app/genpage-sdk.js' } });
    const answer = realm.evaluate(`(${helperVectors})`, { filename: 'genpage-sdk-vectors.js', owner: 'harness' })(engine.sdk);
    assert.deepStrictEqual(JSON.parse(answer), golden);
    assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
  });
}
