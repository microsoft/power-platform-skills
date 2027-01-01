'use strict'; // @test area=build layer=root kind=behaviour
// This matrix takes several minutes on Windows, so keep it separately schedulable from app recovery.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MATRIX, liveUnconfirmed, stateOf, UNATTENDED, refusedBy, BEFORE_ITS_NAVIGATION, appRow, mapsOf, membersOf,
} = require('../helpers/unfinished-app-build.js');

// Off (each comparison left out): written over, put back or taken out, with nobody asked.
for (const [what, told, edit] of MATRIX) {
  test(`a live app whose create was never confirmed, ${what}: refused unattended before anything is written, and kept when it happens after that look`, async () => {
    const { w, id } = await liveUnconfirmed();
    await edit(w, id);
    const as = await stateOf(w, id);
    const refusal = await w.run(undefined, UNATTENDED);
    assert.equal(refusedBy(refusal).code, 'refused', refusedBy(refusal).message);
    if (told instanceof RegExp) assert.match(refusedBy(refusal).message, told);
    else assert.match(refusedBy(refusal).message, /non-interactive run . refusing to overwrite an existing app\. Re-run with --allow-destructive/);
    if (!(told instanceof RegExp)) assert.ok(/created by this build and not finished; since then ([^)]*)/.exec(refusedBy(refusal).message)[1].split(', ').includes(told), refusedBy(refusal).message);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], 'nothing at all is written');
    assert.equal(await stateOf(w, id), as);

    const later = await liveUnconfirmed();
    let edited;
    const second = await later.w.run(undefined, { ...UNATTENDED, stop: { when: (r) => r.method === 'GET' && r.where.startsWith('/webresourceset'), first: async () => { await edit(later.w, later.id); edited = await stateOf(later.w, later.id); } } });
    assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
    assert.match(refusedBy(second).message, told instanceof RegExp ? told : / That was kept\. Run the same command again/);
    assert.equal(await stateOf(later.w, later.id), edited, 'nothing of the app is written');
    assert.equal(refusedBy(await later.w.run(undefined, UNATTENDED)).code, 'refused');
  });
}

// Compared by the guard, as the app is taken over, and before the build's own first write of its navigation. What the build has pinned itself by then is no change of anybody's.
// Off (the last comparison left out): each is written over, put back, or taken out by an exact list.
for (const [what, , edit] of MATRIX.filter(([row]) => !/^a (table|view|chart|view made since) added|setting|style|layer alone/.test(row))) {
  test(`a live app being finished, ${what}, before the build writes its navigation: stops there with that kept, and the next run asks`, async () => {
    const { w, id } = await liveUnconfirmed();
    let edited;
    const second = await w.run(undefined, { ...UNATTENDED, stop: { when: BEFORE_ITS_NAVIGATION, first: async () => { await edit(w, id); edited = [appRow(w, id).data, mapsOf(w)[0].data, membersOf(w, id).map((c) => c.data.objectid)].map((x) => JSON.stringify(x)); } } });
    assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
    assert.match(refusedBy(second).message, / That was kept\. Run the same command again/);
    assert.equal(second.sent.filter((r) => r.method === 'PATCH' && /^\/sitemaps\([^)]*\)\?/.test(r.where)).length, 0, 'the build writes no navigation');
    assert.deepEqual([JSON.parse(edited[0]).name, JSON.parse(edited[0]).description, JSON.parse(edited[1]).sitemapxml], [appRow(w, id).data.name, appRow(w, id).data.description, mapsOf(w)[0].data.sitemapxml]);
    const members = membersOf(w, id).map((c) => c.data.objectid);
    assert.deepEqual(JSON.parse(edited[2]).filter((x) => !members.includes(x)), [], 'nothing it held then is taken out');
    assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  });
}
