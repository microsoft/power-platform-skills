'use strict'; // @test area=genpage layer=root kind=pin
// A page edit of an app — a page placed in its navigation (`add-to-app`, an upload's `--add-to-sitemap`), taken out of it (`remove-from-app`), or the default view of
// its tables pinned (the build's pin and an upload that names an app) — changes the app's navigation and the views it pins, and NOTHING else of the app's components.
//
// What the REAL vendored SDK does when it is not held to that: every push of an existing app ends with ONE AddAppComponents whose list the SDK derives from the
// sitemap — for each Entity sub-area, the table, every active Main form of it, every active public view and every chart — whether or not the app has them. The
// call only adds, so an app whose maker took a Main form, a view or a chart out of it gets them back, and the edit publishes them. `appTransport` alone models an app
// whose navigation holds generative pages only, which derives nothing and is why no test saw it; these run the page backend against an app with an Entity sub-area
// and components the maker excluded (helpers/fake-app-components.js), and read the AddAppComponents bodies the app received.
const { test } = require('node:test');
// A page create placed in an app keeps its record on this machine, under the config folder: this file's own, never the real home's.
require('../helpers/temp-dirs.js').ownConfigDir();
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { makeAppComponentScope } = require('../../../../../../plugins/model-apps/scripts/host/app-component-scope.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { runSdkBuild, appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const genpageMain = require('../../../../../../plugins/model-apps/scripts/genpage.js').main;
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
// Both commands take the app's pages lease in a folder's .maker-workspace: this file's own folder, never the one the tests run in.
const genpageVerbs = (argv, deps) => genpageMain(argv, { appDir: leaseDir(), ...deps });
const upload = (argv, deps) => uploadMain(argv, { appDir: leaseDir(), ...deps });
const { FakeGenPageServer, INSTANCE, ACCOUNT_TABLE, appTransport, APP_ID, APP_EXISTING_PAGE_ID, APP_VIEW_ID } = require('../helpers/fake-genpage-server.js');
const { withAppComponents } = require('../helpers/fake-app-components.js');
const { effectiveContentLength } = require('../helpers/wire-framing.js');
const { withPageType } = require('../helpers/page-component-type.js');

const OTHER = '77777777-7777-4777-8777-777777777777';
const ACCOUNT_ID = '88888888-8888-4888-8888-888888888888';
const FORM_KEPT = '99999999-9999-4999-8999-999999999991';
const FORM_EXCLUDED = '99999999-9999-4999-8999-999999999992';
const VIEW_EXCLUDED = '99999999-9999-4999-8999-999999999994';
const CHART_EXCLUDED = '99999999-9999-4999-8999-999999999993';
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";

const folders = [];
test.after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const tmp = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-edit-')); folders.push(folder); return folder; };
let leaseFolder = null;
const leaseDir = () => leaseFolder || (leaseFolder = tmp());

// An app whose navigation opens `account` (and names a generative page), in which the maker took out one Main form, one public view and the chart of that table:
//   forms   FORM_KEPT is the app's, FORM_EXCLUDED is active and was taken out
//   views   APP_VIEW_ID is the table's default view — in the app when `defaultViewPinned` — and VIEW_EXCLUDED is another public view that was taken out
//   charts  CHART_EXCLUDED was taken out
// OTHER is a page that no navigation names.
async function inWorld(fn, { defaultViewPinned = true, dataSources = ['account'] } = {}) {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing', config: { dataSources: ['account'], model: '' } });
  server.seedPage(OTHER, { name: 'Other', config: { dataSources, model: '' } });
  const app = appTransport(server);
  const world = withAppComponents(app, {
    tables: [{
      logicalName: 'account', entitySetName: 'accounts', metadataId: ACCOUNT_ID, title: 'Accounts',
      forms: [{ id: FORM_KEPT, inApp: true }, { id: FORM_EXCLUDED, inApp: false }],
      views: [{ id: APP_VIEW_ID, inApp: defaultViewPinned, isDefault: true }, { id: VIEW_EXCLUDED, inApp: false }],
      charts: [{ id: CHART_EXCLUDED, inApp: false }],
    }],
  });
  const made = [];
  const makeBackend = () => makeGenpageSdk(INSTANCE, {
    httpClient: world.http,
    mkdtempSync: (prefix) => { const dir = fs.mkdtempSync(prefix); made.push(dir); return dir; },
  });
  const genpage = makeBackend();
  try {
    return await fn({ server, app, world, genpage, makeBackend });
  } finally {
    await genpage.dispose();
    for (const dir of made) assert.ok(!fs.existsSync(dir), `the throwaway workspace ${dir} is removed by dispose()`);
  }
}

const sorted = (ids) => [...ids].sort();
const namesPage = (xml, id) => xml.toLowerCase().includes(`genpageid="${id}"`);
const viewRef = (id) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: id });
function contradictPublish(t, http) {
  const original = http.post;
  let sent = 0;
  t.mock.method(http, 'post', (url, ...rest) => {
    if (!url.endsWith('/PublishXml')) return original(url, ...rest);
    sent += 1;
    return { status: 200, headers: {}, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } };
  });
  return () => sent;
}

test('REAL BUNDLE: a page placement stopped by a contradictory app publish is saved and publish-owed', async (t) => {
  await inWorld(async ({ app, world, genpage }) => {
    const publishes = contradictPublish(t, world.http);
    await assert.rejects(genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }] }), (error) => error.code === 'publish-owed' && error.saved === true);
    assert.equal(publishes(), 1);
    assert.ok(namesPage(app.state.xml, OTHER));
    assert.ok(!namesPage(app.state.publishedXml, OTHER));
  });
});

test('REAL BUNDLE: a page upload stopped by a contradictory publish reports publish-owed and never places the page', async (t) => {
  await inWorld(async ({ app, world, makeBackend }) => {
    const publishes = contradictPublish(t, world.http);
    const file = path.join(tmp(), 'page.tsx');
    fs.writeFileSync(file, SOURCE);
    // This case leaves a recovery record; another fake shares the environment and app IDs but owns a different page.
    const out = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Page with unconfirmed publish', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], {
      makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }),
    });
    assert.equal(out.code, 'publish-owed', JSON.stringify(out));
    assert.equal(out.ok, false);
    assert.equal(publishes(), 1);
    assert.ok(out.pageId && !namesPage(app.state.xml, out.pageId));
  });
});
// The app's current layer is as the maker left it — the table, the one form, the default view when it is pinned and no chart: nothing the edit under test did added to it — and
// none of what the maker took out was ever in a body the app received.
function assertMembership(world, { views = [APP_VIEW_ID] } = {}) {
  assert.deepStrictEqual(
    { tables: sorted(world.members.tables), forms: sorted(world.members.forms), views: sorted(world.members.views), charts: sorted(world.members.charts) },
    { tables: [ACCOUNT_ID], forms: [FORM_KEPT], views: sorted(views), charts: [] },
    'the app holds the components the maker left it — the form, the view and the chart that were taken out are still out',
  );
  const sent = JSON.stringify(world.additions());
  for (const [what, id] of [['Main form', FORM_EXCLUDED], ['public view', VIEW_EXCLUDED], ['chart', CHART_EXCLUDED]]) assert.ok(!sent.includes(id), `the excluded ${what} ${id} was never posted to the app`);
}

test('REAL BUNDLE: add-to-app changes the navigation and nothing else — no Main form, view or chart the maker excluded comes back, and no AddAppComponents is sent when no view is to be pinned', async () => {
  await inWorld(async ({ app, world, genpage }) => {
    const placed = await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
    assert.deepStrictEqual([placed.added, placed.pinnedViews, placed.appEdited, placed.provedPublished, placed.warnings], [[OTHER], [], true, true, []], 'the default view is already in the app: nothing to pin');
    assert.deepStrictEqual(world.additions(), [], 'the page edit sent no AddAppComponents: nothing the sitemap names needs to be added');
    assertMembership(world);
    for (const [layer, xml] of [['saved', app.state.xml], ['published', app.state.publishedXml]]) {
      assert.ok(namesPage(xml, OTHER) && namesPage(xml, APP_EXISTING_PAGE_ID), `${layer}: the new entry and the one that was there`);
      assert.match(xml, /Entity="account"/, `${layer}: the table's own entry stays`);
    }
    assert.strictEqual(app.state.publishAttempts, 1, 'one publish');
  });
});

test('REAL BUNDLE: add-to-app pins the default view of the page\'s table — that view alone is added: not the other public view, the Main form or the chart that were taken out', async () => {
  await inWorld(async ({ world, genpage }) => {
    const placed = await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
    assert.deepStrictEqual([placed.added, placed.pinnedViews, placed.warnings], [[OTHER], [APP_VIEW_ID], []]);
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'exactly the view that was asked to be pinned');
    assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] });
    assertMembership(world);
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: remove-from-app takes the page\'s entry out and adds nothing — the Main form and the chart the maker excluded stay out, and the table\'s own entry stays', async () => {
  await inWorld(async ({ app, world, genpage }) => {
    const out = await genpage.removeFromApp(APP_ID, APP_EXISTING_PAGE_ID);
    assert.deepStrictEqual(out, { removed: [{ area: 'Main', group: 'Pages', count: 1 }], wasInNavigation: true, appEdited: true, published: true, entriesLeft: 1, provedPublished: true, warnings: [] });
    assert.deepStrictEqual(world.additions(), [], 'the removal sent no AddAppComponents');
    assertMembership(world);
    for (const [layer, xml] of [['saved', app.state.xml], ['published', app.state.publishedXml]]) {
      assert.ok(!namesPage(xml, APP_EXISTING_PAGE_ID), `${layer}: the page's entry is gone`);
      assert.match(xml, /Entity="account"/, `${layer}: the table's own entry stays`);
    }
    assert.strictEqual(app.state.publishAttempts, 1, 'one publish');
  });
});

test('REAL BUNDLE: the pin of a page\'s table — the build\'s, with no page to place — adds the named view alone: the Main form, the other public view and the chart that were taken out are not added', async () => {
  await inWorld(async ({ app, world, genpage }) => {
    const placed = await genpage.placeInApp(APP_ID, { pages: [], dataSources: ['account'] });
    assert.deepStrictEqual([placed.added, placed.pinnedViews, placed.appEdited, placed.warnings], [[], [APP_VIEW_ID], true, []]);
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'one AddAppComponents, for the one view');
    assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] });
    assertMembership(world);
    assert.strictEqual(app.state.publishAttempts, 1);

    // A rebuild: the view is in the app now, so nothing is read for a write and nothing is written.
    const writes = app.state.writes.length;
    const again = await genpage.placeInApp(APP_ID, { pages: [], dataSources: ['account'] });
    assert.deepStrictEqual([again.pinnedViews, again.appEdited], [[], false]);
    assert.strictEqual(app.state.writes.length, writes);
    assert.strictEqual(app.state.publishAttempts, 1);
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: edits one after another on one backend — a placement, a pin, a removal — each limited to what it owns, and the app ends as the maker left it plus the one view', async () => {
  await inWorld(async ({ world, genpage }) => {
    await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
    await genpage.removeFromApp(APP_ID, OTHER);
    await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], finishIfUnpublished: true });
    await genpage.removeFromApp(APP_ID, APP_EXISTING_PAGE_ID);
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'only the first edit owned a component');
    assertMembership(world);
  }, { defaultViewPinned: false });
});

// What the limit leaves as the SDK has it: the post it lets through is the SDK's own, so its refusal is the SDK's to report — a pin the service refuses is a warning of the push, the
// page is placed and the app published all the same — and the SDK's check of the tables an app's navigation opens is as it was.
test('REAL BUNDLE: a pin the service refuses is a warning, as it was — the page is placed, the app is published, and the view that was refused is not in the app', async () => {
  await inWorld(async ({ world, app }) => {
    const refusing = {
      ...world.http,
      post: async (url, body, options) => (url.endsWith('/AddAppComponents')
        ? { status: 400, headers: {}, body: { error: { message: 'The savedquery does not exist.' } } }
        : world.http.post(url, body, options)),
    };
    const genpage = makeGenpageSdk(INSTANCE, { httpClient: refusing });
    try {
      const placed = await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
      assert.deepStrictEqual([placed.added, placed.provedPublished], [[OTHER], true]);
      assert.strictEqual(placed.warnings.length, 2, JSON.stringify(placed.warnings));
      assert.match(placed.warnings[0], /one or more components were not pinned \(.*HTTP 400.*The savedquery does not exist\./);
      assert.deepStrictEqual(placed.pinnedViews, [], 'a view the service refused is not reported as pinned');
      assert.match(placed.warnings[1], new RegExp(`^the default view ${APP_VIEW_ID} of the tables the pages read was not added to app ${APP_ID}`));
      assert.ok(namesPage(app.state.publishedXml, OTHER));
      assertMembership(world, { views: [] });
    } finally {
      await genpage.dispose();
    }
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: an edit of an app whose navigation opens a table the app does not hold does not add it — the SDK says so in a warning, as it checks every push — and nothing else is added either', async () => {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing', config: { dataSources: ['account'], model: '' } });
  server.seedPage(OTHER, { name: 'Other', config: { dataSources: ['account'], model: '' } });
  const app = appTransport(server);
  const world = withAppComponents(app, {
    tables: [{
      logicalName: 'account', entitySetName: 'accounts', metadataId: ACCOUNT_ID, title: 'Accounts', inApp: false,
      forms: [{ id: FORM_KEPT, inApp: true }, { id: FORM_EXCLUDED, inApp: false }],
      views: [{ id: APP_VIEW_ID, inApp: true, isDefault: true }],
      charts: [{ id: CHART_EXCLUDED, inApp: false }],
    }],
  });
  const genpage = makeGenpageSdk(INSTANCE, { httpClient: world.http });
  try {
    const placed = await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
    assert.deepStrictEqual([placed.added, placed.provedPublished], [[OTHER], true]);
    assert.strictEqual(placed.warnings.length, 1);
    assert.match(placed.warnings[0], /1 declared table\(s\) are NOT components of the app .* 'account' \(expected objectid 88888888-8888-4888-8888-888888888888\)/);
    assert.deepStrictEqual(world.additions(), [], 'the table is not added by a page edit, nor is anything else');
    assert.deepStrictEqual([...world.members.tables], []);
  } finally {
    await genpage.dispose();
  }
});

test('REAL BUNDLE: an app whose navigation names generative pages only gets the same pin as before — one AddAppComponents with the view, whatever the environment holds', async () => {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing', config: { dataSources: ['account'], model: '' } });
  server.seedPage(OTHER, { name: 'Other', config: { dataSources: ['account'], model: '' } });
  const app = appTransport(server);
  const genpage = makeGenpageSdk(INSTANCE, { httpClient: app.http });
  try {
    const placed = await genpage.placeInApp(APP_ID, { pages: [{ pageId: OTHER, title: 'Other' }], dataSources: ['account'], finishIfUnpublished: true });
    assert.deepStrictEqual([placed.pinnedViews, placed.warnings], [[APP_VIEW_ID], []]);
    assert.deepStrictEqual(app.state.writes.filter((write) => write.kind === 'components').map((write) => write.body), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }]);
  } finally {
    await genpage.dispose();
  }
});

// The page verbs and the upload over the same app: what the user runs is what is held to it.
test('REAL BUNDLE: `genpage.js add-to-app` and `remove-from-app` over the app — the results carry no warning and the components are as the maker left them', async () => {
  await inWorld(async ({ world, makeBackend }) => {
    const run = (argv) => genpageVerbs(argv, { makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
    const added = await run(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER]);
    assert.deepStrictEqual([added.ok, added.added, added.pinnedViews, added.warnings], [true, true, [APP_VIEW_ID], undefined], JSON.stringify(added));
    const removed = await run(['remove-from-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID]);
    assert.deepStrictEqual([removed.ok, removed.wasInNavigation, removed.warnings], [true, true, undefined], JSON.stringify(removed));
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }]);
    assertMembership(world);
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: `genpage-upload.js --add-to-sitemap` over the app — the page is placed and the default view of its table pinned; nothing else of the app\'s components is added', async () => {
  await inWorld(async ({ app, world, makeBackend }) => {
    const dir = tmp();
    const file = path.join(dir, 'page.tsx');
    fs.writeFileSync(file, SOURCE);
    const out = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Fresh page', '--data-sources', 'account', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], {
      makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }),
    });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    assert.strictEqual(out.addedToSitemap, true);
    assert.ok(namesPage(app.state.publishedXml, out.pageId), 'the page is in what runs');
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'one AddAppComponents, for the default view');
    assertMembership(world);
  }, { defaultViewPinned: false });
});

// A create that names the app and asks for no navigation entry, whose page publish ran and lost its answer: what is left is the pin of its tables' views. The step the
// message gives is run as it is written, and the page stays out of the navigation, as its maker asked.
test('REAL BUNDLE: `genpage-upload.js` without --add-to-sitemap, the answer to the page\'s publish lost — the step it gives pins the default view, adds no navigation entry and does not publish the page again', async () => {
  await inWorld(async ({ server, app, world, makeBackend }) => {
    const file = path.join(tmp(), 'page.tsx');
    fs.writeFileSync(file, SOURCE);
    let lost = 0;
    const post = async (url, ...rest) => {
      const answered = await world.http.post(url, ...rest);
      if (/\/PublishXml$/.test(url) && lost === 0) { lost += 1; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }
      return answered;
    };
    const losing = () => makeGenpageSdk(INSTANCE, { httpClient: { ...world.http, post } });
    // The entries of each layer, saved and published: the SDK writes the XML around them anew with every push of the app.
    const navigation = () => [app.state.xml, app.state.publishedXml].map((xml) => [...xml.matchAll(/<SubArea [^>]*?(?:GenPageId|Entity)="([^"]+)"/g)].map((m) => m[1]));
    const before = navigation();
    assert.deepStrictEqual(before, [[APP_EXISTING_PAGE_ID, 'account'], [APP_EXISTING_PAGE_ID, 'account']]);
    const out = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--name', 'Fresh page', '--data-sources', 'account', '--prompt', 'p', '--agent-message', 'm'], {
      makeGenpageSdk: losing, emit: (ok, payload) => ({ ok, ...payload }),
    });
    assert.deepStrictEqual([out.ok, lost], [false, 1], JSON.stringify(out));
    assert.deepStrictEqual(world.additions(), [], 'the upload stopped before the pin');
    const pagePublishes = () => server.published.filter((id) => id.toLowerCase() === out.pageId.toLowerCase()).length;
    const publishedOnce = pagePublishes();
    const step = /node scripts\/genpage\.js (add-to-app(?: --[a-z-]+(?: [^\s,)-][^\s,)]*)?)+)/.exec(out.error);
    assert.ok(step, out.error);
    const run = () => genpageVerbs(step[1].split(' '), { makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
    const pinned = await run();
    assert.deepStrictEqual(navigation(), before, 'the navigation holds the entries it held, saved and published');
    assert.deepStrictEqual([pinned.ok, pinned.viewsOnly, pinned.added, pinned.appEdited, pinned.published, pinned.pinnedViews, pinned.warnings], [true, true, false, true, true, [APP_VIEW_ID], undefined], JSON.stringify(pinned));
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }]);
    assertMembership(world);
    assert.deepStrictEqual([publishedOnce, pagePublishes()], [1, 1], 'the page was published once, by the upload');
    const again = await run();
    assert.deepStrictEqual([again.ok, again.appEdited, again.published, again.pinnedViews], [true, false, false, []], 'run again: nothing is missing and nothing is sent');
    assert.strictEqual(world.additions().length, 1);
  }, { defaultViewPinned: false });
});

// The pin is saved and its publish never came: the same command publishes it. What is published already is not published again.
test('REAL BUNDLE: `genpage.js add-to-app --views-only` run again publishes a pin that was saved and not published — after a refused publish and after a draft — and then nothing more', async () => {
  for (const how of ['the app publish refused with 429', 'a draft']) {
    await inWorld(async ({ app, world }) => {
      let refuse = how === 'a draft' ? 0 : 1;
      const notices = [];
      const post = async (url, body, ...rest) => {
        if (/\/PublishXml$/.test(url) && /<appmodules>/.test((body && body.ParameterXml) || '')) {
          notices.push('publish');
          if (refuse > 0) {
            refuse -= 1;
            return { status: 429, headers: {}, body: { error: { code: '0x80071151', message: 'Cannot start the requested operation [Publish] because there is another [Import] running at this moment.' } } };
          }
        }
        return world.http.post(url, body, ...rest);
      };
      const backend = () => makeGenpageSdk(INSTANCE, { httpClient: { ...world.http, post } });
      const run = (more = []) => genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only', ...more], {
        makeGenpageSdk: backend, emit: (ok, payload) => ({ ok, ...payload }),
        stderr: (text) => { if (text.includes('--draft')) { assert.match(text, /publishes every other change saved in the app/); notices.push('warn'); } },
      });
      const live = () => [...(app.state.publishedViews || app.state.views)];
      const first = await run(how === 'a draft' ? ['--draft'] : []);
      assert.deepStrictEqual([first.ok, first.published, live()], how === 'a draft' ? [true, false, []] : [false, undefined, []], `${how}: ${JSON.stringify(first)}`);
      assert.deepStrictEqual(notices.splice(0), how === 'a draft' ? [] : ['warn', 'publish']);
      assert.strictEqual(world.additions().length, 1, `${how}: the pin is saved`);
      const again = await run();
      assert.deepStrictEqual([again.ok, again.viewsOnly, again.appEdited, again.published, live()], [true, true, false, true, [APP_VIEW_ID]], `${how}: ${JSON.stringify(again)}`);
      assert.deepStrictEqual([world.additions().length, app.state.publishAttempts], [1, 1], `${how}: the publish alone`);
      assert.deepStrictEqual(notices.splice(0), ['warn', 'publish']);
      const third = await run();
      assert.deepStrictEqual([third.ok, third.appEdited, third.published, world.additions().length, app.state.publishAttempts], [true, false, false, 1, 1], `${how}: nothing is left to do`);
      assert.deepStrictEqual(notices, []);
      assert.ok(!namesPage(app.state.xml, OTHER) && !namesPage(app.state.publishedXml, OTHER), 'the navigation does not name the page');
    }, { defaultViewPinned: false });
  }
});

test('REAL BUNDLE: `genpage.js add-to-app --views-only` asks for the default views once: one that becomes another while it runs is not a view of ours left unpublished', async () => {
  await inWorld(async ({ app, world }) => {
    let asked = 0;
    const get = async (url, ...rest) => {
      if (!/\/savedqueries\?.*isdefault eq true/.test(decodeURIComponent(url))) return world.http.get(url, ...rest);
      asked += 1;
      return { status: 200, headers: {}, body: { value: [{ savedqueryid: asked === 1 ? APP_VIEW_ID : VIEW_EXCLUDED, isdefault: true, querytype: 0, returnedtypecode: 'account' }] } };
    };
    const out = await genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only'], { makeGenpageSdk: () => makeGenpageSdk(INSTANCE, { httpClient: { ...world.http, get } }), emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
    assert.deepStrictEqual([out.ok, out.published, app.state.publishAttempts, world.additions().length], [true, false, 0, 0], JSON.stringify(out));
    assert.strictEqual(asked, 1);
  });
});

test('REAL BUNDLE: `add-to-app --views-only` leaves an unconfirmed publish of a saved view owed without sending it again', async (t) => {
  await inWorld(async ({ app, world, makeBackend }) => {
    const run = (more = []) => genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only', ...more], {
      makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {},
    });
    const draft = await run(['--draft']);
    assert.deepStrictEqual([draft.ok, draft.published, ...app.state.views], [true, false, APP_VIEW_ID]);
    const publishes = contradictPublish(t, world.http);
    const writes = app.state.writes.slice();
    const result = await run();
    assert.deepStrictEqual([result.ok, result.code], [false, 'publish-owed'], JSON.stringify(result));
    assert.match(result.error, /the default views.*were saved.*publish may still take effect/i);
    assert.equal(publishes(), 1);
    assert.deepStrictEqual(app.state.writes, writes, 'the saved pin was not sent again');
    assert.deepStrictEqual([...app.state.publishedViews], []);
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: `genpage.js add-to-app --views-only` whose published layer is not known publishes nothing and says so — the app row refused, cut short, or its components refused; an app never published is published', async () => {
  const UNAVAILABLE = { status: 503, headers: {}, body: { error: { code: '0x80040216', message: 'unavailable' } } };
  for (const [what, answer, why] of [
    ['the app row refused', (route) => (route === '/appmodules' ? UNAVAILABLE : null), /unavailable/],
    ['an empty page that names a next one', (route) => (route === '/appmodules' ? { status: 200, headers: {}, body: { value: [], '@odata.nextLink': `${INSTANCE}/api/data/v9.0/appmodules?$skiptoken=1` } } : null), /did not read back as one published app/],
    ['the row of another app', (route) => (route === '/appmodules' ? { status: 200, headers: {}, body: { value: [{ appmoduleid: OTHER, appmoduleidunique: '33333333-3333-4333-8333-333333333335' }] } } : null), /did not read back as one published app/],
    ['a row that does not name its app', (route) => (route === '/appmodules' ? { status: 200, headers: {}, body: { value: [{ appmoduleidunique: '33333333-3333-4333-8333-333333333335' }] } } : null), /did not read back as one published app/],
    ['the components refused', (route, reads) => (route === '/appmodulecomponents' && reads.includes('/appmodules') ? UNAVAILABLE : null), /unavailable/],
    ['never published', (route) => (route === '/appmodules' ? { status: 200, headers: {}, body: { value: [] } } : null), null],
  ]) {
    await inWorld(async ({ app, world }) => {
      const reads = [];
      const get = async (url, ...rest) => {
        const route = new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '');
        const given = answer(route, reads);
        reads.push(route);
        return given || world.http.get(url, ...rest);
      };
      const out = await genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only'], { makeGenpageSdk: () => makeGenpageSdk(INSTANCE, { httpClient: { ...world.http, get } }), emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
      if (why) {
        assert.deepStrictEqual([out.ok, out.code, out.outcome], [false, 'GENPAGE_APP_UNREADABLE', 'nothing'], `${what}: ${JSON.stringify(out)}`);
        assert.match(out.error, why, what);
      } else assert.deepStrictEqual([out.ok, out.published], [true, true], `${what}: ${JSON.stringify(out)}`);
      assert.deepStrictEqual([app.state.publishAttempts, world.additions().length], [why ? 0 : 1, 0], what);
    });
  }
});

// `--views-only` on an app whose stored navigation holds another maker's saved, unpublished entry. `run` sends the command and answers what it printed and every request but the reads;
// `onAdd(send, body)` answers its AddAppComponents in place of the app; `unreadAfterAdd` refuses the reads of the app's components once that was sent.
const CONTACT_VIEW = '66666666-6666-4666-8666-666666666667';
async function viewsOnlyWorld(fn, { onAdd, unreadAfterAdd = false, dataSources = ['account'] } = {}) {
  await inWorld(async ({ app, world }) => {
    app.state.xml = app.state.xml.replace('</Group>', '<SubArea Id="s_draft" GenPageId="d0d0d0d0-1111-4111-8111-d0d0d0d0d0d0"><Titles><Title LCID="1033" Title="Draft"/></Titles></SubArea></Group>');
    const stored = app.state.xml;
    const state = { onAdd, sent: [] };
    const http = { ...world.http };
    for (const verb of ['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']) {
      const send = world.http[verb];
      if (typeof send !== 'function') continue;
      http[verb] = (url, body, ...rest) => {
        const route = new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '');
        state.sent.push(`${verb.toUpperCase()} ${route}`);
        const forward = () => send(url, body, ...rest);
        return route === '/AddAppComponents' && state.onAdd ? state.onAdd(forward, body) : forward();
      };
    }
    http.get = async (url, ...rest) => {
      const isView = /returnedtypecode eq 'contact'/.test(decodeURIComponent(url).replace(/\+/g, ' '));
      if (isView) return { status: 200, headers: {}, body: { value: [{ savedqueryid: CONTACT_VIEW, isdefault: true, querytype: 0, returnedtypecode: 'contact' }] } };
      if (unreadAfterAdd && state.sent.includes('POST /AddAppComponents') && /\/appmodulecomponents/.test(url)) return { status: 403, headers: {}, body: { error: { message: 'read denied' } } };
      return world.http.get(url, ...rest);
    };
    const run = async (...more) => {
      state.sent = [];
      const said = [];
      const out = await genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only', ...more], {
        makeGenpageSdk: () => makeGenpageSdk(INSTANCE, { httpClient: http, sleep: async () => {} }), emit: (ok, payload) => ({ ok, ...payload }), stderr: (text) => said.push(text),
      });
      assert.strictEqual(app.state.xml, stored, 'the stored navigation is byte for byte what it was');
      return { ...out, sent: state.sent, warned: said.some((text) => /also publishes every other change saved in the app/.test(text)) };
    };
    await fn({ app, world, run, state, draftIsLive: () => app.state.publishedXml.includes('s_draft') });
  }, { defaultViewPinned: false, dataSources });
}
const ADD_ONLY = ['POST /AddAppComponents'];
const REFUSED = () => ({ status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'Principal user is missing prvWriteAppModule privilege.' } } });

// Off (the pin made by the SDK's push): a PATCH of the sitemap comes first, and rewrites what is stored.
test('REAL BUNDLE: `add-to-app --views-only` writes the app\'s components and never its navigation', async () => {
  await viewsOnlyWorld(async ({ world, run }) => {
    const draft = await run('--draft');
    assert.deepStrictEqual([draft.ok, draft.appEdited, draft.published, draft.pendingPublish, draft.pinnedViews, draft.sent], [true, true, false, true, [APP_VIEW_ID], ADD_ONLY], JSON.stringify(draft));
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }]);
  });
  await viewsOnlyWorld(async ({ run }) => {
    const out = await run();
    assert.deepStrictEqual([out.ok, out.appEdited, out.published, out.pinnedViews, out.warnings, out.warned], [true, true, true, [APP_VIEW_ID], undefined, true], JSON.stringify(out));
    assert.deepStrictEqual(out.sent, [...ADD_ONLY, 'POST /PublishXml']);
  });
});

// Off (the app published whatever was added): the other maker's draft goes live for nothing, and the command says it worked.
test('REAL BUNDLE: `add-to-app --views-only` that gets no view into the app fails and publishes nothing — refused, lost, accepted and not there, or not readable', async () => {
  const lost = () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); };
  for (const [what, options, code, outcome, said] of [
    ['refused', { onAdd: REFUSED }, 'GENPAGE_VIEWS_NOT_ADDED', 'nothing', /was refused \(HTTP 403: Principal user is missing prvWriteAppModule privilege\.\)\. Nothing was changed or published\..*run the same command again, or add it to the app in the app designer/],
    ['refused, and the app not readable', { onAdd: REFUSED, unreadAfterAdd: true }, 'GENPAGE_VIEWS_NOT_ADDED', 'nothing', /HTTP 403: Principal user/],
    ['the answer lost', { onAdd: lost }, 'GENPAGE_VIEWS_UNCONFIRMED', 'unknown', /failed \(.*socket hang up.*\), and the app, read back, does not hold it — that request may still take effect\. Nothing was published.*Run the same command again/],
    ['a gateway\'s answer', { onAdd: () => ({ status: 504, headers: {}, body: '<html></html>' }) }, 'GENPAGE_VIEWS_UNCONFIRMED', 'unknown', /failed \(HTTP 504\).*may still take effect/],
    ['accepted and not there', { onAdd: () => ({ status: 204, headers: {}, body: '' }) }, 'GENPAGE_VIEWS_UNCONFIRMED', 'unknown', /the service accepted .*, and the app, read back, does not hold it\. Nothing was published/],
    ['accepted, and the app not readable', { unreadAfterAdd: true }, 'GENPAGE_VIEWS_UNCONFIRMED', 'unknown', /could not be read back to see whether it holds it \(.*read denied.*\)\. Nothing was published/],
  ]) {
    for (const more of [[], ['--draft']]) {
      await viewsOnlyWorld(async ({ run, draftIsLive }) => {
        const out = await run(...more);
        assert.deepStrictEqual([out.ok, out.code, out.outcome, out.appId], [false, code, outcome, APP_ID], `${what}: ${JSON.stringify(out)}`);
        assert.match(out.error, said, what);
        assert.ok(out.error.includes(APP_VIEW_ID), `${what}: the view is named`);
        assert.deepStrictEqual([out.sent, draftIsLive(), out.warned], [ADD_ONLY, false, false], `${what}: nothing is published`);
      }, options);
    }
  }
});

test('REAL BUNDLE: `add-to-app --views-only` whose answer was lost reads the app: a view that is in it is published', async () => {
  await viewsOnlyWorld(async ({ run }) => {
    const out = await run();
    assert.deepStrictEqual([out.ok, out.published, out.pinnedViews, out.warnings, out.sent], [true, true, [APP_VIEW_ID], undefined, [...ADD_ONLY, 'POST /PublishXml']], JSON.stringify(out));
  }, { onAdd: async (forward) => { await forward(); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); } });
});

test('REAL BUNDLE: `add-to-app --views-only` publishes when some of the views are in the app, or an earlier one waits, and names the others', async () => {
  const refusesContact = (forward, body) => { body.Components = body.Components.filter((c) => c.savedqueryid !== CONTACT_VIEW); return forward(); };
  await viewsOnlyWorld(async ({ run, state }) => {
    const some = await run();
    assert.deepStrictEqual([some.ok, some.published, some.pinnedViews, some.warned], [true, true, [APP_VIEW_ID], true], JSON.stringify(some));
    assert.ok(some.warnings.length === 1 && some.warnings[0].includes(CONTACT_VIEW) && !some.warnings[0].includes(APP_VIEW_ID), some.warnings.join('\n'));
    // What is left was refused, and the view added before is live: there is nothing to publish.
    state.onAdd = REFUSED;
    const none = await run();
    assert.deepStrictEqual([none.ok, none.code, none.sent], [false, 'GENPAGE_VIEWS_NOT_ADDED', ADD_ONLY], JSON.stringify(none));
    assert.ok(none.error.includes(CONTACT_VIEW) && !none.error.includes(APP_VIEW_ID), none.error);
  }, { onAdd: refusesContact, dataSources: ['account', 'contact'] });
  await viewsOnlyWorld(async ({ run, state, app }) => {
    assert.deepStrictEqual((await run('--draft')).pinnedViews, [APP_VIEW_ID]);
    state.onAdd = REFUSED;
    const out = await run();
    assert.deepStrictEqual([out.ok, out.appEdited, out.published, out.pinnedViews, out.sent, app.state.publishedViews], [true, false, true, [], [...ADD_ONLY, 'POST /PublishXml'], null], JSON.stringify(out));
    assert.match(out.warnings.join('\n'), new RegExp(`${CONTACT_VIEW}.*was refused \\(HTTP 403: Principal user`));
  }, { onAdd: refusesContact, dataSources: ['account', 'contact'] });
});

test('REAL BUNDLE: `add-to-app --views-only` of an app whose saved views cannot be read writes nothing', async () => {
  await inWorld(async ({ app, world }) => {
    // The SDK's own read of the app comes before the default views are asked for; the one refused is the command's, of what the app holds.
    let asked = false;
    const get = async (url, ...rest) => {
      if (asked && /\/appmodules\/.*RetrieveUnpublishedMultiple/.test(url)) return { status: 503, headers: {}, body: null };
      asked = asked || /\/savedqueries\?/.test(url);
      return world.http.get(url, ...rest);
    };
    const out = await genpageVerbs(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER, '--views-only'], { makeGenpageSdk: () => makeGenpageSdk(INSTANCE, { httpClient: { ...world.http, get } }), emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
    assert.deepStrictEqual([out.ok, out.code, out.outcome, app.state.writes, app.state.publishAttempts], [false, 'GENPAGE_APP_UNREADABLE', 'nothing', [], 0], JSON.stringify(out));
  }, { defaultViewPinned: false });
});

// The build's pages phase pins the default view of the tables its pages read once the pages are written — one `placeInApp` with no page. The phase runs here as the build runs it
// (the page backend is the real one over the app; only the app and manifest inventory the phase reads is a small stand-in), on an app the maker took components out of.
test('REAL BUNDLE: the build\'s pin of the tables its pages read — the pages phase over the real backend — adds the default view alone: nothing the maker excluded comes back', async () => {
  const LAYER = '33333333-3333-4333-8333-333333333333';
  const SITEMAP = '44444444-4444-4444-8444-444444444444';
  const WEB_RESOURCE = '55555555-5555-4555-8555-555555555599';
  await inWorld(async ({ world, genpage }) => {
    const appDir = tmp();
    fs.writeFileSync(path.join(appDir, 'page.tsx'), SOURCE);
    const { pageId } = await genpage.create({ name: 'Overview', source: SOURCE, dataSources: ['account'] });
    const spec = {
      schemaVersion: 2,
      solution: { uniqueName: 'EditProbe', displayName: 'Edit Probe', publisherPrefix: 'contoso' },
      app: { name: 'Edit Probe' },
      entities: [],
      pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'page.tsx' }, dataSources: ['account'] }],
      appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'overview' }] }] }] },
    };
    // The inventory the pages phase reads of the app it is asked to build in: its row, its sitemap and the manifest that says which page is which.
    let manifest = JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId }] });
    const row = { appmoduleid: APP_ID, appmoduleidunique: LAYER, uniquename: appUniqueName(spec), componentstate: 0 };
    const inventory = {
      queryRecords: async (table) => {
        if (table === 'appmodule') return [row];
        if (table === 'appmodulecomponent') return [{ objectid: SITEMAP, componenttype: 62 }];
        if (table === 'sitemap') return [{ sitemapxml: `<SiteMap><Area><Group><SubArea GenPageId="${pageId}"/></Group></Area></SiteMap>` }];
        if (table === 'webresource') return [{ webresourceid: WEB_RESOURCE, content: Buffer.from(manifest).toString('base64') }];
        if (table === 'solution') return [];
        throw new Error(`unexpected inventory query: ${table}`);
      },
      updateWebResource: async (id, { content }) => { manifest = content; },
      addSolutionComponent: async () => {},
      // The page joins the spec's solution, so the page table's component type is read first (engine/features/pages/solution.js).
      dataverse: { get: withPageType(async () => ({ status: 200, body: { value: [row] } })) },
    };
    const warnings = [];
    const built = await runSdkBuild(spec, {
      sdk: inventory, apply: true, env: INSTANCE, appDir, workspaceDir: path.join(appDir, '.maker-workspace'), phases: ['pages'], genpage,
      changedOnly: { fastApply: true, resolvedAppId: APP_ID, skipSitemapFinalize: true }, warn: (message) => warnings.push(message),
    });
    assert.strictEqual(built.ok, true, JSON.stringify(built));
    assert.deepStrictEqual(warnings, []);
    assert.deepStrictEqual(world.additions(), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'one AddAppComponents, for the one view the pin names');
    assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] });
    assertMembership(world);
  }, { defaultViewPinned: false });
});

// ── The limit holds when the SDK's request is not the one it reads ──────────────────────────────────────────────────────────────────────────────────────
// app-component-scope.test.js holds the limit's own rules against a transport that only records. These make the SDK ITSELF push the app through the limit, with its request changed on the way —
// as a bundle that posted differently would change it — and show what a user would see: the push's own warning, nothing sent to the app, and the app's components as the maker left them.
// (The requests the bundle sends today are the tests above: a re-vendor that changes their shape fails there first.)
//
// Beneath the limit sits the plugin's OWN transport (host/sdk-http-client.js), with only the token and the network replaced by a fake service that reads the wire as the service would: the body as JSON, and a
// Content-Length that must be exactly that body's length. A transport double that decodes what it is given — a Buffer, say — would hide a request the real transport sends otherwise: it sends text as it is and
// JSON-serializes every other body, so a Buffer would reach the service as `{"type":"Buffer","data":[…]}`, and a Content-Length the caller declared is sent as it was written.
const MISSING_VIEW = '99999999-9999-4999-8999-99999999999a';
const isAddAppComponents = (request) => /addappcomponents/i.test(request.url);

// The fake service under the transport. `reached` gets every AddAppComponents that is a well-formed request — the body as the service read it — and `wire` the framing of every one that came: { declared, bytes }.
// The service answers 400 to an action whose Content-Length is not the length of its body, or whose body is not the action's parameters, as it would; everything else is handed to the fake app.
function appNetwork(world, reached, wire) {
  const answered = (out) => ({ statusCode: out.status, headers: out.headers || {}, body: out.body === undefined || out.body === null ? '' : typeof out.body === 'string' || Buffer.isBuffer(out.body) ? out.body : JSON.stringify(out.body) });
  const refused = (message) => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { message } }) });
  return async ({ url, method, headers, body }) => {
    const options = { headers };
    if (method === 'GET') return answered(await world.http.get(url, options));
    if (method === 'DELETE') return answered(await world.http.delete(url, options));
    let read;
    if (typeof body === 'string' && body !== '') {
      try { read = JSON.parse(body); } catch { /* a multipart $batch is not JSON */ }
    }
    if (isAddAppComponents({ url })) {
      const bytes = Buffer.byteLength(body || '');
      const declared = effectiveContentLength(headers);
      wire.push({ declared, bytes });
      if (declared !== undefined && declared !== String(bytes)) return refused(`the Content-Length (${declared}) is not the length of the body (${bytes} bytes)`);
      if (!read || typeof read !== 'object' || !Array.isArray(read.Components)) return refused('AddAppComponents takes the parameters AppId and Components');
      reached.push({ url: String(url), body: read });
    }
    const name = method === 'POST' && read === undefined && body ? 'postRaw' : method.toLowerCase();
    return answered(await world.http[name](url, read === undefined ? body : read, options));
  };
}

// A page edit of the app through the SDK, as `placeInApp` makes one for a pin: the views `pinned` are put in the app's components, and the push is made while the edit owns `owned`. `change`, when
// given, sits between the SDK and the limit and rewrites each request as [url, body, options] -> [url, body, options] (the options may be left out). `raw`, when given, makes the SDK's request of the action
// go through the limit's RAW method — `postRaw`, which takes text, bytes or an object — with its body made by `raw(body)` and, when `rawHeaders` is given, the headers it makes: the same request, sent another way.
// `reached` is what got past the limit to the app, the body as the service would read it; `wire` the framing of each such request; `emitted` the addresses of the SDK's own requests of the action, which tell a
// limit that dropped everything from a push that never made one (all of them are read only when `change` or `raw` is given).
async function pinThrough(world, { pinned, owned = pinned, change = null, raw = null, rawHeaders = null }) {
  const scope = makeAppComponentScope();
  const reached = [];
  const emitted = [];
  const wire = [];
  const limited = scope.wrap(createAzHttpClient(INSTANCE, { getToken: () => 'offline-token', sleep: async () => {}, request: appNetwork(world, reached, wire) }));
  const emit = (url, body, options) => {
    // Whether it is the SDK's request of the action is told by the address the SDK gave it, before `change` rewrites it.
    const action = isAddAppComponents({ url });
    const [target, sent, sentOptions = options] = change ? change(url, body, options) : [url, body, options];
    if (action) emitted.push(target);
    return raw && action
      ? limited.postRaw(target, raw(sent), { ...sentOptions, headers: { ...(sentOptions && sentOptions.headers), 'Content-Type': 'application/json', ...(rawHeaders && rawHeaders(sent)) } })
      : limited.post(target, sent, sentOptions);
  };
  const sdk = createMakerSdk({
    workspaceStorage: createNodeWorkspaceStorage(tmp()),
    instanceUrl: INSTANCE,
    httpClient: change || raw ? new Proxy({}, {
      get: (_, key) => (key === 'post' ? emit : typeof limited[key] === 'function' ? limited[key].bind(limited) : limited[key]),
      has: (_, key) => key in limited,
    }) : limited,
  });
  await sdk.initWorkspace();
  const app = await sdk.fetchArtifact('app', APP_ID, { overwrite: true });
  if (app.components === undefined) await sdk.addElement('app', APP_ID, '', { components: { views: pinned } });
  else if (app.components.views === undefined) await sdk.addElement('app', APP_ID, '/components', { views: pinned });
  else await sdk.updateElement('app', APP_ID, '/components/views', [...app.components.views, ...pinned]);
  const pushed = await scope.limit(APP_ID, { views: owned }, () => sdk.pushArtifact('app', APP_ID));
  return { pushed, reached, emitted, wire };
}

test('REAL BUNDLE: the SDK pushes the app through the limit — the control for what follows: its derived list is cut to the one view the edit pins, with no warning', async () => {
  await inWorld(async ({ world }) => {
    const { pushed, reached } = await pinThrough(world, { pinned: [APP_VIEW_ID] });
    assert.strictEqual(pushed.saved, true, JSON.stringify(pushed));
    assert.deepStrictEqual(pushed.warnings || [], []);
    assert.deepStrictEqual(reached.filter(isAddAppComponents).map((request) => request.body), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }]);
    assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] });
    assertMembership(world);
  }, { defaultViewPinned: false });
});

test('REAL BUNDLE: a request the limit cannot read is refused, and the SDK reports it as a warning of the push — nothing reaches the app, and no pin is claimed that was not made', async () => {
  const drifts = [
    ['a body that is JSON text', (url, body) => [url, isAddAppComponents({ url }) ? JSON.stringify(body) : body], /was NOT sent: its body is not the \{ AppId, Components/],
    ['an address in another spelling', (url, body) => [url.replace('AddAppComponents', 'addappcomponents'), body], /was NOT sent: its address \(.*addappcomponents\) .*AddAppComponents/],
    ['an address with a trailing slash', (url, body) => [isAddAppComponents({ url }) ? `${url}/` : url, body], /was NOT sent: its address \(.*AddAppComponents\/\)/],
    ['a view that is an OData reference', (url, body) => [url, isAddAppComponents({ url }) ? { ...body, Components: body.Components.map((c) => (c.savedqueryid ? { '@odata.id': `savedqueries(${c.savedqueryid})` } : c)) } : body], new RegExp(`was NOT sent: its list does not carry the view ${APP_VIEW_ID} the edit pins`)],
    ['an address with an encoded trailing slash', (url, body) => [isAddAppComponents({ url }) ? `${url}%2F` : url, body], /was NOT sent: its address \(.*AddAppComponents%2F\) .*AddAppComponents/],
    ['an address with an encoded letter', (url, body) => [url.replace('AddAppComponents', '%41ddAppComponents'), body], /was NOT sent: its address \(.*%41ddAppComponents\) .*AddAppComponents/],
    ['an address with an escape that cannot be decoded', (url, body) => [url.replace('AddAppComponents', 'AddApp%ZZComponents'), body], /was NOT sent: its address \(.*AddApp%ZZComponents\) cannot be read/],
  ];
  for (const [label, change, said] of drifts) {
    await inWorld(async ({ world }) => {
      const { pushed, reached } = await pinThrough(world, { pinned: [APP_VIEW_ID], change });
      assert.strictEqual(pushed.saved, true, `${label}: the push is the SDK's to report, and the sitemap it wrote is saved: ${JSON.stringify(pushed)}`);
      assert.strictEqual((pushed.warnings || []).length, 1, `${label}: ${JSON.stringify(pushed.warnings)}`);
      assert.match(pushed.warnings[0], /one or more components were not pinned \(/, label);
      assert.match(pushed.warnings[0], said, label);
      assert.deepStrictEqual(reached.filter(isAddAppComponents), [], `${label}: no AddAppComponents reached the app, limited or not`);
      assert.deepStrictEqual(world.additions(), [], label);
      assertMembership(world, { views: [] });
    }, { defaultViewPinned: false });
  }
});

test('REAL BUNDLE: a pin the SDK\'s list does not carry is a warning and not a no-op — the view the edit owns and the SDK did not post is named, and nothing is sent', async () => {
  await inWorld(async ({ world }) => {
    const { pushed, reached } = await pinThrough(world, { pinned: [APP_VIEW_ID], owned: [APP_VIEW_ID, MISSING_VIEW] });
    assert.strictEqual(pushed.saved, true, JSON.stringify(pushed));
    assert.strictEqual(pushed.warnings.length, 1, JSON.stringify(pushed.warnings));
    assert.match(pushed.warnings[0], new RegExp(`was NOT sent: its list does not carry the view ${MISSING_VIEW} the edit pins`));
    assert.ok(!pushed.warnings[0].includes(APP_VIEW_ID), 'the view that is carried is not named');
    assert.deepStrictEqual(reached.filter(isAddAppComponents), []);
    assertMembership(world, { views: [] });
  }, { defaultViewPinned: false });
});

// ── The same limit when the SDK's request goes through the RAW method ───────────────────────────────────────────────────────────────────────────────────
// `postRaw` is a real POST too (the plugin's transport sends it with text it does not touch, and JSON-serializes any other body), and the limit tells it by its address as it tells a `post`. The bundle sends the action
// through `post`; these make the SDK's own request go through `postRaw` instead — the way it is sent is all that changes — to show that the exclusion holds, that the request still reaches the service as the
// action's JSON with a Content-Length that is its exact length, and that what cannot be read is refused, whichever method and form a re-vendored bundle uses.
const lengthOf = (body) => String(Buffer.byteLength(JSON.stringify(body)));
// [label, the body `raw` makes of the SDK's request, the headers it declares (optional)]
const rawForms = [
  ['JSON text', (body) => JSON.stringify(body)],
  ['the bytes of JSON text', (body) => Buffer.from(JSON.stringify(body))],
  ['an object that serializes itself as the whole request', (body) => ({ ...body, toJSON() { return body; } })],
  ['an object with the Content-Length of the whole request', (body) => body, (body) => ({ 'Content-Length': lengthOf(body) })],
  ['JSON text with the Content-Length of the whole request in two spellings', (body) => JSON.stringify(body), (body) => ({ 'Content-Length': lengthOf(body), 'content-length': lengthOf(body) })],
  ['the bytes of JSON text with the Content-Length of the whole request', (body) => Buffer.from(JSON.stringify(body)), (body) => ({ 'Content-Length': lengthOf(body) })],
];

// The AddAppComponents requests that got to the service were framed as they said: each declared the exact length of the body that was written (the fake service answers 400 to one that did not).
const assertFramed = (wire, label) => {
  assert.ok(wire.length > 0, `${label}: the service received the request`);
  for (const { declared, bytes } of wire) assert.ok(declared === undefined || declared === String(bytes), `${label}: the Content-Length (${declared}) is the length of the body (${bytes})`);
};

test('REAL BUNDLE: the SDK\'s request sent through the raw method is limited as its own is — the one view the edit pins, no warning, and nothing the maker took out is put back', async () => {
  for (const [label, raw, rawHeaders] of rawForms) {
    await inWorld(async ({ world }) => {
      const { pushed, reached, emitted, wire } = await pinThrough(world, { pinned: [APP_VIEW_ID], raw, rawHeaders });
      assert.strictEqual(pushed.saved, true, `${label}: ${JSON.stringify(pushed)}`);
      assert.strictEqual(emitted.length, 1, `${label}: the SDK made its one request of the action`);
      assert.deepStrictEqual(pushed.warnings || [], [], label);
      assert.deepStrictEqual(reached.filter(isAddAppComponents).map((request) => request.body), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], label);
      assertFramed(wire, label);
      assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] }, label);
      assertMembership(world);
    }, { defaultViewPinned: false });
  }
});

test('REAL BUNDLE: the SDK\'s request sent as an object that serializes itself as the whole request, or with the Content-Length of the whole request, is limited and framed as its own is', async () => {
  const drifts = [
    ['a post of an object that serializes itself as the whole request', (url, body) => [url, isAddAppComponents({ url }) ? { ...body, toJSON() { return body; } } : body]],
    ['a post with the Content-Length of the whole request', (url, body, options) => [url, body, isAddAppComponents({ url }) ? { ...options, headers: { ...(options && options.headers), 'Content-Length': lengthOf(body) } } : options]],
    ['a post with the Content-Length of the whole request in two spellings', (url, body, options) => [url, body, isAddAppComponents({ url }) ? { ...options, headers: { ...(options && options.headers), 'Content-Length': lengthOf(body), 'content-length': lengthOf(body) } } : options]],
  ];
  for (const [label, change] of drifts) {
    await inWorld(async ({ world }) => {
      const { pushed, reached, emitted, wire } = await pinThrough(world, { pinned: [APP_VIEW_ID], change });
      assert.strictEqual(pushed.saved, true, `${label}: ${JSON.stringify(pushed)}`);
      assert.strictEqual(emitted.length, 1, `${label}: the SDK made its one request of the action`);
      assert.deepStrictEqual(pushed.warnings || [], [], label);
      assert.deepStrictEqual(reached.filter(isAddAppComponents).map((request) => request.body), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], label);
      assertFramed(wire, label);
      assertMembership(world);
    }, { defaultViewPinned: false });
  }
});

test('REAL BUNDLE: the SDK\'s request sent through the raw method by an edit that pins nothing — a removal — adds nothing: no request reaches the app, and no warning', async () => {
  for (const [label, raw, rawHeaders] of rawForms) {
    await inWorld(async ({ world }) => {
      const { pushed, reached, emitted } = await pinThrough(world, { pinned: [], raw, rawHeaders });
      assert.strictEqual(pushed.saved, true, `${label}: ${JSON.stringify(pushed)}`);
      assert.strictEqual(emitted.length, 1, `${label}: the SDK made its one request of the action, and the limit dropped all of it`);
      assert.deepStrictEqual(pushed.warnings || [], [], label);
      assert.deepStrictEqual(reached.filter(isAddAppComponents), [], label);
      assert.deepStrictEqual(world.additions(), [], label);
      assertMembership(world, { views: [] });
    }, { defaultViewPinned: false });
  }
});

test('REAL BUNDLE: a raw request the limit cannot read is refused, and the SDK reports it as a warning of the push — nothing reaches the app', async () => {
  const asReference = (body) => JSON.stringify({ ...body, Components: body.Components.map((c) => (c.savedqueryid ? { '@odata.id': `savedqueries(${c.savedqueryid})` } : c)) });
  const drifts = [
    ['a body that is not JSON', { raw: () => 'AppId=22222222&Components=x' }, /was NOT sent: its body is not the \{ AppId, Components/],
    ['a body of bytes that are not JSON', { raw: () => Buffer.from([0xff, 0xfe, 0x00, 0x7b]) }, /was NOT sent: its body is not the \{ AppId, Components/],
    ['a view that is an OData reference', { raw: asReference }, new RegExp(`was NOT sent: its list does not carry the view ${APP_VIEW_ID} the edit pins`)],
    ['an address in another spelling', { raw: (body) => JSON.stringify(body), change: (url, body) => [url.replace('AddAppComponents', 'addappcomponents'), body] }, /was NOT sent: its address \(.*addappcomponents\) .*AddAppComponents/],
    ['an address with an encoded trailing slash', { raw: (body) => JSON.stringify(body), change: (url, body) => [isAddAppComponents({ url }) ? `${url}%2F` : url, body] }, /was NOT sent: its address \(.*AddAppComponents%2F\) .*AddAppComponents/],
    ['an address that cannot be decoded', { raw: (body) => JSON.stringify(body), change: (url, body) => [url.replace('AddAppComponents', 'AddApp%ZZComponents'), body] }, /was NOT sent: its address \(.*AddApp%ZZComponents\) cannot be read/],
  ];
  for (const [label, how, said] of drifts) {
    await inWorld(async ({ world }) => {
      const { pushed, reached, emitted } = await pinThrough(world, { pinned: [APP_VIEW_ID], ...how });
      assert.strictEqual(pushed.saved, true, `${label}: the push is the SDK's to report, and the sitemap it wrote is saved: ${JSON.stringify(pushed)}`);
      assert.strictEqual(emitted.length, 1, `${label}: the SDK made its one request of the action`);
      assert.strictEqual((pushed.warnings || []).length, 1, `${label}: ${JSON.stringify(pushed.warnings)}`);
      assert.match(pushed.warnings[0], /one or more components were not pinned \(/, label);
      assert.match(pushed.warnings[0], said, label);
      assert.deepStrictEqual(reached.filter(isAddAppComponents), [], `${label}: no AddAppComponents reached the app, limited or not`);
      assert.deepStrictEqual(world.additions(), [], label);
      assertMembership(world, { views: [] });
    }, { defaultViewPinned: false });
  }
});

// ── A request is read ONCE: what reaches the service is what the limit read ─────────────────────────────────────────────────────────────────────────────
// The plugin's transport serializes the object it is given with JSON.stringify, which runs a `toJSON` — so an object that answers differently each time it is serialized would show the limit one request and put
// another on the wire, if the limit sent that object on instead of what it read. These make the SDK's request of the action such an object. Read as another app's request the first time (the SDK's whole list, for an
// app that is not the edit's), it is not the edit's to limit and goes on, as read: the transport is given that and never serializes the object again, so the SDK's own request, which it would have answered with the
// second time, is never sent. Read as the SDK's own the first time, it is cut like any other. (The fake service answers a request for an app it does not have as the service does: no such app, and no change.)
const OTHER_APP = '33333333-3333-4333-8333-333333333333';
const answersDifferently = (state, first, later) => ({ toJSON() { state.serializations += 1; return state.serializations === 1 ? first : later; } });
// How the SDK's request of the action is sent as `make(request)`: through a post, or through the raw method.
const SENT_AS = [
  ['a post', (make) => ({ change: (url, request) => [url, isAddAppComponents({ url }) ? make(request) : request] })],
  ['a raw post', (make) => ({ raw: (request) => make(request) })],
];

for (const [label, sentAs] of SENT_AS) {
  test(`REAL BUNDLE: ${label} of an object that serializes as another app's request the first time and as the SDK's own after is read once — what reaches the service is what the limit read, and nothing the maker took out is put back`, async () => {
    await inWorld(async ({ world }) => {
      const state = { serializations: 0 };
      let whole;
      const { pushed, reached, emitted } = await pinThrough(world, {
        pinned: [APP_VIEW_ID],
        ...sentAs((request) => { whole = request; return answersDifferently(state, { ...request, AppId: OTHER_APP }, request); }),
      });
      assert.strictEqual(pushed.saved, true, JSON.stringify(pushed));
      assert.strictEqual(emitted.length, 1, 'the SDK made its one request of the action');
      assert.strictEqual(state.serializations, 1, 'serialized once, by the limit — not again by the transport');
      assert.deepStrictEqual(reached.filter(isAddAppComponents).map((request) => request.body), [{ ...whole, AppId: OTHER_APP }], 'the request the limit read — the SDK\'s whole list, for another app — is the one that reached the service');
      assert.strictEqual((pushed.warnings || []).length, 1, JSON.stringify(pushed.warnings));
      assert.match(pushed.warnings[0], /one or more components were not pinned \(HTTP 404 .*Does Not Exist/, 'the service has no such app: the SDK says its pin was not made');
      assert.deepStrictEqual(world.additions(), [], 'nothing was added to the app');
      assertMembership(world, { views: [] });
    }, { defaultViewPinned: false });
  });

  test(`REAL BUNDLE: ${label} of an object that serializes as the SDK's own request the first time is cut like any other — and read once, so what it would serialize as after is never sent`, async () => {
    const other = { AppId: OTHER_APP, Components: [] };
    await inWorld(async ({ world }) => {
      const state = { serializations: 0 };
      const { pushed, reached } = await pinThrough(world, { pinned: [APP_VIEW_ID], ...sentAs((request) => answersDifferently(state, request, other)) });
      assert.strictEqual(pushed.saved, true, JSON.stringify(pushed));
      assert.strictEqual(state.serializations, 1);
      assert.deepStrictEqual(reached.filter(isAddAppComponents).map((request) => request.body), [{ AppId: APP_ID, Components: [viewRef(APP_VIEW_ID)] }], 'the one view the edit pins');
      assert.deepStrictEqual(pushed.warnings || [], []);
      assert.deepStrictEqual(world.added(), { tables: [], forms: [], views: [APP_VIEW_ID], charts: [] });
      assertMembership(world);
    }, { defaultViewPinned: false });
  });
}

// The bundled SDK's guarded pin (host/app-component-scope.js, THE SDK'S GUARDED PIN). On the strict fake of a whole environment, an app the build made — app and sitemap with tokens of their own, so the
// SDK's gate after the sitemap write finds the app token it holds — whose maker then took the table's forms and views out of it. The page backend pins the table's default view: the SDK then sends its
// pin as a change set (guard, action, echo), which the page's transport does not send; the bundle sends its plain action instead, limited to that view, as every earlier release did.
async function inBuiltApp(fn) {
  const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp());
  const spec = {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoPin', displayName: 'Contoso Pin', publisherPrefix: 'contoso' },
    app: { name: 'Pin' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    pages: [{ key: 'overview', name: 'Overview', purpose: 'A page.', dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: 'KitchenPage.tsx' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }, { page: 'overview', title: 'Overview' }] }] }] },
  };
  const made = await harness.build(spec);
  assert.strictEqual(made.result.ok, true, JSON.stringify(made.result));
  const appId = made.result.created.app;
  const members = org.rowsOf('appmodulecomponents');
  const removedForms = [...members.values()].filter((row) => row.data.componenttype === 60).map((row) => row.data.objectid);
  for (const [id, row] of [...members]) if ([26, 60].includes(row.data.componenttype)) members.delete(id);
  return fn({ org, harness, appId, removedForms });
}
const inApp = (org, type) => org.find('appmodulecomponents', (row) => row.componenttype === type).map((row) => String(row.objectid).toLowerCase());

test('REAL BUNDLE: the default view a page edit pins is added when the SDK would send its pin as a guarded change set — only that view, by the plain action, the app published once, the forms the maker took out left out', async () => {
  await inBuiltApp(async ({ org, harness, appId, removedForms }) => {
    assert.ok(removedForms.length > 0, 'the app had a Main form the maker took out');
    const genpage = makeGenpageSdk(org.origin, { httpClient: harness.client });
    try {
      const [wanted] = (await genpage.defaultViews(['contoso_project'])).views.map((view) => view.viewId);
      const mark = org.mark();
      const placed = await genpage.placeInApp(appId, { pages: [], dataSources: ['contoso_project'] });
      assert.deepStrictEqual(org.unexpected, []);
      assert.deepStrictEqual(inApp(org, 26), [wanted], 'the view is in the app');
      assert.deepStrictEqual(inApp(org, 60), [], 'no Main form the maker took out came back');
      assert.deepStrictEqual(org.writeCounts(mark), { 'PATCH sitemaps': 1, 'POST AddAppComponents': 1, 'POST PublishXml': 1 }, 'the sitemap, the one limited action and one publish — as before 2.20.6: no app-row write, no change set');
      const posted = org.writes(mark).filter((write) => /AddAppComponents/.test(write.path));
      assert.deepStrictEqual(posted.map((write) => [write.batched === true, write.body && write.body.Components]), [[false, [{ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: wanted }]]]);
      assert.deepStrictEqual([placed.pinnedViews, placed.warnings, placed.appEdited], [[wanted], [], true]);
    } finally {
      await genpage.dispose();
    }
  });
});

test('REAL BUNDLE: the same state reaches the SDK\'s guarded pin — through a transport no page edit limits, the bundle sends guard, action and echo in one change set', async () => {
  await inBuiltApp(async ({ org, harness, appId }) => {
    // A lent SDK keeps its lender's transport, so the edit through it is not limited (host/genpage-sdk.js `deps.sdk`).
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(tmp()), instanceUrl: org.origin, httpClient: harness.client });
    await sdk.initWorkspace();
    const genpage = makeGenpageSdk(org.origin, { sdk });
    try {
      const mark = org.mark();
      await genpage.placeInApp(appId, { pages: [], dataSources: ['contoso_project'] });
      const batched = org.writes(mark).filter((write) => write.batched).map((write) => `${write.method} ${write.path.split('?')[0].replace(/\(.*\)/, '()')}`);
      assert.deepStrictEqual(batched, ['PATCH /appmodules()', 'POST /AddAppComponents', 'PATCH /appmodules()'], 'the guarded change set the page edit above does not send');
    } finally {
      await genpage.dispose();
    }
  });
});
// The managed fence (host/managed-standalone-fence.js): a page edit that names an app writes and publishes it, which puts live the saved forms the app
// holds. While a build of the app's workspace left a managed change unproved (pending) or a publish of it sent and not confirmed (uncertain), each
// such entry is refused before anything is written — no navigation write, no AddAppComponents, no publish. An app folder with no store is unchanged
// (every test above).
const { seedManagedDebt } = require('../helpers/managed-debt.js');
const { applyWorkspaceOf } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');

function appFolderWithDebt(debt) {
  const appDir = tmp();
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify({ app: { uniqueName: 'contoso_edits' }, solution: { uniqueName: 'ContosoEdits' } }));
  const workspaceDir = applyWorkspaceOf({ appDir });
  fs.mkdirSync(workspaceDir, { recursive: true });
  seedManagedDebt({ workspaceDir, environment: INSTANCE, appUniqueName: 'contoso_edits', solutionUniqueName: 'ContosoEdits' }, { table: 'account', ...debt });
  return appDir;
}

for (const [debtName, debt] of [['an unproved change (pending)', {}], ['a publish sent and not confirmed (uncertain)', { uncertain: true }]]) {
  test(`managed fence: \`genpage.js add-to-app\` and \`remove-from-app\` are refused with nothing written while the app's build left ${debtName}`, async () => {
    await inWorld(async ({ app, world, makeBackend }) => {
      const appDir = appFolderWithDebt(debt);
      const xml = app.state.xml;
      const run = (argv) => genpageVerbs(argv, { appDir, makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
      for (const argv of [['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER], ['remove-from-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID]]) {
        const out = await run(argv);
        assert.deepStrictEqual([out.ok, out.code, out.outcome], [false, 'publication-withheld', 'nothing'], JSON.stringify(out));
      }
      assert.strictEqual(app.state.publishAttempts, 0, 'no publish of the app');
      assert.strictEqual(app.state.xml, xml, 'the navigation is as it was');
      assert.deepStrictEqual(world.additions(), [], 'no AddAppComponents');
    }, { defaultViewPinned: false });
  });
}

test('managed fence: an upload that names an app is refused with nothing written while the app\'s build left a managed change unproved', async () => {
  await inWorld(async ({ server, app, world, makeBackend }) => {
    const appDir = appFolderWithDebt({});
    const dir = tmp();
    const file = path.join(dir, 'page.tsx');
    fs.writeFileSync(file, SOURCE);
    const pages = server.state.projects.size;
    const out = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', appDir, '--code-file', file, '--name', 'Fresh page', '--data-sources', 'account', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], {
      makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }),
    });
    assert.deepStrictEqual([out.ok, out.code, out.outcome], [false, 'publication-withheld', 'nothing'], JSON.stringify(out));
    assert.strictEqual(server.state.projects.size, pages, 'no page was created');
    assert.strictEqual(server.requests.length, 0, 'nothing was sent at all');
    assert.strictEqual(app.state.publishAttempts, 0, 'no publish of the app');
    assert.deepStrictEqual(world.additions(), []);
  }, { defaultViewPinned: false });
});
// The fence that decides is read under the app's leases, not before them. Between the early read and the lease there is a window — the entry
// reads the app's unique name to key the lease by — in which a build of the same workspace can run and leave debt; the build then lets its
// lease go, and the entry takes it. Here that build runs inside the name read, under the real build lease, against a store that is absent at
// the start and against one that is present and clean. The edit must see the debt it left and refuse with nothing written.
const { withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { openStandaloneManagedFence } = require('../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js');

// A store file with no debt in it: an attempt that never started, retired through the store's own operation.
function cleanStore(args) {
  const store = openManagedBindings(args);
  const id = '11111111-2222-4333-8444-666666666666';
  const token = store.prepareAttempt({ family: 'view', key: 'account/clean', root: { kind: 'view', key: 'account/clean', id }, baseGeneration: null, expected: null, knownScopes: [{ type: 'table', table: 'account' }], declarationSha256: 'b'.repeat(64) });
  store.retireUnsentAttempt({ token, baseGeneration: null });
}

// The app folder of the app the world serves, named as the backend names it, and a backend factory whose name read lets a build in first.
async function interleavingApp(genpage, makeBackend, { storeAtStart }) {
  const unique = await genpage.appUniqueName(APP_ID);
  const appDir = tmp();
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify({ app: { uniqueName: unique }, solution: { uniqueName: 'ContosoEdits' } }));
  const workspaceDir = applyWorkspaceOf({ appDir });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const args = { workspaceDir, environment: INSTANCE, appUniqueName: unique, solutionUniqueName: 'ContosoEdits' };
  if (storeAtStart) cleanStore(args);
  assert.strictEqual(openStandaloneManagedFence({ environment: INSTANCE, appDir }).absent, !storeAtStart);
  let interleaved = 0;
  const factory = (...a) => {
    const backend = makeBackend(...a);
    const read = backend.appUniqueName.bind(backend);
    backend.appUniqueName = async (...x) => {
      const found = await read(...x);
      if (!interleaved++) await withAppBuildLease({ workspaceDir, appUniqueName: unique }, async () => { seedManagedDebt(args, { table: 'account' }); });
      return found;
    };
    return backend;
  };
  return { appDir, workspaceDir, unique, factory, interleaved: () => interleaved };
}

for (const storeAtStart of [false, true]) {
  const start = storeAtStart ? 'a clean store present at the start' : 'no store at the start';
  test(`managed fence under the lease: \`genpage.js add-to-app\` and \`remove-from-app\` refuse the debt a build left while the edit read the app's name (${start})`, async () => {
    for (const argv of [['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER], ['remove-from-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', APP_EXISTING_PAGE_ID]]) {
      await inWorld(async ({ app, world, genpage, makeBackend }) => {
        const w = await interleavingApp(genpage, makeBackend, { storeAtStart });
        const xml = app.state.xml;
        const out = await genpageMain(argv, { appDir: w.appDir, makeGenpageSdk: w.factory, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
        assert.strictEqual(w.interleaved(), 1, 'the build ran inside the name read');
        assert.deepStrictEqual([out.ok, out.code, out.outcome], [false, 'publication-withheld', 'nothing'], JSON.stringify(out));
        assert.strictEqual(app.state.publishAttempts, 0, 'no publish of the app');
        assert.strictEqual(app.state.xml, xml, 'the navigation is as it was');
        assert.deepStrictEqual(world.additions(), [], 'no AddAppComponents');
      }, { defaultViewPinned: false });
    }
  });

  test(`managed fence under the lease: an upload that names an app refuses the debt a build left while the upload read the app's name (${start})`, async () => {
    await inWorld(async ({ server, app, world, genpage, makeBackend }) => {
      const w = await interleavingApp(genpage, makeBackend, { storeAtStart });
      const dir = tmp();
      const file = path.join(dir, 'page.tsx');
      fs.writeFileSync(file, SOURCE);
      const pages = server.state.projects.size;
      const xml = app.state.xml;
      const out = await uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', w.appDir, '--code-file', file, '--name', 'Fresh page', '--data-sources', 'account', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], {
        appDir: w.appDir, makeGenpageSdk: w.factory, emit: (ok, payload) => ({ ok, ...payload }),
      });
      assert.strictEqual(w.interleaved(), 1, 'the build ran inside the name read');
      assert.deepStrictEqual([out.ok, out.code, out.outcome], [false, 'publication-withheld', 'nothing'], JSON.stringify(out));
      assert.strictEqual(server.state.projects.size, pages, 'no page was created');
      assert.strictEqual(app.state.publishAttempts, 0, 'no publish of the app');
      assert.strictEqual(app.state.xml, xml, 'the navigation is as it was');
      assert.deepStrictEqual(world.additions(), []);
    }, { defaultViewPinned: false });
  });
}

// The build lease is held for the whole edit, with the pages lease: a build's views and charts phases — which leave managed debt — run outside its
// pages lease, so the pages lease alone would not keep them out while the edit writes. A build of the app in the same workspace refuses the edit.
test('managed fence under the lease: a page edit is refused with nothing written while a build of the app holds its build lease', async () => {
  await inWorld(async ({ app, world, genpage, makeBackend }) => {
    const w = await interleavingApp(genpage, makeBackend, { storeAtStart: false });
    const xml = app.state.xml;
    const out = await withAppBuildLease({ workspaceDir: w.workspaceDir, appUniqueName: w.unique }, () => genpageMain(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER], {
      appDir: w.appDir, makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {},
    }));
    assert.deepStrictEqual([out.ok, out.code, out.outcome, out.appId], [false, 'build-locked', 'nothing', APP_ID], JSON.stringify(out));
    assert.strictEqual(app.state.publishAttempts, 0, 'no publish of the app');
    assert.strictEqual(app.state.xml, xml, 'the navigation is as it was');
    assert.deepStrictEqual(world.additions(), [], 'no AddAppComponents');
    const after = await genpageMain(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', OTHER], { appDir: w.appDir, makeGenpageSdk: makeBackend, emit: (ok, payload) => ({ ok, ...payload }), stderr: () => {} });
    assert.strictEqual(after.ok, true, `once the build is done the edit runs: ${JSON.stringify(after)}`);
  }, { defaultViewPinned: false });
});