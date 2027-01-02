'use strict'; // @test area=build layer=entry kind=behaviour
// A declared view, chart or form whose create was answered with a refusal, or not at all, although Dataverse saved it (engine/build/writer/sent-creates.js): the next build
// reads the row and decides by it, never by the answer. All of it through the build command over the stateful org: what was sent is there exactly, it differs, it cannot be read,
// its local draft was changed, and a store an older version left. And a publish whose read after it was lost (engine/managed/view-publication-recovery.js): done is done.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, PUBLISH, bindingStore } = require('../helpers/engine-entry-route.js');
const org = require('../helpers/route-oracle-org.js');

const ITEM = { schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }] };
const base = { minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [ITEM], appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] } };
const KINDS = {
  view: {
    spec: () => org.spec({ ...base, views: [{ entity: 'contoso_item', name: 'Open items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] }] }),
    list: 'views', set: 'savedqueries', drafts: 'views', fix: (x) => { x.columns = ['contoso_name']; }, holds: (row) => !/contoso_kind/.test(row.layoutxml), key: 'contoso_item/Open items', inactive: { statecode: 1 },
  },
  chart: {
    spec: () => org.spec({ ...base, charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }] }),
    list: 'charts', set: 'savedqueryvisualizations', drafts: 'charts', fix: (x) => { x.chartType = 'Bar'; }, holds: (row) => /Bar/.test(row.presentationdescription), key: 'contoso_item/By Kind',
  },
  form: {
    spec: () => org.spec({ ...base, forms: [{ entity: 'contoso_item', name: 'Item', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }),
    list: 'forms', set: 'systemforms', fix: (x) => { x.tabs[0].sections[0].fields.push('contoso_kind'); }, holds: (row) => /contoso_kind/.test(row.formxml), key: 'contoso_item/main/item', inactive: { formactivationstate: 0 },
  },
  dashboard: {
    spec: () => org.spec({ ...base, dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] }),
    list: 'dashboards', set: 'systemforms', fix: (x) => { x.tiles.push({ key: 'other', type: 'iframe', url: 'https://contoso.example/other', name: 'Other' }); }, holds: (row) => /contoso\.example\/other/.test(row.formxml), key: 'status board',
  },
};
const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const refused = (status, code) => ({ statusCode: status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message: 'No.' } }) });
const lost = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
// Dataverse stores a view's fetchxml with the row's id on <fetch> and a space before each "/>" (measured; contract/sent-create.js), which the stateful org does not do.
const stored = (res) => {
  const text = String((res && res.body) || '');
  if (!/"fetchxml":"<fetch/.test(text)) return res;
  const row = JSON.parse(text);
  for (const one of Array.isArray(row.value) ? row.value : [row]) if (typeof one.fetchxml === 'string' && one.savedqueryid && !/savedqueryid="/.test(one.fetchxml)) one.fetchxml = one.fetchxml.replace('<fetch ', `<fetch savedqueryid="${one.savedqueryid}" `).replace(/\/>/g, ' />');
  return { ...res, body: JSON.stringify(row) };
};

// How the first build's create ends, its row saved each time: with the answer to it, or to the reads after it.
const HOW = ['refused', 'its answer lost', 'its read after it lost'];
async function world(t, kind, how, ownKey = null) {
  const K = ownKey ? { ...KINDS[kind], key: ownKey, spec: () => { const spec = KINDS[kind].spec(); spec[KINDS[kind].list][0].key = ownKey; return spec; } } : KINDS[kind];
  const orgOf = org.makeOrg();
  const w = { K, creates: 0, writes: [], read: null, publishes: 0 };
  const send = (req, text) => orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
  let first = true;
  let made = false;
  let publishedOnce = false;
  const answer = async (req, text) => {
    const url = decodeURIComponent(req.url).replace(/^.*\/api\/data\/v9\.\d+/, '');
    const own = url.startsWith(`/${K.set}`);
    if (req.method !== 'GET') w.writes.push(`${req.method} ${url}`);
    if (/^\/PublishXml/.test(url)) w.publishes += 1;
    if (req.method === 'POST' && own && (text || '').includes(`"${K.spec()[K.list][0].name}"`)) {
      w.creates += 1;
      if (!first) return null;
      const res = await send(req, text);
      made = true;
      if (how === 'refused') return refused(400, '0x80040203');
      if (how === 'its answer lost') throw lost();
      return res;
    }
    if (first && made && req.method === 'GET' && own && ((how === 'its read after it lost' && w.publishes === w.before) || (how === 'its publish read lost' && publishedOnce))) return refused(400, '0x80048306');
    if (first && made && how === 'its publish read lost' && /^\/PublishXml/.test(url) && (kind === 'form' ? /contoso_item/ : /<dashboard>/).test(text)) { const res = await send(req, text); publishedOnce = true; return res; }
    if (!made) w.before = w.publishes;
    if (req.method === 'PATCH' && w.loseChange && url.startsWith(`/${K.set}(${w.id})`)) { w.loseChange = false; await send(req, text); throw lost(); }
    if (req.method !== 'GET') return null;
    const other = w.read && !first ? w.read(url) : null;
    if (w.beforeRead && !first) await w.beforeRead();
    const res = other || stored(await send(req, text));
    // `w.afterLook`: what a colleague does right after the build's first look at the row.
    if (w.afterLook && !first && url.startsWith(`/${K.set}(${w.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished`)) { const act = w.afterLook; w.afterLook = null; await act(); }
    return res;
  };
  const spec = K.spec();
  const one = await mainRun(t, spec, { orgOf, answer });
  first = false;
  const store = () => bindingStore(one.folder);
  const said = (r) => [r.settled.thrown && r.settled.thrown.message, r.run.cli.stderrText()].join('\n').replaceAll('\\\\', '\\');
  w.attempt = store().attempts.find((a) => a.family === kind) || null;
  assert.notEqual(one.settled.exitCode, 0, 'the first build stops');
  assert.equal(w.creates, 1);
  w.first = said(one);
  w.id = (w.attempt || store().groups.find((g) => g.family === kind)).root.id;
  w.file = () => path.join(one.folder.workspaceDir, K.drafts, `${w.id}.json`);
  w.storeFile = () => path.join(one.folder.workspaceDir, fs.readdirSync(one.folder.workspaceDir).find((name) => /^managed-bindings\..+\.json$/.test(name)));
  w.edit = async (body) => { const res = await orgOf.request({ url: `${API}/${K.set}(${w.id})`, method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(res.statusCode < 300, String(res.statusCode)); };
  w.publish = async () => { const res = await orgOf.request({ url: `${API}/PublishXml`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>' }) }); assert.ok(res.statusCode < 300); };
  w.add = async (row) => { const res = await orgOf.request({ url: `${API}/${K.set}`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) }); assert.ok(res.statusCode < 300, String(res.body)); };
  w.row = async (id = w.id) => JSON.parse((await orgOf.request({ url: `${API}/${K.set}(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`, method: 'GET', headers: {} })).body);
  w.live = async () => { const res = await orgOf.request({ url: `${API}/${K.set}(${w.id})`, method: 'GET', headers: {} }); return res.statusCode === 404 ? null : JSON.parse(res.body); };
  w.build = async ({ change = null, approve = false } = {}) => {
    const next = structuredClone(spec);
    if (change) change(next);
    fs.writeFileSync(one.folder.specPath, JSON.stringify(next));
    w.creates = 0; w.writes = [];
    const r = await mainRun(t, next, { orgOf, answer, folder: one.folder, argv: [...PUBLISH, '--allow-destructive', ...(approve ? ['--authorize', `adopt:${kind}:${K.key}`] : [])] });
    const group = store().groups.find((g) => g.family === kind);
    return { ok: r.settled.exitCode === 0, creates: w.creates, writes: w.writes, said: said(r), pending: store().attempts.some((a) => a.family === kind), made: group ? group.records.find((x) => x.kind === kind).origin : null, publication: group && group.publication && group.publication.state };
  };
  return w;
}
const ended = ({ ok, creates, pending, made }) => ({ ok, creates, pending, made });
const DONE = { ok: true, creates: 0, pending: false, made: 'created' };
const stopsBeforeWriting = (r, words) => {
  assert.deepEqual([r.ok, r.creates, r.writes, r.pending], [false, 0, [], true], r.said.slice(0, 1500));
  for (const word of words) assert.match(r.said, word);
};

for (const kind of ['view', 'chart', 'form']) {
  for (const how of HOW) {
    test(`a ${kind} saved with ${how}: the same command goes on from it, once, as made by this app, and the build after it has nothing to do`, async (t) => {
      const w = await world(t, kind, how);
      if (kind !== 'form' && how !== HOW[2]) assert.match(w.first, /Run the same command again: that build first reads whether/);
      const next = await w.build();
      assert.deepEqual(ended(next), DONE, next.said.slice(0, 1500));
      assert.deepEqual(ended(await w.build()), DONE);
    });
  }

  test(`a ${kind} saved though refused, whose entry was corrected: the same command goes on and makes the correction; taken out, nothing stops for it`, async (t) => {
    const w = await world(t, kind, 'refused');
    const out = await w.build({ change: (spec) => { delete spec[w.K.list]; } });
    assert.deepEqual([out.ok, out.creates], [true, 0], out.said.slice(0, 1500));
    const fresh = await world(t, kind, 'refused');
    const change = (spec) => fresh.K.fix(spec[fresh.K.list][0]);
    const next = await fresh.build({ change });
    assert.deepEqual(ended(next), DONE, next.said.slice(0, 1500));
    assert.ok(fresh.K.holds(await fresh.row()), 'the corrected entry is there, in the run that said so');
  });

  test(`a ${kind} somebody changed since asks once, before anything is written, for exactly what was shown; undone, it asks nothing`, async (t) => {
    const w = await world(t, kind, 'its answer lost');
    const before = await w.row();
    await w.edit({ name: 'Renamed' });
    // An approval nobody was shown a row for is none.
    stopsBeforeWriting(await w.build({ approve: true }), [/What differs: the name, now "Renamed"\./, new RegExp(`--authorize "?adopt:${kind}:`)]);
    await w.edit({ description: 'Changed again' });
    stopsBeforeWriting(await w.build({ approve: true }), [/the name, now "Renamed"/, /the description/]);
    if (w.K.inactive) {
      await w.edit(w.K.inactive);
      stopsBeforeWriting(await w.build(), [/it is deactivated/]);
      await w.edit(kind === 'view' ? { statecode: 0 } : { formactivationstate: 1 });
    }
    await w.edit({ name: before.name, description: before.description || null });
    assert.deepEqual(ended(await w.build()), DONE);
  });

  test(`a ${kind} somebody changed since is taken over as it is with the approval, never made a second time`, async (t) => {
    const w = await world(t, kind, 'refused');
    await w.edit({ name: 'Renamed' });
    stopsBeforeWriting(await w.build(), [/publish there what was changed, or undo it/]);
    await w.publish();
    const next = await w.build({ approve: true });
    assert.deepEqual(ended(next), { ...DONE, made: 'adopted' }, next.said.slice(0, 1500));
    assert.deepEqual(ended(await w.build()), { ...DONE, made: 'adopted' });
  });

  if (kind === 'view') {
    test(`a ${kind} with a key of its own that somebody changed is taken over with exactly the approval the stop prints`, async (t) => {
      const w = await world(t, kind, 'refused', 'Contoso_item/All');
      await w.edit({ name: 'Renamed' });
      await w.publish();
      stopsBeforeWriting(await w.build(), [new RegExp(`--authorize "?adopt:${kind}:key:Contoso_item/All`)]);
      w.K.key = 'key:Contoso_item/All';
      assert.deepEqual(ended(await w.build({ approve: true })), { ...DONE, made: 'adopted' });
    });
  }

  test(`a ${kind} that cannot be read stops with everything kept, and goes on when it can`, async (t) => {
    const w = await world(t, kind, 'refused');
    for (const answer of [refused(403, '0x80040220'), { statusCode: 404, headers: {}, body: '<html>Not found</html>' }, { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' }]) {
      w.read = (url) => (url.startsWith(`/${w.K.set}(${w.id})`) ? answer : null);
      stopsBeforeWriting(await w.build(), [/whether it is there could not be read now \(HTTP \d{3}\)\. Run the same command again/]);
    }
    w.read = null;
    assert.deepEqual(ended(await w.build()), DONE);
  });

  test(`a ${kind} of a store an older version left, which does not say what was sent, asks once: its local draft is no proof`, async (t) => {
    const w = await world(t, kind, 'refused');
    const store = JSON.parse(fs.readFileSync(w.storeFile(), 'utf8'));
    const attempt = store.attempts.find((a) => a.family === kind);
    assert.ok(attempt.sentCreate.name, 'this version writes it down');
    delete attempt.sentCreate;
    fs.writeFileSync(w.storeFile(), `${JSON.stringify(store, null, 2)}\n`);
    const name = w.K.spec()[w.K.list][0].name;
    stopsBeforeWriting(await w.build(), [new RegExp(`under the name "${name}", and the version that sent it did not write down what it sent`)]);
    if (kind !== 'form') {
      // The row and the draft renamed alike say nothing of what was sent.
      const draft = JSON.parse(fs.readFileSync(w.file(), 'utf8'));
      fs.writeFileSync(w.file(), JSON.stringify({ ...draft, name: 'Renamed' }));
      await w.edit({ name: 'Renamed' });
      stopsBeforeWriting(await w.build({ approve: true }), [/under the name "Renamed"/]);
    }
    await w.publish(); // as Dataverse does with a new form at once
    const approved = await w.build({ approve: true });
    assert.deepEqual(ended(approved), { ...DONE, made: 'adopted' }, approved.said.slice(0, 1500));
  });

  // The name of a view or chart and the description of a form are in no proof of the content the build compares anyway.
  for (const [shown, column] of [[false, 'description'], ...(kind === 'form' ? [] : [[false, 'name']]), [true, 'description']]) {
    test(`a ${kind} ${shown ? 'that was shown and approved' : 'that is there as it was sent'}, and whose ${column} somebody changes after the build looked at it, is not published: the build stops, and the next one shows the change`, async (t) => {
      const w = await world(t, kind, 'its answer lost');
      if (shown) { await w.edit({ name: 'Renamed' }); await w.build(); }
      if (shown || kind === 'form') await w.publish();
      w.afterLook = () => w.edit({ [column]: 'A colleague wrote this' });
      const r = await w.build({ approve: shown });
      assert.deepEqual(r.writes.filter((line) => /PublishXml/.test(line)), [], 'nothing is published');
      if (kind === 'form') assert.notEqual((await w.live()).description, 'A colleague wrote this', 'and the text is not live'); // this organisation keeps layers for forms only
      assert.deepEqual([r.ok, r.creates, r.pending], [false, 0, true], r.said.slice(0, 1500));
      assert.match(r.said, /changed after this build looked at it/);
      stopsBeforeWriting(await w.build({ approve: shown }), [column === 'name' ? /the name, now "A colleague wrote this"/ : /the description/]);
    });
  }
}

// A form or a dashboard is settled as it was declared when it was sent, and then planned again as it is declared now: what a run says is done is done by that run.
const ownWrites = (w, r) => r.writes.filter((x) => x.includes(w.id));
for (const kind of ['form', 'dashboard']) {
  test(`a ${kind} whose create was made and not seen done, its entry corrected since: the same run settles it and writes the correction, once, and puts it live`, async (t) => {
    const w = await world(t, kind, HOW[2]);
    const change = (spec) => w.K.fix(spec[w.K.list][0]);
    const next = await w.build({ change });
    assert.deepEqual(ended(next), DONE, next.said.slice(0, 1500));
    assert.deepEqual([ownWrites(w, next).length, w.K.holds(await w.row()), w.K.holds(await w.live())], [1, true, true]);
    const again = await w.build({ change });
    assert.deepEqual([ended(again), ownWrites(w, again)], [DONE, []]);
  });

  // A dashboard's lost change stops at its local copy, and says so.
  if (kind === 'form') test(`a ${kind} whose change was made and its answer lost, its entry corrected again since: the same run settles the one and writes the other`, async (t) => {
    const w = await world(t, kind, HOW[2]);
    assert.deepEqual(ended(await w.build()), DONE);
    const change = (spec) => w.K.fix(spec[w.K.list][0]);
    const corrected = (spec) => { change(spec); const x = spec[w.K.list][0]; x.tabs[0].sections[0].fields.reverse(); };
    w.loseChange = true;
    const stopped = await w.build({ change });
    assert.deepEqual([stopped.ok, w.loseChange, w.K.holds(await w.row())], [false, false, true], stopped.said.slice(0, 1500));
    const next = await w.build({ change: corrected });
    assert.deepEqual(ended(next), DONE, next.said.slice(0, 1500));
    assert.equal(ownWrites(w, next).length, 1);
    assert.match((await w.live()).formxml, /contoso_kind[\s\S]*contoso_name/);
    assert.deepEqual(ownWrites(w, await w.build({ change: corrected })), []);
  });

  test(`a ${kind} a colleague changes between the settling and the correction keeps that change: the build stops and writes nothing over it`, async (t) => {
    const w = await world(t, kind, HOW[2]);
    let changed = null;
    w.read = (url) => {
      if (changed || !url.startsWith(`/${w.K.set}(${w.id})`)) return null;
      const store = JSON.parse(fs.readFileSync(w.storeFile(), 'utf8'));
      if (!store.groups.some((g) => g.family === kind) || store.attempts.some((a) => a.family === kind)) return null;
      // Settled and committed: this is the first read of the second plan.
      changed = w.row().then((row) => { const formxml = kind === 'form' ? row.formxml.replace(/<control [^>]*datafieldname="contoso_name"[^>]*?\/>/, '') : row.formxml.replace('contoso.example/status', 'contoso.example/theirs'); assert.notEqual(formxml, row.formxml); return w.edit({ formxml }).then(() => formxml); });
      return null;
    };
    w.beforeRead = () => changed;
    const next = await w.build({ change: (spec) => w.K.fix(spec[w.K.list][0]) });
    assert.ok(changed, 'the colleague saved it meanwhile');
    assert.deepEqual([next.ok, ownWrites(w, next)], [false, []], next.said.slice(0, 1500));
    assert.match(next.said, kind === 'form' ? /the cell of 'contoso_name' this form was built with is gone or was replaced/ : /drift/);
    assert.equal((await w.row()).formxml, await changed);
  });
}

for (const [kind, pin, idOf] of [['view', 'viewId', 'savedqueryid'], ['form', 'formId', 'formid']]) {
  test(`the approval of a ${kind} that was shown does not reach another one the entry names by then`, async (t) => {
    const w = await world(t, kind, 'its answer lost');
    await w.edit({ name: 'Renamed' });
    stopsBeforeWriting(await w.build(), [/the name, now "Renamed"/]);
    const other = '5a5a5a5a-1111-4222-8333-444444444444';
    const like = Object.fromEntries(Object.entries(await w.row()).filter(([name]) => !name.startsWith('@')));
    await w.add({ ...like, [idOf]: other, name: 'Another', description: 'Not ours' });
    await w.publish();
    const before = await w.row(other);
    const r = await w.build({ approve: true, change: (spec) => { spec[w.K.list][0][pin] = other; } });
    assert.deepEqual(await w.row(other), before, 'the other one is as it was');
    stopsBeforeWriting(r, [new RegExp(`names another ${kind}`)]);
    assert.deepEqual(ended(await w.build({ approve: true })), { ...DONE, made: 'adopted' });
  });
}

for (const kind of ['view', 'form']) {
  test(`a ${kind} whose take-over was prepared by a run that ended before it sent anything keeps its create: without the approval it is shown again`, async (t) => {
    const w = await world(t, kind, 'its answer lost');
    await w.edit({ name: 'Renamed' });
    stopsBeforeWriting(await w.build(), [/the name, now "Renamed"/]);
    await w.publish();
    const store = JSON.parse(fs.readFileSync(w.storeFile(), 'utf8'));
    const at = store.attempts.findIndex((a) => a.family === kind);
    const create = store.attempts[at];
    const { sentCreate: _s, shownRow: _h, sendWindow: _w, ...own } = create;
    store.attempts[at] = { ...own, token: '5a5a5a5a-2222-4222-8333-444444444444', phase: 'prepared', expected: null, completionReserve: { ...create.completionReserve, used: 0 }, replaced: create };
    fs.writeFileSync(w.storeFile(), `${JSON.stringify(store, null, 2)}\n`);
    stopsBeforeWriting(await w.build(), [/the name, now "Renamed"/]);
    const back = JSON.parse(fs.readFileSync(w.storeFile(), 'utf8')).attempts.find((a) => a.family === kind);
    assert.deepEqual([back.token, back.root.id, back.replaced], [create.token, create.root.id, undefined], 'the create is back in its place');
    assert.deepEqual(ended(await w.build({ approve: true })), { ...DONE, made: 'adopted' });
  });
}

for (const kind of ['view', 'chart', 'form']) {
  for (const how of ['its proof could not be read', 'the run was killed there']) {
    test(`an approved take-over of a ${kind} that sent nothing counts once: ${how}, and what a colleague changed since is shown and asked`, async (t) => {
      const w = await world(t, kind, 'its answer lost');
      await w.edit({ name: 'Renamed' });
      await w.publish();
      stopsBeforeWriting(await w.build(), [/the name, now "Renamed"/]);
      const attempt = () => JSON.parse(fs.readFileSync(w.storeFile(), 'utf8')).attempts.find((a) => a.family === kind);
      const create = attempt().token;
      let left = null; // the store as a run killed at that read leaves it
      w.read = (url) => {
        const now = url.startsWith(`/${w.K.set}(${w.id})`) && attempt();
        if (!now || !now.replaced || now.phase !== 'sending') return null;
        left = left || fs.readFileSync(w.storeFile(), 'utf8');
        return refused(403, '0x80040220');
      };
      const failed = await w.build({ approve: true });
      assert.deepEqual([failed.ok, failed.writes.filter((x) => x.includes(w.id)), left !== null], [false, [], true], failed.said.slice(0, 1500));
      w.read = null;
      if (how !== 'its proof could not be read') fs.writeFileSync(w.storeFile(), left);
      assert.equal(attempt().sendWindow.possible, 0);
      await w.edit({ name: 'Renamed again' });
      stopsBeforeWriting(await w.build({ approve: true }), [/the name, now "Renamed again"/, new RegExp(`--authorize "?adopt:${kind}:`)]);
      assert.equal(attempt().token, create, 'the create is back in its place');
      await w.publish();
      assert.deepEqual(ended(await w.build({ approve: true })), { ...DONE, made: 'adopted' });
    });
  }
}

for (const kind of ['view', 'chart']) {
  test(`a ${kind} that is there, whose local draft was changed: the one file is named and never thrown away, and deleting it is all that is asked`, async (t) => {
    const w = await world(t, kind, 'refused');
    const draft = JSON.parse(fs.readFileSync(w.file(), 'utf8'));
    fs.writeFileSync(w.file(), JSON.stringify({ ...draft, name: 'My other name' }));
    const next = await w.build();
    stopsBeforeWriting(next, [/its local copy holds something else than what was sent/]);
    assert.ok(next.said.includes(w.file()), next.said.slice(0, 1500));
    assert.match(fs.readFileSync(w.file(), 'utf8'), /My other name/);
    fs.unlinkSync(w.file());
    assert.deepEqual(ended(await w.build()), DONE);
  });
}

for (const kind of ['form', 'dashboard']) {
  test(`a ${kind} whose publish was answered and could not be read back: the same command reads that it is done and goes on`, async (t) => {
    const w = await world(t, kind, 'its publish read lost');
    assert.equal(bindingState(w, kind), 'unconfirmed');
    const next = await w.build();
    assert.deepEqual([next.ok, next.creates, next.publication], [true, 0, 'confirmed'], next.said.slice(0, 1500));
  });

  test(`a ${kind} whose publish cannot be shown done keeps the stop and its approval`, async (t) => {
    const w = await world(t, kind, 'its publish read lost');
    w.read = (url) => (url.startsWith(`/${w.K.set}(${w.id})?`) ? refused(403, '0x80040220') : null);
    const next = await w.build();
    assert.deepEqual([next.ok, next.publication], [false, 'unconfirmed']);
    assert.match(next.said, /publication-risk:/);
  });
}
function bindingState(w, kind) {
  return JSON.parse(fs.readFileSync(w.storeFile(), 'utf8')).groups.find((g) => g.family === kind).publication.state;
}
