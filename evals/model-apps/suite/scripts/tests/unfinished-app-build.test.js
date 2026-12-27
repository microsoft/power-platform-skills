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
    const next = await w.run(undefined, { nonInteractive: true });
    finished(next, w, id);
    assert.equal(next.sent.filter(creates('appmodules')).length, 0, 'no second app is sent');
    assert.deepEqual(next.warnings.filter((warning) => /role|setting|component/i.test(warning)), control.run.warnings.filter((warning) => /role|setting|component/i.test(warning)), 'and it warns of nothing a rebuild does not');
    // As a build nobody interrupted leaves it: its navigation and settings once each, and as many components.
    for (const set of ['sitemaps', 'appsettings', 'appmodulecomponents']) assert.equal(w.env.org.rowsOf(set).size, healthy.w.env.org.rowsOf(set).size, set);
  });
}

test('a healthy build asks nothing for this, and a build killed before its app was sent costs the next one a single read', async () => {
  const looks = (run) => run.sent.filter((r) => /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(r.where) && r.where.includes(`uniquename eq '${UNIQUE}'`)).length;
  assert.deepEqual([looks(healthy.run), looks(control.run)], [0, 0]);
  const w = world();
  await w.run(undefined, { stop: { when: creates('appmodules'), how: 'killed before' }, authorize: [] });
  assert.deepEqual(w.apps(), []);
  const next = await w.run();
  assert.equal(next.out.result.ok, true);
  assert.deepEqual([looks(next), next.sent.filter(creates('appmodules')).length, w.apps().length], [1, 1, 1]);
});

test('the run after it may bring a changed spec: the app is finished, and holds what the spec says now', async () => {
  const w = world();
  await w.run(undefined, { stop: { when: creates('sitemaps'), how: 'killed after' }, authorize: [] });
  const [[id]] = w.apps();
  const spec = kitchenSinkSpec();
  spec.app.description = 'Said after the first run.';
  spec.appShell.areas[0].groups[0].subAreas[1].title = 'Steps';
  finished(await w.run(spec), w, id);
  const app = w.env.org.rowsOf('appmodules').get(id);
  const [map] = [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE);
  assert.equal(app.published.description, 'Said after the first run.');
  assert.match(map.published.sitemapxml, /Title="Steps"/);
});

// Off (the drawn id not replaced after the navigation's create): the navigation stays behind, and its unique name keeps the next app from being made.
test('an app whose finishing fails is removed with its navigation, as a create that fails is, and the run after that makes the app', async () => {
  const w = world();
  await w.run(undefined, { stop: { when: publishesApp, how: 'killed before' }, authorize: [] });
  const second = await w.run(undefined, { stop: { when: publishesApp, how: LOCKED } });
  assert.ok(second.halt, 'the publish of the finished app met the lock');
  assert.deepEqual([w.apps(), [...w.env.org.rowsOf('sitemaps').values()].filter((s) => s.data.sitemapnameunique === UNIQUE).length], [[], 0]);
  const third = await w.run();
  assert.equal(third.out.result.ok, true);
  assert.deepEqual(w.apps().map(([, live]) => live), [true]);
});

// The app is created after its pages, at the end of the pages phase, so nothing is refused before then.
test('an app of pages only is finished before its pages, and opens on them', async () => {
  const pagesOnly = () => { const spec = kitchenSinkSpec(); spec.appShell.areas[0].groups[0].subAreas = [{ page: 'overview', title: 'Kitchen Page' }]; return spec; };
  const w = world();
  await w.run(pagesOnly(), { stop: { when: creates('sitemaps'), how: 'killed after' }, authorize: [] });
  const [[id]] = w.apps();
  finished(await w.run(pagesOnly()), w, id);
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
  finished(await w.run(exact(), { nonInteractive: true }), w, id);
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
      assert.ok(run.halt.message.includes(`its unique name '${UNIQUE}' is taken by "Their Kitchen" (app id ${theirs})`), run.halt.message);
      assert.match(run.halt.message, /publish it in Power Apps and run the build again; if it is a leftover, delete it there first; otherwise give this app another app\.uniqueName in the spec\.$/);
      assert.deepEqual(run.sent.filter((r) => r.method !== 'GET' && (r.where.includes(theirs) || (r.xml || '').includes(theirs))), [], 'nothing is sent for it');
      assert.equal(row(), as);
    }
    assert.deepEqual(w.apps(), [[theirs, false]]);
  });
}
