'use strict'; // @test area=cli layer=entry kind=pin
// The one-process dispatcher's page operations (`modelapps.js page.upload`, `modelapps.js page.command <verb>`) send, do on disk, answer
// and exit what the page command lines (genpage-upload.js, genpage.js) do over the same fake page tables: golden/page-dispatch-pins.json
// is recorded from the scripts (helpers/page-dispatch-pins.js; regenerate, only for an intended change, with
// `node scripts/tests/helpers/page-dispatch-pins.js --write`), and both routes are held to it — the requests and their bodies in order,
// the lease, fence and page files in order, the result (the envelope's, or the printed outcome a failure carries), the exit, and the
// world and files left.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { CASES, runAll, readGolden, comparable } = require('../helpers/page-dispatch-pins.js');

test('modelapps.js page.upload and page.command send, write, answer and exit what genpage-upload.js and genpage.js do: a create, a placement, a refusal before any read, managed debt, a lease held by another process, a failed publish, an interrupt, and every page command', { timeout: 5 * 60 * 1000 }, async () => {
  const pinned = readGolden().cases;
  assert.deepEqual(Object.keys(pinned), CASES.map((c) => c.id), 'the record holds every case');
  const now = await runAll();
  // Every run that differs is named in the first failure, so that one run on a runner shows them all and not only the first.
  const differing = Object.keys(pinned).flatMap((id) => [
    ...(isDeepStrictEqual(now.script[id], pinned[id]) ? [] : [`script ${id}`]),
    ...(isDeepStrictEqual(comparable(now.dispatch[id]), pinned[id]) ? [] : [`dispatch ${id}`]),
  ]).join(', ');
  for (const id of Object.keys(pinned)) {
    assert.deepEqual(now.script[id], pinned[id], `${id}: the script still does what was recorded (runs that differ: ${differing})`);
    assert.deepEqual(comparable(now.dispatch[id]), pinned[id], `${id}: the dispatcher does what the script does (runs that differ: ${differing})`);
  }
  // What the record holds is what the cases are about: nothing sent before a refusal or under managed debt, the lease's own refusal.
  assert.deepEqual(pinned['upload/refused-before-read'].trace.filter((e) => e[0] === 'request'), [], 'a refusal of the files sends nothing');
  assert.deepEqual(pinned['upload/managed-debt'].trace.filter((e) => e[0] === 'request'), [], 'managed debt sends nothing');
  assert.equal(pinned['upload/managed-debt'].result.code, 'publication-withheld');
  assert.equal(pinned['upload/lease-held'].result.code, 'pages-locked');
  assert.equal(pinned['upload/publish-failed'].result.pageId, '<new-1>', 'a failed publish keeps the page it made');
  const effects = pinned['upload/create-placed'].trace.filter((e) => e[0] === 'fs').map((e) => `${e[1]} ${e[2]}`);
  const taken = effects.indexOf('writeFileSync app/.maker-workspace/pages-contoso_review.lock');
  assert.ok(taken >= 0 && effects.indexOf('rmSync app/.maker-workspace/pages-contoso_review.lock') > taken, 'the placement takes the app\'s pages lease and lets it go');
});
