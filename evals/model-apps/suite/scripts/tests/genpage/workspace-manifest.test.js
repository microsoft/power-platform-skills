'use strict'; // @test area=genpage layer=unit kind=behaviour
// The workspace files a page's working folder receives from generate-page-manifest — package.json, genpage.d.ts, and the check of an
// existing package.json's dependencies — pinned on golden answers taken from the code before the builders left the entry script.
// A rerun compares these bytes against what is on disk, so they must not move.

const test = require('node:test');
const assert = require('node:assert/strict');

const { manifestVectors } = require('../helpers/workspace-manifest-vectors.js');
const { FEATURE_RUNTIME_KEYS } = require('../../../../../../plugins/model-apps/engine/features/pages/supported-dependencies.js');
const { createBareRealm, moduleTexts } = require('../helpers/bare-commonjs.js');
const script = require('../../../../../../plugins/model-apps/scripts/generate-page-manifest.js');
const engine = require('../../../../../../plugins/model-apps/engine/features/pages/workspace-manifest.js');

const ENGINE = 'engine/features/pages/workspace-manifest.js';

const GOLDEN = require('../fixtures/workspace-manifest-goldens.json');
const FEATURES = Object.keys(FEATURE_RUNTIME_KEYS);

test('workspace manifest: the entry script answers the goldens', () => {
  assert.deepStrictEqual(JSON.parse(manifestVectors(script, FEATURES)), GOLDEN);
});

test('workspace manifest: the engine half answers the goldens on Node and in a V8 realm with nothing of Node', () => {
  assert.deepStrictEqual(JSON.parse(manifestVectors(engine, FEATURES)), GOLDEN);
  const realm = createBareRealm({ texts: moduleTexts([ENGINE]) });
  const bare = realm.require(ENGINE);
  const vectors = realm.run(`(${manifestVectors})`);
  assert.deepStrictEqual(JSON.parse(vectors(bare, realm.run(JSON.stringify(FEATURES)))), GOLDEN);
  assert.deepStrictEqual([...realm.refused], []);
  assert.deepStrictEqual(realm.injected, []);
});

test('workspace manifest: the entry script hands out the engine builders themselves', () => {
  for (const name of ['buildPackageJson', 'comparePackageDependencies', 'buildAmbientDeclarations']) assert.equal(script[name], engine[name], name);
});
