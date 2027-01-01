'use strict'; // @test area=build layer=root kind=behaviour

// A save the service refused because the row had moved (HTTP 412), and the same command again (engine/features/app/save-conflict.js): with the vendored
// SDK, the build as the command runs it and the stateful stand-in for Dataverse. Before, the workspace kept the copy that could not be saved and
// every later build of the folder stopped at it. Another writer saves the row right before the build does, so the refusal is the stand-in's own.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { saveConflictStore } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'save-conflicts.js'));
const { waitingNote } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'workspace-binding.js'));

const spec = (more = {}) => ({
  schemaVersion: 1, solution: { uniqueName: 'ConflictDesk', displayName: 'Conflict Desk', publisherPrefix: 'cnf' },
  app: { name: 'Conflict Desk', description: 'One.', ...(more.app || {}) },
  entities: [{ schemaName: 'cnf_loan', displayName: 'Loan', pluralName: 'Loans', primaryAttribute: { schemaName: 'cnf_name', displayName: 'Name' }, columns: [{ schemaName: 'cnf_note', displayName: 'Note', type: 'Text' }] }],
  appShell: { areas: [{ label: 'Desk', groups: [{ label: more.group || 'Work', subAreas: [{ entity: 'cnf_loan' }] }] }] },
});

const NAVIGATION = /^PATCH .*\/sitemaps\(/;
const HEADER = /^PATCH .*\/appmodules\(/;
const DEFAULT_VIEW = /^PATCH .*\/savedqueries\(/;

/** An environment and an app folder. `meet(which, change)` has another writer save right before the build's next conditional save of that kind. */
function world() {
  const org = createLifecycleOrg({ baseLanguage: 1033 });
  let waiting = null;
  const observer = { transport: (request) => async (sent) => {
    const ifMatch = Object.keys(sent.headers || {}).some((name) => name.toLowerCase() === 'if-match');
    if (waiting && ifMatch && waiting.which.test(`${sent.method} ${sent.url}`)) {
      const { change, before } = waiting;
      waiting = null;
      if (before) before();
      await change(/\(([^)]+)\)/.exec(sent.url)[1].toLowerCase());
    }
    return request(sent);
  } };
  const harness = createLifecycleHarness(org, makeTempDir('save-conflict-'), { observer });
  const other = async (where, body) => assert.equal((await org.request({ method: 'PATCH', url: `${org.API}${where}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).statusCode, 204);
  const only = (set) => [...org.rowsOf(set).values()][0];
  const build = async (what, options = {}) => {
    try {
      const { result } = await harness.build(what, { verify: false, sampleData: false, ...options });
      return result.ok === false ? { code: 'refused', message: (result.errors || []).join(' ') } : null;
    } catch (error) { return error; }
  };
  return {
    org, build, folder: harness.workspaceDir, other, app: () => only('appmodules').data, map: () => only('sitemaps').data.sitemapxml,
    meet(which, change, before) { waiting = { which, change, before }; },
    records: () => (fs.existsSync(path.join(harness.workspaceDir, 'save-conflicts')) ? fs.readdirSync(path.join(harness.workspaceDir, 'save-conflicts')) : []),
    touchApp: (description) => () => other(`/appmodules(${only('appmodules').id})`, { description }),
    saveMap: (edit = (xml) => xml) => (id) => other(`/sitemaps(${id})`, { sitemapxml: edit(org.rowsOf('sitemaps').get(id).data.sitemapxml) }),
  };
}
const keyOf = (stop) => /--authorize "overwrite:([^"]+)"/.exec(stop.message)[1];
const refused = (stop) => { assert.equal(stop && stop.code, 'version-conflict', stop && stop.stack); assert.match(stop.message, /^[\w-]+ failed: Run the same command again/); assert.doesNotMatch(stop.message, /Maker/); };

test('the navigation: refused once, and the same command again saves it', async () => {
  const at = world();
  assert.equal(await at.build(spec()), null);
  assert.ok(!fs.existsSync(path.join(at.folder, 'save-conflicts')), 'a build that meets no conflict writes nothing for one');
  at.meet(NAVIGATION, at.saveMap());
  refused(await at.build(spec({ group: 'Counter' })));
  assert.equal(at.records().length, 1);
  assert.match(waitingNote(at.folder), /^An earlier build has an edit of the app "Conflict Desk" that it could not save\./);
  assert.equal(await at.build(spec({ group: 'Counter' })), null);
  assert.match(at.map(), /Title="Counter"/);
  assert.deepEqual([at.records(), waitingNote(at.folder)], [[], null]);
});

test('the navigation another build saved in the same way, and one somebody added to', async () => {
  const same = world();
  await same.build(spec());
  same.meet(NAVIGATION, same.saveMap((xml) => xml.replace('Title="Work"', 'Title="Counter"')));
  refused(await same.build(spec({ group: 'Counter' })));
  assert.equal(await same.build(spec({ group: 'Counter' })), null);

  const added = world();
  await added.build(spec());
  added.meet(NAVIGATION, added.saveMap((xml) => xml.replace('</Group>', '<SubArea Id="theirs" Url="https://contoso.example/help" /></Group>')));
  refused(await added.build(spec({ group: 'Counter' })));
  // The removal gate of the build asks first, and its approval is not the answer to this: an entry somebody added is theirs until it is named.
  assert.match((await added.build(spec({ group: 'Counter' }))).message, /contoso\.example\/help/);
  const stop = await added.build(spec({ group: 'Counter' }), { allowDestructive: true });
  assert.equal(stop.code, 'save-conflict', stop.stack);
  assert.match(stop.message, /the navigation entry theirs|navigation entry .*contoso\.example\/help/);
  assert.match(added.map(), /contoso\.example\/help/, 'and it is still there');
});

test('the description: theirs stays until the spec says it, or this very change is approved', async () => {
  const at = world();
  await at.build(spec());
  at.meet(HEADER, at.touchApp('Theirs.'));
  const ours = spec({ app: { description: 'Ours.' } });
  refused(await at.build(ours));
  const stop = await at.build(ours);
  assert.equal(stop.code, 'save-conflict', stop.stack);
  assert.match(stop.message, /^pages failed: To keep what is listed here, put it into the spec and run the same command again/);
  assert.equal(stop.message.split('\n').slice(1).join('\n'), '  - the app: description: changed there from "One." to "Theirs.", this build would save "Ours."');
  assert.equal(at.app().description, 'Theirs.');
  // The same stop again, with the same key; a change since makes another one.
  assert.equal(keyOf(await at.build(ours)), keyOf(stop));
  await at.touchApp('Theirs, later.')();
  const later = await at.build(ours, { authorizedOverwrite: [keyOf(stop)] });
  assert.equal(later.code, 'save-conflict');
  assert.match(later.message, /"Theirs, later\."/);
  assert.equal(at.app().description, 'Theirs, later.');
  // What the maker takes into the spec is no conflict any more, although the unsaved edit said something else: that one is approved by its key.
  const taken = await at.build(spec({ app: { description: 'Theirs, later.' } }));
  assert.match(taken.message, /"Ours\." in the edit that was not saved/);
  assert.equal(await at.build(spec({ app: { description: 'Theirs, later.' } }), { authorizedOverwrite: [keyOf(taken)] }), null);
  assert.deepEqual([at.app().description, at.records()], ['Theirs, later.', []]);
});

test('the columns of a default view: at the first build already, with and without the publish phase', async () => {
  for (const publish of [true, false]) {
    const at = world();
    let view = null;
    at.meet(DEFAULT_VIEW, (id) => { view = id; return at.other(`/savedqueries(${id})`, { description: 'Theirs.' }); });
    refused(await at.build(spec(), { publish }));
    assert.equal(at.records().length, 1);
    if (!publish) {
      // Deleted since: there is nothing to save it over, and no build stops at it.
      at.org.rowsOf('savedqueries').delete(view);
      assert.equal(await at.build(spec(), { publish }), null);
      assert.deepEqual(at.records(), []);
      continue;
    }
    assert.equal(await at.build(spec(), { publish }), null, `publish: ${publish}`);
    const { data } = at.org.rowsOf('savedqueries').get(view);
    assert.equal(data.description, 'Theirs.');
    assert.match(data.layoutxml, /cnf_note/);
    assert.deepEqual(at.records(), []);
    assert.deepEqual(at.org.unpublished(), [], 'and it is published');
  }
});

test('the columns somebody else changed in a default view stay until this very change is approved', async () => {
  const at = world();
  let view = null;
  const layout = () => at.org.rowsOf('savedqueries').get(view).data.layoutxml;
  at.meet(DEFAULT_VIEW, (id) => { view = id; return at.other(`/savedqueries(${id})`, { layoutxml: layout().replace(/width="\d+"/, 'width="333"') }); });
  refused(await at.build(spec()));
  const stop = await at.build(spec());
  assert.equal(stop.code, 'save-conflict', stop.stack);
  assert.match(stop.message, /\n {2}- the column cnf_name: width: changed there from \d+ to 333, this build would save \d+$/);
  assert.match(layout(), /width="333"/);
  // The stopped edit is taken back: only the recorded one waits, and the next run is held to nothing more.
  assert.match(waitingNote(at.folder), /has an edit of a default view of cnf_loan that/);
  assert.equal(await at.build(spec(), { authorizedOverwrite: [keyOf(stop)] }), null);
  assert.doesNotMatch(layout(), /width="333"/);
  assert.deepEqual(at.records(), []);
});

test('a third writer is one more stop, and both conflicts have to be passed', async () => {
  const at = world();
  await at.build(spec());
  const counter = spec({ group: 'Counter' });
  at.meet(NAVIGATION, at.saveMap((xml) => xml.replace('Title="Desk"', 'Title="Theirs"')));
  refused(await at.build(counter));
  const first = await at.build(counter);
  assert.equal(first.code, 'save-conflict');
  assert.equal(first.message.split('\n').slice(1).join('\n'), '  - the area "Desk": title: changed there from "Desk" to "Theirs", this build would save "Desk"');
  // Approved, and met again: what was approved was another state of the navigation.
  at.meet(NAVIGATION, at.saveMap((xml) => xml.replace('Title="Theirs"', 'Title="Third"')));
  refused(await at.build(counter, { authorizedOverwrite: [keyOf(first)] }));
  assert.equal(at.records().length, 2);
  const second = await at.build(counter, { authorizedOverwrite: [keyOf(first)] });
  assert.equal(second.code, 'save-conflict');
  assert.match(second.message, /from "Desk" to "Third"/);
  assert.match(at.map(), /Title="Third"/);
  assert.equal(await at.build(counter, { authorizedOverwrite: [keyOf(second)] }), null);
  assert.deepEqual(at.records(), []);
});

test('a folder an older version left behind is taken in the same way, wherever it was stopped', async () => {
  // What 2.31.1 and 2.32.0 leave: the edited copy, exactly as it stood when the save was refused, and no record.
  const left = (at) => { const copy = makeTempDir('save-conflict-left-'); return { take: () => fs.cpSync(at.folder, copy, { recursive: true, filter: (file) => !file.endsWith('.lock') }), put: () => { fs.rmSync(at.folder, { recursive: true, force: true }); fs.cpSync(copy, at.folder, { recursive: true }); } }; };
  for (const [which, more, change] of [[NAVIGATION, { group: 'Counter' }, 'saveMap'], [HEADER, { app: { description: 'Ours.' } }, 'touchApp']]) {
    const at = world();
    await at.build(spec());
    const old = left(at);
    at.meet(which, change === 'saveMap' ? at.saveMap() : at.touchApp('One.'), old.take);
    refused(await at.build(spec(more)));
    const [record] = at.records().map((name) => fs.readFileSync(path.join(at.folder, 'save-conflicts', name), 'utf8'));
    old.put();
    assert.deepEqual(at.records(), []);
    assert.match(waitingNote(at.folder), /has an edit of the app /);
    // A run that was stopped after it wrote the record and before it took the server's copy leaves both; the record is not written twice.
    saveConflictStore(at.folder).add('app', at.app().appmoduleid, record);
    at.meet(which, () => { assert.equal(at.records().length, 1); });
    assert.equal(await at.build(spec(more)), null);
    assert.deepEqual(at.records(), []);
  }
});

test('an edit made by hand in the folder is shown and kept, never thrown away', async () => {
  const at = world();
  await at.build(spec());
  const file = path.join(at.folder, 'apps', fs.readdirSync(path.join(at.folder, 'apps'))[0]);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), description: 'By hand.' }, null, 2));
  for (const moved of [false, true]) {
    if (moved) await at.touchApp('Theirs.')();
    const stop = await at.build(spec());
    assert.equal(stop.code, 'save-conflict', stop.stack);
    assert.match(stop.message, /"By hand\." in the edit that was not saved \(before: "One\."\)/);
    assert.match(at.records().map((name) => fs.readFileSync(path.join(at.folder, 'save-conflicts', name), 'utf8')).join(), /By hand\./);
  }
});

test('a record that cannot be used stops the save and names the file', async () => {
  const at = world();
  await at.build(spec());
  at.meet(NAVIGATION, at.saveMap());
  refused(await at.build(spec({ group: 'Counter' })));
  const file = path.join(at.folder, 'save-conflicts', at.records()[0]);
  const whole = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [text, why] of [['{', /it cannot be read/], [JSON.stringify({ ...whole, environment: 'https://fabrikam.crm.dynamics.com' }), /it was made for https:\/\/fabrikam/], [JSON.stringify({ ...whole, parser: 1 }), /another version of the plugin/]]) {
    fs.writeFileSync(file, text);
    const stop = await at.build(spec({ group: 'Counter' }));
    assert.equal(stop.code, 'save-conflict-unreadable', stop.stack);
    assert.match(stop.message, why);
    assert.ok(stop.message.includes(file));
    assert.doesNotMatch(at.map(), /Counter/);
  }
});

test('only the copy that was written down is moved away: one that another build has changed since stays', (t) => {
  const dir = makeTempDir('save-conflict-move-');
  const id = '11111111-2222-4333-8444-555555555555';
  const copy = path.join(dir, 'views', `${id}.json`);
  fs.mkdirSync(path.dirname(copy));
  const store = saveConflictStore(dir);
  fs.writeFileSync(copy, 'theirs');
  assert.equal(store.moveAway('view', id, (text) => text === 'ours'), false);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'theirs');
  // … and a copy they write while it is looked at is not written over.
  assert.equal(store.moveAway('view', id, () => { fs.writeFileSync(copy, 'newer'); return false; }), false);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'newer');
  // … nor on a drive without links.
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('no links here'), { code: 'EPERM' }); });
  assert.equal(store.moveAway('view', id, () => false), false);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'newer');
  store.moveAway('view', id, () => { fs.writeFileSync(copy, 'newest'); return false; });
  assert.equal(fs.readFileSync(copy, 'utf8'), 'newest');
  assert.equal(store.moveAway('view', id, (text) => text === 'newest'), true);
  assert.deepEqual([fs.existsSync(copy), fs.readdirSync(path.join(dir, 'save-conflicts'))], [false, []]);
});
