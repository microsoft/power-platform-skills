'use strict'; // @test area=genpage layer=root kind=behaviour
// A page a create places in an app becomes an entry of that app's navigation, titled with the page's name. Run a second time without --page-id — the
// way an update is mistaken for a create — the same command made a second page and a second entry with the same title: two "Overview" entries, and
// nothing said. So a create that places its page reads the titles the app's saved navigation already holds, before it writes anything, and stops on
// one that is taken, naming the page that has it and the two ways on. These hold what that check costs and what it leaves alone, through the REAL
// vendored SDK: the stop sends no write at all, a create that goes through sends the writes it always sent, and a run that names a page (--page-id:
// an update, or the completion of a create that did not finish) asks exactly what it asked before.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
// A page create placed in an app keeps its record on this machine, under the config folder: this file's own, never the real home's.
require('../helpers/temp-dirs.js').ownConfigDir();
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { readMarker } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { FakeGenPageServer, INSTANCE, appTransport, APP_ID, APP_EXISTING_PAGE_ID } = require('../helpers/fake-genpage-server.js');

const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Stock</div>; }\n";
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const folders = [];
test.after(() => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true }); });
const tmp = () => { const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-name-')); folders.push(folder); return folder; };
// The app's pages lease is taken in a folder's .maker-workspace: this file's own, never the one the tests run in.
const LEASE_DIR = tmp();
const emit = (ok, payload) => ({ ok, ...payload });
const upload = (argv, deps) => uploadMain(argv, { appDir: LEASE_DIR, emit, ...deps });

// An app whose navigation names one page, titled "Existing" (helpers/fake-genpage-server.js appTransport), behind the real bundle. `trace` is every
// request the backend sent, in order, as `METHOD /route` with each id replaced by `#` and the query dropped: a `$batch` is one entry, as it is one request.
// `language` is the environment's base language, and its only one: the navigation's titles are then in it (1031: a German-only environment), as a placement writes them.
function environment(appOptions, language = 1033) {
  const server = new FakeGenPageServer();
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing' });
  const app = appTransport(server, appOptions);
  if (language !== 1033) {
    server.languages = { base: language, provisioned: [language], available: [language] };
    app.state.xml = app.state.xml.replace(/1033/g, String(language));
    app.state.publishedXml = app.state.xml;
  }
  const trace = [];
  const env = { server, app, trace, unavailable: null };
  const http = {};
  for (const [verb, send] of Object.entries(app.http)) {
    http[verb] = (url, ...rest) => {
      const line = `${verb.replace(/Raw$/, '').toUpperCase()} ${new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '').replace(GUID, '#')}`;
      trace.push(line);
      // `unavailable` is a pattern of the requests the service answers 503 to.
      if (env.unavailable && env.unavailable.test(line)) return Promise.resolve({ status: 503, headers: {}, body: { error: { message: 'unavailable' } } });
      return send(url, ...rest);
    };
  }
  env.makeBackend = () => makeGenpageSdk(INSTANCE, { httpClient: http });
  // What the environment holds: a run that wrote nothing leaves every part of it as it was.
  env.held = () => ({ xml: app.state.xml, publishedXml: app.state.publishedXml, appWrites: app.state.writes.length, publishes: app.state.publishAttempts, pages: server.state.projects.size, pageWrites: server.writes().length });
  env.writes = () => trace.filter((line) => !line.startsWith('GET '));
  return env;
}
function codeFile() {
  const file = path.join(tmp(), 'page.tsx');
  fs.writeFileSync(file, SOURCE);
  return file;
}
const createArgs = (file, name, extra = []) => ['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, ...(name === undefined ? [] : ['--name', name]), '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap', ...extra];

// The writes of a create that places its page, as they were before the check existed (recorded then): the page's change set, its publish, the
// navigation and the app's publish. The check may add reads before them, and nothing else.
const CREATE_AND_PLACE_WRITES = ['POST /$batch', 'POST /PublishXml', 'PATCH /sitemaps(#)', 'POST /PublishXml'];

for (const name of ['Existing', 'EXISTING', '  existing ']) {
  test(`REAL BUNDLE: a create placed in an app whose navigation already has a page titled like ${JSON.stringify(name)} is refused, and not one write is sent`, async () => {
    const env = environment();
    const file = codeFile();
    const before = env.held();
    const out = await upload(createArgs(file, name), { makeGenpageSdk: env.makeBackend });
    assert.strictEqual(out.ok, false, JSON.stringify(out));
    assert.strictEqual(out.code, 'page-name-taken');
    assert.strictEqual(out.outcome, 'nothing');
    assert.strictEqual(out.appId, APP_ID);
    assert.strictEqual(out.existingPageId, APP_EXISTING_PAGE_ID, 'the page that has the title is named, so the update can be run');
    assert.ok(!('pageId' in out), 'no page id of its own: a failure that carries one says a page was written');
    assert.match(out.error, /nothing was written: app 22222222-2222-4222-8222-222222222222's navigation already has a page titled "Existing" \(page 55555555-5555-4555-8555-555555555555\)/);
    assert.match(out.error, /To change that page, run this upload as an update of it: add --page-id 55555555-5555-4555-8555-555555555555 and drop --add-to-sitemap\. To add a second page, give it another name \(--name-file\)\.$/);
    assert.deepStrictEqual(env.writes(), [], 'every request the refused create sent is a read');
    assert.deepStrictEqual(env.held(), before, 'no page, no navigation entry, no publish');
    assert.strictEqual(readMarker(file), null, 'and no base marker: there is no page to record');
  });
}

// The titles are read in the environment's BASE language, which is the one a placement writes them in. Read in the SDK's default (1033), every entry of a
// German-only environment has no title at all, and no name is ever taken.
test('REAL BUNDLE: in an environment whose only language is German, a name the navigation has in German is refused, and not one write is sent', async () => {
  const env = environment(undefined, 1031);
  assert.match(env.app.state.xml, /LCID="1031" Title="Existing"/, 'the entry is titled in 1031 and in no other language');
  const file = codeFile();
  const before = env.held();
  const out = await upload(createArgs(file, 'Existing'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.ok, false, JSON.stringify(out));
  assert.strictEqual(out.code, 'page-name-taken');
  assert.strictEqual(out.existingPageId, APP_EXISTING_PAGE_ID);
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before);
  assert.strictEqual(readMarker(file), null);
});

test('REAL BUNDLE: the same create run twice in a German-only environment makes one page — the second run is refused for the title the first wrote', async () => {
  const env = environment(undefined, 1031);
  const first = await upload(createArgs(codeFile(), 'Lager'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  assert.match(env.app.state.publishedXml, /LCID="1031" Title="Lager"/, 'the first run titled its entry in the base language');
  assert.deepStrictEqual(env.writes(), CREATE_AND_PLACE_WRITES, 'with the writes a placed create always sent');
  const before = env.held();
  env.trace.length = 0;
  const second = await upload(createArgs(codeFile(), 'Lager'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(second.code, 'page-name-taken', JSON.stringify(second));
  assert.strictEqual(second.existingPageId, first.pageId);
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before, 'still one page of this upload');
});

test('REAL BUNDLE: a base language that cannot be read stops the create before anything is written — the titles cannot be read in it', async () => {
  const env = environment(undefined, 1031);
  const file = codeFile();
  const before = env.held();
  env.unavailable = /^GET \/organizations\b/;
  const out = await upload(createArgs(file, 'Lager'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.ok, false, JSON.stringify(out));
  assert.strictEqual(out.code, 'page-names-unreadable');
  assert.strictEqual(out.outcome, 'nothing');
  assert.match(out.error, /nothing was written: the environment's base language, which the titles of the pages in app 22222222-2222-4222-8222-222222222222's navigation are read in to check the new page's name against them, could not be read \(/);
  assert.match(out.error, /Run the same command again once it can be read\.$/);
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before);
  assert.strictEqual(readMarker(file), null);
});

test('REAL BUNDLE: a page created with no name is titled "Generative page", so a create that gives none is refused in an app that already has that entry', async () => {
  const env = environment();
  env.app.state.xml = env.app.state.xml.replace('Title="Existing"', 'Title="Generative page"');
  env.app.state.publishedXml = env.app.state.xml;
  const before = env.held();
  const out = await upload(createArgs(codeFile(), undefined), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.code, 'page-name-taken', JSON.stringify(out));
  assert.match(out.error, /already has a page titled "Generative page"/);
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before);
});

test('REAL BUNDLE: a create whose title the app does not have goes through with the writes it always sent — the check is one read of the saved navigation, before the first write', async () => {
  const env = environment();
  const file = codeFile();
  const out = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.addedToSitemap, true);
  assert.deepStrictEqual(env.writes(), CREATE_AND_PLACE_WRITES);
  const firstWrite = env.trace.findIndex((line) => !line.startsWith('GET '));
  assert.ok(env.trace.slice(0, firstWrite).some((line) => /^GET \/sitemaps\b.*RetrieveUnpublished/.test(line)), `the saved navigation is read before anything is written: ${env.trace.slice(0, firstWrite).join(' | ')}`);
  assert.strictEqual(env.server.state.projects.size, 2, 'one page was made');
  assert.ok(env.app.state.publishedXml.includes('Title="Stock"'), 'and its entry is in the navigation that runs');
});

test('REAL BUNDLE: a navigation that cannot be read stops the create before anything is written — the placement would have failed after the page was made', async () => {
  const env = environment();
  const file = codeFile();
  const before = env.held();
  env.unavailable = /^GET \/sitemaps\b/;
  const out = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.ok, false, JSON.stringify(out));
  assert.strictEqual(out.outcome, 'nothing');
  assert.strictEqual(out.code, 'page-names-unreadable');
  assert.strictEqual(out.appId, APP_ID);
  assert.match(out.error, /nothing was written: the titles of the pages in app 22222222-2222-4222-8222-222222222222's navigation, which the new page's name is checked against, could not be read \(could not read the navigation of app /);
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before, 'no page was made');
  assert.strictEqual(readMarker(file), null);
});

// What an update of a page sends — its writes in order, and how many times it reads each route — as it was before the check existed (recorded then).
// The page takes the title another entry of the app has, which a create would be refused for: an update names its page, and is not asked.
const UPDATE_REQUESTS = {
  writes: ['POST /$batch', 'POST /PublishXml'],
  reads: {
    '/agentconversationmessages': 4,
    '/appmodulecomponents': 2,
    '/appmodules(#)': 1,
    '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()': 4,
    '/sitemaps(#)': 1,
    '/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()': 1,
    '/uxagentprojectfiles': 9,
    '/uxagentprojectfiles(#)/filecontent/$value': 22,
    '/uxagentprojects(#)': 9,
  },
};
// How many times each route was read.
const readsOf = (trace) => { const counts = {}; for (const line of trace) if (line.startsWith('GET ')) counts[line.slice(4)] = (counts[line.slice(4)] || 0) + 1; return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1))); };

test('REAL BUNDLE: an update (--page-id) asks and writes exactly what it did — the name is not checked, even when another entry of the app has it', async () => {
  const env = environment();
  const file = codeFile();
  const made = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(made.ok, true, JSON.stringify(made));
  fs.writeFileSync(file, SOURCE.replace('Stock', 'Stock levels'));
  env.trace.length = 0;
  const out = await upload(['--env', INSTANCE, '--app-id', APP_ID, '--code-file', file, '--page-id', made.pageId, '--name', 'Existing', '--prompt', 'rename'], { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(out.ok, true, JSON.stringify(out));
  assert.strictEqual(out.updated, true);
  assert.deepStrictEqual({ writes: env.writes(), reads: readsOf(env.trace) }, UPDATE_REQUESTS);
});

test('REAL BUNDLE: the run that completes a create (--page-id added) is not stopped by the entry its own first run saved under the same title', async () => {
  const env = environment({ publishFailures: 1 });
  const file = codeFile();
  const first = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(first.ok, false, JSON.stringify(first));
  assert.match(first.error, /it is placed in app .*'s saved navigation, but the app's publish is owed: /);
  assert.ok(env.app.state.xml.includes('Title="Stock"'), 'the saved navigation holds the title now');
  const second = await upload(createArgs(file, 'Stock', ['--page-id', first.pageId]), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(second.ok, true, JSON.stringify(second));
  assert.strictEqual(second.pageId, first.pageId);
  assert.strictEqual(env.server.state.projects.size, 2, 'still one page of this upload');
  assert.strictEqual(readMarker(file).unfinished, undefined, 'finished');
});

test('REAL BUNDLE: the same create run again WITHOUT --page-id after its placement was saved is refused, and told to complete its own page — not to drop the placement', async () => {
  const env = environment({ publishFailures: 1 });
  const file = codeFile();
  const first = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(first.ok, false, JSON.stringify(first));
  assert.strictEqual(readMarker(file).unfinished, 'place');
  const before = env.held();
  env.trace.length = 0;
  const again = await upload(createArgs(file, 'Stock'), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(again.code, 'page-name-taken', JSON.stringify(again));
  assert.strictEqual(again.existingPageId, first.pageId);
  assert.match(again.error, new RegExp(`already has a page titled "Stock" \\(page ${first.pageId}\\), and this create would add a second page under the same title\\. This upload created that page and did not finish it: run the same command again with --page-id ${first.pageId} added and nothing else changed\\.$`));
  assert.deepStrictEqual(env.writes(), []);
  assert.deepStrictEqual(env.held(), before, 'no second page');
  assert.strictEqual(readMarker(file).unfinished, 'place', 'the marker still says what is left');
  // The advice, as given.
  const done = await upload(createArgs(file, 'Stock', ['--page-id', first.pageId]), { makeGenpageSdk: env.makeBackend });
  assert.strictEqual(done.ok, true, JSON.stringify(done));
  assert.strictEqual(env.server.state.projects.size, 2, 'one page of this upload, and the one that was there');
});

// The stand-in backend (helpers/fake-genpage.js) counts calls: the navigation is read for a create that places its page, and for nothing else.
const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const TAKEN = '9f1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d';
const standIn = () => fakeGenpage({
  pages: [{ pageId: TAKEN, name: 'Overview', source: SOURCE }],
  appPages: { [APP]: [{ pageId: TAKEN, name: 'Overview' }] },
});

test('a create that places no page — no app, or an app and no --add-to-sitemap — never reads the navigation, and is created whatever its name', async () => {
  for (const flags of [[], ['--app-id', APP]]) {
    const genpage = standIn();
    const out = await upload(['--env', ENV, ...flags, '--code-file', codeFile(), '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm'], { makeGenpageSdk: () => genpage });
    assert.strictEqual(out.ok, true, `${flags.join(' ')}: ${JSON.stringify(out)}`);
    assert.strictEqual(genpage.of('enumeratePages').length, 0, `${flags.join(' ') || 'no app'}: the navigation is not read`);
    assert.strictEqual(genpage.of('create').length, 1);
  }
});

test('the refused create asks the backend for the saved navigation once, and for nothing that writes', async () => {
  const genpage = standIn();
  const out = await upload(['--env', ENV, '--app-id', APP, '--code-file', codeFile(), '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], { makeGenpageSdk: () => genpage });
  assert.strictEqual(out.code, 'page-name-taken', JSON.stringify(out));
  assert.deepStrictEqual(genpage.of('enumeratePages').map((call) => call.args), [[APP, { includeUnpublished: true, languageCode: 1033 }]], 'the SAVED navigation — what the designer holds, an unpublished entry included — in the base language the stand-in answers');
  for (const method of ['create', 'update', 'placeInApp', 'addToSolution']) assert.strictEqual(genpage.of(method).length, 0, `${method} was not called`);
});

test('a name refusal is reported as an input that was refused, not as a deploy that failed: nothing was sent', async () => {
  const reports = [];
  const out = await upload(['--env', ENV, '--app-id', APP, '--code-file', codeFile(), '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', '--add-to-sitemap'], { makeGenpageSdk: () => standIn(), reportCompletion: (report) => { reports.push(report); } });
  assert.strictEqual(out.code, 'page-name-taken', JSON.stringify(out));
  assert.deepStrictEqual(reports.map((r) => [r.outcome, r.errorClass]), [['failure', 'invalid-input']]);
});

test('genpage SKILL.md: the deploy phase says what a create refused for its name answers, and the two ways on', () => {
  const skill = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'genpage', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(skill, /\*\*A name the app already has\.\*\* A create with `--add-to-sitemap` is refused, nothing written, with `"code": "page-name-taken"` when the app's navigation already has a page with that title; `existingPageId` is that page\. Do what the message says: to change that page, switch to the edit flow for it; for a second page, ask the user for another name and rewrite `page-name\.txt`\./);
  assert.match(skill, /`"code": "page-names-unreadable"` means that check could not read the app's navigation or the environment's base language: nothing was written\. Run the same command again; never drop `--add-to-sitemap` to get past it\./);
});
