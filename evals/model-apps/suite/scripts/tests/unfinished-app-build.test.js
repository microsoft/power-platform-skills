'use strict'; // @test area=build layer=root kind=behaviour
// A build stopped between the create of its app and that app's first publish. The app is then in the saved layer alone, where the build's own
// lookup does not see it, and its unique name is taken: a second create is refused on every run (HTTP 400, 0x80050135; live-verified). The run
// after it finds the app by the id the workspace recorded before the create was sent, and finishes it. An app of that unique name with another
// id is somebody else's: it is left as it is, and the stop names it.
//
// Over the real vendored SDK, the plugin's own HTTP client and the stateful fake (helpers/fake-lifecycle-org.js), which keeps both rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { environment, UNAVAILABLE, LOCKED, cut, PUBLISH } = require('./helpers/publish-once-env.js');
const { createLifecycleHarness, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('./helpers/lifecycle-harness.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { reportMainFailure } = require('./helpers/build-host-for-test.js');

const UNIQUE = 'contoso_kitchensink';
const creates = (set) => (r) => r.method === 'POST' && r.where.split('?')[0] === `/${set}`;
const publishesApp = (r) => r.xml !== undefined && /<appmodule>/.test(r.xml);

/** An environment whose requests a case can meet: `stop({ when, how, after })` arms one for the next run. */
function world() {
  const env = environment();
  const forward = env.org.request;
  let rule = null;
  let dead = null;
  env.org.request = async (req) => {
    if (dead && dead.now) return new Promise(() => {});
    const url = new URL(req.url);
    const seen = { method: req.method, where: decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, ''), ...(PUBLISH.test(url.pathname) ? { xml: JSON.parse(req.body).ParameterXml } : {}) };
    const met = rule && !rule.met && rule.when(seen);
    if (rule && rule.met && rule.after && req.method !== 'GET') return rule.after();
    if (!met) return forward(req);
    rule.met = true;
    if (rule.how === 'killed before') { dead.end(); return new Promise(() => {}); }
    if (rule.how === 'killed after') { await forward(req); dead.end(); return new Promise(() => {}); }
    if (rule.how === 'lost') { await forward(req); throw cut(); }
    return rule.how();
  };
  const w = {
    env,
    folder: null,
    apps: () => [...env.org.rowsOf('appmodules').values()].filter((a) => a.data.uniquename === UNIQUE).map((a) => [a.id, Boolean(a.published)]),
    // One run of the command in the maker's app folder. A killed run is left hanging and its folder copied, without the lock its process held.
    async run(spec = kitchenSinkSpec(), { stop = null, authorize = KITCHEN_SINK_GRANT_KEYS, ...options } = {}) {
      rule = stop && { ...stop, met: false };
      const harness = createLifecycleHarness(env.org, makeTempDir('unfinished-app-'));
      if (w.folder) {
        fs.cpSync(w.folder.appDir, harness.appDir, { recursive: true });
        for (const name of fs.readdirSync(harness.workspaceDir)) if (name.endsWith('.lock')) fs.rmSync(path.join(harness.workspaceDir, name), { recursive: true });
      }
      const mark = env.wire.length;
      const killed = new Promise((resolve) => { dead = { now: false, end() { this.now = true; resolve({ killed: true }); } }; });
      const ended = await Promise.race([killed, harness.build(spec, { sleep: async () => {}, authorize, ...options }).then((out) => ({ out }), (halt) => ({ halt }))]);
      dead = null;
      w.folder = harness;
      if (stop) assert.equal(rule.met, true, 'the case met its request');
      return { ...ended, sent: env.wire.slice(mark), warnings: ended.out ? ended.out.warnings : [] };
    },
  };
  return w;
}
// Unattended, as a scheduled run is: an app the guard takes for one that exists is refused.
const UNATTENDED = Object.freeze({ nonInteractive: true });
const refusedBy = (run) => (run.halt ? { code: run.halt.code, message: run.halt.message } : { code: run.out.result.ok ? 'finished' : 'refused', message: (run.out.result.errors || [run.out.result.error]).join('\n') });
const finished = (run, w, id) => {
  assert.equal(run.halt, undefined, run.halt && run.halt.message);
  assert.equal(run.out.result.ok, true, JSON.stringify(run.out.result).slice(0, 400));
  assert.deepEqual(w.apps(), [[id, true]], 'one app of this name, the one the first run made, published');
};
const [healthy, control] = [{}, {}];
test.before(async () => {
  const w = world();
  healthy.run = await w.run(undefined, { authorize: [] });
  healthy.w = w;
  control.run = await w.run();
});

// Off (finishUnfinished answering null): each of these runs is refused, on every run.
for (const [what, stop] of [
  ['killed as the app was created', { when: creates('appmodules'), how: 'killed after' }],
  ['killed as the navigation was created', { when: creates('sitemaps'), how: 'killed after' }],
  ['killed as the components were added', { when: creates('AddAppComponents'), how: 'killed after' }],
  ['killed before the first publish', { when: publishesApp, how: 'killed before' }],
  ['whose create lost its answer', { when: creates('appmodules'), how: 'lost' }],
  ['whose first publish, and the removal of the app after it, met the customization lock', { when: publishesApp, how: LOCKED, after: LOCKED }],
  ['whose first publish, and the removal of the app after it, was answered 503', { when: publishesApp, how: UNAVAILABLE, after: UNAVAILABLE }],
]) {
  test(`the run after a build ${what} finishes that app`, async () => {
    const w = world();
    const first = await w.run(undefined, { stop, authorize: [] });
    assert.ok(first.killed || first.halt, 'the first run did not finish');
    const [[id, live], ...others] = w.apps();
    assert.deepEqual([live, others], [false, []], 'it left one app, never published');
    const next = await w.run(undefined, UNATTENDED);
    finished(next, w, id);
    assert.equal(next.sent.filter(creates('appmodules')).length, 0, 'no second app is sent');
    assert.deepEqual(next.warnings.filter((warning) => /role|setting|component/i.test(warning)), control.run.warnings.filter((warning) => /role|setting|component/i.test(warning)), 'and it warns of nothing a rebuild does not');
    // As a build nobody interrupted leaves it: its navigation and settings once each, and as many components.
    for (const set of ['sitemaps', 'appsettings', 'appmodulecomponents']) assert.equal(w.env.org.rowsOf(set).size, healthy.w.env.org.rowsOf(set).size, set);
  });
}

test('a healthy build asks nothing for this, and a build killed before its app was sent costs the next one two reads: the guard\u2019s, and the app step\u2019s', async () => {
  const looks = (run) => run.sent.filter((r) => /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(r.where) && r.where.includes(`uniquename eq '${UNIQUE}'`)).length;
  assert.deepEqual([looks(healthy.run), looks(control.run)], [0, 0]);
  const w = world();
  await w.run(undefined, { stop: { when: creates('appmodules'), how: 'killed before' }, authorize: [] });
  assert.deepEqual(w.apps(), []);
  const next = await w.run();
  assert.equal(next.out.result.ok, true);
  assert.deepEqual([looks(next), next.sent.filter(creates('appmodules')).length, w.apps().length], [2, 1, 1]);
});

test('the run after it may bring a changed spec: the app is finished, and holds what the spec says now', async () => {
  const w = world();
  await w.run(undefined, { stop: { when: creates('sitemaps'), how: 'killed after' }, authorize: [] });
  const [[id]] = w.apps();
  const spec = kitchenSinkSpec();
  spec.app.description = 'Said after the first run.';
  spec.appShell.areas[0].groups[0].subAreas[1].title = 'Steps';
  finished(await w.run(spec, UNATTENDED), w, id);
  const app = w.env.org.rowsOf('appmodules').get(id);
  const [map] = [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE);
  assert.equal(app.published.description, 'Said after the first run.');
  assert.match(map.published.sitemapxml, /Title="Steps"/);
});

const mapsOf = (w) => [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE);
const send = async (w, method, where, body) => {
  const answer = await w.env.org.request({ method, url: `${w.env.org.origin}/api/data/v9.0${where}`, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(answer.statusCode < 300, `${method} ${where} answered ${answer.statusCode}: ${answer.body}`);
};
const publish = (w, id) => send(w, 'POST', '/PublishXml', { ParameterXml: `<importexportxml><appmodules><appmodule>${id}</appmodule></appmodules></importexportxml>` });
/** A build killed as the request `when` was carried out: its app and that app's navigation. */
async function stoppedAt(when, how = 'killed after') {
  const w = world();
  await w.run(undefined, { stop: { when, how }, authorize: [] });
  const [[id]] = w.apps();
  return { w, id };
}

// Off (delete and the change set sent on): the app is deleted with its navigation, a published one too.
for (const [what, meanwhile] of [
  ['is kept with its navigation when finishing it fails', async () => {}],
  ['that went live as it was being finished is kept, and stays live', (w, id) => publish(w, id)],
]) {
  test(`an app this run took over ${what}, and the run after that finishes it`, async () => {
    const { w, id } = await stoppedAt(publishesApp, 'killed before');
    const [map] = mapsOf(w);
    let raced = false;
    const second = await w.run(undefined, { ...UNATTENDED, stop: { when: publishesApp, how: async () => { raced = true; await meanwhile(w, id); return LOCKED(); } } });
    assert.ok(raced && second.halt, 'the publish of the taken over app met the lock');
    assert.deepEqual([w.apps().map(([app]) => app), mapsOf(w).map((m) => m.id)], [[id], [map.id]]);
    assert.deepEqual(second.sent.filter((r) => r.method === 'DELETE' || /\$batch/.test(r.where)), [], 'no removal is sent');
    assert.doesNotMatch(second.halt.message, /deleteRecord|remove it in the maker portal/);
    finished(await w.run(undefined, w.apps()[0][1] ? { ...UNATTENDED, allowDestructive: true } : UNATTENDED), w, id);
  });
}

// The SDK's own words for an app its create could not remove tell the reader to delete it. Off (those words passed on).
test('an app taken over whose publish is refused outright is not advised to be deleted', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const second = await w.run(undefined, { ...UNATTENDED, stop: { when: publishesApp, how: async () => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040216', message: 'refused' } }) }) } });
  assert.match(second.halt.message, / The app was kept as it is: run the build again to finish it\./);
  assert.doesNotMatch(second.halt.message, /deleteRecord|remove it in the maker portal/);
  finished(await w.run(undefined, UNATTENDED), w, id);
});

test('with prompts, a changed app is updated after the warning any app that exists gets', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  await send(w, 'PATCH', `/appmodules(${id})`, { description: 'Edited by hand.' });
  const next = await w.run();
  finished(next, w, id);
  assert.ok(next.out.log.some((line) => /created by this build and not finished; since then its description was changed\).* already exist\(s\) . this build will UPDATE the existing app/.test(line)), next.out.log.join('\n').slice(0, 1500));
});

// An edit of the navigation, saved and not published: only the saved copy has it. Off (the navigation read plainly): it is not seen, and overwritten.
const editNavigation = async (w, edit) => {
  const [map] = mapsOf(w);
  const xml = edit(map.data.sitemapxml);
  assert.notEqual(xml, map.data.sitemapxml);
  await send(w, 'PATCH', `/sitemaps(${map.id})`, { sitemapxml: xml });
};

// What a maker did to the app between the two runs. Off (the changes not compared): each is overwritten without a word.
const edits = {
  'its name was changed': (w, id) => send(w, 'PATCH', `/appmodules(${id})`, { name: 'Renamed Kitchen' }),
  'its description was changed': (w, id) => send(w, 'PATCH', `/appmodules(${id})`, { description: 'Edited by hand.' }),
  'its navigation was changed': (w) => editNavigation(w, (xml) => xml.replace('Title="Tasks"', 'Title="My tasks"')),
  'it was published': (w, id) => publish(w, id),
};
for (const [change, edit] of Object.entries(edits)) {
  test(`an unfinished app of this build, when ${change}, is an app that exists: refused unattended, updated with --allow-destructive`, async () => {
    const { w, id } = await stoppedAt(publishesApp, 'killed before');
    await edit(w, id);
    const state = () => JSON.stringify([w.env.org.rowsOf('appmodules').get(id), mapsOf(w)]);
    const as = state();
    const refusal = await w.run(undefined, UNATTENDED);
    assert.equal(refusedBy(refusal).code, 'refused', refusedBy(refusal).message);
    assert.match(refusedBy(refusal).message, /non-interactive run . refusing to overwrite an existing app\. Re-run with --allow-destructive/);
    if (change !== 'it was published') assert.ok(refusedBy(refusal).message.includes(`(created by this build and not finished; since then ${change})`), refusedBy(refusal).message);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], 'nothing at all is written');
    assert.equal(state(), as);
    finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  });
}

test('an entry a maker added to the unfinished app\u2019s navigation is listed before it is removed, prompts or not', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  await editNavigation(w, (xml) => xml.replace('</Group>', '<SubArea Id="mine" Entity="account" Title="Mine" /></Group>'));
  const asked = await w.run();
  assert.equal(refusedBy(asked).code, 'refused');
  assert.match(refusedBy(asked).message, /without --allow-destructive[\s\S]*entity:account/);
  assert.deepEqual(asked.sent.filter((r) => r.method !== 'GET'), []);
  assert.deepEqual(w.apps(), [[id, false]]);
});

// The guard read the app as its create left it; it is compared again right before it is taken over. Off (approved whatever the guard met).
test('an app edited between the guard\u2019s read and its taking over is left alone, and the next run asks', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const lookup = (r) => r.method === 'GET' && r.where.startsWith('/webresourceset');
  const second = await w.run(undefined, { ...UNATTENDED, stop: { when: lookup, how: async () => { await edits['its description was changed'](w, id); return { statusCode: 503, headers: {}, body: '' }; } } });
  assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
  assert.match(refusedBy(second).message, /is no longer as it left it: its description was changed\. Nothing of it was changed\. Run the build again/);
  assert.equal(w.env.org.rowsOf('appmodules').get(id).data.description, 'Edited by hand.');
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
});

// The service can answer both copies of an edited navigation, the published one first. Off (the first row taken): the edit is not seen.
test('of the two copies of an edited navigation, the saved one is compared', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const before = mapsOf(w)[0].data.sitemapxml;
  await edits['its navigation was changed'](w);
  const { request } = w.env.org;
  let both = 0;
  w.env.org.request = async (req) => {
    const answer = await request(req);
    if (!/\/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(req.url)) return answer;
    const { value: [row] } = JSON.parse(answer.body);
    both += 1;
    return { ...answer, body: JSON.stringify({ value: [{ ...row, sitemapxml: before, componentstate: 0 }, { ...row, componentstate: 1 }] }) };
  };
  const refusal = await w.run(undefined, UNATTENDED);
  assert.match(refusedBy(refusal).message, /since then its navigation was changed/);
  assert.ok(both > 0 && !w.apps()[0][1], `${id} is not published`);
});

// A copy of the maker's folder knows the app's id as well as the folder itself does.
test('a copied workspace is held to the same: the app as created is finished, an edited one is asked about', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const copy = w.folder;
  finished(await w.run(undefined, UNATTENDED), w, id);
  await edits['its description was changed'](w, id);
  w.folder = copy;
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  assert.equal(w.env.org.rowsOf('appmodules').get(id).data.description, 'Edited by hand.');
});

// Off (the navigation's id not recorded): a run stopped at the navigation's create could not tell its own from another.
test('the navigation is told by the id recorded before it was sent: edited and not linked yet, it is asked about, and no second one is made', async () => {
  const { w, id } = await stoppedAt(creates('sitemaps'));
  const [map] = mapsOf(w);
  const recorded = JSON.parse(fs.readFileSync(path.join(w.folder.workspaceDir, 'apps', `${id}.json`), 'utf8'));
  assert.equal(recorded.sitemapId, map.id);
  await edits['its navigation was changed'](w);
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  assert.deepEqual(mapsOf(w).map((m) => m.id), [map.id]);
});

// The spec under another unique name: a new app, and nothing of the old one or of the navigation in its place touched.
async function renamedApart(w, id, map) {
  const state = () => JSON.stringify([w.env.org.rowsOf('appmodules').get(id), w.env.org.rowsOf('sitemaps').get(map)]);
  const as = state();
  const spec = kitchenSinkSpec();
  spec.app.uniqueName = 'contoso_kitchen_two';
  const run = await w.run(spec, UNATTENDED);
  assert.equal(refusedBy(run).code, 'finished', refusedBy(run).message);
  assert.equal(state(), as);
}

// Off (`foreign` not judged): the create's own navigation is sent beside the other one, or the other one is taken for it.
test('another navigation of this name where the app\u2019s belongs stops the build, with or without the approval, and nothing is made or changed', async () => {
  const { w, id } = await stoppedAt(creates('appmodules'));
  const theirs = '44444444-0000-4000-8000-000000000004';
  await send(w, 'POST', '/sitemaps', { sitemapid: theirs, sitemapname: 'Theirs', sitemapnameunique: UNIQUE, sitemapxml: '<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Entity="account" /></Group></Area></SiteMap>' });
  for (const options of [UNATTENDED, { ...UNATTENDED, allowDestructive: true }]) {
    const stopped = await w.run(undefined, options);
    assert.equal(refusedBy(stopped).code, 'app-name-taken', refusedBy(stopped).message);
    assert.ok(refusedBy(stopped).message.includes(`this build has no record of making the navigation ${theirs} in its place (an earlier version of the build did not record it). Nothing of either was changed.`), refusedBy(stopped).message);
    assert.deepEqual([w.apps(), mapsOf(w).map((m) => m.id)], [[[id, false]], [theirs]]);
  }
  // Both ways out the stop names, each from here.
  await renamedApart(w, id, theirs);
  await send(w, 'DELETE', `/sitemaps(${theirs})`);
  finished(await w.run(undefined, UNATTENDED), w, id);
});

// An unfinished app of a build that did not record the navigation's id, linked to it yet or not. Off (one way out for both): publishing the app
// that is not linked leaves the build without a navigation to update, and it stops again.
for (const [what, when, how] of [['linked', publishesApp, 'killed before'], ['not linked yet', creates('sitemaps'), 'killed after']]) {
  test(`an unfinished app of an earlier version, its navigation ${what}, stops with ways out that work`, async () => {
    const { w, id } = await stoppedAt(when, how);
    const [map] = mapsOf(w);
    const file = path.join(w.folder.workspaceDir, 'apps', `${id}.json`);
    const { sitemapId, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(sitemapId, map.id);
    fs.writeFileSync(file, JSON.stringify(older, null, 2));
    const stopped = await w.run(undefined, UNATTENDED);
    assert.equal(refusedBy(stopped).code, 'app-name-taken', refusedBy(stopped).message);
    assert.match(refusedBy(stopped).message, how === 'killed before' ? /Either if the app and that navigation are yours, publish the app .* needs --allow-destructive .*; or give the spec another unused app\.uniqueName/ : /Either once you have checked .* delete that navigation, not the app, .*; or give the spec another unused app\.uniqueName/);
    await renamedApart(w, id, map.id);
    if (how === 'killed after') {
      await send(w, 'DELETE', `/sitemaps(${map.id})`);
      finished(await w.run(undefined, UNATTENDED), w, id);
      return;
    }
    await publish(w, id);
    assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
    finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
    assert.deepEqual(mapsOf(w).map((m) => m.id), [map.id], 'its own navigation, updated');
  });
}

// Off (the ways out told by what was recorded): deleting a navigation the app is linked to is advised.
test('an unfinished app linked to another navigation since stops, and is updated once it is published and approved', async () => {
  const { w, id } = await stoppedAt(creates('appmodules'));
  const theirs = '44444444-0000-4000-8000-000000000004';
  await send(w, 'POST', '/sitemaps', { sitemapid: theirs, sitemapname: 'Theirs', sitemapnameunique: 'contoso_theirs', sitemapxml: '<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Entity="account" /></Group></Area></SiteMap>' });
  await send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: theirs }] });
  const stopped = await w.run(undefined, UNATTENDED);
  assert.equal(refusedBy(stopped).code, 'app-name-taken', refusedBy(stopped).message);
  assert.ok(refusedBy(stopped).message.includes(`the navigation ${theirs} in its place`) && /Either if the app and that navigation are yours, publish the app/.test(refusedBy(stopped).message), refusedBy(stopped).message);
  await publish(w, id);
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  assert.deepEqual(mapsOf(w), [], 'no second navigation');
});

test('a navigation another app uses as well is asked about', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const [map] = mapsOf(w);
  const other = '55555555-0000-4000-8000-000000000005';
  await send(w, 'POST', '/appmodules', { appmoduleid: other, name: 'Other', uniquename: 'contoso_other', clienttype: 4 });
  await send(w, 'POST', '/AddAppComponents', { AppId: other, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: map.id }] });
  const refusal = await w.run(undefined, UNATTENDED);
  assert.match(refusedBy(refusal).message, /since then another app uses its navigation/);
  assert.deepEqual(w.apps(), [[id, false]]);
});

// The app is created after its pages, at the end of the pages phase, so nothing is refused before then.
test('an app of pages only is finished before its pages, and opens on them', async () => {
  const pagesOnly = () => { const spec = kitchenSinkSpec(); spec.appShell.areas[0].groups[0].subAreas = [{ page: 'overview', title: 'Kitchen Page' }]; return spec; };
  const w = world();
  await w.run(pagesOnly(), { stop: { when: creates('sitemaps'), how: 'killed after' }, authorize: [] });
  const [[id]] = w.apps();
  finished(await w.run(pagesOnly(), UNATTENDED), w, id);
  const [map] = [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE);
  assert.equal(map.published.sitemapxml.match(/<SubArea /g).length, 1);
});

// `mainFormsOnUpdate: "exact"` needs --allow-destructive for an app that was there before; this one this build made. Off (the id not noted as
// created by this run): APP_MAIN_FORMS_EXACT_UNAUTHORIZED.
test('finishing its own app needs no approval for what a create may do', async () => {
  const exact = () => { const spec = kitchenSinkSpec(); spec.app.mainForms = { contoso_project: ['Project'] }; spec.app.mainFormsOnUpdate = 'exact'; return spec; };
  const w = world();
  await w.run(exact(), { stop: { when: publishesApp, how: 'killed before' }, authorize: [] });
  const [[id]] = w.apps();
  finished(await w.run(exact(), UNATTENDED), w, id);
});

// Off (the id not compared): the build would finish, publish and change an app it did not make.
for (const [what, before] of [
  ['with no create of this build before', null],
  ['with a create of this build that never arrived', { when: creates('appmodules'), how: 'killed before' }],
]) {
  test(`somebody else's unpublished app of this unique name, ${what}, is named and left as it is`, async () => {
    const w = world();
    if (before) await w.run(undefined, { stop: before, authorize: [] });
    const theirs = '33333333-0000-4000-8000-000000000003';
    const made = await w.env.org.request({ method: 'POST', url: `${w.env.org.origin}/api/data/v9.0/appmodules`, headers: {}, body: JSON.stringify({ appmoduleid: theirs, name: 'Their Kitchen', uniquename: UNIQUE, clienttype: 4 }) });
    assert.equal(made.statusCode, 204);
    const row = () => JSON.stringify(w.env.org.rowsOf('appmodules').get(theirs));
    const as = row();
    for (const run of [await w.run(), await w.run()]) {
      assert.equal(run.halt && run.halt.code, 'app-name-taken', run.halt ? run.halt.message : 'the build did not stop');
      assert.equal(run.halt.retry, 'never');
      // What the command prints for it: a result with the code, and the message. Off (the halt handed on as an error): no result at all.
      const printed = [];
      await reportMainFailure(run.halt, { emit: (...args) => printed.push(args) });
      assert.deepEqual(printed, [[false, { ok: false, code: 'app-name-taken', error: run.halt.message }]]);
      assert.ok(run.halt.message.includes(`its unique name '${UNIQUE}' is taken by "Their Kitchen" (app id ${theirs})`), run.halt.message);
      assert.match(run.halt.message, /publish it in Power Apps, which also makes its unpublished edits live, and run the build again; a run without prompts then still needs --allow-destructive to update it\. Delete it only once you have checked whose it is and what uses it\. Another unused app\.uniqueName in the spec avoids the clash, and leaves that app where it is\.$/);
      assert.deepEqual(run.sent.filter((r) => r.method !== 'GET' && (r.where.includes(theirs) || (r.xml || '').includes(theirs))), [], 'nothing is sent for it');
      assert.equal(row(), as);
    }
    assert.deepEqual(w.apps(), [[theirs, false]]);
  });
}
