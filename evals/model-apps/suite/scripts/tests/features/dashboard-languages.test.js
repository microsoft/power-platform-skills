'use strict'; // @test area=features layer=root kind=behaviour
// Dashboards where the build's language is not the only one in play: the organization has another language provisioned, or the signed-in
// user reads another one. What the service adds to a dashboard on its own in such an organization was measured live (base language 1031,
// 1033 provisioned) on the create of a dashboard with German captions:
//   - a user who reads English: an empty 1033 caption on the tab and the section, which the create sent without one;
//   - tables with names in both languages: the table's 1033 name as a second caption of the tile.
// Neither is anybody's edit. Before, both made the build refuse its own dashboard, which was then never added to the solution.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { ORIGIN, createManagedWire, clientOver, sdkOver } = require('../helpers/managed-wire.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { readVerifyManifest } = require('../../../../../../plugins/model-apps/scripts/host/declared-form-io.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { readerFor, isolatedReaderFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { verifyDeclaredDashboard, captionedInAnotherLanguage, dashboardProofIssues } = require('../../../../../../plugins/model-apps/engine/features/dashboards/declared-dashboard-io.js');
const { parseDashboardDecision, applyDashboardDecision } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-create-journal.js');
const { sentDashboardDigest, savedDashboardLanguage } = require('../../../../../../plugins/model-apps/engine/features/forms/dashboard-create-projection.js');

const GERMAN = 1031;
const ENGLISH = 1033;

// --- the comparison ---------------------------------------------------------------------------------------------------------------------------------------

// A dashboard create as the build sent it live, its ids and tile parameters shortened.
const SENT = '<form><tabs><tab id="{1}" name="General" showlabel="true" expanded="true" verticallayout="true"><columns><column width="100%"><sections>'
  + '<section id="{2}" name="Section 1" showlabel="false" columns="2"><rows><row>'
  + '<cell id="{3}" colspan="1" rowspan="12" showlabel="true"><labels><label description="Posten nach Art" languagecode="1031" /></labels><control id="{4}"><parameters><ChartGridMode>Chart</ChartGridMode></parameters></control></cell>'
  + '<cell id="{5}" colspan="1" rowspan="12" showlabel="true"><labels><label description="Liste" languagecode="1031" /></labels><control id="{6}"><parameters><ChartGridMode>Grid</ChartGridMode></parameters></control></cell>'
  + '</row></rows></section></sections></column></columns></tab></tabs></form>';
// What the service adds on its own: an empty caption on each tab and section (`container`, its languages), and the table's name on a tile (`tile`).
const withContainers = (xml, languages) => xml.replace(/<(tab|section)\b[^>]*>(?!<labels>)/g, (tag) => `${tag}<labels>${languages.map((l) => `<label description="" languagecode="${l}" />`).join('')}</labels>`);
const withTileCaption = (xml, text, lcid) => xml.replace(/(<cell\b[^>]*><labels><label [^>]*\/>)(<\/labels>)/, `$1<label description="${text}" languagecode="${lcid}" />$2`);
const create = { formid: '11111111-1111-4111-8111-111111111111', name: 'Tafel', description: '', formxml: SENT, istabletenabled: false, type: '0' };
const savedAs = (formxml, more = {}) => ({ formid: create.formid, name: 'Tafel', description: null, type: 0, objecttypecode: 'none', istabletenabled: false, formxml, ...more });
const languageOf = (saved) => savedDashboardLanguage(saved, sentDashboardDigest(create));

for (const [label, xml] of [
  ['nothing', SENT],
  ['an empty caption in its own language', withContainers(SENT, [GERMAN])],
  ['an empty caption in the language of the user', withContainers(SENT, [ENGLISH])],
  ['an empty caption in each language', withContainers(SENT, [GERMAN, ENGLISH, 1041])],
  ["the table's name in a second language", withTileCaption(SENT, 'Tickets', ENGLISH)],
  ['both', withTileCaption(withContainers(SENT, [ENGLISH]), 'Tickets', ENGLISH)],
  ["the table's name ahead of the caption sent", withTileCaption(SENT, 'Tickets', ENGLISH).replace(/(<label description="Posten nach Art" [^>]*\/>)(<label [^>]*\/>)/, '$2$1')],
]) {
  test(`a saved dashboard the service added ${label} to reads as the create sent it, in the language that was sent`, () => {
    assert.equal(languageOf(savedAs(xml)), GERMAN);
  });
}

const platform = withTileCaption(withContainers(SENT, [ENGLISH]), 'Tickets', ENGLISH);
for (const [label, saved] of [
  ['a caption that was sent has another text', savedAs(platform.replace('Posten nach Art', 'Posten'))],
  ['a caption that was sent is gone', savedAs(platform.replace('<label description="Posten nach Art" languagecode="1031" />', ''))],
  ['a caption that was sent is in another language now', savedAs(platform.replace('description="Liste" languagecode="1031"', 'description="Liste" languagecode="1033"'))],
  ['a tab has a caption with text, in whatever language', savedAs(platform.replace('description="" languagecode="1033"', 'description="Overview" languagecode="1033"'))],
  ['a tile shows something else', savedAs(platform.replace('>Grid<', '>Chart<'))],
  ['a tile is gone', savedAs(platform.replace(/<cell id="\{5\}".*?<\/cell>/, ''))],
  ['a second-language caption holds more than a caption', savedAs(platform.replace('<label description="Tickets" languagecode="1033" />', '<label description="Tickets" languagecode="1033"><x /></label>'))],
  ['it has another name', savedAs(platform, { name: 'Tafel 2' })],
  ['it has a description', savedAs(platform, { description: 'Neu' })],
]) {
  test(`a saved dashboard does not read as the create when ${label}`, () => {
    assert.equal(languageOf(saved), null);
  });
}

// --- a plain dashboard, built, rebuilt and torn down ----------------------------------------------------------------------------------------------------------

const BOARD = 'Tafel';
const SOLUTION = 'ContosoTafel';
const APP = 'contoso_tafel';
const spec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Tafel', publisherPrefix: 'contoso' },
  app: { name: 'Tafeln', uniqueName: APP },
  entities: [{ schemaName: 'contact', displayName: 'Contact', existing: true, primaryAttribute: { schemaName: 'fullname', displayName: 'Full Name' }, columns: [] }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Stand' }] }],
  appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Tafeln', subAreas: [{ dashboard: BOARD, title: 'Übersicht' }] }] }] },
});

// The fake behind what an organization with a second language answers of a dashboard. The saved read carries the additions above. The
// published read carries the base language alone for a user who reads that one (measured), and for a user who reads the other one both, each
// empty caption in the user's language (`user`: modelled on the published reads measured for such a user, not measured for a new dashboard).
// `createPublishesDashboardCaptions`: the fake's own (platform-labels.js), whether the create publishes the captions or a publish has to.
// `language`: the one the build writes, and the base language unless `base` says another; an English organization here has no other, so the
// service adds nothing. An English build where the base language is German (measured: every tile gets its table's German name, ahead of the
// caption sent, and the published layer shows that name alone until the dashboard is published).
// `asked`: how often the build read which languages are installed.
function germanOrganization({ user = GERMAN, language = GERMAN, base = language, ...options } = {}) {
  const org = createLifecycleOrg({ baseLanguage: base, provisionedLanguages: base === language ? [language] : [base, language], ...options });
  const installed = org.pageServer.languages.provisioned;
  let asked = 0;
  Object.defineProperty(org.pageServer.languages, 'provisioned', { get: () => { asked += 1; return installed; } });
  const named = (xml) => xml.replace(/(<cell\b[^>]*><labels>)/g, '$1<label description="Kontakte" languagecode="1031" />');
  const wire = [];
  const edits = [];
  const faults = [];
  const added = (xml) => (base !== language ? named(xml) : language === GERMAN ? withTileCaption(withContainers(xml.replace(/<labels><label description="" languagecode="\d+" \/><\/labels>/g, ''), [user]), 'Contacts', ENGLISH) : xml);
  const request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search).replace(/^\/api\/data\/v9\.\d/, '');
    const body = typeof req.body === 'string' && req.body.startsWith('{') ? JSON.parse(req.body) : {};
    wire.push({ method: req.method, where, body });
    for (const fault of faults) { const answer = fault({ method: req.method, where, body }); if (answer) return answer; }
    const res = await org.request(req);
    if (req.method !== 'GET' || !/^\/systemforms\(/.test(where) || !/formxml/.test(where) || res.statusCode !== 200) return res;
    const row = JSON.parse(res.body);
    const saved = where.includes('RetrieveUnpublished');
    if (typeof row.formxml === 'string' && /FD2A7985/i.test(row.formxml)) {
      row.formxml = added(row.formxml);
      if (!saved && user === GERMAN && language === GERMAN) row.formxml = row.formxml.replace(/<label [^>]*languagecode="1033" \/>/g, '');
      if (!saved && base !== language) row.formxml = wire.some((r) => r.where === '/PublishXml' && String(r.body.ParameterXml).includes('<dashboards>')) ? row.formxml.replace(/<label description="Kontakte"[^>]*>/g, '') : row.formxml.replace(/<label description="[^"]+" languagecode="1033" \/>/g, '');
      for (const edit of edits) row.formxml = edit(row.formxml, saved);
    }
    return { ...res, body: JSON.stringify(row) };
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('dash-language-'));
  const settle = { publicationSettle: { sleep: async () => {} }, languageCode: language };
  const build = async () => { const at = wire.length; const step = await harness.measure(() => harness.build(spec(), settle)); return { ...step, sent: wire.slice(at) }; };
  return { org, harness, build, edits, faults, asked: () => asked };
}
const said = (step) => `${step.error ? step.error.message : ''}${JSON.stringify(step.value || null)}`;
const posts = (step, matches) => step.sent.filter((r) => r.method === 'POST' && matches(r)).length;
const counts = (step) => ({
  created: posts(step, (r) => /^\/systemforms(\?|$)/.test(r.where) && String(r.body.type) === '0'),
  published: posts(step, (r) => r.where === '/PublishXml' && String(r.body.ParameterXml).includes('<dashboards>')),
  added: posts(step, (r) => r.where === '/AddSolutionComponent' && Number(r.body.ComponentType) === 60),
});
const record = (env) => {
  const name = fs.readdirSync(env.harness.workspaceDir).find((f) => f.startsWith('dashboard-publication.'));
  return name ? Object.values(JSON.parse(fs.readFileSync(path.join(env.harness.workspaceDir, name), 'utf8')).entries)[0] : null;
};
const passes = (step, label) => {
  if (step.error) throw step.error;
  assert.equal(step.value.result.ok, true, `${label}: ${JSON.stringify(step.value.result.errors || step.value.result.verify)}`);
};

for (const [label, user] of [['the base language', GERMAN], ['another language', ENGLISH]]) {
  test(`a user who reads ${label} builds a dashboard in an organization of two languages: created, in the solution, and torn down completely`, async () => {
    const env = germanOrganization({ user });
    const first = await env.build();
    passes(first, 'the build');
    assert.deepEqual([counts(first).created, counts(first).added, record(env)], [1, 1, null], 'created once, added, nothing left owed');
    const again = await env.build();
    passes(again, 'the rebuild');
    assert.deepEqual(counts(again), { created: 0, published: 0, added: 0 });
    const { result } = await env.harness.teardown(spec());
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(env.org.find('systemforms', (f) => Number(f.type) === 0 && f.name === BOARD).length, 0);
  });
}

// The stop an earlier version left behind: its record says the dashboard is not the one the build made (`conflict`), or the maker said
// to use it all the same (`kept`), and it was never added to the solution.
const maker = (xml) => xml.replace('description="Stand"', 'description="Stand heute"');
async function stopped(env, { keep }) {
  env.edits.push(maker);
  const halted = await env.build();
  assert.equal(record(env).held.reason, 'conflict');
  assert.equal(counts(halted).added, 0);
  if (!keep) return halted;
  const key = /keep:dashboard-create:[0-9a-f-]{36}\/[0-9a-f]{32}/.exec(said(halted))[0];
  const decided = applyDashboardDecision({ workspaceDir: env.harness.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION, leaseOk: () => true }, parseDashboardDecision([key]));
  assert.equal(decided.ok, true);
  return halted;
}
for (const keep of [false, true]) {
  const what = keep ? 'kept by the maker' : 'held';
  test(`a dashboard ${what} since an earlier build refused it is finished by the next build, once it reads as the build sent it`, async () => {
    const env = germanOrganization({ createPublishesDashboardCaptions: keep });
    await stopped(env, { keep });
    env.edits.length = 0;
    const next = await env.build();
    passes(next, 'the next build');
    assert.deepEqual([counts(next).created, counts(next).added], [0, 1]);
    const entry = record(env);
    assert.deepEqual(entry && [entry.held.reason, entry.mem], keep ? ['kept', 'done'] : null, 'the choice of the maker stands, and the solution has it');
  });

  test(`a dashboard ${what} that somebody did change stays as it is: not published, not added, and the key given before still counts`, async () => {
    const env = germanOrganization();
    await stopped(env, { keep });
    const before = record(env);
    const next = await env.build();
    assert.deepEqual(counts(next), { created: 0, published: 0, added: 0 });
    assert.deepEqual(record(env), before, 'the record is not written again, so the key it gave is still its key');
    assert.equal(/keep:dashboard-create:/.test(said(next)), !keep, keep ? 'nothing is asked again' : 'the choice is given again');
  });
}

for (const keep of [false, true]) {
  const what = keep ? 'kept by the maker' : 'held';
  test(`an English dashboard ${what} since an earlier build refused it is finished too where the base language is German: what is installed is asked once`, async () => {
    const env = germanOrganization({ user: ENGLISH, language: ENGLISH, base: GERMAN, createPublishesDashboardCaptions: true });
    await stopped(env, { keep });
    assert.equal(env.asked(), 0, 'a build that finds nothing held does not ask');
    env.edits.length = 0;
    if (keep) env.edits.push((xml, saved) => (saved ? xml : xml.replace(/<label description="Kontakte"([^>]*)>/g, '<label description="Stand" languagecode="1033" />')));
    const next = await env.build();
    passes(next, 'the next build');
    assert.deepEqual([counts(next).created, counts(next).published, counts(next).added, env.asked()], [0, keep ? 0 : 1, 1, 1]);
    assert.equal(record(env)?.held.reason, keep ? 'kept' : undefined);
    await env.build();
    assert.equal(env.asked(), 1, 'and not again');
  });
}

test('a dashboard the maker kept stays the one the build uses once it is in the solution: renamed, nothing is made, added or read for it again', async () => {
  const env = germanOrganization({ createPublishesDashboardCaptions: true });
  await stopped(env, { keep: true });
  env.edits.length = 0;
  passes(await env.build(), 'the build that adds it');
  const before = record(env);
  const renamed = await env.org.request({ url: `${env.org.API}/systemforms(${before.id})`, method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Tafel (neu)' }) });
  assert.ok(renamed.statusCode < 300);
  const next = await env.build();
  if (next.error) throw next.error;
  assert.deepEqual([counts(next), checks(next).length, record(env)], [{ created: 0, published: 0, added: 0 }, 0, before]);
  assert.equal(next.value.result.created.dashboards[BOARD], before.id);
  assert.equal(env.org.find('systemforms', (f) => Number(f.type) === 0).length, 1, 'one dashboard');
});

// The two reads of the record's check of one dashboard: its root fields, in both layers (engine/managed/systemform-published.js).
const checks = (step) => step.sent.filter((r) => r.method === 'GET' && /^\/systemforms\(.*istabletenabled$/.test(r.where));

test('a dashboard the maker kept is judged by one pair of reads: what the published layer answers after them sends no publish', async () => {
  const env = germanOrganization({ createPublishesDashboardCaptions: true });
  await stopped(env, { keep: true });
  env.edits.length = 0;
  let published = 0;
  env.edits.push((xml, saved) => { if (saved) return xml; published += 1; return published === 1 ? xml : maker(xml); });
  const next = await env.build();
  assert.deepEqual([counts(next), checks(next).length], [{ created: 0, published: 0, added: 1 }, 2]);
});

test('a dashboard the maker kept stays kept when the solution refuses it, and the build is as it was', async () => {
  const env = germanOrganization({ createPublishesDashboardCaptions: true });
  await stopped(env, { keep: true });
  env.edits.length = 0;
  const before = record(env);
  env.faults.push(({ method, where, body }) => method === 'POST' && where === '/AddSolutionComponent' && Number(body.ComponentType) === 60
    && { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80048542', message: 'The component cannot be added.' } }) });
  const next = await env.build();
  if (next.error) throw next.error;
  assert.deepEqual(record(env), before);
  assert.equal(next.value.result.created.dashboards[BOARD], before.id, 'it is still the dashboard the build uses');
});

test('a dashboard held since an earlier build refused it, and deleted since, is not made again on the word of that hold', async () => {
  const env = germanOrganization();
  await stopped(env, { keep: false });
  env.edits.length = 0;
  const before = record(env);
  const res = await env.org.request({ url: `${env.org.API}/systemforms(${before.id})`, method: 'DELETE', headers: {} });
  assert.ok(res.statusCode < 300);
  const next = await env.build();
  assert.deepEqual([counts(next).created, record(env)], [0, before]);
});

for (const keep of [false, true]) {
  const what = keep ? 'kept by the maker' : 'held';
  test(`in an organization of English alone a dashboard ${what} is not looked at again, whatever it reads as now: the installed languages are asked once`, async () => {
    const env = germanOrganization({ language: ENGLISH, createPublishesDashboardCaptions: true });
    await stopped(env, { keep });
    env.edits.length = 0;
    const before = record(env);
    const next = await env.build();
    assert.deepEqual([checks(next).length, counts(next), record(env), env.asked()], [0, { created: 0, published: 0, added: 0 }, before, 1]);
  });

  test(`a dashboard ${what} that reads as sent, with no caption of the service in another language, was not refused for one: it stays`, async () => {
    const env = germanOrganization({ createPublishesDashboardCaptions: true });
    await stopped(env, { keep });
    env.edits.length = 0;
    env.edits.push((xml) => xml.replace(/<label [^>]*languagecode="1033" \/>/g, ''));
    const before = record(env);
    const next = await env.build();
    assert.deepEqual([counts(next), record(env)], [{ created: 0, published: 0, added: 0 }, before]);
  });
}

test('a dashboard the maker kept whose published layer still reads otherwise stays kept, and the build is as it was', async () => {
  const env = germanOrganization({ createPublishesDashboardCaptions: false });
  await stopped(env, { keep: true });
  env.edits.length = 0;
  const before = record(env);
  const next = await env.build();
  assert.deepEqual([counts(next), record(env)], [{ created: 0, published: 0, added: 0 }, before]);
});

// --- a declared dashboard -------------------------------------------------------------------------------------------------------------------------------------

// verify reads a declared dashboard through an SDK of its own, which is given no language, so its default (1033) is used (verify-node.js
// throwawayReaderFor). The build's proof is in the language it writes: 1031 here.
const declared = () => ({
  name: 'Ops', key: 'ops', reconcile: 'declared', description: 'Täglich',
  tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Karte' }],
});
async function declaredBuild(languages, language = GERMAN, wire = createManagedWire()) {
  const dir = makeTempDir('dash-language-declared-');
  const dashboard = declared();
  const build = async ({ as = language } = {}) => {
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, languageCode: as });
    const at = wire.log.length;
    await runSdkBuild({
      solution: { uniqueName: SOLUTION, displayName: 'Contoso Tafel', publisherPrefix: 'contoso' },
      app: { name: 'Tafeln', uniqueName: APP },
      dashboards: [dashboard],
      appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Tafeln', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
    }, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, publicationSettle: { sleep: async () => {} }, provisionedLanguages: async () => (typeof languages === 'function' ? languages() : languages) });
    return { sdk, log: wire.log.slice(at) };
  };
  const group = () => openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOLUTION }).readGroup('dashboard', 'ops').committed;
  // The proof of an earlier release: the same record, without the language it was made in.
  const forgetLanguage = () => {
    const file = fs.readdirSync(dir).filter((f) => f.startsWith('managed-bindings.')).map((f) => path.join(dir, f))[0];
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(group().proofSchema));
    fs.writeFileSync(file, text.split(group().proofSchema).join('dashboard-v1'));
  };
  const { sdk } = await build();
  // The check of the whole verify pass.
  const verified = async () => {
    const spec = {
      solution: { uniqueName: SOLUTION, displayName: 'Contoso Tafel', publisherPrefix: 'contoso' }, app: { name: 'Tafeln', uniqueName: APP }, dashboards: [dashboard],
      appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Tafeln', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
    };
    const res = await verifySpec(spec, readerFor(sdk, APP, { workspaceDir: dir, isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) }), { managedManifest: readVerifyManifest({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOLUTION }) });
    return res.checks.filter((c) => c.kind === 'managed-dashboard').map((c) => c.present);
  };
  // What verify finds (verify/managed-checks.js), and how often it read the whole saved row for it.
  let wholeReads = 0;
  const judged = async () => {
    const read = readerFor(sdk, APP, { isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) });
    const g = group();
    const { artifact: art, languageCode, savedSha256: wholeRow } = await read.declaredDashboard(g.root.id);
    let savedSha256;
    if (captionedInAnotherLanguage(g, art, languageCode)) { wholeReads += 1; savedSha256 = await wholeRow(); }
    return verifyDeclaredDashboard({ dashboard, group: g, art, languageCode, savedSha256 }).map((i) => i.code);
  };
  const row = () => wire.saved.get(group().root.id);
  return { build, group, dashboard, forgetLanguage, judged, verified, row, wholeReads: () => wholeReads };
}
const CHANGED = ['dashboard-kept-content-changed'];
const toJapanese = (xml) => xml.replace('description="Karte" languagecode="1031"', 'description="Karte" languagecode="1041"');

test('a declared dashboard whose only caption was moved to another language is changed', async () => {
  const d = await declaredBuild([GERMAN]);
  d.row().formxml = toJapanese(d.row().formxml);
  assert.deepEqual(await d.judged(), CHANGED);
});

test('a proof without its language, of a dashboard captioned in another than the reader\'s, passes only where the whole saved row is the one it was made of', async () => {
  const d = await declaredBuild([GERMAN]);
  d.forgetLanguage();
  assert.deepEqual([await d.judged(), await d.verified()], [[], [true]]);
  const built = d.row().formxml;
  for (const lcid of [1041, ENGLISH]) {
    d.row().formxml = built.replace('languagecode="1031"', `languagecode="${lcid}"`);
    assert.notEqual(d.row().formxml, built);
    // Read in the language it was moved to, the dashboard is the one that was proved: 2.31.1 passes it too, and asks nothing more.
    assert.deepEqual(await d.judged(), lcid === ENGLISH ? [] : CHANGED, `its only caption was moved unchanged to ${lcid}`);
    assert.deepEqual(await d.verified(), [lcid === ENGLISH]);
  }
  d.row().formxml = built.replace('description="Karte"', 'description="Plan"');
  assert.ok((await d.judged()).length);
});

test('the proof of an English build says so, and is never read in another language', () => {
  const tile = { n: 'cell', c: [{ n: 'labels', c: [{ n: 'label', a: [['description', 'Map'], ['languagecode', '1031']] }] }, { n: 'control', a: [['id', '{1}']] }] };
  const group = (proofSchema) => ({ proofSchema, consumerState: { tiles: {}, seedIds: [] }, proof: { semanticSha256: 'x', preservationSha256: 'y', savedSha256: 'z' } });
  const art = { name: 'Ops', bag: { n: 'form', c: [tile] } };
  const issues = (proofSchema) => dashboardProofIssues(group(proofSchema), art, undefined, 'z').length;
  assert.deepEqual([captionedInAnotherLanguage(group('dashboard-v1;1033'), art, undefined), issues('dashboard-v1;1033') > 0], [false, true], 'its caption was moved to German: changed, whatever else is read');
  assert.deepEqual([captionedInAnotherLanguage(group('dashboard-v1'), art, undefined), issues('dashboard-v1')], [true, 0], 'a proof of an earlier release does not say');
});

test('an English build records the language of its proof, and leaves a proof of an earlier release as it is', async () => {
  const d = await declaredBuild([ENGLISH], ENGLISH);
  assert.equal(d.group().proofSchema, 'dashboard-v1;1033');
  d.forgetLanguage();
  const at = d.group();
  const { log } = await d.build();
  assert.deepEqual(d.group(), at, 'not written again');
  assert.deepEqual(await d.judged(), []);
  const marked = await declaredBuild([ENGLISH], ENGLISH);
  const again = await marked.build();
  const shape = (calls) => calls.map((c) => `${c.method} ${c.path.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '<id>')}`);
  assert.deepEqual(shape(log), shape(again.log), 'and nothing more is asked for it');
});

test('the whole saved row is read only for a proof without its language, and a tile captioned in another than the reader\'s', () => {
  const group = { proofSchema: 'dashboard-v1', consumerState: { tiles: {}, seedIds: [] }, proof: { semanticSha256: 'x', preservationSha256: 'y' } };
  const tile = (...captions) => ({ n: 'cell', c: [{ n: 'labels', c: captions.map((l) => ({ n: 'label', a: [['description', 'Map'], ['languagecode', String(l)]] })) }, { n: 'control', a: [['id', `{${captions.join('')}}`]] }] });
  const asked = (...tiles) => captionedInAnotherLanguage(group, { name: 'Ops', bag: { n: 'form', c: tiles } }, undefined);
  assert.equal(asked(tile(ENGLISH)), false, 'an English dashboard that was changed');
  assert.equal(asked(tile(GERMAN)), true);
  assert.equal(asked(tile(ENGLISH), tile(GERMAN, ENGLISH)), true);
});

test('a proof without its language in an organization of two passes as long as nothing changed; the next build records it again, and changes nothing', async () => {
  // Its tile as an earlier release sent it: the caption in both languages.
  const both = (xml) => cells(xml, (labels) => labels + caption(ENGLISH, 'Karte'));
  const d = await declaredBuild([GERMAN, ENGLISH], GERMAN, wireReadBy({ saved: both, published: both }));
  d.forgetLanguage();
  assert.deepEqual([await d.judged(), d.wholeReads()], [[], 1]);
  const { log } = await d.build();
  assert.deepEqual([await d.judged(), d.wholeReads()], [[], 1]);
  const again = await d.build();
  const writes = (calls) => calls.filter((c) => c.method !== 'GET').map((c) => c.path);
  assert.deepEqual(writes(log), writes(again.log), 'what a build that changes nothing sends: the membership of the dashboard');
  assert.ok(!writes(log).some((p) => /systemforms|PublishXml/i.test(p)));
  assert.ok(again.log.length < log.length, 'and it is settled then');
});

for (const [label, languages] of [['German alone', [GERMAN]], ['German and English', [GERMAN, ENGLISH]]]) {
  test(`verify passes a declared dashboard as its German build proved it, in an organization of ${label}, and still sees an edit`, async () => {
    const wire = createManagedWire();
    const dir = makeTempDir('dash-language-declared-');
    const barrier = createPublicationBarrier();
    const sendObserver = createAttemptSendObserver();
    const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver, languageCode: GERMAN });
    const dashboard = declared();
    await runSdkBuild({
      solution: { uniqueName: SOLUTION, displayName: 'Contoso Tafel', publisherPrefix: 'contoso' },
      app: { name: 'Tafeln', uniqueName: APP },
      dashboards: [dashboard],
      appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Tafeln', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
    }, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], publicationBarrier: barrier, sendObserver, provisionedLanguages: async () => languages });
    const group = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOLUTION }).readGroup('dashboard', 'ops').committed;
    const read = async () => readerFor(sdk, APP, { isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOver(wire) }) }).declaredDashboard(group.root.id);
    const judged = async () => { const live = await read(); return verifyDeclaredDashboard({ dashboard, group, art: live.artifact, languageCode: live.languageCode }).map((i) => i.code); };
    assert.notEqual((await read()).languageCode, GERMAN, 'the reader does not know the language of the build');
    assert.deepEqual(await judged(), []);
    const row = wire.saved.get(group.root.id);
    const built = row.formxml;
    row.formxml = built.replace('description="Karte" languagecode="1031"', 'description="Plan" languagecode="1031"');
    assert.deepEqual(await judged(), ['dashboard-changed'], 'the tile has another name in the language of the build');
    row.formxml = built.replace('showlabel="false"', 'showlabel="true"');
    assert.deepEqual(await judged(), ['dashboard-kept-content-changed'], 'only what changed is named');
  });
}

// What a reader gets of a declared dashboard whose tile was sent with the caption of the build alone, or with one in every installed language,
// as measured live (base language 1031; 1033 and 1041 installed). "Posten" is the name of the tile's table. Each answers a layer's FormXML as
// that user's read of it, from the stored one; "live" is whether the dashboard was published by its own publish since.
const caption = (lcid, text) => `<label description="${text}" languagecode="${lcid}" />`;
const cells = (xml, change) => xml.replace(/(<cell\b[^>]*><labels>)((?:<label [^>]*\/>)*)(<\/labels>)/g, (all, pre, labels, post) => pre + change(labels) + post);
const empty = (xml, lcid) => xml.replace(/<(tab|section)\b([^>]*)>(?:<labels><label description="" languagecode="\d+" \/><\/labels>)?/g, (all, tag, rest) => `<${tag}${rest}><labels>${caption(lcid, '')}</labels>`);
const READERS = {
  'a German build, read in English, the tables named in German alone': {
    language: GERMAN,
    saved: (xml) => empty(xml, ENGLISH),
    // A caption in another language brings the table's name into the German one.
    published: (xml) => cells(empty(xml, ENGLISH), (labels) => (/languagecode="1033"/.test(labels) ? labels.replace(/description="[^"]*" languagecode="1031"/, 'description="Posten" languagecode="1031"') : labels)),
  },
  'a German build, read in English, the tables named in both languages': {
    language: GERMAN,
    saved: (xml) => cells(empty(xml, ENGLISH), (labels) => labels + (/languagecode="1033"/.test(labels) ? '' : caption(ENGLISH, 'Work items'))),
    published: (xml) => cells(empty(xml, ENGLISH), (labels) => caption(ENGLISH, 'Items') + labels.replace(/<label [^>]*languagecode="1033" \/>/, '')),
  },
  'an English build where the base language is German': {
    language: ENGLISH,
    saved: (xml) => cells(empty(xml, ENGLISH), (labels) => (/languagecode="1031"/.test(labels) ? '' : caption(GERMAN, 'Posten')) + labels),
    published: (xml, live) => cells(empty(xml, ENGLISH), (labels) => (live ? labels.replace(/<label [^>]*languagecode="1031" \/>/, '') : caption(GERMAN, 'Posten'))),
  },
};
function wireReadBy({ saved, published }) {
  const wire = createManagedWire({ platform: { createPublishesDashboardCaptions: true } });
  const request = wire.request;
  wire.request = async (req) => {
    const res = await request(req);
    const where = decodeURIComponent(new URL(req.url).pathname);
    if (req.method !== 'GET' || !/\/systemforms\(/.test(where) || res.statusCode !== 200) return res;
    const row = JSON.parse(res.body);
    if (typeof row.formxml === 'string') row.formxml = where.includes('RetrieveUnpublished') ? saved(row.formxml) : published(row.formxml, wire.publishes().length > 0);
    return { ...res, body: JSON.stringify(row) };
  };
  return wire;
}
for (const [label, reader] of Object.entries(READERS)) {
  const { language } = reader;
  test(`a declared dashboard is sent with the caption of the build alone, published once and confirmed, and then left alone: ${label}`, async () => {
    const wire = wireReadBy(reader);
    const d = await declaredBuild(() => assert.fail('the installed languages are not asked'), language, wire);
    const sent = wire.log.filter((c) => c.method === 'POST' && c.path === 'systemforms').map((c) => c.body.formxml);
    assert.deepEqual(sent.map((xml) => [...xml.matchAll(/<label [^>]*>/g)].map((m) => m[0])), [[caption(language, 'Karte')]]);
    assert.ok(['confirmed', 'not-needed'].includes(d.group().publication.state), d.group().publication.state);
    assert.deepEqual(await d.judged(), []);
    const before = wire.publishes().length;
    const { log } = await d.build();
    assert.deepEqual(log.filter((c) => c.method !== 'GET' && /systemforms|PublishXml/i.test(c.path)), []);
    assert.equal(wire.publishes().length, before);
  });
}

// --- a publish that is owed -----------------------------------------------------------------------------------------------------------------------------------

// A German build renamed the tile and could not publish it: the saved row is what it proved, the published one still has the old German name. Each tile has an
// English caption too, which the build never wrote: `english`, the same in both layers until somebody changes it (`draft`: in the saved one alone).
async function owing({ english = 'Plan', lost = false } = {}) {
  let draft = null;
  let live = null;
  let alone = false;
  // The caption of the service's own, until the build's rename sends it back and the row holds it.
  // Each tab and section has the empty caption the service gives it in the base language alone.
  const both = (own) => (xml) => cells(empty(xml, GERMAN), (labels) => (/languagecode="1033"/.test(labels) && !own() ? labels : labels.replace(/<label [^>]*languagecode="1033" \/>/, '') + caption(ENGLISH, own() || english)));
  const wire = wireReadBy({ saved: both(() => draft), published: (xml) => { const shown = both(() => live)(xml); return alone ? cells(shown, (labels) => labels.replace(alone === GERMAN ? /<label [^>]*languagecode="1033" \/>/ : /<label [^>]*languagecode="1031" \/>/, '')) : shown; } });
  const d = await declaredBuild([GERMAN, ENGLISH], GERMAN, wire);
  // The environment does not answer: from now on (`now`), or from the dashboard's membership on, after which only its publish is left (`publish`).
  let silent = null;
  let member = null;
  const fails = (e) => { if (silent === 'publish' && e.path === 'AddSolutionComponent') { silent = 'now'; member = e; } return silent === 'now' && e !== member; };
  for (let i = 0; i < 400; i += 1) wire.script(fails, { error: new Error('socket hang up'), unapplied: true });
  const tries = async (options) => {
    const at = wire.log.length;
    let error = null;
    try { await d.build(options); } catch (e) { error = e; }
    return { error, sent: wire.log.slice(at).filter((c) => c.method !== 'GET' && /^(systemforms|PublishXml)/.test(c.path)).map((c) => `${c.method} ${c.path.replace(/\(.*/, '')}`) };
  };
  d.dashboard.tiles[0].name = 'Plan';
  if (lost) wire.script((e) => e.path === 'PublishXml', { error: new Error('socket hang up'), unapplied: true });
  else silent = 'publish';
  const renamed = await tries();
  silent = null;
  assert.equal(d.group().publication.state, lost ? 'unconfirmed' : 'owed', `${renamed.error && renamed.error.message} ${renamed.sent}`);
  assert.match(d.row().formxml, /description="Plan" languagecode="1031"/);
  const published = async () => JSON.parse((await wire.request({ method: 'GET', url: `${ORIGIN}/api/data/v9.2/systemforms(${d.group().root.id})?$select=formxml`, headers: {} })).body).formxml;
  assert.match(await published(), /description="Karte" languagecode="1031"/);
  return { ...d, tries, answers: (now) => { silent = now ? null : 'now'; }, published, showEnglishAlone: (now = true) => { alone = now; }, showGermanAlone: () => { alone = GERMAN; }, change: (text) => { draft = text; }, publishInMaker: async () => { live = draft; await wire.request({ method: 'POST', url: `${ORIGIN}/api/data/v9.2/PublishXml`, headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><dashboards><dashboard>${d.group().root.id}</dashboard></dashboards></importexportxml>` }) }); } };
}

test('a publish owed in German is sent and confirmed before an English build settles the dashboard, which is the same in English on both layers', async () => {
  const d = await owing();
  const { error, sent } = await d.tries({ as: ENGLISH });
  assert.equal(error, null);
  assert.deepEqual(sent, ['POST PublishXml']);
  assert.match(await d.published(), /description="Plan" languagecode="1031"/);
  assert.equal(d.group().proofSchema, 'dashboard-v1;1033', 'and then it is proved in the language of this build');
  assert.notEqual(d.group().publication.state, 'owed');
});

test('a publish owed in German is sent by an English build whose account is shown the published dashboard in English alone, where nothing looks owed', async () => {
  const d = await owing();
  d.showEnglishAlone();
  const { error, sent } = await d.tries({ as: ENGLISH });
  assert.deepEqual(sent, ['POST PublishXml']);
  // What it did cannot be read by this account: it is said so, and never taken for done by what the dashboard shows in English.
  assert.match(String(error && error.message), /managed-publication-unconfirmed.*run the build once as a user who reads language 1031, or set your own language to 1031/);
  assert.deepEqual([d.group().proofSchema, d.group().publication.state], ['dashboard-v1;1031', 'unconfirmed']);
  // The next build by the same account says it too. One by a user who reads German confirms it, in whatever language it writes (and ends unfinished, as every
  // build that only confirms an earlier publish does); then the first account's goes on.
  const again = await d.tries({ as: ENGLISH });
  assert.deepEqual([/reads language 1031/.test(String(again.error && again.error.message)), again.sent], [true, []]);
  d.showEnglishAlone(false);
  const german = await d.tries({ as: ENGLISH });
  assert.deepEqual([german.error && german.error.code, german.sent, d.group().publication.state === 'unconfirmed'], ['publication-withheld', [], false]);
  d.showEnglishAlone();
  const then = await d.tries({ as: ENGLISH });
  assert.deepEqual([then.error, then.sent, d.group().proofSchema], [null, [], 'dashboard-v1;1033']);
});

test('while a publish owed in German cannot be sent, an English build settles nothing: it stays owed in German, and the next build pays it', async () => {
  const d = await owing();
  const before = d.group();
  d.answers(false);
  const { sent } = await d.tries({ as: ENGLISH });
  assert.deepEqual(sent, []);
  assert.deepEqual([d.group().proofSchema, d.group().publication.state, d.group().publication.desiredSha256], ['dashboard-v1;1031', 'owed', before.publication.desiredSha256]);
  d.answers(true);
  assert.deepEqual((await d.tries({ as: ENGLISH })).sent, ['POST PublishXml']);
  assert.match(await d.published(), /description="Plan" languagecode="1031"/);
});

for (const as of [GERMAN, ENGLISH]) {
  test(`a caption somebody drafted in another language after the proof is not published with what is owed: a build in ${as} stops, and goes on once it is undone`, async () => {
    const d = await owing();
    d.change('Maker draft');
    const { error, sent } = await d.tries({ as });
    assert.match(String(error && error.message), /has a saved change this build did not make and that is not published/);
    assert.deepEqual(sent, []);
    assert.equal(d.group().publication.state, 'owed');
    d.change(null);
    const next = await d.tries({ as });
    assert.deepEqual([next.error, next.sent], [null, ['POST PublishXml']]);
  });
}

test('a caption drafted in another language that the maker then publishes, as the stop advises, is kept: the next build takes what was owed for published', async () => {
  const d = await owing();
  d.change('Maker draft');
  assert.ok((await d.tries()).error);
  await d.publishInMaker();
  assert.match(await d.published(), /description="Plan" languagecode="1031".*description="Maker draft" languagecode="1033"/);
  const next = await d.tries();
  assert.deepEqual([next.error, next.sent, d.group().publication.state === 'owed'], [null, [], false]);
  const after = await d.tries();
  assert.deepEqual([after.error, after.sent], [null, []]);
});

test('a publish in German whose answer was lost is settled as it was sent, not by what an English build reads', async () => {
  const d = await owing({ lost: true });
  const { error, sent } = await d.tries({ as: ENGLISH });
  assert.match(String(error && error.message), /may have been sent and is not proved ended/);
  assert.deepEqual([sent, d.group().publication.state, d.group().proofSchema], [[], 'unconfirmed', 'dashboard-v1;1031']);
});

// What was proved and what is owed, as the store has it.
const kept = (d) => { const g = d.group(); return [g.proof, g.publication, g.originalDeclaration || null, g.declaration || null]; };
const DECLARATIONS = {
  'the id of the dashboard is added to it': (d) => { d.dashboard.dashboardId = d.group().root.id; },
  'a tile is renamed in it': (d) => { d.dashboard.tiles[0].name = 'Lageplan'; },
};
for (const [what, redeclare] of Object.entries(DECLARATIONS)) {
  for (const as of [GERMAN, ENGLISH]) {
    test(`a caption drafted in another language does not go live with what is owed when the spec changes too (${what}): builds in ${as} stop, and nothing of the spec is recorded`, async () => {
      const d = await owing();
      d.change('Maker draft');
      redeclare(d);
      const before = kept(d);
      for (const build of ['the first', 'the next']) {
        const { error, sent } = await d.tries({ as });
        assert.match(String(error && error.message), /has a saved change this build did not make and that is not published/, build);
        assert.deepEqual([sent, kept(d)], [[], before], build);
      }
      d.change(null);
      const next = await d.tries({ as });
      assert.equal(next.error, null);
      assert.match(await d.published(), new RegExp(`description="${d.dashboard.tiles[0].name}" languagecode="${as === ENGLISH && /renamed/.test(what) ? '1033' : '1031'}"`));
      assert.doesNotMatch(await d.published(), /Maker draft/);
      assert.deepEqual((await d.tries({ as })).sent, []);
    });
  }
}

for (const [shown, hide] of [['both languages', () => {}], ['German alone', (d) => d.showGermanAlone()]]) {
  for (const as of [GERMAN, ENGLISH]) {
    for (const redeclare of [null, DECLARATIONS['the id of the dashboard is added to it']]) {
      test(`a dashboard renamed and published in Maker while its publish is owed is settled as it is by a build in ${as}, for an account shown ${shown}${redeclare ? ', the spec changed too' : ''}`, async () => {
        const d = await owing();
        d.row().name = 'Umbenannt';
        await d.publishInMaker();
        hide(d);
        if (redeclare) redeclare(d);
        for (const build of ['the first', 'the next']) {
          const { error, sent } = await d.tries({ as });
          assert.deepEqual([error, sent], [null, []], build);
        }
        assert.deepEqual([d.row().name, d.group().publication.state === 'owed', d.group().proofSchema], ['Umbenannt', false, `dashboard-v1;${as}`]);
      });
    }
  }
}

test('a dashboard renamed and not published while its publish is owed stays protected, build after build', async () => {
  const d = await owing();
  d.row().name = 'Umbenannt';
  const before = kept(d);
  for (const as of [GERMAN, ENGLISH, GERMAN]) {
    const { error, sent } = await d.tries({ as });
    assert.match(String(error && error.message), /has a saved change this build did not make and that is not published/);
    assert.deepEqual([sent, kept(d)], [[], before]);
  }
});

test('a published layer this account is shown in part, or cannot read, does not count as agreeing with the saved one', async () => {
  // The draft is in a language the published read leaves out, so the two read alike in what it shows.
  const d = await owing();
  await d.publishInMaker();
  d.showGermanAlone();
  d.change('Maker draft');
  const before = kept(d);
  for (const build of ['the first', 'the next']) {
    const { error, sent } = await d.tries();
    assert.match(String(error && error.message), /as far as this account is shown.*run the build once as a user who reads the language it was made in/, build);
    assert.deepEqual([sent, kept(d)], [[], before], build);
  }
  // Renamed and published, and the published layer not answered.
  const r = await owing();
  r.row().name = 'Umbenannt';
  await r.publishInMaker();
  const held = kept(r);
  r.answers(false);
  const { error, sent } = await r.tries();
  assert.ok(error);
  assert.deepEqual([sent, kept(r)], [[], held]);
});
