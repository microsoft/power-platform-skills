'use strict'; // @test area=genpage layer=unit kind=behaviour
// The `pageViews` port (engine/ports/page-views.js), held to one contract (helpers/page-views-contract.js) on the Node host's set
// (host/typescript-views.js: the vendored compiler, read from the plugin's files) and on the in-memory one (helpers/memory-page-views.js:
// the engine's readers over a compiler handed in); the two answer alike; and every reader of the navigation oracle refuses, by name and
// having asked nothing, options that hand in no page readers.

const test = require('node:test');
const assert = require('node:assert/strict');

const { PAGE_VIEWS_CASES, PAGES } = require('../helpers/page-views-contract.js');
const { createMemoryPageViews } = require('../helpers/memory-page-views.js');
const hostViews = require('../../../../../../plugins/model-apps/scripts/host/typescript-views.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const resolver = require('../../../../../../plugins/model-apps/engine/features/pages/pageref-resolver.js');
const structure = require('../../../../../../plugins/model-apps/engine/features/pages/page-structure.js');

const ts = loadVendoredTypeScript();
const IMPLEMENTATIONS = {
  node: () => Object.freeze({ guessedPageViews: hostViews.guessedPageViews }),
  memory: () => createMemoryPageViews({ ts }).port,
};

for (const [implementation, views] of Object.entries(IMPLEMENTATIONS)) {
  for (const contractCase of PAGE_VIEWS_CASES) {
    test(`page views contract (${implementation}): ${contractCase.name}`, () => contractCase.run({ views }));
  }
}

test('page views: the Node set and the in-memory set answer every contract page alike, and the oracle reads them alike', () => {
  const memory = createMemoryPageViews({ ts });
  for (const [name, src] of Object.entries(PAGES)) {
    assert.deepEqual(memory.port.guessedPageViews(src), hostViews.guessedPageViews(src), name);
    const sources = new Map([['page', { code: src }]]);
    const keyToId = new Map([['detail', '11111111-1111-4111-8111-111111111111']]);
    assert.deepEqual(resolver.resolvePageRefs(sources, keyToId, { pageViews: memory.port }), resolver.resolvePageRefs(sources, keyToId, { pageViews: IMPLEMENTATIONS.node() }), name);
  }
});

// Every reader that reads a page, with the arguments it reads a page by.
const READERS = [
  ['pageref-resolver extractNavTargets', (options) => resolver.extractNavTargets(PAGES.PLAIN, options)],
  ['pageref-resolver strayPageRefs', (options) => resolver.strayPageRefs(PAGES.PLAIN, options)],
  ['pageref-resolver navigationFrontier', (options) => resolver.navigationFrontier(PAGES.PLAIN, options)],
  ['pageref-resolver frontierNote', (options) => resolver.frontierNote(PAGES.PLAIN, options)],
  ['pageref-resolver navReferencedKeys', (options) => resolver.navReferencedKeys(PAGES.PLAIN, options)],
  ['pageref-resolver navMalformedRefs', (options) => resolver.navMalformedRefs(PAGES.PLAIN, options)],
  ['pageref-resolver resolvePageRefs', (options) => resolver.resolvePageRefs(new Map(), new Map(), options)],
  ['pageref-resolver reverseResolveNavIdsReport', (options) => resolver.reverseResolveNavIdsReport(PAGES.PLAIN, new Map(), options)],
  ['pageref-resolver reverseResolveNavIds', (options) => resolver.reverseResolveNavIds(PAGES.PLAIN, new Map(), options)],
  ['page-structure pageStructure', (options) => structure.pageStructure(PAGES.PLAIN, options)],
  ['page-structure pageStructureProblems', (options) => structure.pageStructureProblems(PAGES.PLAIN, options)],
];

test('page views: every reader of the oracle refuses options with no page readers by name, and asks nothing', () => {
  for (const [name, read] of READERS) {
    const memory = createMemoryPageViews({ ts });
    // A set handed in under the wrong method name: present, but not the port's shape, and never called.
    for (const options of [undefined, null, {}, { ts }, { pageViews: null }, { pageViews: { typescriptViews: memory.port.guessedPageViews } }]) {
      assert.throws(() => read(options), (error) => error instanceof TypeError && error.code === 'PORT_MISSING'
        && JSON.stringify(error.ports) === '["pageViews.guessedPageViews"]' && error.message.startsWith(`${name}:`), `${name} ${JSON.stringify(options)}`);
    }
    assert.deepEqual(memory.calls, [], `${name}: nothing was asked`);
    assert.deepEqual(memory.loads, [], `${name}: no parser was loaded`);
    // The same reader with the port handed in reads the page through it.
    read({ pageViews: memory.port });
    assert.equal(memory.calls.length > 0 || name === 'pageref-resolver resolvePageRefs', true, `${name}: reads through the port`);
  }
});

// The in-memory set made with no compiler at all — what a host without TypeScript holds: a page the lexer reads alone is answered, and a
// guess, which needs the parser, is refused with PAGE_PARSER_UNAVAILABLE rather than read as if no parser could settle it.
test('pageViews: the in-memory set made with no compiler answers a plain page and refuses a guess with PAGE_PARSER_UNAVAILABLE', () => {
  const { port, loads } = createMemoryPageViews();
  const plain = port.guessedPageViews(PAGES.PLAIN);
  assert.deepEqual({ frontier: plain.frontier, views: plain.views, tooDeep: plain.tooDeep }, { frontier: null, views: null, tooDeep: false });
  assert.equal(typeof plain.keep, 'string');
  assert.throws(() => port.guessedPageViews(PAGES.GUESSED), { code: 'PAGE_PARSER_UNAVAILABLE' });
  assert.deepEqual(loads, []);
});

// The marker a host can check before it writes anything (engine/ports/page-views.js "pageViews.parser"): a set made with no loader of its
// own says it has no parser, one made with a loader says it has, and the plugin's command line hands the build a reader that has one.
test('pageViews.parser: false for a set made with no loader, true for one made with a loader and for the Node writer port', () => {
  const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
  assert.equal(createPageViews().parser, false);
  assert.equal(createPageViews({ defaultLoader: loadVendoredTypeScript }).parser, true);
  assert.equal(require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js').nodeWriterPorts().pageViews.parser, true);
});
