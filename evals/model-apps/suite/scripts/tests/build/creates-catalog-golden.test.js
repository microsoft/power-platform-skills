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
const GOLDEN = require('../fixtures/creates-catalog-golden.json');
const V = require('../../../engine/tests/helpers/creates-catalog-vectors.js');

test('the catalog admits, derives, refuses and routes exactly as recorded', () => {
  assert.deepStrictEqual(V.catalogAnswers(require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js')), GOLDEN.catalog);
});

test('the registry of create kinds answers exactly as recorded', () => {
  assert.deepStrictEqual(V.capabilityAnswers(require('../../../../../../plugins/model-apps/engine/contract/creates-capabilities.js')), GOLDEN.capabilities);
});

test('one create\'s pin scope releases, records and fences exactly as recorded', async () => {
  assert.deepStrictEqual(await V.pinScopeAnswers(require('../../../../../../plugins/model-apps/engine/managed/create-pin-scope.js')), GOLDEN.pinScope);
});

// The brands are private fields the engine module stamps on what it makes: an entry or catalog it made is recognised, a look-alike is
// not, and the stamp adds no key an inspection, a copy or JSON could see.
test('an entry or catalog the module made is recognised, and a look-alike is not', () => {
  const made = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
  const read = made;
  {
    const catalog = made.createIntentCatalog(V.writerIntents());
    const entry = catalog.get('form', 'contoso_item|main|item main');
    assert.strictEqual(read.isIntentCatalog(catalog), true);
    assert.strictEqual(read.routeIntent(entry), 'composite');
    assert.strictEqual(read.routeIntent(entry, { catalog }), 'composite');
    assert.strictEqual(read.identityFor('form', entry).id, entry.derivedId);
    assert.strictEqual(read.identityFor('form', 'contoso_item|main|item main', { catalog }).id, entry.derivedId);
    const forged = { ...entry };
    // A copy is no entry: without its catalog it routes to the plain path (with the catalog it would be a { kind, key } the
    // catalog holds, routed by its key, not by its brand).
    assert.strictEqual(read.routeIntent(forged), 'legacy');
    assert.strictEqual(read.routeIntent(Object.create(entry)), 'legacy');
    assert.throws(() => read.identityFor('form', forged), (e) => e.code === 'create-identity-invalid' && /needs its catalog/.test(e.message));
    assert.strictEqual(read.isIntentCatalog({ ...catalog }), false);
    assert.strictEqual(read.isIntentCatalog(new Proxy(catalog, {})), false);
    for (const branded of [entry, catalog]) {
      assert.ok(Object.isFrozen(branded));
      assert.strictEqual(Object.getPrototypeOf(branded), Object.prototype);
      assert.deepStrictEqual(Object.getOwnPropertySymbols(branded), []);
    }
    assert.deepStrictEqual(Reflect.ownKeys(entry), ['catalogKind', 'key', 'bindingKind', 'scope', 'keyParts', 'derivedId', 'stableId', 'incarnation']);
  }
});

// The same scenarios on the engine modules alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node
// built-in, no Buffer, no TextEncoder): every admission, refusal, route and forged look-alike must answer as recorded, and nothing
// may reach outside the realm. The bundle refuses a module that requires a Node built-in, so this is also the proof that each
// loads without one. Compared as JSON, since the realm's objects carry the realm's own prototypes.
test('the same answers, from the engine modules alone in a bare-V8 realm, are exactly as recorded and touch nothing outside it', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const hosted = createHostedRealm({
    entries: {
      catalog: 'contract/creates-catalog.js',
      capabilities: 'contract/creates-capabilities.js',
      pinScope: 'managed/create-pin-scope.js',
    },
    helpers: { vectors: 'creates-catalog-vectors.js', hosted: 'creates-catalog-hosted.js' },
  });
  const answers = JSON.parse(JSON.stringify(await hosted.helpers.hosted.hostedAnswers()));
  assert.deepStrictEqual(answers, JSON.parse(JSON.stringify(GOLDEN)));
  assert.deepStrictEqual(hosted.trespass(), []);
});
