'use strict'; // @test area=build layer=root kind=behaviour
// A default view whose save was sent and whose answer was lost (engine/features/views/default-view-release.js), on the vendored bundle over the stateful
// stand-in for Dataverse. The table is held; the next build reads the view, and lets the hold go only when the saved row is exactly what was sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, keyOf } = require('../helpers/save-conflict-world.js');

const spec = (columns, options = {}) => ({
  schemaVersion: 1, solution: { uniqueName: 'HeldDesk', displayName: 'Held Desk', publisherPrefix: 'hed' }, app: { name: 'Held Desk' },
  entities: [{ schemaName: 'hed_loan', displayName: 'Loan', pluralName: 'Loans', primaryAttribute: { schemaName: 'hed_name', displayName: 'Name' }, columns: columns.map((name) => ({ schemaName: `hed_${name.toLowerCase()}`, displayName: name, type: 'Text' })), ...options }],
  appShell: { areas: [{ label: 'Desk', groups: [{ label: 'Work', subAreas: [{ entity: 'hed_loan' }] }] }] },
});
const [BEFORE, AFTER] = [spec(['Note']), spec(['Note', 'Phone'])];
const PATCH = /^PATCH .*\/savedqueries\(/;
const holdsOf = (at) => { const file = path.join(at.folder, 'default-view-holds.json'); return fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).holds).flatMap((tables) => Object.values(tables).flat()) : []; };
const rowOf = (at, id, layer = 'data') => at.org.rowsOf('savedqueries').get(id)[layer];
const widths = (row) => [...row.layoutxml.matchAll(/<cell name="hed_(\w+)" width="(\d+)"/g)].map(([, name, width]) => `${name} ${width}`);
const wider = (at, width) => (id) => at.other(`/savedqueries(${id})`, { layoutxml: rowOf(at, id).layoutxml.replace(/(name="hed_note" width=")\d+/, `$1${width}`) });
/** What `run` wrote: every request that is no read. */
async function writes(at, run) {
  const from = at.org.requests.length;
  const answer = await run();
  return [answer, at.org.requests.slice(from).filter((one) => one.method !== 'GET').map((one) => `${one.method} ${one.path}`)];
}
/** A build whose save of one default view got no answer. `arrives: false`: it never reached the service. `then` is another person's save right after it. */
async function lost(at, { arrives = true, then, ...options } = {}) {
  let id;
  const note = (request) => { const found = PATCH.test(request) && /\(([^)]+)\)/.exec(request); if (!found) return; id = id || found[1].toLowerCase(); if (!arrives) { at.watch(null); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } };
  at.watch(note);
  if (arrives) at.lose(PATCH, then && (() => then(id)));
  const stop = await at.build(AFTER, options);
  at.watch(null);
  assert.equal(stop && stop.code, 'PUSH_OUTCOME_UNKNOWN', stop && stop.stack);
  assert.match(stop.message, /^views failed: Run the same command again/);
  assert.doesNotMatch(stop.message, /default-view-holds\.json|fetch (it|the view) /);
  assert.deepEqual(holdsOf(at), [id]);
  return id;
}
function held(at, stop, wrote, id) {
  assert.equal(stop && stop.code, 'default-view-held', stop && stop.stack);
  assert.deepEqual(wrote, []);
  assert.deepEqual(holdsOf(at), [id]);
  assert.doesNotMatch(stop.message, /default-view-holds\.json|Re-fetch|fetch (it|the view) /);
}

test('a default view that holds exactly what was sent: the same command finishes, and the view is live', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at);
  assert.equal(await at.build(AFTER), null);
  assert.deepEqual([holdsOf(at), at.records(), at.dropped()], [[], [], []]);
  for (const layer of ['data', 'published']) assert.deepEqual(widths(rowOf(at, id, layer)), ['name 300', 'note 150', 'phone 150'], layer);
  assert.equal(await at.build(AFTER), null);
});

test('a default view somebody changed after the lost save: the build stops before it writes, and goes on only with an approval of exactly that', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at, { then: (view) => wider(at, 470)(view) });
  const [stop, wrote] = await writes(at, () => at.build(AFTER));
  held(at, stop, wrote, id);
  assert.match(stop.message, /"Active Loans" of hed_loan/);
  assert.match(stop.message, /sent: .*hed_note 150.*\n.*there now: .*hed_note 470/);
  // The approval is of what was shown: another change since asks again.
  await wider(at, 480)(id);
  const [second, wroteAgain] = await writes(at, () => at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }));
  held(at, second, wroteAgain, id);
  assert.match(second.message, /hed_note 480/);
  assert.notEqual(keyOf(second), keyOf(stop));
  assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(second)]) }), null);
  assert.deepEqual([holdsOf(at), at.records()], [[], []]);
  assert.deepEqual(widths(rowOf(at, id, 'published')), ['name 300', 'note 480', 'phone 150']);
  assert.equal(await at.build(AFTER), null);
});

test('somebody saves the view while this build takes it up: after the read that was judged nothing is let go, and after the copy was taken the build asks before it puts that live', async () => {
  for (const approve of [false, true]) {
    for (const nth of [1, 2, 3, 4]) {
      const at = world();
      assert.equal(await at.build(BEFORE), null);
      const id = await lost(at, approve ? { then: (view) => wider(at, 470)(view) } : {});
      const options = approve ? { authorizedOverwrite: new Set([keyOf(await at.build(AFTER))]) } : {};
      // The reads of the view: the one that is judged, two for the copy (the edited one is put aside in between), one more for its version, and the one of the default views' step.
      let reads = 0;
      at.watch(async (request) => { if (request.startsWith('GET ') && request.includes(`/savedqueries(${id})/`) && /RetrieveUnpublished\(\)/.test(request)) { reads += 1; if (reads === nth + 1) await wider(at, 490)(id); } });
      const [stop, wrote] = await writes(at, () => at.build(AFTER, options));
      at.watch(null);
      assert.ok(reads > nth, `read ${reads} times`);
      if (nth < 4) {
        assert.equal(stop && stop.code, 'default-view-held', stop && stop.stack);
        assert.match(stop.message, /^(views failed: )?Run the same command again: someone saved the default view/);
      } else {
        assert.equal(stop && stop.code, 'save-conflict', stop && stop.stack);
        assert.match(stop.message, /did not publish[^]*\n {2}- hed_note: 150 wide, saved as 490$/);
      }
      assert.ok(!widths(rowOf(at, id, 'published')).includes('note 490'), 'not live');
      // The one save is the other person's.
      assert.deepEqual([wrote.filter((one) => /^PATCH .*savedqueries/.test(one)).length, holdsOf(at), widths(rowOf(at, id))[1]], [1, nth < 4 ? [id] : [], 'note 490'], `${approve} ${nth}`);
      // And the way out works.
      const again = await at.build(AFTER);
      assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(again)]) }), null);
      assert.deepEqual([holdsOf(at), at.records(), widths(rowOf(at, id, 'published'))[1]], [[], [], 'note 490']);
    }
  }
});

test('somebody\'s unpublished change of a default view is not live before the question, and one approval is enough', async () => {
  // The build saves a view of its own on the table before it comes to the default one, and owes its publish.
  const withView = (base, description) => ({ ...base, views: [{ entity: 'hed_loan', name: 'Mine', columns: ['hed_name'], description }] });
  const [before, after] = [withView(BEFORE, 'Old.'), withView(AFTER, 'New.')];
  const published = (at, id) => widths(rowOf(at, id, 'published'));
  for (const publish of [true, false]) {
    for (const killed of [false, true]) {
      const at = world();
      assert.equal(await at.build(before), null);
      // Somebody else's width, and an edit of the folder's copy that was never sent: the build asks for the sake of the second, and the first must not be live before.
      const edited = (view) => { const file = path.join(at.folder, 'views', `${view}.json`); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), description: 'Written by hand' }, null, 2)); };
      const [id] = [...at.org.rowsOf('savedqueries')].find(([, row]) => row.data.name === 'Active Loans');
      const save = new RegExp(`^PATCH .*/savedqueries\\(${id}\\)`);
      if (killed) {
        // Ended before the answer: the folder has the edited copy, and nothing that says it was sent.
        at.lose(save, () => wider(at, 470)(id));
        assert.match((await at.build(after, { publish })).message, /may hold a write the workspace did not record/);
        fs.unlinkSync(path.join(at.folder, 'default-view-holds.json'));
        edited(id);
      } else {
        at.meet(save, async (view) => { await wider(at, 470)(view); edited(view); });
        assert.equal((await at.build(after, { publish })).code, 'version-conflict');
      }
      const live = published(at, id);
      assert.ok(!live.includes('note 470'), 'the run that stopped published nothing of it');
      const stop = await at.build(after, { publish });
      assert.equal(stop && stop.code, 'save-conflict', stop && stop.stack);
      assert.match(stop.message, /did not publish[^]*\n {2}- hed_note: 150 wide, saved as 470/);
      assert.deepEqual(published(at, id), live);
      if (killed) {
        // The save had arrived, so there is nothing to save: what the view does not have of the edit is said, once the width may go live.
        assert.equal(await at.build(after, { publish, authorizedOverwrite: new Set([keyOf(stop)]) }), null);
        assert.match(at.dropped().join('\n'), /"Active Loans" of hed_loan: .*dropped:\n {2}- the view: description: "Written by hand"/);
        assert.deepEqual([published(at, id), at.records()], [['name 300', 'note 470', 'phone 150'], []]);
        continue;
      }
      assert.equal(stop && stop.code, 'save-conflict', stop && stop.stack);
      assert.match(stop.message, /description: "Written by hand" in the edit that was not saved/);
      assert.deepEqual(published(at, id), live);
      assert.match(at.warned().join('\n'), /^table hed_loan was not published: a view of hed_loan waits to be settled \(see the stop\)/m);
      assert.equal(await at.build(after, { publish, authorizedOverwrite: new Set([keyOf(stop)]) }), null, `${publish} ${killed}`);
      assert.deepEqual([published(at, id), at.records(), at.org.unpublished()], [['name 300', 'note 470', 'phone 150'], [], []]);
    }
  }
});

test('a view that was saved already is not sent once more, only published', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at);
  const [stop, wrote] = await writes(at, () => at.build(AFTER));
  assert.equal(stop, null);
  assert.deepEqual(wrote.filter((one) => one.startsWith('PATCH') && one.includes(id)), []);
  assert.deepEqual(widths(rowOf(at, id, 'published')), ['name 300', 'note 150', 'phone 150']);
});
test('a save of a default view that never arrived: the stop shows both, and the approval lets the build save it', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at, { arrives: false });
  const [stop, wrote] = await writes(at, () => at.build(AFTER));
  held(at, stop, wrote, id);
  assert.match(stop.message, /sent: .*hed_phone 150.*\n.*there now: [^\n]*hed_note 150(?!.*hed_phone)/);
  assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
  assert.deepEqual(widths(rowOf(at, id, 'published')), ['name 300', 'note 150', 'phone 150']);
  assert.deepEqual([holdsOf(at), at.records()], [[], []]);
});

// Both at once: the save was refused, for somebody had changed the view, so it waits; and the save of the next run got no answer, so it is held as well.
test('a default view that waits for a refused save, and whose next save got no answer: what somebody changed stays, the new column comes, and nothing is live before it is settled', async () => {
  for (const arrives of [true, false]) {
    const at = world();
    assert.equal(await at.build(BEFORE), null);
    const [active] = [...at.org.rowsOf('savedqueries')].find(([, row]) => row.data.name === 'Active Loans');
    at.meet(new RegExp(`^PATCH .*/savedqueries\\(${active}\\)`), wider(at, 470));
    assert.equal((await at.build(AFTER)).code, 'version-conflict');
    assert.equal(at.records().length, 1);
    // The width is saved and not published, so the build asks before it would put it live; what is saved with that approval is not asked about again.
    const asks = await at.build(AFTER);
    assert.equal(asks && asks.code, 'save-conflict', asks && asks.stack);
    assert.equal(await lost(at, { arrives, authorizedOverwrite: new Set([keyOf(asks)]) }), active);
    assert.ok(!widths(rowOf(at, active, 'published')).includes('note 470'), 'not live while nothing is settled');
    let [stop, wrote] = await writes(at, () => at.build(AFTER));
    if (!arrives) {
      held(at, stop, wrote, active);
      assert.match(stop.message, /sent: .*hed_phone 150.*\n.*there now: [^\n]*hed_note 470(?!.*hed_phone)/);
      [stop, wrote] = await writes(at, () => at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }));
    }
    assert.equal(stop, null, stop && stop.stack);
    assert.equal(wrote.filter((one) => one.startsWith('PATCH') && one.includes(active)).length, arrives ? 0 : 1);
    for (const layer of ['data', 'published']) assert.deepEqual(widths(rowOf(at, active, layer)), ['name 300', 'note 470', 'phone 150'], `${arrives} ${layer}`);
    assert.deepEqual([holdsOf(at), at.records()], [[], []]);
    assert.equal(await at.build(AFTER), null);
  }
});

test('a held default view that cannot be read stays held, and the run after that finishes', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at);
  at.watch((request) => { if (request.startsWith('GET ') && request.includes(`/savedqueries(${id})/`)) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  const [stop, wrote] = await writes(at, () => at.build(AFTER, { maxRetries: 0 }));
  at.watch(null);
  held(at, stop, wrote, id);
  assert.match(stop.message, /^views failed: Run the same command again|^Run the same command again/);
  assert.doesNotMatch(stop.message, /--authorize/);
  assert.equal(await at.build(AFTER), null);
  assert.deepEqual(holdsOf(at), []);
});

test('a hold of an earlier version does not say what was sent: the view is shown, and an approval lets it go', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at);
  const file = path.join(at.folder, 'default-view-holds.json');
  const { version, holds } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ version, holds }));
  const [stop, wrote] = await writes(at, () => at.build(AFTER));
  held(at, stop, wrote, id);
  assert.match(stop.message, /not known what/);
  assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
  assert.deepEqual([holdsOf(at), widths(rowOf(at, id, 'published'))], [[], ['name 300', 'note 150', 'phone 150']]);
});

test('a default view saved again after a conflict, and that answer lost: what was sent is known there too', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  at.meet(PATCH, (id) => at.other(`/savedqueries(${id})`, { description: 'Theirs.' }));
  assert.equal((await at.build(AFTER)).code, 'version-conflict');
  // The view had no description, and a plain read answers the saved one there as if it were live (live-verified). Off (that read believed): it is published, and nobody was asked.
  const asks = await at.build(AFTER);
  assert.match(asks && asks.message, /did not publish[^]*\n {2}- description: nothing, saved as "Theirs\."$/);
  const id = await lost(at, { authorizedOverwrite: new Set([keyOf(asks)]) });
  assert.equal(await at.build(AFTER), null);
  assert.deepEqual([holdsOf(at), at.records(), rowOf(at, id).description], [[], [], 'Theirs.']);
  assert.deepEqual(widths(rowOf(at, id, 'published')), ['name 300', 'note 150', 'phone 150']);
});

test('a held view of a table the spec no longer has is settled by the same build, so no teardown waits for it for ever', async () => {
  const other = { ...BEFORE, entities: [{ schemaName: 'hed_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'hed_name', displayName: 'Name' }, columns: [] }], app: { name: 'Other Desk' },
    appShell: { areas: [{ label: 'Desk', groups: [{ label: 'Work', subAreas: [{ entity: 'hed_item' }] }] }] } };
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at, { then: (view) => wider(at, 470)(view) });
  const [stop, wrote] = await writes(at, () => at.build(other));
  held(at, stop, wrote, id);
  assert.equal(await at.build(other, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
  assert.deepEqual([holdsOf(at), widths(rowOf(at, id))], [[], ['name 300', 'note 470', 'phone 150']]);
});

test('a table whose default views are left alone from now on is let go in the same way', async () => {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  const id = await lost(at);
  assert.equal(await at.build(spec(['Note', 'Phone'], { enrichDefaultViews: false })), null);
  assert.deepEqual([holdsOf(at), at.records()], [[], []]);
  assert.deepEqual(widths(rowOf(at, id)), ['name 300', 'note 150', 'phone 150']);
});