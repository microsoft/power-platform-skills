'use strict'; // @test area=build layer=entry kind=behaviour
// A declared view, chart or form whose create was answered with a refusal, or not at all, although Dataverse saved it (engine/build/writer/sent-creates.js): the next build
// reads the row and decides by it, never by the answer. All of it through the build command over the stateful org, also with a store an older version left.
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
    list: 'dashboards', set: 'systemforms',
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
async function world(t, kind, how) {
  const K = KINDS[kind];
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
    if (req.method !== 'GET') return null;
    const other = w.read && !first ? w.read(url) : null;
    return other || stored(await send(req, text));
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
  w.row = async () => JSON.parse((await orgOf.request({ url: `${API}/${K.set}(${w.id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`, method: 'GET', headers: {} })).body);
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
    if (!fresh.K.holds(await fresh.row())) await fresh.build({ change });
    assert.ok(fresh.K.holds(await fresh.row()), 'the corrected entry is there');
  });

  if (kind !== 'form') test(`a ${kind} of a store an older version left, which does not say what was sent: its local draft says it`, async (t) => {
    const w = await world(t, kind, 'refused');
    const store = JSON.parse(fs.readFileSync(w.storeFile(), 'utf8'));
    const attempt = store.attempts.find((a) => a.family === kind);
    assert.ok(attempt.sentCreate.name, 'this version writes it down');
    delete attempt.sentCreate;
    fs.writeFileSync(w.storeFile(), `${JSON.stringify(store, null, 2)}\n`);
    const next = await w.build();
    assert.deepEqual(ended(next), DONE, next.said.slice(0, 1500));
  });
}
