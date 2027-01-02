'use strict'; // @test area=features layer=root kind=behaviour
// Two layers and one write of a declared dashboard, for an account that reads another language than the build writes. Dataverse answers an iframe tile's caption in
// the reader's language alone, and the published read now and then in the base one (helpers/platform-labels.js asAnswered), so a caption in another language is not
// shown, which says nothing of it. Releases 2.21.0 to 2.32.0 took one for missing and refused their own dashboard for good; what they left is recorded from them
// (record-older-dashboard-attempts.js --stopped).
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { KEY, STOPPED, DELETED, specOf, platformOf, languagesOf, contentWrites, replay, requestLine, LATER_MS } = require('../helpers/older-dashboard-attempts.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { inProcess } = require('../helpers/ordinary-view-processes.js');
const org = require('../helpers/route-oracle-org.js');
const { sameDashboardLayers, agreeWhereBothAnswer } = require('../../../../../../plugins/model-apps/engine/managed/formxml-layers.js');
const { readSystemFormRootLayers } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
const { dashboardProofIssues } = require('../../../../../../plugins/model-apps/engine/features/dashboards/declared-dashboard-io.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver, publishManagedScope } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

mock.timers.enable({ apis: ['Date'], now: Date.now() + LATER_MS });
const RECORDED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'stopped-dashboards.json.gz'))));
const [NAME] = Object.keys(STOPPED);
const [GONE] = Object.keys(DELETED);
const ID = '02d0f4a2-36c7-597f-bdb5-1a84d239915f';
const PATCHED = `PATCH systemforms(${ID})`;
const PUBLISHED = 'POST PublishXml';

// The folder that release stopped in, and its dashboard. `reads`: the languages the two reads answer; a German account reads both in the base one.
async function stoppedFolder(release, { name: which = NAME, files = 'files' } = {}) {
  const left = RECORDED[release][which];
  const dir = makeTempDir('answered-captions-');
  for (const [name, text] of Object.entries(left[files])) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const reads = { base: 1031, saved: 1033, published: 1033 };
  const wire = createManagedWire({ platform: { ...platformOf(3), captionsFor: () => reads } });
  await replay(wire, left.writes);
  const spec = specOf();
  const build = async ({ caption, ...approvals } = {}) => {
    if (caption) spec.dashboards[0].tiles[0].name = caption;
    const at = wire.log.length;
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, workspaceDir: dir, languageCode: 1031 });
    let stop = null;
    try {
      await runSdkBuild(JSON.parse(JSON.stringify(spec)), { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => languagesOf(3), ...approvals });
    } catch (e) { stop = String(e.message).split('\n')[0]; }
    return [stop, contentWrites(wire.log.slice(at)).map(requestLine)];
  };
  const group = () => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: spec.app.uniqueName, solutionUniqueName: spec.solution.uniqueName }).readGroup('dashboard', KEY);
  // The publish of the dashboard for something the build saved elsewhere, with nothing of it owed (`carry`).
  const carried = async () => {
    const barrier = createPublicationBarrier();
    const { sdk } = await sdkOver(wire, { barrier, languageCode: 1031 });
    const store = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: spec.app.uniqueName, solutionUniqueName: spec.solution.uniqueName });
    try {
      const r = await publishManagedScope({ store, barrier, scope: { type: 'dashboard', id: ID }, groups: [], client: sdk.dataverse, path: 'dashboard ops', carry: true, settle: { sleep: async () => {} }, publish: async (_facet, view = (x) => x) => { await view(sdk).fetchArtifact('dashboard', ID); await view(sdk).publishArtifact('dashboard', ID); } });
      return r.sent;
    } catch (e) { return e.message; }
  };
  const judged = async () => {
    const { sdk } = await sdkOver(wire, { languageCode: 1031 });
    await sdk.fetchArtifact('dashboard', ID);
    return dashboardProofIssues(group().committed, await sdk.getArtifact('dashboard', ID), 1031).map((i) => i.code);
  };
  // What Dataverse holds of the iframe tile's caption, whatever it answers.
  const held = (layer) => (/<cell\b[^>]*><labels>(.*?)<\/labels>/.exec(layer.get(ID).formxml)[1].match(/<label [^>]*>/g) || []).map((l) => `${/languagecode="(\d+)"/.exec(l)[1]} ${/description="([^"]*)"/.exec(l)[1]}`).join(', ');
  const change = (from, to) => { const row = wire.saved.get(ID); assert.ok(row.formxml.includes(from), from); row.formxml = row.formxml.replace(from, to); };
  return { left, dir, wire, reads, spec, build, group, judged, carried, held, change };
}
const QUIET = [null, []];
const ENGLISH = '<label description="Crew map" languagecode="1033" />';

for (const release of Object.keys(RECORDED)) for (const published of [1033, null]) {
  test(`${release} stopped over a caption this account is not shown; the same command binds the dashboard as it is and publishes it, the published read in ${published || 'the base language'}`, async () => {
    const d = await stoppedFolder(release);
    assert.match(d.left.next.stop, /does not hold the captions this build sent on its new tiles \(ops\/map\)/);
    d.reads.published = published;
    assert.deepEqual(await d.build(), [null, [PUBLISHED]], 'nothing is written');
    assert.deepEqual([d.group().committed.root.id, d.group().pending, d.group().committed.publication.state], [ID, null, 'confirmed']);
    for (const layer of [d.wire.saved, d.wire.published]) assert.equal(d.held(layer), '1031 Crew map, 1033 Crew map, 1041 Crew map');
    assert.deepEqual(await d.build(), QUIET);
    assert.deepEqual(await d.judged(), [], 'as verify judges it');
    Object.assign(d.reads, { saved: null, published: null });
    assert.deepEqual(await d.judged(), [], 'as verify judges it for an account that reads the base language');
    assert.deepEqual(await d.build(), QUIET, 'and for it nothing is left to do');
    assert.deepEqual(await d.judged(), []);
    Object.assign(d.reads, { saved: 1033, published });
    assert.deepEqual(await d.judged(), [], 'proved by that account, as the first one reads it');
  });
}

for (const release of Object.keys(RECORDED)) test(`a dashboard of ${release} that was deleted, as that release tells the maker to, is made anew under an id of its own, with the caption of the build alone`, async () => {
  const d = await stoppedFolder(release);
  assert.match(d.left.next.stop, /delete it \(in Maker, or by its id\), then run the build again to create it anew/);
  for (const layer of [d.wire.saved, d.wire.published]) layer.delete(ID);
  assert.deepEqual(await d.build(), [null, ['POST systemforms']], 'the create puts it live here');
  const { id } = d.group().committed.root;
  assert.notEqual(id, ID);
  for (const layer of [d.wire.saved, d.wire.published]) assert.deepEqual(layer.get(id).formxml.match(/<label description="[^"]+" languagecode="\d+" \/>/g), ['<label description="Crew map" languagecode="1031" />', '<label description="Page" languagecode="1031" />']);
  assert.deepEqual([...await d.build(), d.wire.saved.size], [...QUIET, 1]);
});

// The run that stopped published a table after the stop, which its attempt counts beside the create; and that release's next run claimed the create again, sent nothing and
// put its own draft over the copy. Either folder goes on to the end.
for (const release of Object.keys(RECORDED)) for (const files of ['files', 'after']) test(`a dashboard of ${release} deleted after a run that went on to publish a table${files === 'after' ? ', built once more by that release,' : ''} is made anew, and the next build has nothing to do`, async () => {
  const d = await stoppedFolder(release, { name: GONE, files });
  assert.match(d.left.next.stop, /dashboard-write-unknown.*It may exist at/);
  const { sendWindow, dashboardCreate } = d.group().pending;
  assert.deepEqual([sendWindow.possible, sendWindow.epoch, dashboardCreate.acknowledged, dashboardCreate.dispatchToken === null], files === 'after' ? [3, 2, false, true] : [2, 1, true, false]);
  assert.deepEqual(await d.build(), [null, ['POST systemforms']]);
  assert.notEqual(d.group().committed.root.id, ID);
  assert.deepEqual([...await d.build(), ...await d.build(), d.wire.saved.size], [...QUIET, ...QUIET, 1]);
});

test('a create claimed again over a row nobody read, or with an edit of the maker in its copy, is not taken for over', async () => {
  const d = await stoppedFolder('2.32.0', { name: GONE, files: 'after' });
  const copy = path.join(d.dir, 'dashboards', `${ID}.json`);
  const kept = fs.readFileSync(copy, 'utf8');
  fs.writeFileSync(copy, kept.replace('Crew map', 'Crew plan'));
  const edited = await d.build();
  assert.match(String(edited[0]), /the workspace copy of dashboard "ops" holds edits that were never sent/);
  assert.deepEqual([edited[1], d.group().pending.root.id], [[], ID]);
  fs.writeFileSync(copy, kept);
  for (const name of fs.readdirSync(path.join(d.dir, '.metadata', 'dashboards'))) fs.rmSync(path.join(d.dir, '.metadata', 'dashboards', name));
  const unread = await d.build();
  assert.ok(unread[0]);
  assert.deepEqual([unread[1], d.group().pending.root.id], [[], ID]);
});

test('a dashboard whose row cannot be read is not taken for deleted: nothing is sent', async () => {
  const d = await stoppedFolder('2.32.0');
  for (const layer of [d.wire.saved, d.wire.published]) layer.delete(ID);
  for (let i = 0; i < 10; i += 1) d.wire.script((e) => e.method === 'GET' && e.path.startsWith('systemforms('), { statusCode: 403, body: { error: { code: '0x80040220', message: 'no' } } });
  const [stop, sent] = await d.build();
  assert.ok(stop);
  assert.deepEqual([sent, d.group().pending.root.id], [[], ID]);
});

test('a caption changed in the spec is written and published, though the account is shown the earlier text in its own language, before and after', async () => {
  const d = await stoppedFolder('2.32.0');
  await d.build();
  for (const published of [1033, null]) {
    d.reads.published = published;
    for (const caption of ['Karte', 'Crew map']) {
      assert.deepEqual(await d.build({ caption }), [null, [PATCHED, PUBLISHED]], `${caption}, ${published}`);
      for (const layer of [d.wire.saved, d.wire.published]) assert.equal(d.held(layer), `1031 ${caption}, 1033 Crew map, 1041 Crew map`);
      assert.equal(d.group().committed.publication.state, 'confirmed');
      assert.deepEqual(await d.build(), QUIET, `${caption}, ${published}: built again`);
    }
  }
});

test('a caption changed back to the text the account is shown, and a new tile with it, are written in one save', async () => {
  const d = await stoppedFolder('2.32.0');
  await d.build({ caption: 'Karte' });
  const { tiles } = d.spec.dashboards[0];
  tiles.push({ key: 'map-2', type: 'iframe', url: 'https://contoso.example/depot', name: 'Depot' });
  assert.deepEqual(await d.build({ caption: 'Crew map' }), [null, [PATCHED, PUBLISHED]]);
  assert.equal(d.held(d.wire.published), '1031 Crew map, 1033 Crew map, 1041 Crew map');
  assert.match(d.wire.published.get(ID).formxml, /<label description="Depot" languagecode="1031" \/><\/labels><control/);
  assert.deepEqual(await d.build(), QUIET);
});

test('a text somebody gave the tile in the language the account is shown stops the build, until the maker approves it', async () => {
  const d = await stoppedFolder('2.32.0');
  d.change(ENGLISH, ENGLISH.replace('Crew map', 'Depot'));
  for (const which of ['the first', 'the next']) {
    const [stop, sent] = await d.build();
    assert.match(String(stop), /does not hold the captions this build sent on its new tiles \(ops\/map\)/, which);
    assert.deepEqual([sent, d.group().committed], [[], null], which);
  }
  const bound = await stoppedFolder('2.32.0');
  await bound.build();
  bound.change(ENGLISH, ENGLISH.replace('Crew map', 'Depot'));
  for (const caption of ['Crew map', 'Karte']) {
    const [stop, sent] = await bound.build({ caption });
    assert.match(String(stop), /dashboard-tile-drift.*ops\/map/, caption);
    assert.deepEqual(sent, [], caption);
  }
  const overwrite = { authorizedOverwrite: new Set([`dashboard:${KEY}/map`]) };
  assert.deepEqual(await bound.build(overwrite), [null, [PATCHED, PUBLISHED]]);
  assert.equal(bound.held(bound.wire.published), '1031 Karte, 1033 Depot, 1041 Crew map');
  assert.deepEqual(await bound.judged(), []);
  bound.change('"Depot"', '"Yard"');
  assert.deepEqual(await bound.judged(), ['dashboard-kept-content-changed']);
  bound.change('"Yard"', '"Depot"');
  assert.deepEqual(await bound.build(), QUIET);
});

test('a dashboard with a caption somebody saved in the language this account is answered is not published along, while the published read answers another; an untouched one is', async () => {
  const d = await stoppedFolder('2.32.0');
  await d.build();
  d.reads.published = null;
  assert.equal(await d.carried(), true);
  assert.equal(await d.carried(), true, 'run after run');
  d.change(ENGLISH, ENGLISH.replace('Crew map', 'Depot'));
  for (let i = 0; i < 2; i += 1) assert.match(String(await d.carried()), /managed dashboard "ops" has a saved change this build did not make, and this account is not shown whether it is published/);
  assert.equal(d.held(d.wire.published), '1031 Crew map, 1033 Crew map, 1041 Crew map');
});

test('a publish that did not put the layout live is not taken for done where the two reads have no language in common', async () => {
  const d = await stoppedFolder('2.32.0');
  await d.build();
  d.reads.published = null;
  d.wire.script((e) => e.path === 'PublishXml', { statusCode: 204, body: '', unapplied: true });
  const spec = { caption: 'Karte' };
  const row = () => d.wire.published.get(ID);
  const before = row().formxml;
  d.wire.published.set(ID, { ...row(), formxml: before.replace('https://contoso.example/map', 'https://contoso.example/old') });
  const [stop, sent] = await d.build(spec);
  assert.match(String(stop), /the published layer does not show/);
  assert.deepEqual(sent, [PATCHED, PUBLISHED]);
  assert.equal(d.group().committed.publication.state, 'unconfirmed');
});

test('a publish whose answer was lost is not taken for done by what the account is shown, which cannot tell it', async () => {
  const d = await stoppedFolder('2.32.0');
  await d.build();
  d.wire.script((e) => e.path === 'PublishXml', { error: new Error('socket hang up'), unapplied: true });
  const [lost] = await d.build({ caption: 'Karte' });
  assert.match(String(lost), /managed-publication-unconfirmed/);
  for (const published of [1033, null]) {
    d.reads.published = published;
    const [stop, sent] = await d.build();
    assert.ok(stop);
    assert.deepEqual([sent, d.group().committed.publication.state, d.held(d.wire.published)], [[], 'unconfirmed', '1031 Crew map, 1033 Crew map, 1041 Crew map']);
  }
});

test('two reads of one dashboard are the same where both answer: verify calls it published, and not where a common language, or the layout, differs', () => {
  const xml = (caption, url = 'https://contoso.example/map', classId = 'FD2A7985-3187-444E-908D-6624B21F69C0') => `<form><tabs><tab id="{1}"><labels>${caption}</labels><cell id="{2}"><labels>${caption}</labels><control id="{3}" classid="{${classId}}"><parameters><Url>${url}</Url></parameters></control></cell></tab></tabs></form>`;
  const [german, english] = [(text) => `<label description="${text}" languagecode="1031" />`, (text) => `<label description="${text}" languagecode="1033" />`];
  const same = (saved, published) => [agreeWhereBothAnswer(saved, published), sameDashboardLayers(published, saved, { published: 'W/"1"', saved: 'W/"2"' })];
  assert.deepEqual(same(xml(english('Map')), xml(german('Karte'))), [true, true], 'no language in common');
  assert.deepEqual(same(xml(german('Karte') + english('Map')), xml(english('Map'))), [true, true]);
  assert.deepEqual(same(xml(german('Karte') + english('Map')), xml(english('Plan'))), [false, false], 'another text in a common language');
  assert.deepEqual(same(xml(english('Map')), xml(german('Karte'), 'https://contoso.example/other')), [false, false], 'another layout');
  assert.deepEqual(same(xml(english('Map')), xml(german('Karte')).replace(/<labels>.*?<\/labels>/, '')), [false, false], 'a caption list that is gone');
  // A view's tile is answered in every language when it is saved: one it lacks is gone.
  const view = (caption) => xml(english('Map')).replace(/<labels>(?:(?!<labels>).)*<\/labels>(?=<control)/, `<labels>${caption}</labels>`).replace('FD2A7985-3187-444E-908D-6624B21F69C0', 'E7A81278-8635-4D9E-8D4D-59480B391C5B');
  assert.deepEqual(same(view(german('Karte') + english('Map')), view(german('Karte'))), [true, true]);
  assert.deepEqual(same(view(english('Map')), view(german('Karte'))), [false, false]);
});

test('two reads that are the same say nothing of a tile whose caption in the language of the build neither answers', async () => {
  const row = { formid: ID, name: 'Ops', description: null, type: 0, objecttypecode: 'none', formxml: `<form><tabs><tab id="{1}"><cell id="{2}"><labels>${ENGLISH}</labels><control id="{3}" classid="{FD2A7985-3187-444E-908D-6624B21F69C0}" /></cell></tab></tabs></form>` };
  const client = { get: async () => ({ status: 200, body: row }) };
  const read = async (lcid) => { const r = await readSystemFormRootLayers(client, { root: { id: ID }, proofSchema: `dashboard-v1;${lcid}`, consumerState: { tiles: { 'ops/map': { id: '3', cell: '2' } } } }); return [r.savedSha256 === r.publishedSha256, r.captionsUnseen === true]; };
  assert.deepEqual([await read(1031), await read(1033)], [[true, true], [true, false]]);
});

// --- the command, on its own route and on today's, each build a process of its own ------------------------------------------------------------------------------

const json = (body) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
for (const route of ['engine', 'today']) {
  for (const gone of [false, true]) test(`the command ${gone ? 'makes a dashboard deleted from such a folder anew' : 'goes on in such a folder'} (${route === 'engine' ? 'its own route' : "today's route"})`, async () => {
    const left = RECORDED['2.32.0'][NAME];
    const wire = createManagedWire({ platform: { ...platformOf(3), captionsFor: () => ({ base: 1031, saved: 1033, published: null }) } });
    await replay(wire, left.writes);
    if (gone) for (const layer of [wire.saved, wire.published]) layer.delete(ID);
    const spec = { ...specOf(), schemaVersion: 2, minimumPluginVersion: '2.21.0', languageCode: 1031, entities: [], webResources: [{ name: 'contoso_/page.html', type: 'html', displayName: 'Page', content: '<p>Page</p>' }] };
    const folder = appFolder(spec);
    for (const [name, text] of Object.entries(left.files)) {
      fs.mkdirSync(path.dirname(path.join(folder.workspaceDir, name)), { recursive: true });
      fs.writeFileSync(path.join(folder.workspaceDir, name), text);
    }
    const orgOf = org.makeOrg();
    const sent = [];
    const answer = async (req, text) => {
      if (/\/RetrieveProvisionedLanguages(\(\))?$/.test(req.url)) return json({ RetrieveProvisionedLanguages: languagesOf(3) });
      if (/\/organizations\?\$select=languagecode/.test(req.url)) return json({ value: [{ languagecode: 1031 }] });
      const where = decodeURIComponent(req.url.replace(/^.*\/api\/data\/v[\d.]+\//, ''));
      if (!/^systemforms(\(|\?)/.test(where) && !(where === 'PublishXml' && /<dashboards>/.test(text))) return null;
      if (req.method !== 'GET') sent.push(`${req.method} ${where.split('?')[0]}`);
      const res = await wire.request({ method: req.method, url: req.url, headers: req.headers, body: text });
      return { statusCode: res.statusCode, headers: { 'content-type': 'application/json', ...(res.headers || {}) }, body: res.body || '' };
    };
    const run = await inProcess({ kind: 'build', route, spec, folder, argv: ['--publish'], languages: languagesOf(3) }, { orgOf, answer });
    assert.equal(run.exit, 0, run.stderr.slice(-1500));
    assert.deepEqual([sent, wire.saved.size, wire.saved.has(ID)], gone ? [['POST systemforms'], 1, false] : [[PUBLISHED], 1, true]);
  });
}
