'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard whose edit was sent and never answered (engine/features/dashboards/dashboard-lost-edit.js), with the vendored SDK and the build as the
// command runs it, over the stateful stand-in for Dataverse: the same command again finishes when the dashboard holds exactly what was sent, and otherwise stops
// with both shown and an approval that is good for exactly that.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, keyOf } = require('../helpers/save-conflict-world.js');

const spec = (tiles, more = {}) => ({
  schemaVersion: 1, solution: { uniqueName: 'DashDesk', displayName: 'Dash Desk', publisherPrefix: 'das' }, app: { name: 'Dash Desk' },
  entities: [{ schemaName: 'das_loan', displayName: 'Loan', pluralName: 'Loans', enrichDefaultViews: false, primaryAttribute: { schemaName: 'das_name', displayName: 'Name' }, columns: [{ schemaName: 'das_note', displayName: 'Note', type: 'Text' }] }],
  views: ['Mine', 'Yours'].map((name) => ({ entity: 'das_loan', name, columns: ['das_name'] })),
  dashboards: [{ name: 'Board', key: 'board', reconcile: 'declared', tiles: tiles.map((view) => ({ key: view.toLowerCase(), type: 'list', entity: 'das_loan', view })), ...more }],
  appShell: { areas: [{ label: 'Desk', groups: [{ label: 'Work', subAreas: [{ entity: 'das_loan' }] }] }] },
});
const [BEFORE, AFTER] = [spec(['Mine']), spec(['Mine', 'Yours'])];
const EDIT = /^PATCH .*\/systemforms\(/;
const board = (at) => [...at.org.rowsOf('systemforms').values()].find((row) => row.data.name === 'Board');
const tilesOf = (row) => (row.formxml.match(/<control /g) || []).length;
const layers = (at) => [board(at).data, board(at).published].map(tilesOf);
const describe = (at, text) => at.other(`/systemforms(${board(at).id})`, { description: text });
/** What `run` sent for dashboards: every write of one, and every publish that names one. */
async function wrote(at, run) {
  const from = at.org.requests.length;
  const answer = await run();
  return [answer, at.org.requests.slice(from).filter((one) => one.method !== 'GET' && (/systemforms/.test(one.path) || /<dashboard/.test(JSON.stringify(one.body || '')))).map((one) => `${one.method} ${one.path}`)];
}
async function lost({ arrives = true, then, after = AFTER } = {}) {
  const at = world();
  assert.equal(await at.build(BEFORE), null);
  if (arrives) at.lose(EDIT, then && (() => then(at)));
  else at.watch((request) => { if (!EDIT.test(request)) return; at.watch(null); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  const stop = await at.build(after);
  at.watch(null);
  assert.match(stop && stop.message, /dashboard-write-unknown/, stop && stop.stack);
  assert.match(stop.message, /Run the same command again: it reads the dashboard/);
  return at;
}
function held(stop, sent) {
  assert.match(stop && stop.message, /^dashboards failed: declared dashboard "board": [a-z-]+ \u2014 Run the same command with --authorize "overwrite:dashboard-held:board@/, stop && stop.stack);
  assert.deepEqual(sent, []);
}

test('a dashboard that holds exactly what was sent: an approval of the copy that is left commits it and puts it live, and it is never sent again', async () => {
  const at = await lost();
  const [stop, none] = await wrote(at, () => at.build(AFTER));
  held(stop, none);
  assert.match(stop.message, /the dashboard holds what was sent, as far as that was written down/);
  assert.match(stop.message, /There now: the tiles "mine", "yours"/);
  assert.match(stop.message, /[:;] the tile "yours": /);
  const [end, sent] = await wrote(at, () => at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }));
  assert.equal(end, null);
  assert.deepEqual(sent.filter((one) => one.startsWith('PATCH')), [], 'the edit is never sent again');
  assert.deepEqual(layers(at), [2, 2]);
  assert.deepEqual(await wrote(at, () => at.build(AFTER)), [null, []]);
});

test('where the whole copy is what the dashboard holds there is nothing to ask', async () => {
  const described = spec(['Mine'], { description: 'Ours.' });
  const at = await lost({ after: described });
  const [end, sent] = await wrote(at, () => at.build(described));
  assert.equal(end, null);
  assert.deepEqual(sent.filter((one) => one.startsWith('PATCH')), []);
  assert.equal(board(at).published.description, 'Ours.');
});
test('a dashboard somebody changed after the lost edit: nothing is written or published, and only an approval of exactly that goes on', async () => {
  const at = await lost({ then: (here) => describe(here, 'Theirs.') });
  const [stop, sent] = await wrote(at, () => at.build(AFTER));
  held(stop, sent);
  assert.match(stop.message, /There now: .*"Theirs\."/);
  await describe(at, 'Theirs, again.');
  const [second, sentAgain] = await wrote(at, () => at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }));
  held(second, sentAgain);
  assert.notEqual(keyOf(second), keyOf(stop));
  // From here every check of an ordinary change is asked: the tile of the lost edit is there, and the spec has to name it.
  const third = await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(second)]) });
  assert.match(third && third.message, /dashboard-tile-match-unpinned/);
  assert.equal(board(at).data.description, 'Theirs, again.');
});

test('an edit that never arrived: the stop says so, and the approval lets the build make it', async () => {
  const at = await lost({ arrives: false });
  const [stop, sent] = await wrote(at, () => at.build(AFTER));
  held(stop, sent);
  assert.match(stop.message, /as it was before, so the edit has not arrived/);
  assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
  assert.deepEqual(layers(at), [2, 2]);
  assert.deepEqual(await wrote(at, () => at.build(AFTER)), [null, []]);
});

test('a new name of a tile that never arrived is listed as what the copy and the dashboard differ in', async () => {
  const named = spec(['Mine']);
  named.dashboards[0].tiles[0].name = 'Renamed';
  const at = await lost({ arrives: false, after: named });
  const [stop, sent] = await wrote(at, () => at.build(named));
  held(stop, sent);
  assert.match(stop.message, /as it was before, so the edit has not arrived/);
  assert.match(stop.message, /differ here \([^)]*\): the tile "mine": its caption: "Renamed" in the copy, "Mine" there/);
  assert.equal(await at.build(named, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
});

test('a dashboard that cannot be read after a lost edit stays as it is, with no approval offered, and the run after that finishes', async () => {
  const at = await lost();
  const id = board(at).id;
  at.watch((request) => { if (request.startsWith('GET ') && request.includes(`/systemforms(${id})/`)) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  const [stop, sent] = await wrote(at, () => at.build(AFTER, { maxRetries: 0 }));
  at.watch(null);
  assert.ok(stop);
  assert.doesNotMatch(stop.message, /--authorize/);
  assert.deepEqual(sent, []);
  assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(await at.build(AFTER))]) }), null);
  assert.deepEqual(layers(at), [2, 2]);
});

test('a build that stops at a dashboard does not publish the tables it shows, with and without the publish phase, and the build that settles it does', async () => {
  const described = (one, text) => ({ ...one, views: one.views.map((view) => ({ ...view, description: text })) });
  const published = (at, from) => at.org.requests.slice(from).filter((one) => one.path === '/PublishXml' && JSON.stringify(one.body).includes('<entity>das_loan</entity>')).length;
  for (const publish of [true, false]) {
    const at = await lost({ then: (here) => describe(here, 'Theirs.') });
    const next = described(AFTER, 'Ours.');
    let from = at.org.requests.length;
    const stop = await at.build(next, { publish });
    held(stop, []);
    assert.deepEqual([published(at, from), at.org.unpublished().filter((row) => row.startsWith('savedqueries ')).length], [0, 2], 'the views are saved, and not live');
    const told = at.warned().filter((line) => line.startsWith('table das_loan '));
    assert.deepEqual(told, ['table das_loan was not published: the dashboard "Board", which shows das_loan, waits to be settled (see the stop). What was saved on the table stays saved; the build that settles it publishes the table']);
    // A tile it then asks about is a question too.
    from = at.org.requests.length;
    const tile = await at.build(next, { publish, authorizedOverwrite: new Set([keyOf(stop)]) });
    assert.match(tile && tile.message, /dashboard-tile-match-unpinned/);
    assert.equal(published(at, from), 0);
  }
  const at = await lost({ arrives: false });
  const next = described(AFTER, 'Ours.');
  const stop = await at.build(next, { publish: false });
  assert.equal(await at.build(next, { publish: false, authorizedOverwrite: new Set([keyOf(stop)]) }), null);
  assert.deepEqual([layers(at), at.org.unpublished()], [[2, 2], []]);
});

test('a copy somebody edited after the lost edit stays, whatever they edited, and an approval of the copy before is not one of it', async () => {
  const at = await lost();
  const file = path.join(at.folder, 'dashboards', `${board(at).id}.json`);
  const whole = fs.readFileSync(file, 'utf8');
  const before = keyOf(await at.build(AFTER));
  for (const [edit, line] of [
    [(copy) => { copy.enabledForMobile = !copy.enabledForMobile; }, /[:;] the dashboard: its enabledForMobile: true in the copy, false there/],
    [(copy) => { copy.components[0].position.rowIndex = 7; }, /[:;] the tile "mine": its position\.rowIndex: 7 in the copy, 0 there/],
    [(copy) => { copy.components[0].bag.c[0].node.c[0].a[0][1] = 'Theirs'; }, /[:;] the tile "mine": its label in the language 1033: "Theirs" in the copy, "Mine" there/],
    [(copy) => { copy.components[1].name = 'Ours'; }, /[:;] the tile "yours": its caption: "Ours" in the copy, "Yours" there/],
    [(copy) => { copy.more = 'by hand'; }, /[:;] the dashboard: its more: "by hand" in the copy, nothing there/],
  ]) {
    const copy = JSON.parse(whole);
    edit(copy);
    const edited = JSON.stringify(copy, null, 2);
    fs.writeFileSync(file, edited);
    const [stop, sent] = await wrote(at, () => at.build(AFTER, { authorizedOverwrite: new Set([before]) }));
    held(stop, sent);
    assert.match(stop.message, line);
    assert.notEqual(keyOf(stop), before, String(edit));
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
  }
});

test('a caption somebody changed in another language is listed', async () => {
  const at = world();
  at.org.pageServer.languages.provisioned.push(1036);
  assert.equal(await at.build(BEFORE), null);
  at.lose(EDIT, async () => {
    const { formxml } = board(at).data;
    const next = formxml.replace(/(<label description="Mine" languagecode="1033" \/>)(<label description="[^"]*" languagecode="1036" \/>)?/, '$1<label description="Les miens" languagecode="1036" />');
    assert.notEqual(next, formxml);
    await at.other(`/systemforms(${board(at).id})`, { formxml: next });
  });
  assert.ok(await at.build(AFTER));
  const [stop, sent] = await wrote(at, () => at.build(AFTER));
  held(stop, sent);
  assert.match(stop.message, /[:;] the tile "mine": its label in the language 1036: [^;]*"Les miens"/);
});
// An earlier publish is still owed when the edit is lost, and somebody drafts a caption in another language: the draft is saved and not published.
test('a lost edit over an owed publish, and a draft in another language: nothing is published and the debt stays, in the build\'s language and in the other one', async () => {
  for (const drafted of [false, true]) {
    const at = world();
    at.org.pageServer.languages.provisioned.push(1036);
    assert.equal(await at.build(BEFORE), null);
    const store = path.join(at.folder, fs.readdirSync(at.folder).find((name) => name.startsWith('managed-bindings.')));
    const debt = () => JSON.parse(fs.readFileSync(store, 'utf8')).groups.map((group) => group.publication.state);
    const all = JSON.parse(fs.readFileSync(store, 'utf8'));
    Object.assign(all.groups[0].publication, { state: 'owed', dispatchToken: null });
    fs.writeFileSync(store, JSON.stringify(all));
    board(at).published = { ...board(at).published, description: 'As it was.' };
    at.lose(EDIT);
    assert.match((await at.build(AFTER)).message, /dashboard-write-unknown/);
    assert.deepEqual(debt(), ['owed']);
    if (!drafted) {
      const [stop, sent] = await wrote(at, () => at.build(AFTER));
      held(stop, sent);
      assert.deepEqual(debt(), ['owed']);
      assert.equal(await at.build(AFTER, { authorizedOverwrite: new Set([keyOf(stop)]) }), null);
      assert.deepEqual([layers(at), debt()], [[2, 2], ['confirmed']]);
      continue;
    }
    const { formxml } = board(at).data;
    const draft = formxml.replace(/(<label description="Mine" languagecode="1033" \/>)(<label description="[^"]*" languagecode="1036" \/>)?/, '$1<label description="Les miens" languagecode="1036" />');
    assert.notEqual(draft, formxml);
    await at.other(`/systemforms(${board(at).id})`, { formxml: draft });
    for (const languageCode of [1033, 1036]) {
      const [stop, sent] = await wrote(at, () => at.build(AFTER, { languageCode }));
      assert.ok(stop, `${languageCode}`);
      assert.match(stop.message, /declared dashboard "board"/);
      assert.deepEqual([sent, debt(), tilesOf(board(at).published), board(at).data.formxml === draft], [[], ['owed'], 1, true], `${languageCode}: ${stop.message}`);
    }
  }
});