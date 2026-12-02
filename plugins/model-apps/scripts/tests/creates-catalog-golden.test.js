'use strict'; // @test area=build layer=recorded kind=golden
// The catalog of declared creates, pinned as recorded from the code before it moved into the engine: which intents a catalog
// admits for every kind a declared form, dashboard, business rule, process flow, view or chart registers, the ids it derives and
// every refusal with its code and words; what a made catalog answers (identity, incarnation, children, route); how it tells its
// own entries and catalogs from look-alikes (a copy, a spread, an object with the same fields or methods), which it refuses or
// routes to the plain path; and beside it the registry of create kinds it reads and one create's pin scope. A changed answer can
// let a build create under an id it does not own, or protect a create it should pass through, so the record is never regenerated
// to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/creates-catalog-golden.json');
const V = require('../../engine/tests/helpers/creates-catalog-vectors.js');

test('the catalog admits, derives, refuses and routes exactly as recorded', () => {
  assert.deepStrictEqual(V.catalogAnswers(require('../../engine/contract/creates-catalog.js')), GOLDEN.catalog);
});

test('the registry of create kinds answers exactly as recorded', () => {
  assert.deepStrictEqual(V.capabilityAnswers(require('../../engine/contract/creates-capabilities.js')), GOLDEN.capabilities);
});

test('one create\'s pin scope releases, records and fences exactly as recorded', async () => {
  assert.deepStrictEqual(await V.pinScopeAnswers(require('../../engine/managed/create-pin-scope.js')), GOLDEN.pinScope);
});
