'use strict'; // @test area=hosts layer=entry kind=guard
// A verify whose app's role associations come back as 40 pages of 5,000 rows completes under a fixed heap limit, with the output of
// the same verify answered in one page, measured side by side in this test on the same Node. The association rows are read page by
// page and each page is let go before the next is asked for (engine/managed/later-pages.js foldPages). This spec has one persona, so
// the verify now keeps only whether that persona's role is among the rows (engine/features/app/app-roles.js roleMembership; pinned by
// verify-role-membership-retention.test.js); a spec of several personas still keeps every role id. Each page's ids are its own
// (helpers/many-pages.js), so when every id was kept, what the verify kept grew with the pages: 195,000 distinct ids are about
// 12 MiB of heap. That a page is NOT held while the next is requested is pinned by page-fold-reachability.test.js; a heap limit
// cannot show it, as one page fits under any limit whether it is held or not. This guards against a read that holds far more.
// Measured on Windows, under load, while every id was kept (peak heap; the persona's role on the LAST page, so every page is read):
//   one page, default limit         29 MiB peak
//   40 pages, the lowest limit that completes: about 56-58 MiB (before this read folded its pages: also about 56 MiB — the ids
//   dominate). A heap snapshot during the 35th page's request held 1 association row and 170,000 ids; before the fold, 170,001
//   rows and the same ids.
// LIMIT is 1.5x the lowest completing limit.

const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('../helpers/memory-budget.js');
const { manyPages } = require('../helpers/many-pages.js');
require('../helpers/temp-dirs.js');

// --trace-gc is left off: its lines share the process's standard output, and the outputs are compared here.

const PAGES = 40;
const ROWS = 5000;
const LIMIT = 88;

// Row i of page n: a role id no spec names, and no other page's.
const filler = (i, n) => ({ roleid: `00000000-0000-4000-${String(8000 + n).padStart(4, '0')}-${String(i).padStart(12, '0')}` });

test(`verify: 40 pages of role associations complete under ${LIMIT} MiB, with one more request per page and the one-page output`, async (t) => {
  const pages = manyPages([{ pattern: /\/appmoduleroles_association\?\$select=roleid$/, filler }], { pages: PAGES, rows: ROWS });
  const [reference, limited] = await Promise.all([
    measure({ command: 'verify', input: 'persona', traceGc: false }),
    measure({ command: 'verify', input: 'persona', traceGc: false, budget: LIMIT, answer: pages.answer }),
  ]);
  for (const [name, r] of [['one page', reference], [`${PAGES} pages, ${LIMIT} MiB limit`, limited]]) {
    t.diagnostic(`${name}: peak heap ${r.peakMiB} MiB, peak RSS ${r.rssMiB} MiB, ${r.requests} requests, ${r.seconds} s`);
  }
  assert.equal(reference.status, 0, reference.stderr);
  assert.equal(limited.status, 0, `the ${PAGES}-page verify completes under ${LIMIT} MiB: ${limited.stderr.slice(-400)}`);
  assert.equal(limited.stdout, reference.stdout, 'the paged verify reports what the one-page verify reports');
  assert.equal(limited.requests, reference.requests + PAGES - 1, 'one request for each later page, and no other');
  assert.deepEqual([...pages.split.values()], [1], 'the association read was answered in pages');
});
