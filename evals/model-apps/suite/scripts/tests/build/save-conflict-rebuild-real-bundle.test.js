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
const { randomUUID } = require('node:crypto');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'maker-sdk.js'));
const { createAzHttpClient } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { baseOf } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'save-conflict-facts.js'));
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
  let [waiting, said, watch] = [null, [], null];
  const observer = { transport: (request) => async (sent) => {
    if (watch) await watch(`${sent.method} ${decodeURIComponent(sent.url)}`);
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
      said = [];
      const { result, warnings } = await harness.build(what, { verify: false, sampleData: false, ...options });
      said = warnings.filter((text) => /could not be saved/.test(text));
      return result.ok === false ? { code: 'refused', message: (result.errors || []).join(' ') } : null;
    } catch (error) { return error; }
  };
  return {
    org, build, dropped: () => said, folder: harness.workspaceDir, other, app: () => only('appmodules').data, map: () => only('sitemaps').data.sitemapxml,
    watch(fn) { watch = fn; },
    meet(which, change, before) { waiting = { which, change, before }; },
    records: () => (fs.existsSync(path.join(harness.workspaceDir, 'save-conflicts')) ? fs.readdirSync(path.join(harness.workspaceDir, 'save-conflicts')) : []),
    touchApp: (description) => () => other(`/appmodules(${only('appmodules').id})`, { description }),
    saveMap: (edit = (xml) => xml) => (id) => other(`/sitemaps(${id})`, { sitemapxml: edit(org.rowsOf('sitemaps').get(id).data.sitemapxml) }),
  };
}
const keyOf = (stop) => /--authorize "overwrite:([^"]+)"/.exec(stop.message)[1];
const refused = (stop) => { assert.equal(stop && stop.code, 'version-conflict', stop && stop.stack); assert.match(stop.message, /^[\w-]+ failed: Run the same command again/); assert.doesNotMatch(stop.message, /Maker|Re-fetch|[0-9a-f]{8}-[0-9a-f]{4}-/); };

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
  assert.match(stop.message, /\n {2}- the navigation entry .*(?:theirs|contoso\.example\/help).*: added there, in the group "Counter", this build would leave it out/);
  assert.match(added.map(), /contoso\.example\/help/, 'and it is still there');
  // One line with every approval the run needs: the key alone would meet the removal gate again.
  assert.match(stop.message, /run it with --allow-destructive --authorize "overwrite:app:/);
  assert.equal(await added.build(spec({ group: 'Counter' }), { allowDestructive: true, authorizedOverwrite: [keyOf(stop)] }), null);
  assert.doesNotMatch(added.map(), /contoso\.example\/help/);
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
  // What the maker takes into the spec, as the stop says to, is no conflict any more: this run saves what is there already.
  assert.equal(await at.build(spec({ app: { description: 'Theirs, later.' } })), null);
  assert.deepEqual([at.app().description, at.records()], ['Theirs, later.', []]);
  assert.equal(at.dropped().length, 1);
  assert.match(at.dropped()[0], /^The app "Conflict Desk": .*\n {2}- the app: description: "Ours\."$/);
});

test('a part of the unsaved edit that the spec no longer has stops a save that changes the environment', async () => {
  const at = world();
  await at.build(spec());
  at.meet(HEADER, at.touchApp('Theirs.'));
  refused(await at.build(spec({ app: { description: 'Ours.' } })));
  const other = spec({ app: { description: 'Theirs.' }, group: 'Counter' });
  const stop = await at.build(other);
  assert.equal(stop.code, 'save-conflict', stop.stack);
  assert.match(stop.message, /\n {2}- the app: description: "Ours\." in the edit that was not saved \(before: "One\."\), this build would save "Theirs\."$/);
  assert.doesNotMatch(at.map(), /Counter/);
  assert.equal(at.records().length, 1);
  assert.equal(await at.build(other, { authorizedOverwrite: [keyOf(stop)] }), null);
  assert.match(at.map(), /Counter/);
  assert.deepEqual([at.records(), at.dropped()], [[], []], 'approved by name: nothing more to say');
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

test('another app of the folder that is at its default views when a conflict is written down stops as well, wherever it was', async () => {
  const first = spec();
  // The second app shows one more column of the table, so each of its builds has an edit to make.
  const second = { ...spec({ group: 'Second' }), app: { name: 'Second Desk', uniqueName: 'cnf_second' } };
  second.entities[0].columns.push({ schemaName: 'cnf_phone', displayName: 'Phone', type: 'Text' });
  const at = world();
  assert.equal(await at.build(first), null);
  assert.equal(await at.build(second), null);
  const view = [...at.org.rowsOf('savedqueries').values()].find((row) => row.data.name === 'Active Loans').id;
  const layout = () => at.org.rowsOf('savedqueries').get(view).data.layoutxml;
  // Everything the first app's build asks of the views while it writes their columns, and the second app's whole build before each of them: it reads the view,
  // somebody makes a column wider, its save is refused and written down.
  const whole = [];
  at.watch((request) => { if (/savedqueries/.test(request)) whole.push(request); });
  assert.equal(await at.build(first), null);
  const last = whole.findLastIndex((request) => DEFAULT_VIEW.test(request));
  assert.ok(last > 2, whole.join('\n'));
  for (let k = 0; k <= last; k++) {
    let [seen, inner] = [-1, null];
    at.watch(async (request) => {
      if (inner || !/savedqueries/.test(request) || ++seen !== k) return;
      inner = {};
      at.meet(DEFAULT_VIEW, () => at.other(`/savedqueries(${view})`, { layoutxml: layout().replace(/width="\d+"/, `width="${400 + k}"`) }));
      inner.stop = await at.build(second);
    });
    const stop = await at.build(first);
    at.watch(null);
    refused(inner.stop);
    assert.ok(layout().includes(`width="${400 + k}"`), `their width is gone: the first app's build was at ${whole[k]}`);
    // Only a build that had saved this view before goes on.
    const saved = whole.slice(0, k).some((request) => DEFAULT_VIEW.test(request) && request.includes(view));
    assert.ok(stop ? ['save-conflict', 'version-conflict'].includes(stop.code) : saved, `${whole[k]}: ${stop && stop.stack}`);
    // Both builds say the same until it is settled, and then both go on.
    if (!k) assert.equal((await at.build(first)).code, 'save-conflict');
    const again = await at.build(second);
    assert.equal(again && again.code, 'save-conflict', again && again.stack);
    assert.equal(await at.build(second, { authorizedOverwrite: [keyOf(again)] }), null);
    if (!k) assert.equal(await at.build(first), null);
    assert.deepEqual(at.records(), []);
  }
});

test('a build that changes nothing is refused at a default view as well, and the next one is held to the other change', async () => {
  const at = world();
  assert.equal(await at.build(spec()), null);
  let view = null;
  const layout = () => at.org.rowsOf('savedqueries').get(view).data.layoutxml;
  at.meet(DEFAULT_VIEW, (id) => { view = id; return at.other(`/savedqueries(${id})`, { layoutxml: layout().replace(/width="\d+"/, 'width="333"') }); });
  const first = await at.build(spec());
  refused(first);
  // Nothing of this build's own is in the copy, so nothing there stops another build of the folder that is at this view too: no promise that it does.
  assert.doesNotMatch(first.message, /stops before it saves/);
  assert.match(first.message, /This build had no change of its own there, so another build in this folder that runs at the same time can still save its own columns over the other change/);
  assert.equal(at.records().length, 1);
  const stop = await at.build(spec());
  assert.equal(stop && stop.code, 'save-conflict', stop && stop.stack);
  assert.match(layout(), /width="333"/);
});

test('what the stop says to keep a default view as it is keeps it, and nothing waits after that', async () => {
  const at = world();
  let view = null;
  const layout = () => at.org.rowsOf('savedqueries').get(view).data.layoutxml;
  at.meet(DEFAULT_VIEW, (id) => { view = id; return at.other(`/savedqueries(${id})`, { layoutxml: layout().replace(/width="\d+"/, 'width="333"') }); });
  refused(await at.build(spec()));
  const stop = await at.build(spec());
  assert.match(stop.message, /To keep the view as it is, put "enrichDefaultViews": false on the table cnf_loan in the spec and run the same command again/);
  const left = spec();
  left.entities[0].enrichDefaultViews = false;
  assert.equal(await at.build(left), null);
  assert.match(layout(), /width="333"/);
  assert.match(at.dropped().join(), /^The default view "Active Loans" of cnf_loan: /);
  assert.deepEqual([at.records(), waitingNote(at.folder)], [[], null]);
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
  assert.match(waitingNote(at.folder), /has an edit of the view "Active Loans" of cnf_loan that/);
  assert.match(stop.message, /The default view "Active Loans" of cnf_loan was not saved/);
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
    assert.match(waitingNote(at.folder), /has an edit of the app "Conflict Desk" that/);
    // A run that was stopped after it wrote the record and before it took the server's copy leaves both; the record is not written twice.
    saveConflictStore(at.folder).add('app', at.app().appmoduleid, record);
    at.meet(which, () => { assert.equal(at.records().length, 1); });
    assert.equal(await at.build(spec(more)), null);
    assert.deepEqual(at.records(), []);
  }
});

test('an edit made by hand in the folder is never thrown away without a word', async () => {
  const at = world();
  await at.build(spec());
  const file = path.join(at.folder, 'apps', fs.readdirSync(path.join(at.folder, 'apps'))[0]);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), description: 'By hand.' }, null, 2));
  // A save that changes the environment does not go over it.
  for (const moved of [false, true]) {
    if (moved) await at.touchApp('Theirs.')();
    const stop = await at.build(spec({ app: { description: 'Ours.' } }));
    assert.equal(stop.code, 'save-conflict', stop.stack);
    assert.match(stop.message, /"By hand\." in the edit that was not saved \(before: "One\."\)/);
    assert.match(at.records().map((name) => fs.readFileSync(path.join(at.folder, 'save-conflicts', name), 'utf8')).join(), /By hand\./);
  }
  // One that changes nothing there goes on and says it, whole.
  assert.equal(await at.build(spec({ app: { description: 'Theirs.' } })), null);
  assert.match(at.dropped().join(), /- the app: description: "By hand\."/);
  assert.deepEqual(at.records(), []);
});

test('a run that ended after it had moved the edited copy away and before it read the server\'s: every later run reads it, and finishes', async () => {
  const left = spec();
  left.entities[0].enrichDefaultViews = false;
  const one = spec({ group: 'Counter' });
  for (const [which, folder, next] of [[DEFAULT_VIEW, 'views', left], [DEFAULT_VIEW, 'views', spec()], [NAVIGATION, 'apps', one], [HEADER, 'apps', spec({ app: { description: 'Ours.' } })]]) {
    for (const aside of [false, true]) {
      const at = world();
      if (which !== DEFAULT_VIEW) assert.equal(await at.build(spec()), null);
      let id = null;
      at.meet(which, (row) => { id = which === DEFAULT_VIEW ? row : at.app().appmoduleid; return which === DEFAULT_VIEW ? at.other(`/savedqueries(${row})`, { description: 'Theirs.' }) : which === HEADER ? at.touchApp('One.')() : at.saveMap()(row); });
      refused(await at.build(which === DEFAULT_VIEW ? spec() : next));
      const copy = path.join(at.folder, folder, `${id}.json`);
      if (aside) fs.renameSync(copy, path.join(at.folder, 'save-conflicts', `${folder === 'views' ? 'view' : 'app'}.${id}.${randomUUID()}.copy`)); else fs.unlinkSync(copy);
      const stop = await at.build(next);
      assert.equal(stop, null, `${which}, ${next === left ? 'default views left alone' : 'the same command'}: ${stop && stop.stack}`);
      assert.deepEqual([at.records(), fs.existsSync(copy)], [[], true]);
      assert.equal(await at.build(next), null);
    }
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
    assert.match(String(stop && stop.message), why);
    assert.ok(stop.message.includes(file));
    assert.doesNotMatch(at.map(), /Counter/);
  }
});

test('the base of a copy is the state the server gave, whatever a run took out, put in or moved, at every level', async () => {
  const at = world();
  await at.build(spec());
  const httpClient = createAzHttpClient(at.org.origin, { getToken: () => 'token', request: (sent) => at.org.request(sent), sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(at.folder), instanceUrl: at.org.origin, httpClient, languageCode: 1033 });
  let seed = 11;
  const draw = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const shaken = (list, make) => {
    const next = [...list];
    for (let n = draw(4); n > 0; n--) { if (draw(2)) next.splice(draw(next.length + 1), 1 + draw(5)); else next.splice(draw(next.length + 1), 0, ...Array.from({ length: draw(5) }, make)); }
    return draw(3) ? next : next.reverse();
  };
  const id = at.app().appmoduleid;
  const file = path.join(at.folder, 'apps', `${id}.json`);
  const entry = () => ({ id: `e${draw(1e6)}`, title: `t${draw(9)}`, type: 'URL', url: `https://contoso.example/${draw(1e6)}` });
  const groups = () => ({ id: `g${draw(1e6)}`, title: 'G', subAreas: Array.from({ length: draw(8) }, entry) });
  await at.saveMap(() => `<SiteMap><Area Id="a" Title="A">${Array.from({ length: 7 }, (_, g) => `<Group Id="g${g}" Title="G${g}">${Array.from({ length: 7 }, (__, e) => `<SubArea Id="e${g}${e}" Url="https://contoso.example/${g}/${e}" Title="t" />`).join('')}</Group>`).join('')}</Area></SiteMap>`)([...at.org.rowsOf('sitemaps').keys()][0]);
  await sdk.fetchArtifact('app', id, { overwrite: true });
  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(base.siteMap.areas[0].groups.length, 7);
  for (let i = 0; i < 300; i++) {
    const copy = structuredClone(base);
    const area = copy.siteMap.areas[0];
    for (const one of area.groups) if (draw(2)) one.subAreas = shaken(one.subAreas, entry);
    area.groups = shaken(area.groups, groups);
    if (draw(3) === 0) copy.siteMap.areas = shaken(copy.siteMap.areas, () => ({ id: `a${draw(99)}`, title: 'A', groups: [groups()] }));
    fs.writeFileSync(file, JSON.stringify(copy, null, 2));
    const { changes } = await sdk.diffArtifact('app', id);
    assert.deepEqual(baseOf(copy, changes), base, `case ${i}`);
  }
});

test('only the copy that was written down is moved away: one that another build has changed since stays', (t) => {
  const dir = makeTempDir('save-conflict-move-');
  const id = '11111111-2222-4333-8444-555555555555';
  const copy = path.join(dir, 'views', `${id}.json`);
  fs.mkdirSync(path.dirname(copy));
  const store = saveConflictStore(dir);
  fs.writeFileSync(copy, 'theirs');
  const kept = () => store.displaced('view').map((one) => one.text);
  assert.deepEqual(store.moveAway('view', id, (text) => text === 'ours'), { kept: null });
  assert.deepEqual([fs.readFileSync(copy, 'utf8'), kept()], ['theirs', []]);
  // Another build writes the same copy while this one is looked at: the newer one stands, and the one moved away is kept, as nobody else has it.
  const first = store.moveAway('view', id, () => { fs.writeFileSync(copy, 'newer'); return false; });
  assert.deepEqual([fs.readFileSync(copy, 'utf8'), kept(), store.displaced('view')[0].name], ['newer', ['theirs'], first.kept]);
  // The same on a drive without links, and with that write at the very moment: nothing is made at the place, so nothing there is ever taken away.
  fs.unlinkSync(path.join(dir, 'save-conflicts', first.kept));
  const mocked = t.mock.method(fs, 'linkSync', () => { fs.writeFileSync(copy, 'newest'); throw Object.assign(new Error('no links here'), { code: 'EPERM' }); });
  store.moveAway('view', id, () => false);
  assert.deepEqual([fs.readFileSync(copy, 'utf8'), kept()], ['newest', ['newer']]);
  mocked.mock.mockImplementation(() => { throw Object.assign(new Error('no links here'), { code: 'EPERM' }); });
  fs.unlinkSync(path.join(dir, 'save-conflicts', store.displaced('view')[0].name));
  store.moveAway('view', id, () => false);
  assert.deepEqual([fs.existsSync(copy), kept()], [false, ['newest']]);
  fs.writeFileSync(copy, 'ours');
  assert.equal(store.moveAway('view', id, (text) => text === 'ours'), null);
  assert.deepEqual([fs.existsSync(copy), kept()], [false, ['newest']]);
});

test('a copy of another artifact that cannot be read stops nobody who knows its own id', (t) => {
  const dir = makeTempDir('save-conflict-aside-');
  const [mine, other] = [randomUUID(), randomUUID()];
  fs.mkdirSync(path.join(dir, 'save-conflicts'));
  for (const id of [mine, other]) fs.writeFileSync(path.join(dir, 'save-conflicts', `app.${id}.${randomUUID()}.copy`), id);
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (String(file).includes(other)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return read(file, ...rest); });
  const store = saveConflictStore(dir);
  assert.deepEqual(store.displaced('app', mine.toUpperCase()).map((one) => one.text), [mine]);
  assert.throws(() => store.displaced('app', other), { code: 'EACCES' });
});

test('a copy that stands aside stops the build that is about to use it, by name, and no other', async () => {
  const at = world();
  await at.build(spec());
  const id = at.app().appmoduleid;
  const view = [...at.org.rowsOf('savedqueries').values()].find((row) => row.data.name === 'Active Loans').id;
  const copyOf = (folder, one) => JSON.parse(fs.readFileSync(path.join(at.folder, folder, `${one}.json`), 'utf8'));
  const aside = (type, one, content) => { const file = path.join(at.folder, 'save-conflicts', `${type}.${one}.${randomUUID()}.copy`); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(content)); return file; };
  // Another app's, and a view of another app's table: this build goes on and leaves them.
  const others = [aside('app', randomUUID(), { name: 'Another app' }), aside('view', randomUUID(), { name: 'Active Visits', entityLogicalName: 'cnf_visit' })];
  assert.equal(await at.build(spec({ group: 'Counter' })), null);
  assert.deepEqual(others.map((file) => fs.existsSync(file)), [true, true]);
  for (const [type, folder, one] of [['app', 'apps', id], ['view', 'views', view]]) {
    const file = aside(type, one, { ...copyOf(folder, one), description: 'By hand.' });
    const stop = await at.build(spec({ group: 'Work' }));
    assert.equal(stop.code, 'save-conflict-unreadable', stop.stack);
    assert.ok(stop.message.includes(file) && !others.some((other) => stop.message.includes(other)), stop.message);
    assert.ok(waitingNote(at.folder).includes(file));
    assert.match(at.map(), /Counter/);
    fs.unlinkSync(file);
  }
  // One that is written down has served: a run was interrupted right after it moved it.
  at.meet(NAVIGATION, at.saveMap());
  refused(await at.build(spec({ group: 'Work' })));
  const served = aside('app', id, JSON.parse(fs.readFileSync(path.join(at.folder, 'save-conflicts', at.records().find((name) => name.endsWith('.json'))), 'utf8')).local);
  assert.equal(await at.build(spec({ group: 'Work' })), null);
  assert.deepEqual([served, ...others].map((file) => fs.existsSync(file)), [false, true, true]);
});

test('a default view that waits stops a spec that now declares the view itself, in both ways, before it is edited', async () => {
  for (const more of [{}, { reconcile: 'declared' }]) {
    const at = world();
    let view = null;
    at.meet(DEFAULT_VIEW, (id) => { view = id; return at.other(`/savedqueries(${id})`, { description: 'Theirs.' }); });
    refused(await at.build(spec()));
    const row = () => at.org.rowsOf('savedqueries').get(view).data;
    const before = structuredClone(row());
    const declared = { ...spec(), views: [{ entity: 'cnf_loan', name: row().name, description: 'Ours.', columns: ['cnf_name', 'cnf_note'], ...more }] };
    const stop = await at.build(declared, { authorizedOverwrite: [`view:cnf_loan/${row().name.toLowerCase()}`] });
    assert.match(stop.message, /Take the view ".*" out of the spec's views and run the same command again/, stop.stack);
    assert.deepEqual(row(), before);
    assert.equal(at.records().length, 1);
    assert.equal(await at.build(spec()), null);
    assert.deepEqual([row().description, at.records()], ['Theirs.', []]);
  }
});

test('only a folder that is not there holds no record: one that cannot be looked at stops the save', async (t) => {
  const at = world();
  await at.build(spec());
  at.meet(HEADER, at.touchApp('Theirs.'));
  refused(await at.build(spec({ app: { description: 'Ours.' } })));
  const lstat = fs.lstatSync;
  const broken = t.mock.method(fs, 'lstatSync', (file, ...rest) => { if (path.basename(String(file)) === 'save-conflicts') throw Object.assign(new Error('EPERM: not now'), { code: 'EPERM' }); return lstat(file, ...rest); });
  const stop = await at.build(spec({ app: { description: 'Ours.' } }));
  broken.mock.restore();
  assert.equal(stop.code, 'save-conflict-unreadable', stop.stack);
  assert.match(stop.message, /Free the folder .*save-conflicts.*EPERM/);
  assert.equal(at.app().description, 'Theirs.');
});
