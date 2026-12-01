'use strict'; // @test area=genpage layer=unit kind=golden
// The pure helpers of lib/genpage-sdk.js that the build writer uses are given an engine home with their answers unchanged: the same
// words, the same tables, and the same verdict on a page's source hash (a create records the SHA-256 of what it sent and a later
// build compares it, so a digest that moved would refuse a page this plugin wrote). The vectors (helpers/genpage-sdk-vectors.js)
// were run on the code as it was before, and fixtures/genpage-sdk-goldens.json is what it answered. Here they run again over the
// library module every importer still requires, and each answer must be that fixture byte for byte.
//
// `node scripts/tests/genpage-sdk-goldens.test.js --write` rewrites the fixture from the Node answers. It was run ONCE, before the
// change; running it again after a behaviour change would bless the change, which is the one thing this file exists to catch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { helperVectors } = require('./helpers/genpage-sdk-vectors.js');

const FIXTURE = path.join(__dirname, 'fixtures', 'genpage-sdk-goldens.json');

if (process.argv.includes('--write')) {
  fs.writeFileSync(FIXTURE, `${JSON.stringify(JSON.parse(helperVectors(require('../lib/genpage-sdk.js'))), null, 1)}\n`);
  process.stdout.write(`wrote ${path.relative(path.resolve(__dirname, '..', '..'), FIXTURE)}\n`);
} else {
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

  test('Node: the library helpers answer as they did before they were given an engine home', () => {
    assert.deepStrictEqual(JSON.parse(helperVectors(require('../lib/genpage-sdk.js'))), golden);
  });
}
