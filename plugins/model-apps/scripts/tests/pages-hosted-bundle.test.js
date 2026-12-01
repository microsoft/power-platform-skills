'use strict'; // @test area=genpage layer=unit kind=behaviour
// Every module the pages fold moved or split into the engine is bundled the way a host bundles the engine (bundleEngine) and loaded
// in the hosted realm, with nothing besides the globals it offers. A bare-V8 parity test is not enough: the bare loader runs a
// module that the bundler refuses (a local binding named `require`, for one), so a moved module could pass its own tests and still
// break every hosted build. The list is read from the unit's move record, so a later move is covered without editing this test.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
const record = require('./fold-moves/U10.json');

// Engine halves of the unit that no move or split names: the page-views port, the resolver that gained its entry checks, and the parts
// moved out of two engine halves to bring their files' line counts down.
const ALSO = ['engine/ports/page-views.js', 'engine/features/pages/pageref-resolver.js', 'engine/features/pages/page-scroll-syntax.js', 'engine/features/pages/plan-headings.js', 'engine/features/pages/lookup-evidence.js'];
const MODULES = [...new Set([
  ...record.moves.map(([, to]) => to),
  ...Object.values(record.splits).flat().filter((file) => file.startsWith('engine/')),
  ...ALSO,
])].sort();

test('pages fold: the unit names at least the modules it is known to have moved or split', () => {
  for (const file of ['engine/features/pages/genpage-plan-semantics.js', 'engine/features/pages/page-scroll.js', 'engine/features/app/genpage-sdk.js']) {
    assert.ok(MODULES.includes(file), file);
  }
});

for (const file of MODULES) {
  test(`pages fold: ${file} bundles and loads in the hosted realm, reaching for nothing it does not offer`, () => {
    const { engine, trespass } = createHostedRealm({ entries: { mod: file.replace(/^engine\//, '') } });
    assert.ok(engine.mod && typeof engine.mod === 'object', 'the module answers its exports');
    assert.ok(Object.keys(engine.mod).length > 0, 'the module exports something');
    assert.deepStrictEqual(trespass(), []);
  });
}
