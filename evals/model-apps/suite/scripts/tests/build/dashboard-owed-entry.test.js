'use strict'; // @test area=build layer=entry kind=behaviour
// A declared dashboard whose publish is owed, in an organization of two languages, built from main() on the production root: nothing of the build's way to
// Dataverse is handed in. What the build decides there is held case by case in features/dashboard-languages.test.js, over an SDK that is; here, that a maker's
// own run decides the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, bindingStore, ok, RESUME_ARGV, ENVIRONMENT } = require('../helpers/engine-entry-route.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const org = require('../helpers/route-oracle-org.js');
const { localizedOrg } = require('../helpers/localized-org.js');
const { readSystemFormPublication, systemFormRootLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');

const GERMAN = 1031;
const ENGLISH = 1033;
const REAL_LANGUAGE = { './host/entity-provision.js': require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js') };

// A German build made the dashboard, somebody gave its tile an English caption and published it, and the next German build renamed the tile and was cut off
// before the publish: saved "Plan", live "Stand", and "Plan" in English on both. `proved: ENGLISH`: the two languages changed over. `earlier`: as 2.31.1 leaves it,
// its proof naming no language and what is owed hashed over the captions its account was shown of the published layer: none in the other language, or all (`shown`).
async function owing(t, { proved = GERMAN, earlier = false, shown = false } = {}) {
  const other = proved === GERMAN ? ENGLISH : GERMAN;
  const spec = org.spec({ minimumPluginVersion: '2.21.0', dashboards: [{ name: 'Status board', key: 'board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Stand' }] }] });
  const [dashboard] = spec.dashboards;
  const folder = appFolder(spec);
  const orgOf = localizedOrg(org.makeOrg({ org: { baseLanguage: proved, provisionedLanguages: [GERMAN, ENGLISH] } }), { base: proved, user: proved });
  const group = () => bindingStore(folder).groups.find((g) => g.family === 'dashboard');
  const build = async (as, answer = null) => {
    fs.writeFileSync(path.join(folder.appDir, 'app-spec.json'), JSON.stringify(spec));
    const run = await mainRun(t, spec, { folder, orgOf, answer, languages: [GERMAN, ENGLISH], argv: [...RESUME_ARGV, '--language-code', String(as)], modules: REAL_LANGUAGE });
    return { run, said: run.run.cli.stderrText(), sent: run.route.wire.filter((w) => (/\/systemforms[(?]/.test(w.url) && w.method !== 'GET') || (/\/PublishXml$/.test(w.url) && /<dashboard>/.test(w.body))).map((w) => `${w.method} ${/PublishXml$/.test(w.url) ? 'PublishXml' : 'systemforms'}`) };
  };
  ok((await build(proved)).run);
  const { id } = group().root;
  const send = async (method, path, body) => {
    const res = await orgOf.request({ method, url: `${ENVIRONMENT}/api/data/v9.2${path}`, headers: {}, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.ok(res.statusCode < 300, `${method} ${path}: ${res.statusCode}`);
    return res.body ? JSON.parse(res.body) : null;
  };
  const maker = {
    saved: async () => (await send('GET', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=name,formxml`)),
    live: async () => (await send('GET', `/systemforms(${id})?$select=name,formxml`)),
    save: (values) => send('PATCH', `/systemforms(${id})`, values),
    caption: async (text) => maker.save({ formxml: (await maker.saved()).formxml.replace(/(<cell\b[^>]*><labels><label [^>]*\/>)(?:<label [^>]*\/>)?/, `$1<label description="${text}" languagecode="${other}" />`) }),
    publish: () => send('POST', '/PublishXml', { ParameterXml: `<importexportxml><dashboards><dashboard>${id}</dashboard></dashboards></importexportxml>` }),
  };
  await maker.caption('Plan');
  await maker.publish();
  ok((await build(proved)).run);
  dashboard.tiles[0].name = 'Plan';
  const cut = await build(proved, (req) => (group().publication.state === 'owed' && /\/(systemforms|PublishXml)/.test(req.url) ? { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Not now."}}' } : null));
  assert.deepEqual([cut.sent, group().publication.state, group().proofSchema], [['PATCH systemforms'], 'owed', `dashboard-v1;${proved}`]);
  const captions = (xml) => [...xml.matchAll(/<label description="([^"]+)" languagecode="(\d+)"/g)].map((m) => `${m[2]} ${m[1]}`);
  assert.deepEqual([captions((await maker.saved()).formxml), captions((await maker.live()).formxml)], [[`${proved} Plan`, `${other} Plan`], [`${proved} Stand`, `${other} Plan`]]);
  if (earlier) {
    const client = { get: async (where) => {
      const res = await orgOf.request({ method: 'GET', url: `${ENVIRONMENT}/api/data/v9.2${where}`, headers: {} });
      const body = JSON.parse(res.body);
      if (!shown && !where.includes('RetrieveUnpublished')) body.formxml = body.formxml.replace(new RegExp(`<label [^>]*languagecode="${other}" />`, 'g'), '');
      return { status: res.statusCode, body };
    } };
    const owed = systemFormRootLayerSha256((await readSystemFormPublication(client, id, { rootFields: true })).savedCompared);
    const file = fs.readdirSync(folder.workspaceDir).filter((n) => /^managed-bindings\..+\.json$/.test(n)).map((n) => path.join(folder.workspaceDir, n))[0];
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(group().publication.desiredSha256 === owed ? /$^/ : new RegExp(`("desiredSha256": ")${group().publication.desiredSha256}`), `$1${owed}`).replace(`"dashboard-v1;${proved}"`, '"dashboard-v1"'));
    assert.deepEqual([group().proofSchema, group().publication.desiredSha256], ['dashboard-v1', owed]);
  }
  return { build, group, dashboard, maker, id, captions };
}

for (const as of [GERMAN, ENGLISH]) {
  test(`from main() in ${as}: a caption drafted in English does not go live with the publish owed in German when the spec changes too, build after build, and nothing of the spec is recorded`, async (t) => {
    const d = await owing(t);
    await d.maker.caption('Draft');
    d.dashboard.dashboardId = d.id;
    const before = d.group();
    for (const build of ['the first', 'the next']) {
      const { run, said, sent } = await d.build(as);
      assert.ok(run.settled.thrown || run.settled.exitCode, build);
      assert.match(said, /has a saved change this build did not make and that is not published/, build);
      assert.deepEqual([sent, d.group()], [[], before], build);
    }
    await d.maker.caption('Plan');
    ok((await d.build(as)).run);
    assert.deepEqual([d.captions((await d.maker.live()).formxml)[1], d.group().publication.state === 'owed', d.group().originalDeclaration.dashboardId], ['1033 Plan', false, d.id]);
  });

  test(`from main() in ${as}: a dashboard renamed and published while its publish is owed is settled, with the spec changed too, and left alone by the next build`, async (t) => {
    const d = await owing(t);
    await d.maker.save({ name: 'Umbenannt' });
    await d.maker.publish();
    d.dashboard.dashboardId = d.id;
    for (const build of ['the first', 'the next']) {
      const { run, sent } = await d.build(as);
      ok(run);
      if (as === GERMAN) assert.deepEqual(sent, [], build);
    }
    assert.deepEqual([(await d.maker.live()).name, d.group().publication.state === 'owed', d.group().proofSchema], ['Umbenannt', false, `dashboard-v1;${as}`]);
  });
}

test('from main() in 1033: a German caption drafted while a publish of 2.31.1 is owed in English does not go live with it, build after build; published in Maker, the next build goes on', async (t) => {
  const d = await owing(t, { proved: ENGLISH, earlier: true });
  await d.maker.caption('Entwurf');
  const before = d.group();
  for (const build of ['the first', 'the next']) {
    const { said, sent } = await d.build(ENGLISH);
    assert.match(said, /what is saved now does not read as what that version was to publish/, build);
    assert.deepEqual([sent, d.group()], [[], before], build);
  }
  await d.maker.publish();
  for (const build of ['the first', 'the next']) {
    const { run, sent } = await d.build(ENGLISH);
    ok(run);
    assert.deepEqual([sent, d.group().publication.state === 'owed'], [[], false], build);
  }
});

test('from main() in 1033: what 2.31.1 left owed, every language shown, is paid in one go, and the spec that changed too is built', async (t) => {
  const d = await owing(t, { proved: ENGLISH, earlier: true, shown: true });
  d.dashboard.dashboardId = d.id;
  const { run, sent } = await d.build(ENGLISH);
  ok(run);
  assert.deepEqual([sent, d.captions((await d.maker.live()).formxml)], [['POST PublishXml'], ['1033 Plan', '1031 Plan']]);
  assert.deepEqual([d.group().proofSchema, d.group().originalDeclaration.dashboardId, (await d.build(ENGLISH)).sent], ['dashboard-v1;1033', d.id, []]);
});
