'use strict'; // @test area=genpage layer=unit kind=behaviour
// The workspace files a page's working folder receives from generate-page-manifest — package.json, genpage.d.ts, and the check of an
// existing package.json's dependencies — pinned on golden answers taken from the code before the builders left the entry script.
// A rerun compares these bytes against what is on disk, so they must not move.

const test = require('node:test');
const assert = require('node:assert/strict');

const { manifestVectors } = require('./helpers/workspace-manifest-vectors.js');
const { FEATURE_RUNTIME_KEYS } = require('../../engine/features/pages/supported-dependencies.js');
const script = require('../generate-page-manifest.js');

const GOLDEN = require('./fixtures/workspace-manifest-goldens.json');
const FEATURES = Object.keys(FEATURE_RUNTIME_KEYS);

test('workspace manifest: the entry script answers the goldens', () => {
  assert.deepStrictEqual(JSON.parse(manifestVectors(script, FEATURES)), GOLDEN);
});
