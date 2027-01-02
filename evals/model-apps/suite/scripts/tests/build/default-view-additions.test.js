'use strict'; // @test area=build layer=root kind=behaviour
// The default views ("Active ..." and "Inactive ...") of a table that was there before the build: a column is only ever added to them, and only one nobody can have taken out
// (engine/features/views/default-view-additions.js). Measured live before: every rebuild with an unchanged spec set their columns again, so a width somebody had changed was reset and a
// column somebody had taken out came back, and nothing said so.
//
// Whole builds over the real vendored SDK, the plugin's own HTTP client and the stateful fake. One app is built once; each case starts from that app's views and record.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, creates, send } = require('../helpers/unfinished-app-build.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { defaultViewAdditions } = require('../../../../../../plugins/model-apps/engine/features/views/default-view-additions.js');
const { readBaseline, writeBaseline, baselineForBuild } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');

const ITEM = 'contoso_item';
const column = (name, type = 'Text') => ({ schemaName: `contoso_${name}`, displayName: name, type });
// A table of its own, one it looks up to, and a table of no build.
const specOf = (edit = () => {}) => {
  const spec = {
    schemaVersion: 2, minimumPluginVersion: '2.13.0',
    solution: { uniqueName: 'ContosoItems', displayName: 'Contoso Items', publisherPrefix: 'contoso' },
    app: { name: 'Items', uniqueName: 'contoso_kitchensink' },
    entities: [
      { schemaName: 'contoso_group', displayName: 'Group', pluralName: 'Groups', primaryAttribute: { schemaName: 'contoso_title', displayName: 'Title' }, columns: [] },
      { schemaName: ITEM, displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [column('code'), column('place')] },
    ],
    relationships: [],
    views: [{ entity: ITEM, name: 'Coded Items', columns: ['contoso_name', 'contoso_code'] }],
    forms: [{ entity: ITEM, name: 'Item', layout: 'auto' }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: ITEM, title: 'Items' }, { entity: 'contoso_group', title: 'Groups' }] }] }] },
  };
  edit(spec, spec.entities[1]);
  return spec;
};
const withColumn = (name) => specOf((_, item) => item.columns.push(column(name)));

const viewsOf = (w, table = ITEM) => [...w.env.org.rowsOf('savedqueries').values()].filter((v) => v.data.returnedtypecode === table && v.data.querytype === 0 && v.data.canbedeleted.Value === false);
const viewOf = (w, name) => viewsOf(w).find((v) => v.data.name === name);
const cells = (xml) => [...xml.matchAll(/<cell name="([^"]+)" width="(\d+)"/g)].map(([, name, width]) => `${name} ${width}`);
/** What each default view shows, saved and published: `{ 'Active Items': ['contoso_name 300', ...], ... }`. */
const shown = (w, layer = 'data') => Object.fromEntries(viewsOf(w).map((v) => [v.data.name, cells((v[layer] || v.data).layoutxml)]));
const publishTable = (w, table = ITEM) => send(w, 'POST', '/PublishXml', { ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` });
// A maker's own change of a view, in Power Apps: its layout, and the attributes it reads.
const change = async (w, name, { layout, fetch = (xml) => xml, published = true }) => {
  const view = viewOf(w, name);
  const [before, after] = [view.data.layoutxml, layout(view.data.layoutxml)];
  assert.notEqual(after, before, 'the change changes something');
  await send(w, 'PATCH', `/savedqueries(${view.id})`, { layoutxml: after, fetchxml: fetch(view.data.fetchxml) });
  if (published) await publishTable(w);
};
const wider = (name) => ({ layout: (xml) => xml.replace(new RegExp(`(<cell name="${name}" width=")\\d+`), '$1420') });
const without = (...names) => ({
  layout: (xml) => names.reduce((text, name) => text.replace(new RegExp(`<cell name="${name}"[^>]*/>`), ''), xml),
  fetch: (xml) => names.reduce((text, name) => text.replace(new RegExp(`<attribute name="${name}"[^>]*/>`), ''), xml),
});
const swapped = { layout: (xml) => xml.replace(/(<cell name="contoso_code"[^>]*\/>)(<cell name="contoso_place"[^>]*\/>)/, '$2$1') };

const identity = (w, spec) => ({ environment: w.env.org.origin, appUniqueName: spec.app.uniqueName });
const recordFile = (w) => path.join(w.folder.workspaceDir, 'last-applied.json');
/** One run as the command makes it: it reads the record before and, when it succeeds, keeps the spec as the next one. */
const build = async (w, spec, options = {}) => {
  const baselineSpec = (w.folder && baselineForBuild(readBaseline(w.folder.workspaceDir, identity(w, spec)))) || undefined;
  const run = await w.run(spec, { nonInteractive: true, allowDestructive: true, authorize: [], ...(baselineSpec ? { baselineSpec } : {}), ...options });
  if (run.out && run.out.result.ok) writeBaseline(w.folder.workspaceDir, spec, { appDir: w.folder.appDir, ...identity(w, spec), created: run.out.result.created });
  return run;
};
const ok = (run) => { assert.equal(run.halt, undefined, run.halt && run.halt.message); assert.equal(run.out.result.ok, true, JSON.stringify(run.out.result).slice(0, 600)); return run; };
const ofDefaultViews = (w, run, table = ITEM) => {
  const ids = viewsOf(w, table).map((v) => v.id);
  const reads = (r) => r.where.startsWith('/savedqueries') && !r.where.includes('(') && r.where.includes('canbedeleted');
  return run.sent.filter((r) => ids.some((id) => r.where.includes(`savedqueries(${id})`)) || (reads(r) && r.where.includes(`'${table}'`)) || (r.where.startsWith('/savedqueries/Microsoft') && r.where.includes('canbedeleted') && r.where.includes(`'${table}'`))).map((r) => `${r.method} ${r.where.split('?')[0]}`);
};
const said = (run) => run.out.warnings.concat(run.halt ? [run.halt.message] : []).filter((line) => /Active|default view/i.test(line));

const BUILT = { 'Active Items': ['contoso_name 300', 'contoso_code 150', 'contoso_place 150'], 'Inactive Items': ['contoso_name 300', 'contoso_code 150', 'contoso_place 150'] };
let app;
let start;
test.before(async () => {
  app = world();
  ok(await build(app, specOf()));
  assert.deepEqual(shown(app), BUILT, 'the first build gives both views the whole set');
  start = { views: viewsOf(app).map((row) => [row, structuredClone({ data: row.data, published: row.published })]), record: fs.readFileSync(recordFile(app)) };
});
/** The app as its first build left it. */
const fresh = async () => {
  for (const [row, { data, published }] of start.views) {
    row.version += 1;
    row.data = { ...structuredClone(data), versionnumber: row.version };
    row.published = { ...structuredClone(published), versionnumber: row.version };
    row.publishedVersion = row.version;
  }
  fs.writeFileSync(recordFile(app), start.record);
  return app;
};

// Off (the views set again on every build): each of these is undone.
for (const [what, edit, left] of [
  ['a width changed', wider('contoso_code'), ['contoso_name 300', 'contoso_code 420', 'contoso_place 150']],
  ['the order changed', swapped, ['contoso_name 300', 'contoso_place 150', 'contoso_code 150']],
  ['a column taken out', without('contoso_place'), ['contoso_name 300', 'contoso_code 150']],
]) {
  test(`${what} in a default view stays through a rebuild of an unchanged spec, which sends nothing for the views and says nothing`, async () => {
    const w = await fresh();
    await change(w, 'Active Items', edit);
    const run = ok(await build(w, specOf()));
    assert.deepEqual(shown(w), { ...BUILT, 'Active Items': left });
    assert.deepEqual(ofDefaultViews(w, run), []);
    assert.deepEqual(said(run), []);
  });
}

test('a new column of the spec is added at the end of both views and published, and all that somebody changed there stays', async () => {
  const w = await fresh();
  await change(w, 'Active Items', { layout: (xml) => wider('contoso_code').layout(without('contoso_place').layout(xml)), fetch: without('contoso_place').fetch });
  await change(w, 'Inactive Items', swapped);
  const run = ok(await build(w, withColumn('size')));
  const expected = { 'Active Items': ['contoso_name 300', 'contoso_code 420', 'contoso_size 150'], 'Inactive Items': ['contoso_name 300', 'contoso_place 150', 'contoso_code 150', 'contoso_size 150'] };
  assert.deepEqual(shown(w), expected);
  assert.deepEqual(shown(w, 'published'), expected);
  assert.deepEqual(said(run), []);
  assert.match(viewOf(w, 'Active Items').data.fetchxml, /<attribute name="contoso_size"/);
  // And it is part of what the next build finds there: taken out, it stays out.
  await change(w, 'Active Items', without('contoso_size'));
  const again = ok(await build(w, withColumn('size')));
  assert.deepEqual(shown(w)['Active Items'], ['contoso_name 300', 'contoso_code 420']);
  assert.deepEqual(ofDefaultViews(w, again), []);
});

test('a new lookup of the spec is added as well', async () => {
  const w = await fresh();
  await change(w, 'Active Items', wider('contoso_name'));
  ok(await build(w, specOf((spec) => { spec.relationships = [{ type: 'OneToMany', referenced: 'contoso_group', referencing: ITEM, lookup: { schemaName: 'contoso_GroupId', displayName: 'Group' } }]; })));
  assert.deepEqual(shown(w), { 'Active Items': ['contoso_name 420', 'contoso_code 150', 'contoso_place 150', 'contoso_groupid 150'], 'Inactive Items': [...BUILT['Inactive Items'], 'contoso_groupid 150'] });
});

// Off (the new columns told from every column the last spec declared): 2.31.1 shows the seventh once it comes first, and this said and did nothing.
test('a column the last build left out, for it shows six besides the name, is new once the spec moves it up: it is added, and all that is there stays', async () => {
  const w = world();
  const names = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
  const ordered = (list) => specOf((_, item) => { item.columns = list.map((name) => column(name)); });
  ok(await build(w, ordered(names)));
  const six = ['contoso_name 300', ...names.slice(0, 6).map((name) => `contoso_${name} 150`)];
  assert.deepEqual(shown(w)['Active Items'], six);
  await change(w, 'Active Items', without('contoso_two'));
  const run = ok(await build(w, ordered(['seven', ...names.slice(0, 6)])));
  assert.deepEqual(shown(w), { 'Active Items': [...six.filter((c) => !c.includes('two')), 'contoso_seven 150'], 'Inactive Items': [...six, 'contoso_seven 150'] });
  assert.deepEqual(said(run), []);
});

// An edit of the workspace's copy that was never sent, whoever made it. Off (the server's copy taken over it): it is gone, and nobody is told.
const copyOf = (w, name) => path.join(w.folder.workspaceDir, 'views', `${viewOf(w, name).id}.json`);
const workspaceSdk = async (w, folder = w.folder) => {
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(folder.workspaceDir), instanceUrl: w.env.org.origin, languageCode: 1033, httpClient: folder.client });
  await sdk.initWorkspace();
  return sdk;
};
const editCopy = async (w, edits = { '/description': 'Written by hand' }) => {
  const [sdk, { id }] = [await workspaceSdk(w), viewOf(w, 'Active Items')];
  await sdk.fetchArtifact('view', id, { overwrite: true });
  for (const [pointer, value] of Object.entries(edits)) await sdk.updateElement('view', id, pointer, value);
};
/** An app whose table has its own views as the platform makes them, with copies of them in the folder and no record of a build: the next build gives them the whole set. */
const untouchedViews = async () => {
  const w = world();
  ok(await build(w, specOf()));
  const platform = { layout: (xml) => without('contoso_code', 'contoso_place').layout(xml).replace('</row>', '<cell name="createdon" width="125" /></row>'), fetch: (xml) => without('contoso_code', 'contoso_place').fetch(xml).replace('</entity>', '<attribute name="createdon" /></entity>') };
  for (const name of ['Active Items', 'Inactive Items']) await change(w, name, platform);
  fs.rmSync(recordFile(w));
  return w;
};
/** The stop that asks about an edit which was not saved: it shows the edit, and answers the approval it names. */
const asked = (run, edit) => {
  assert.equal(run.halt && run.halt.code, 'save-conflict', run.halt ? run.halt.message : 'the build went on');
  assert.ok(run.halt.message.includes(edit), run.halt.message);
  return /"overwrite:(default-view:contoso_item\/[0-9a-f-]{36}@[0-9a-f]{12})"/.exec(run.halt.message)[1];
};
test('an edit of the local copy that was never sent, of a view that has changed since, is not dropped: the build asks, and goes on only with an approval of exactly that', async () => {
  const w = world();
  ok(await build(w, specOf()));
  await editCopy(w);
  await change(w, 'Active Items', wider('contoso_code'));
  const run = await build(w, withColumn('size'));
  const key = asked(run, 'Written by hand');
  assert.deepEqual(shown(w)['Active Items'], ['contoso_name 300', 'contoso_code 420', 'contoso_place 150']);
  // Run again, it still knows of the edit and of the column, and asks for the same. Off (the column not written down): the table has it by now, so it is taken for one somebody took out of the view.
  assert.equal(asked(await build(w, withColumn('size')), 'Written by hand'), key);
  ok(await build(w, withColumn('size'), { authorizedOverwrite: [key] }));
  assert.deepEqual(shown(w, 'published')['Active Items'], ['contoso_name 300', 'contoso_code 420', 'contoso_place 150', 'contoso_size 150']);
});

// 2.32.0 and older wrote the whole set into the copy before every save. Off (the copy taken for somebody's edit, or sent): the build asks about widths nobody chose, or puts them back.
test('the columns of the spec at their own widths, left in the local copy by 2.32.0 whose save was refused: dropped in one line, and what somebody changed stays', async () => {
  const w = world();
  ok(await build(w, specOf()));
  const columns = ['contoso_name', 'contoso_code', 'contoso_place', 'contoso_size'].map((name, order) => ({ name, width: order ? 150 : 300, order }));
  await editCopy(w, { '/columns': columns });
  await change(w, 'Active Items', wider('contoso_code'));
  const run = ok(await build(w, withColumn('size')));
  assert.deepEqual(shown(w, 'published')['Active Items'], ['contoso_name 300', 'contoso_code 420', 'contoso_place 150', 'contoso_size 150']);
  assert.deepEqual(said(run).map((line) => line.split(': ')[0]), ['The default view "Active Items" of contoso_item']);
  assert.match(said(run)[0], /They were dropped/);
});

test('an edit of the local copy that was never sent, of a view that is as it was read, goes out with the new column, as before', async () => {
  const w = world();
  ok(await build(w, specOf()));
  await editCopy(w);
  ok(await build(w, withColumn('size')));
  assert.equal(viewOf(w, 'Active Items').data.description, 'Written by hand');
  assert.deepEqual(shown(w)['Active Items'], [...BUILT['Active Items'], 'contoso_size 150']);
});

// Read while the service did not know the table yet, such a copy names none, and no save of it is ever taken (default-view-copy-real-bundle.test.js).
// Off (the fetch before the look at the copy): the service's version has moved on, the fetch is refused, and the folder stops at a copy 2.32.0 read anew by itself.
test('a local copy that names no table is read anew although the view has changed since, when nothing else of it differs', async () => {
  const w = world();
  ok(await build(w, specOf()));
  await editCopy(w, { '/entityLogicalName': 'none' });
  await send(w, 'PATCH', `/savedqueries(${viewOf(w, 'Active Items').id})`, { description: 'Changed since' });
  await publishTable(w);
  ok(await build(w, withColumn('size')));
  assert.deepEqual(shown(w)['Active Items'], [...BUILT['Active Items'], 'contoso_size 150']);
  assert.equal(viewOf(w, 'Active Items').data.description, 'Changed since');
  await editCopy(w, { '/entityLogicalName': 'none', '/description': 'Written by hand' });
  const before = fs.readFileSync(copyOf(w, 'Active Items'), 'utf8');
  await send(w, 'PATCH', `/savedqueries(${viewOf(w, 'Active Items').id})`, { description: 'Changed again' });
  const run = await build(w, specOf((_, item) => item.columns.push(column('size'), column('room'))));
  assert.equal(run.halt && run.halt.code, 'workspace-copy-unsent-edits', run.halt && run.halt.message);
  assert.equal(fs.readFileSync(copyOf(w, 'Active Items'), 'utf8'), before);
});

test('a local copy that names no table is never sent: read anew when nothing else differs, and a stop that keeps it when it holds an edit', async () => {
  const w = world();
  ok(await build(w, specOf()));
  await editCopy(w, { '/entityLogicalName': 'none', '/description': 'Written by hand' });
  const before = fs.readFileSync(copyOf(w, 'Active Items'), 'utf8');
  const run = await build(w, withColumn('size'));
  assert.equal(run.halt && run.halt.code, 'workspace-copy-unsent-edits', run.halt && run.halt.message);
  assert.equal(fs.readFileSync(copyOf(w, 'Active Items'), 'utf8'), before);
  await editCopy(w, { '/entityLogicalName': 'none' });
  ok(await build(w, withColumn('room')));
  assert.deepEqual(shown(w)['Active Items'], [...BUILT['Active Items'], 'contoso_room 150']);
});

const tellsOfIt = (run, names, columns) => {
  const lines = said(run);
  assert.equal(lines.length, 1, lines.join('\n'));
  for (const text of [...names, ITEM, ...columns, 'Power Apps', /left as (?:it is|they are)/]) assert.match(lines[0], text instanceof RegExp ? text : new RegExp(text));
};

test('without a record of a last build, a missing column may have been taken out: the view is left, in one line', async () => {
  const w = await fresh();
  await change(w, 'Active Items', without('contoso_place'));
  fs.rmSync(recordFile(w));
  const run = ok(await build(w, specOf()));
  assert.deepEqual(shown(w), { ...BUILT, 'Active Items': ['contoso_name 300', 'contoso_code 150'] });
  tellsOfIt(run, ['"Active Items"'], ['contoso_place']);
  assert.doesNotMatch(said(run)[0], /Inactive/);
  // That build recorded the spec, so the next one knows, and is silent.
  assert.deepEqual(said(ok(await build(w, specOf()))), []);
});

test('a column that is new in the spec and older than this run may have been added and taken out by another build: the views are left, in one line', async () => {
  const w = await fresh();
  const before = fs.readFileSync(recordFile(w));
  ok(await build(w, withColumn('owner')));
  fs.writeFileSync(recordFile(w), before); // this folder knows nothing of that build
  await change(w, 'Active Items', without('contoso_owner'));
  const run = ok(await build(w, withColumn('owner')));
  assert.deepEqual(shown(w)['Active Items'], BUILT['Active Items']);
  tellsOfIt(run, ['"Active Items"'], ['contoso_owner']);
});

test('a table the last build left alone gets its columns when the spec turns the enrichment on', async () => {
  const w = await fresh();
  await change(w, 'Active Items', without('contoso_place'));
  const record = JSON.parse(fs.readFileSync(recordFile(w), 'utf8'));
  record.entities.find((e) => e.schemaName === ITEM).enrichDefaultViews = false;
  fs.writeFileSync(recordFile(w), JSON.stringify(record));
  ok(await build(w, specOf()));
  assert.deepEqual(shown(w)['Active Items'], BUILT['Active Items']);
});

test('a reused table marked for it gets the columns from the first build of an app, and keeps what it has; the rebuild without a record leaves what is missing', async () => {
  const w = world();
  ok(await build(w, specOf()));
  await change(w, 'Active Items', { layout: (xml) => wider('contoso_code').layout(without('contoso_place').layout(xml)), fetch: without('contoso_place').fetch });
  const other = () => specOf((spec, item) => {
    Object.assign(spec.app, { name: 'Other', uniqueName: 'contoso_other' });
    spec.solution = { ...spec.solution, uniqueName: 'ContosoOther', displayName: 'Contoso Other' };
    Object.assign(item, { existing: true, enrichDefaultViews: true });
    spec.entities = [item];
    spec.appShell.areas[0].groups[0].subAreas.pop();
  });
  ok(await build(w, other()));
  assert.deepEqual(shown(w)['Active Items'], ['contoso_name 300', 'contoso_code 420', 'contoso_place 150']);
  await change(w, 'Active Items', without('contoso_place'));
  fs.rmSync(recordFile(w));
  tellsOfIt(ok(await build(w, other())), ['"Active Items"'], ['contoso_place']);
  assert.deepEqual(shown(w)['Active Items'], ['contoso_name 300', 'contoso_code 420']);
});

// A first build that stopped: the run after it finds its tables, and no record.
const savesDefaultView = (w) => (r) => r.method === 'PATCH' && viewsOf(w).some((v) => r.where.startsWith(`/savedqueries(${v.id})`));
const afterTheFirst = (is) => { let n = 0; return (r) => is(r) && (n += 1) === 2; };
for (const [what, stop] of [
  ['before either view was reached', (w) => ({ when: savesDefaultView(w), how: 'killed before' })],
  ['between the two', (w) => ({ when: afterTheFirst(savesDefaultView(w)), how: 'killed before' })],
  ['after both, before any publish', (w) => ({ when: (r) => r.method === 'POST' && r.where.startsWith('/PublishXml'), how: 'killed before' })],
]) {
  test(`a first build killed ${what}: the same command finishes both views and publishes them`, async () => {
    const w = world();
    const first = await build(w, specOf(), { stop: stop(w) });
    assert.equal(first.killed, true);
    const run = ok(await build(w, specOf()));
    assert.deepEqual(shown(w), BUILT);
    assert.deepEqual(shown(w, 'published'), BUILT);
    assert.deepEqual(said(run), []);
  });
}

// A publish is the whole table's: one for each view put the same table live twice, and read a view again after each. Off (one a view): 'publish' twice.
test('without --publish, a new column goes into both default views with one publish of their table', async () => {
  const w = await fresh();
  const run = ok(await build(w, withColumn('later'), { publish: false }));
  const writes = run.sent.filter((r) => r.method !== 'GET');
  const kinds = writes.slice(writes.findIndex(savesDefaultView(w))).map((r) => (/<entity>/.test(r.xml || '') ? 'publish' : r.where.slice(1).split(/[(?]/)[0]));
  assert.deepEqual(kinds.slice(0, kinds.indexOf('systemforms')), ['savedqueries', 'savedqueries', 'publish'], 'the next publish is the one of the form, which has the column too');
  for (const columns of Object.values(shown(w, 'published'))) assert.equal(columns.at(-1), 'contoso_later 150');
});

test('a default view that is saved and not published, on a table nothing else of the spec publishes, is published by the next build', async () => {
  const bare = () => specOf((spec) => { spec.views = []; spec.forms = []; });
  const w = world();
  const first = await build(w, bare(), { stop: { when: creates('appmodules'), how: 'killed before' } });
  assert.equal(first.killed, true);
  assert.deepEqual(shown(w), BUILT);
  const run = ok(await build(w, bare()));
  assert.deepEqual(shown(w, 'published'), BUILT);
  assert.equal(ofDefaultViews(w, run).filter((r) => r.startsWith('PATCH')).length, 0, 'nothing is saved again');
});

// Measured live before: the save was refused, and the table published all the same, with the other's unfinished change. Off (the table not held): "contoso_code 420" is live.
for (const [what, whole] of [['added to', false], ['given the whole set', true]]) {
  test(`a default view changed while it is ${what}: the build stops, publishes that table no more, and the change stays saved and unpublished`, async () => {
    const w = whole ? await untouchedViews() : world();
    if (!whole) ok(await build(w, specOf()));
    const [edit, width] = whole ? [wider('contoso_name'), 'contoso_name 420'] : [wider('contoso_code'), 'contoso_code 420'];
    let running;
    const run = await build(w, withColumn('colour'), { stop: { when: (request, folder) => savesDefaultView(w)(request) && Boolean(running = folder), first: async () => {
      await change(w, 'Active Items', { ...edit, published: false });
      await (await workspaceSdk(w, running)).updateElement('view', viewOf(w, 'Active Items').id, '/description', 'Written meanwhile'); // another session of the folder
    } } });
    assert.ok(run.halt, 'the build stops');
    assert.equal(run.halt.code, 'version-conflict', run.halt.message);
    assert.ok(shown(w)['Active Items'].includes(width), 'the change is kept');
    assert.ok(!shown(w, 'published')['Active Items'].includes(width), 'and is not live');
    assert.equal(run.sent.filter((r) => (r.xml || '').includes(`<entity>${ITEM}</entity>`)).length, 0);
    // What another session wrote into the copy during the save is not lost: the next build asks about it, and about nothing else. Off (the server's copy taken over it): that edit is gone.
    const next = await build(w, withColumn('colour'));
    const key = asked(next, 'Written meanwhile');
    assert.doesNotMatch(next.halt.message, /width|420/, 'the change that is there stays, so it is not asked about');
    assert.equal(publishesItem(next), 0, 'nothing of the table is live before the answer');
    // With the answer the view gets the column the refused save was to add, and keeps the change.
    ok(await build(w, withColumn('colour'), { authorizedOverwrite: [key] }));
    assert.ok(shown(w, 'published')['Active Items'].includes(width));
    assert.ok(shown(w, 'published')['Active Items'].includes('contoso_colour 150'));
  });
}

// The save was made and its answer was lost: the SDK throws that, where it answers a refusal. Measured live: 2.32.0 held the table, and this step did not, so the next run published what nobody had
// looked at. Off (only an answered save held): no hold is written, and the next run publishes the table.
const holdsOf = (w) => { const file = path.join(w.folder.workspaceDir, 'default-view-holds.json'); return fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8')).holds).flatMap((tables) => Object.entries(tables)) : []; };
const publishesItem = (run) => run.sent.filter((r) => (r.xml || '').includes(`<entity>${ITEM}</entity>`)).length;
for (const [what, last, next, whole] of [
  ['the whole set', () => specOf(), () => withColumn('colour'), true],
  ['a new column', () => specOf(), () => withColumn('colour')],
  ['a column moved up into the six', () => specOf((_, item) => { item.columns = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => column(name)); }), () => specOf((_, item) => { item.columns = ['g', 'a', 'b', 'c', 'd', 'e', 'f'].map((name) => column(name)); })],
]) {
  test(`a save of a default view whose answer is lost, for ${what}: its table is held, and the next run finds the save there, sends it no more and publishes it`, async () => {
    const w = whole ? await untouchedViews() : world();
    if (!whole) ok(await build(w, last()));
    const run = await build(w, next(), { stop: { when: savesDefaultView(w), how: 'lost' } });
    assert.equal(run.halt && run.halt.code, 'PUSH_OUTCOME_UNKNOWN', run.halt ? run.halt.message : 'the build went on');
    const { id } = viewOf(w, 'Active Items');
    assert.match(run.halt.message, new RegExp(id), 'the stop names the view');
    assert.deepEqual([holdsOf(w), publishesItem(run)], [[[ITEM, [id]]], 0]);
    assert.equal(run.sent.filter((r) => savesDefaultView(w)(r)).length, 1, 'sent once');
    const again = await build(w, next());
    ok(again);
    assert.equal(again.sent.filter((r) => r.method === 'PATCH' && r.where.startsWith(`/savedqueries(${id})`)).length, 0, 'not sent again');
    assert.deepEqual(holdsOf(w), []);
    assert.deepEqual(shown(w, 'published'), shown(w));
  });
}

test('a save of a default view that was surely not made, for it was refused, holds nothing, and the next run makes it', async () => {
  // No view or form of the spec on the table: the stopped run would publish it for them, and a publish moves the view's version, at which the next run stops, here as in 2.32.0.
  const ordered = (names) => specOf((spec, item) => { [spec.views, spec.forms] = [[], []]; item.columns = names.map((name) => column(name)); });
  const w = world();
  ok(await build(w, ordered(['a', 'b', 'c', 'd', 'e', 'f', 'g'])));
  const refused = () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing prvWriteQuery privilege' } }) });
  const failed = await build(w, ordered(['g', 'a', 'b', 'c', 'd', 'e', 'f']), { stop: { when: savesDefaultView(w), how: refused, times: 50 } });
  assert.ok(failed.halt);
  assert.deepEqual(holdsOf(w), []);
  ok(await build(w, ordered(['g', 'a', 'b', 'c', 'd', 'e', 'f'])));
  for (const view of Object.values(shown(w, 'published'))) assert.equal(view.at(-1), 'contoso_g 150');
});

// Measured live: with a filter a maker had added, neither view is one of the pair any more, by this rule and by the SDK's; the step ended with a tick and added nothing.
test('default views nobody can recognise any more, one with a filter a maker added: that no column was added is said in one line', async () => {
  const w = await fresh();
  const view = viewOf(w, 'Active Items');
  await send(w, 'PATCH', `/savedqueries(${view.id})`, { fetchxml: view.data.fetchxml.replace('</filter>', '<condition attribute="contoso_code" operator="not-null" /></filter>') });
  await publishTable(w);
  const run = ok(await build(w, withColumn('colour')));
  const lines = said(run);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /^no column was added to the default views of contoso_item: .*filter.* To show contoso_colour there, add it in Power Apps\.$/);
  assert.deepEqual(shown(w), BUILT);
  assert.equal(ofDefaultViews(w, run).filter((r) => !r.startsWith('GET /savedqueries/Microsoft')).length, 0, 'no request for it');
  assert.deepEqual(said(ok(await build(w, withColumn('colour')))), [], 'an unchanged spec says nothing');
});

// The record 2.28.0 left of this app; 2.31.1 left the same, byte for byte (each built it once, and this version then rebuilt it).
test('the workspace record of 2.28.0 and 2.31.1 says the same: an unchanged spec leaves the views, a new column is added', async () => {
  const w = await fresh();
  const record = path.join(__dirname, '..', 'fixtures', 'last-applied', '2.28.0-and-2.31.1.json');
  fs.copyFileSync(record, recordFile(w));
  await change(w, 'Active Items', without('contoso_place'));
  const same = ok(await build(w, specOf()));
  assert.deepEqual([shown(w)['Active Items'], ofDefaultViews(w, same), said(same)], [['contoso_name 300', 'contoso_code 150'], [], []]);
  fs.copyFileSync(record, recordFile(w));
  ok(await build(w, withColumn('since')));
  assert.deepEqual(shown(w)['Active Items'], ['contoso_name 300', 'contoso_code 150', 'contoso_since 150']);
});

// The build finds the pair in its own read; the SDK in another. Off (either rule changed alone): one of these rows is answered differently.
test('the build takes the same two views for the default ones as the SDK does', async () => {
  const w = await fresh();
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('default-view-pair-')), instanceUrl: w.env.org.origin, languageCode: 1033, httpClient: w.folder.client });
  await sdk.initWorkspace();
  const client = { get: (where) => w.folder.client.get(`${w.env.org.origin}/api/data/v9.0${where}`) };
  const [active, inactive] = ['Active Items', 'Inactive Items'].map((name) => viewOf(w, name));
  const rows = w.env.org.rowsOf('savedqueries');
  const edit = (row, data) => { row.data = { ...row.data, ...data }; row.published = { ...row.published, ...data }; };
  const inFetch = (row, from, to) => { const fetchxml = row.data.fetchxml.replace(from, to); assert.notEqual(fetchxml, row.data.fetchxml); edit(row, { fetchxml }); };
  const join = (type) => `<link-entity name="contoso_group" from="contoso_groupid" to="contoso_groupid"${type} alias="g"><attribute name="contoso_title" /></link-entity></entity>`;
  for (const [what, set, found] of [
    ['as the platform makes them', () => {}, 2],
    ['one of them renamed by a word', () => edit(active, { name: 'Current Items' }), 2],
    ['one of them renamed altogether', () => edit(active, { name: 'What we have' }), 0],
    ['one that may be deleted', () => edit(active, { canbedeleted: { Value: true } }), 0],
    ['one made an hour later', () => edit(active, { createdon: '2026-10-01T01:00:00Z' }), 0],
    ['one with a second condition', () => inFetch(active, '</filter>', '<condition attribute="contoso_code" operator="not-null" /></filter>'), 0],
    ['one whose condition is on a joined table', () => { inFetch(active, /<filter[\s\S]*<\/filter>/, ''); inFetch(active, '</entity>', join(' link-type="outer"').replace('</link-entity>', '<filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter></link-entity>')); }, 0],
    ['one whose condition names a table, even as an empty name', () => inFetch(active, 'attribute="statecode"', 'entityname="" attribute="statecode"'), 0],
    ['one whose condition is in a filter inside its filter', () => { inFetch(active, '<filter type="and">', '<filter type="and"><filter type="and">'); inFetch(active, '</filter>', '</filter></filter>'); }, 2],
    ['one with a joined table inside a joined table', () => inFetch(active, '</entity>', join(' link-type="outer"').replace('</link-entity>', '<link-entity name="contoso_group" from="contoso_groupid" to="contoso_groupid" link-type="outer" alias="h" /></link-entity>')), 2],
    ['one with an outer join', () => inFetch(active, '</entity>', join(' link-type="outer"')), 2],
    ['one with an inner join', () => inFetch(active, '</entity>', join(' link-type="inner"')), 0],
    ['one with a join that names no type', () => inFetch(active, '</entity>', join('')), 0],
    ['a second pair', () => { for (const [row, id] of [[active, 'abcdef00-0000-4000-8000-0000000000a1'], [inactive, 'abcdef00-0000-4000-8000-0000000000a2']]) rows.set(id, { ...structuredClone(row), id, data: { ...row.data, savedqueryid: id }, published: { ...row.published, savedqueryid: id } }); }, 0],
  ]) {
    await fresh();
    set();
    const plan = await defaultViewAdditions(client, { logical: ITEM, cols: [{ name: 'contoso_name', width: 300 }, { name: 'contoso_code', width: 150 }], last: null, made: () => false, except: [], reused: null });
    const ours = [...plan.whole, ...plan.add.map((v) => v.id), ...plan.untouched].sort();
    const { updated } = await sdk.enrichDefaultViews(ITEM, [{ name: 'contoso_name', width: 300, order: 0 }], { publish: false });
    assert.deepEqual([ours.length, ours], [found, [...updated].sort()], what);
  }
  for (const id of ['abcdef00-0000-4000-8000-0000000000a1', 'abcdef00-0000-4000-8000-0000000000a2']) rows.delete(id);
});

test('two views whose row state is that of a joined table are not the default ones: a rebuild with a new column writes neither', async () => {
  const w = await fresh();
  for (const [name, state] of [['Active Items', 0], ['Inactive Items', 1]]) {
    const view = viewOf(w, name);
    const fetchxml = view.data.fetchxml.replace(/<filter[\s\S]*<\/filter>/, '').replace('</entity>', `<link-entity name="contoso_group" from="contoso_groupid" to="contoso_groupid" link-type="outer" alias="g"><filter type="and"><condition attribute="statecode" operator="eq" value="${state}" /></filter></link-entity></entity>`);
    for (const layer of ['data', 'published']) view[layer] = { ...view[layer], fetchxml };
  }
  const run = ok(await build(w, withColumn('joined')));
  assert.deepEqual(shown(w), BUILT);
  assert.equal(ofDefaultViews(w, run).filter((r) => r.startsWith('PATCH')).length, 0);
});

// Measured live: a run that stopped once it had made the column left the default view it had not come to without it, for good. Off (nothing written down): "cannot be told here", and the column never comes.
const BOTH = ['Active Items', 'Inactive Items'];
const nth = (n, is) => { let seen = 0; return (r) => is(r) && (seen += 1) === n; };
const savesView = (w, name) => (r) => r.method === 'PATCH' && r.where.startsWith(`/savedqueries(${viewOf(w, name).id})`);
for (const [what, stop] of [
  ['killed as the column was being made', () => ({ when: (r) => r.method === 'POST' && /\/EntityDefinitions\(.*\/Attributes$/.test(r.where), how: 'killed after' })],
  ['killed before the first of them', (w) => ({ when: savesView(w, 'Active Items'), how: 'killed before' })],
  ['killed between the two', (w) => ({ when: savesView(w, 'Inactive Items'), how: 'killed before' })],
  ['stopped by a lost answer to the first', (w) => ({ when: savesView(w, 'Active Items'), how: 'lost' })],
  ['stopped by a refusal of the first', (w) => ({ when: savesView(w, 'Active Items'), how: () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'Principal user is missing prvWriteQuery privilege' } }) }), times: 50 })],
  ['stopped at the publish', () => ({ when: (r) => r.method === 'POST' && r.where.startsWith('/PublishXml'), how: 'killed before' })],
]) {
  test(`a build with a new column, ${what}: the same command gives it to both default views, and a later build takes neither for unfinished`, async () => {
    const w = world();
    ok(await build(w, specOf()));
    const first = await build(w, withColumn('size'), { stop: stop(w) });
    assert.ok(first.killed || first.halt, 'it stopped');
    const run = ok(await build(w, withColumn('size')));
    for (const layer of ['data', 'published']) for (const name of BOTH) assert.deepEqual(shown(w, layer)[name], [...BUILT[name], 'contoso_size 150'], `${name} ${layer}`);
    assert.deepEqual(said(run), []);
    // What was written down is done with: taken out now, the column stays out, also when that very spec is built as if it were new.
    await change(w, 'Inactive Items', without('contoso_size'));
    fs.copyFileSync(path.join(__dirname, '..', 'fixtures', 'last-applied', '2.28.0-and-2.31.1.json'), recordFile(w));
    tellsOfIt(ok(await build(w, withColumn('size'))), ['"Inactive Items"'], ['contoso_size']);
    assert.deepEqual(shown(w)['Inactive Items'], BUILT['Inactive Items']);
  });
}

test('a view that had its column before the build stopped, and lost it to somebody since, does not get it back; the other one gets it', async () => {
  const w = world();
  ok(await build(w, specOf()));
  assert.equal((await build(w, withColumn('size'), { stop: { when: savesView(w, 'Inactive Items'), how: 'killed before' } })).killed, true);
  await change(w, 'Active Items', without('contoso_size'));
  tellsOfIt(ok(await build(w, withColumn('size'))), ['"Active Items"'], ['contoso_size']);
  assert.deepEqual(shown(w, 'published'), { 'Active Items': BUILT['Active Items'], 'Inactive Items': [...BUILT['Inactive Items'], 'contoso_size 150'] });
});

test('a folder 2.32.0 left with a save of one default view that got no answer: both get the column, whether that save had arrived or not', async () => {
  for (const arrived of [true, false]) {
    const w = world();
    ok(await build(w, specOf()));
    const set = ['contoso_name', 'contoso_code', 'contoso_place', 'contoso_size'].map((name, order) => ({ name, width: order ? 150 : 300, order }));
    // What it leaves: the column in the table, its whole set in the copy, and a hold that does not say what was sent.
    const first = await build(w, withColumn('size'), { stop: { when: savesView(w, 'Active Items'), how: arrived ? 'lost' : () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } } });
    assert.ok(first.halt);
    for (const name of ['default-view-columns.json', 'save-conflicts']) fs.rmSync(path.join(w.folder.workspaceDir, name), { recursive: true, force: true });
    const holds = path.join(w.folder.workspaceDir, 'default-view-holds.json');
    fs.writeFileSync(holds, JSON.stringify({ ...JSON.parse(fs.readFileSync(holds, 'utf8')), sent: undefined }));
    await (await workspaceSdk(w)).updateElement('view', viewOf(w, 'Active Items').id, '/columns', set);
    const asked_ = await build(w, withColumn('size'));
    assert.equal(asked_.halt && asked_.halt.code, 'default-view-held', asked_.halt ? asked_.halt.message : 'it went on');
    const run = ok(await build(w, withColumn('size'), { authorizedOverwrite: [/"overwrite:(held-view:[^"]+)"/.exec(asked_.halt.message)[1]] }));
    for (const name of BOTH) assert.deepEqual(shown(w, 'published')[name], [...BUILT[name], 'contoso_size 150'], `${arrived} ${name}`);
    assert.deepEqual(said(run), [], 'the column the build adds is not said to be dropped');
  }
});

// Measured live: after a 412 the same command saved the new column and published the table, and with it the width somebody had only saved. Off (the layers not compared): "contoso_code 420" is live, unasked.
for (const publish of [true, false]) {
  test(`somebody's saved and unpublished change of a default view goes live only after a yes, also where the new column undoes none of it (${publish ? 'with' : 'without'} --publish)`, async () => {
    const w = world({ asMeasured: true });
    ok(await build(w, specOf()));
    const first = await build(w, withColumn('size'), { publish, stop: { when: savesView(w, 'Active Items'), first: () => change(w, 'Active Items', { ...wider('contoso_code'), published: false }) } });
    assert.equal(first.halt && first.halt.code, 'version-conflict', first.halt && first.halt.message);
    assert.match(first.halt.message, /asks before/);
    const next = await build(w, withColumn('size'), { publish });
    const key = asked(next, 'contoso_code');
    assert.match(next.halt.message, /did not publish[\s\S]*contoso_code: 150 wide, saved as 420/);
    assert.ok(!shown(w, 'published')['Active Items'].includes('contoso_code 420'), 'not live before the answer');
    ok(await build(w, withColumn('size'), { publish, authorizedOverwrite: [key] }));
    for (const layer of ['data', 'published']) assert.deepEqual(shown(w, layer), { 'Active Items': ['contoso_name 300', 'contoso_code 420', 'contoso_place 150', 'contoso_size 150'], 'Inactive Items': [...BUILT['Inactive Items'], 'contoso_size 150'] }, layer);
  });
}

test('no conflict before, and the change is on the default view that needs no column: it is asked about as well, before anything is saved; published meanwhile, it is no question', async () => {
  for (const settled of ['approved', 'published']) {
    const w = world({ asMeasured: true });
    ok(await build(w, specOf()));
    // The view has the column already, by somebody's hand, so this build would only publish it.
    ok(await build(w, withColumn('size')));
    await change(w, 'Active Items', without('contoso_size'));
    fs.copyFileSync(path.join(__dirname, '..', 'fixtures', 'last-applied', '2.28.0-and-2.31.1.json'), recordFile(w));
    await send(w, 'PATCH', `/savedqueries(${viewOf(w, 'Active Items').id})`, { description: 'Written by somebody' });
    const spec = () => specOf((_, item) => item.columns.push(column('size'), column('colour')));
    const stop = await build(w, spec());
    const key = asked(stop, 'Written by somebody');
    assert.equal(stop.sent.filter(savesDefaultView(w)).length, 0);
    assert.ok(!viewOf(w, 'Active Items').published.description, 'nor is it live by what the stopped build owed on the table');
    if (settled === 'published') await publishTable(w);
    ok(await build(w, spec(), settled === 'approved' ? { authorizedOverwrite: [key] } : {}));
    assert.equal(viewOf(w, 'Active Items').published.description, 'Written by somebody');
    for (const name of BOTH) assert.ok(shown(w, 'published')[name].includes('contoso_colour 150'));
  }
});

// Off (the table not held back by the stop): the first view is saved, the build stops at the second and publishes what it owes on the table, and the change is live, unasked.
test('a build that stops at the second default view to ask publishes nothing of the table, neither for the first one nor for a view and a form of the spec', async () => {
  // With --publish alone: without it a view of the spec that changed has published the table before this step, as in 2.32.0; a table that waits after a refused save is held back there, too (above).
  const publish = true;
  const w = world({ asMeasured: true });
  ok(await build(w, specOf()));
  const spec = () => specOf((app_, item) => { item.columns.push(column('size')); app_.views[0].columns.push('contoso_place'); });
  await send(w, 'PATCH', `/savedqueries(${viewOf(w, 'Inactive Items').id})`, { description: 'Written by somebody' });
  const live = () => viewOf(w, 'Inactive Items').published.description;
  const stop = await build(w, spec(), { publish });
  assert.ok(!live(), 'not live');
  const key = asked(stop, 'Written by somebody');
  assert.match(stop.halt.message, /default view "Inactive Items"/);
  assert.equal(shown(w)['Active Items'].at(-1), 'contoso_size 150');
  ok(await build(w, spec(), { publish, authorizedOverwrite: [key] }));
  assert.equal(live(), 'Written by somebody');
  for (const name of BOTH) assert.equal(shown(w, 'published')[name].at(-1), 'contoso_size 150');
});
