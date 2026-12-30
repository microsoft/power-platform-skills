'use strict'; // @test area=support layer=unit kind=guard
// How much engine/support/clone.js allocates to copy what a read-only session copies most: a raw read's answer, parsed by JSON.parse
// and marked (markParsed), copied within the session's result bound with the session's `parsed` set (transport/read-only-session.js
// RESULT_BOUND, transport/run-transport.js). A model app's complete download copies hundreds of thousands of such rows, and before
// the copy was changed to allocate less, three quarters of everything the download allocated was this copy's temporary shells,
// frames, key lists, observation closures and per-key descriptors (the copy is iterative, so its peak is the pages, not these).
//
// Counted with V8's sampling heap profiler, in this process, at one sample per 16,384 bytes, objects later collected by minor and
// major collections included; only allocations made while a frame of clone.js is on the stack count, each profile node once. It is
// a statistical estimate: four pages of 5,000 rows are several thousand samples, so its error is about 2 %. Measured per page (two
// or three runs each, on Windows):
//                     Node 20        Node 22        Node 24
//   before the change 23.6 - 23.6    23.1 - 23.7    24.3 - 24.8 MiB
//   after             10.0 - 10.3     9.7 - 10.7    10.3 - 10.5 MiB
// LIMIT is half-way, with room on both sides for another Node's object layout.

const test = require('node:test');
const assert = require('node:assert/strict');
const inspector = require('node:inspector');
const { clonePlain, markParsed, READ_RESULT_LIMITS } = require('../../../../../plugins/model-apps/engine/support/clone.js');

const PAGES = 4;
const ROWS = 5000;
const MiB = 1024 * 1024;
const LIMIT_MIB_PER_PAGE = 15;

// One page of a metadata read as the service answers it: distinct rows, a nested object per row, nulls and booleans.
function pageText(page) {
  const value = Array.from({ length: ROWS }, (_, i) => ({
    LogicalName: `contoso_filler${page}_${i}`, Description: null, DisplayName: null, IsLogical: false, AttributeOf: null,
    AttributeTypeName: { Value: 'StringType' }, MetadataId: `00000000-0000-0000-${String(page).padStart(4, '0')}-${String(i).padStart(12, '0')}`,
  }));
  return JSON.stringify({ '@odata.context': 'https://contoso.crm.dynamics.com/api/data/v9.2/$metadata#Attributes', value });
}

const post = (session, method, params) => new Promise((resolve, reject) => {
  session.post(method, params, (error, result) => (error ? reject(error) : resolve(result)));
});

// Bytes sampled under any frame of clone.js: once a node's frame is in clone.js, its whole subtree counts (the copy's calls into
// bytes.js and errors.js are the copy's), each node once.
function underClone(node, inside = false) {
  const here = inside || /[\\/]support[\\/]clone\.js$/.test(node.callFrame.url || '');
  return (here ? node.selfSize : 0) + node.children.reduce((total, child) => total + underClone(child, here), 0);
}

async function allocatedPerPage() {
  const parsed = new WeakSet();
  const bound = { ...READ_RESULT_LIMITS, ownRealm: true, nullPrototype: false, parsed };
  const pages = Array.from({ length: PAGES }, (_, page) => markParsed(parsed, JSON.parse(pageText(page))));
  const session = new inspector.Session();
  session.connect();
  try {
    await post(session, 'HeapProfiler.enable');
    await post(session, 'HeapProfiler.startSampling', { samplingInterval: 16384, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    const copies = pages.map((page) => clonePlain(page, bound));
    const { profile } = await post(session, 'HeapProfiler.stopSampling');
    assert.equal(copies.length, PAGES);
    assert.equal(copies[PAGES - 1].value[ROWS - 1].LogicalName, `contoso_filler${PAGES - 1}_${ROWS - 1}`);
    return underClone(profile.head) / MiB / PAGES;
  } finally {
    session.disconnect();
  }
}

test(`a parsed ${ROWS}-row page is copied allocating at most ${LIMIT_MIB_PER_PAGE} MiB`, async (t) => {
  const perPage = await allocatedPerPage();
  t.diagnostic(`allocated under clone.js: ${perPage.toFixed(2)} MiB per page`);
  assert.ok(perPage <= LIMIT_MIB_PER_PAGE, `the copy allocated ${perPage.toFixed(2)} MiB per page, over ${LIMIT_MIB_PER_PAGE} MiB`);
});
