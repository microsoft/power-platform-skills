'use strict'; // @test area=genpage layer=root kind=behaviour
// THE RULE of engine/features/app/finishing-page.js, held over every publish of the page code. "Publishing again" is a run that has nothing new to write: only that run reads
// the published copy first, stops when it cannot tell, and publishes only what is missing. A run that has something new to write is an ordinary one.
// A publish puts live whatever is saved by then, another maker's unrelated draft included.
// The first test names every place the page code publishes from, so a new one has to be put on a list here; the others run each rerun over the real SDK and the stateful
// tables, three times: what is published lacks the change (published once), holds it already (not published), and cannot be read (nothing sent, and the run says so).
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { isDeepStrictEqual } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir, ownConfigDir } = require('../helpers/temp-dirs.js');
const { RELEASES, requireRelease, skipWithoutRelease } = require('../helpers/downgrade-release.js');
const { contentMarks, settingsMarks, SETTINGS } = require('../../../../../../plugins/model-apps/engine/state/page-content-marks.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { readMarker, writeMarker, pageHash } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
const baseMain = require('../../../../../../plugins/model-apps/scripts/genpage-base.js').main;
const commandMain = require('../../../../../../plugins/model-apps/scripts/genpage.js').main;
const { FakeGenPageServer, INSTANCE, appTransport, ACCOUNT_TABLE, APP_ID, APP_EXISTING_PAGE_ID } = require('../helpers/fake-genpage-server.js');

ownConfigDir();
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Stock</div>; }\n";
const TURN = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const DRAFT = 'd0d0d0d0-1111-4111-8111-d0d0d0d0d0d0'; // the page of the entry another maker saved in the app and did not publish

// Where the page code publishes from, by the function of the page backend that makes the publish. Each line says whose publish is which: `first`, of what the call has just
// written; `again`, the reruns below that meet it; `build`, a build's own, which publishes what its spec says from the content it compared and its record of what it published
// (build/writer/pages-deployment.js), and whose requests this rule leaves as they were.
const PUBLISHES = {
  create: { first: 'a create whose page this call sent', again: ['page: a create under a turn, run again'], build: 'a create a build resumes' },
  update: { first: 'an update that wrote', again: ['page: the upload that finishes a create', 'page: an update whose publish failed, run again', 'page: an update under a turn, run again'], build: 'an unchanged page with no record of its publish' },
  placeInApp: { first: 'a placement or a pin this call saved', again: ['app: the upload that finishes a placement', 'app: a placement under a turn, run again', 'app: add-to-app, run again', 'app: add-to-app --views-only, run again'], build: 'the default views of its pages\' tables' },
  removeFromApp: { first: 'a removal this call saved', again: ['app: remove-from-app, run again'] },
};

test('every publish of the page code is on the list', () => {
  const read = (file) => fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8').split(/\r?\n/);
  const sites = {};
  let fn = null;
  for (const line of read('engine/features/app/genpage-backend.js')) {
    const method = /^ {6}(?:async )?(\w+)\([^)]*\) \{$/.exec(line);
    if (method) fn = method[1];
    if (/\bpublish\(sdk, /.test(line) && !/function publish\(/.test(line)) sites[fn] = (sites[fn] || 0) + 1;
  }
  assert.deepStrictEqual(sites, { create: 1, update: 2, placeInApp: 1, removeFromApp: 1 });
  assert.deepStrictEqual(Object.keys(sites), Object.keys(PUBLISHES));
  // Nothing else of the page code publishes: the one other send of the SDK's publish is `publish` itself.
  const files = ['engine/features/pages', 'scripts/host', 'scripts', 'engine/features/app'].flatMap((dir) => fs.readdirSync(path.join(PLUGIN_ROOT, dir)).filter((name) => /^(?:gen)?page.*\.js$|^unpublished-views\.js$|^finishing-page\.js$/.test(name)).map((name) => `${dir}/${name}`));
  assert.ok(files.length > 20, files.join(' '));
  const sends = files.flatMap((file) => read(file).filter((line) => !/^\s*(?:\/\/|\*)/.test(line) && /publishArtifacts?\(|\/PublishXml|PublishAllXml|publishAppComponents\(/.test(line)).map((line) => `${file}: ${line.trim()}`));
  assert.deepStrictEqual(sends, ['engine/features/app/genpage-backend.js: const outcome = await (through ? through(() => sdk.publishArtifact(type, id, options)) : sdk.publishArtifact(type, id, options));']);
  assert.deepStrictEqual(Object.values(PUBLISHES).flatMap((p) => p.again).sort(), RERUNS.map((r) => r.name).sort(), 'each rerun on the list is run below');
});

// The app, its pages and the tables. `fault`: { at: 'page' | 'app', applied }, the publish answered 504, carried out or not. `unread`: a test of (route, plain) for the
// reads answered 403; `plain` is a read of the published layer (no MSCRM.IncludeUnpublished). `reads`: every GET, `sent`: every other request.
// A fault's `status` is another answer than 504, `then` runs once it is answered, and one that is `strand`ed arrives when `env.land()` is called. `onRead(route)` runs just before a GET is answered.
// `instead(url)`: the body a GET is answered with in place of the server's own, or nothing.
function world() {
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  server.seedPage(APP_EXISTING_PAGE_ID, { name: 'Existing' });
  server.publishProject(server.state, APP_EXISTING_PAGE_ID);
  const app = appTransport(server);
  const env = { server, app, fault: null, unread: null, sent: [], reads: [], prompt: 'p', dir: makeTempDir('republish-app-') };
  const http = {};
  for (const [verb, send] of Object.entries(app.http)) {
    http[verb] = async (url, ...rest) => {
      const route = new URL(url).pathname.replace(/^\/api\/data\/v[0-9.]+/, '');
      if (verb === 'get') {
        if (env.onRead) env.onRead(route);
        const plain = !Object.keys((rest[0] && rest[0].headers) || {}).some((name) => name.toLowerCase() === 'mscrm.includeunpublished');
        env.reads.push(`${plain ? 'published' : 'saved'} ${decodeURIComponent(url)}`);
        const instead = env.instead && env.instead(decodeURIComponent(url));
        if (instead) return { status: 200, headers: {}, body: instead };
        if (env.absent && env.absent(route)) return { status: 404, headers: {}, body: { error: { message: 'not found' } } };
        return env.unread && env.unread(route, plain, decodeURIComponent(url)) ? { status: 403, headers: {}, body: { error: { message: 'read denied' } } } : send(url, ...rest);
      }
      const what = route === '/PublishXml' ? (/<appmodules>/.test(rest[0].ParameterXml) ? 'publish app' : 'publish page') : `${verb} ${route.replace(/\(.*/, '')}`;
      env.sent.push(what);
      if (env.fault && (what === `publish ${env.fault.at}` || what.endsWith(env.fault.at))) {
        const { applied, refused, status, headers, body, then, strand } = env.fault;
        env.fault = null;
        if (refused) return { status: 403, headers: {}, body: { error: { message: 'write denied' } } };
        if (applied) await send(url, ...rest);
        if (strand) env.land = () => send(url, ...rest);
        if (then) then(env);
        return { status: status || 504, headers: headers || {}, body: body || { error: { message: 'gateway timeout' } } };
      }
      return send(url, ...rest);
    };
  }
  const deps = { emit: (ok, payload) => ({ ok, ...payload }), reportCompletion: async () => {}, stderr: () => {}, makeGenpageSdk: (e, d) => makeGenpageSdk(INSTANCE, { ...d, httpClient: http, sleep: async () => {}, random: () => 0 }) };
  const file = path.join(makeTempDir('republish-'), 'page.tsx');
  fs.writeFileSync(file, SOURCE);
  env.file = file;
  env.http = http;
  env.deps = deps;
  env.upload = (...extra) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', file, '--name', 'Overview', '--prompt', env.prompt, '--agent-message', 'm', ...extra], deps);
  env.command = (verb, page, ...extra) => commandMain([verb, '--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--page-id', page, ...extra], deps);
  env.edit = (text = 'Stock, edited') => { fs.writeFileSync(file, SOURCE.replace('Stock', text)); return env; };
  env.page = () => [...server.state.projects.keys()].find((id) => id !== APP_EXISTING_PAGE_ID);
  return env;
}

const unreadPage = (route, plain) => plain && /^\/uxagentprojectfiles\(/.test(route);
const unreadNavigation = (route) => /^\/sitemaps/.test(route) && !/RetrieveUnpublished/.test(route);
const unreadViews = (route, plain, url) => route === '/appmodules' && /[?&]\$top=2(?:&|$)/.test(url); // the published row, whose key names the published components
const ok = (out) => { assert.strictEqual(out.ok, true, JSON.stringify(out)); return out; };
const failed = (out) => { assert.strictEqual(out.ok, false, JSON.stringify(out)); return out; };

// Each: what the earlier run was (`before`, its publish answered 504) and the run that comes after it (`again`).
const PLACED = ['--add-to-sitemap'];
// The base marker without what the failed publish left in it: the turn's own record is what says that the run is a retry.
const forgetOwed = (e) => { const { publishOwed, sent, ...marker } = readMarker(e.file); assert.ok(publishOwed && sent); writeMarker(e.file, marker); };
const RERUNS = [
  { name: 'page: the upload that finishes a create', at: 'page', before: (e) => e.upload(...PLACED), again: (e) => e.upload(...PLACED, '--page-id', e.page()) },
  { name: 'page: a create under a turn, run again', at: 'page', before: (e) => e.upload(...PLACED, '--turn-id', TURN), again: (e) => e.upload(...PLACED, '--turn-id', TURN) },
  { name: 'page: an update whose publish failed, run again', at: 'page', first: (e) => e.upload(...PLACED), before: (e) => e.edit().upload('--page-id', e.page()), again: (e) => e.upload('--page-id', e.page()) },
  { name: 'page: an update under a turn, run again', at: 'page', first: (e) => e.upload(...PLACED), before: (e) => e.edit().upload('--page-id', e.page(), '--turn-id', TURN), again: (e) => { forgetOwed(e); return e.upload('--page-id', e.page(), '--turn-id', TURN); } },
  { name: 'app: the upload that finishes a placement', at: 'app', before: (e) => e.upload(...PLACED), again: (e) => e.upload(...PLACED, '--page-id', e.page()) },
  { name: 'app: a placement under a turn, run again', at: 'app', before: (e) => e.upload(...PLACED, '--turn-id', TURN), again: (e) => e.upload(...PLACED, '--turn-id', TURN) },
  { name: 'app: add-to-app, run again', at: 'app', first: (e) => e.upload(), before: (e) => e.command('add-to-app', e.page()), again: (e) => e.command('add-to-app', e.page()) },
  { name: 'app: add-to-app --views-only, run again', at: 'app', views: true, first: (e) => e.uploadBare('--data-sources', 'account'), before: (e) => e.command('add-to-app', e.page(), '--views-only'), again: (e) => e.command('add-to-app', e.page(), '--views-only') },
  { name: 'app: remove-from-app, run again', at: 'app', first: (e) => e.upload(...PLACED), before: (e) => e.command('remove-from-app', e.page()), again: (e) => e.command('remove-from-app', e.page()) },
];

for (const rerun of RERUNS) {
  for (const published of ['lacks it', 'holds it', 'cannot be read']) {
    // Off, for each (the rule left out of that call): a second publish, which puts the other maker's draft live, or one sent without the published copy having been read.
    test(`${rerun.name}: what is published ${published}`, async () => {
      const env = world();
      env.uploadBare = (...extra) => uploadMain(['--env', INSTANCE, '--code-file', env.file, '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', ...extra], { emit: (o, p) => ({ ok: o, ...p }), reportCompletion: async () => {}, makeGenpageSdk: (e, d) => makeGenpageSdk(INSTANCE, { ...d, httpClient: env.app.http }) });
      if (rerun.first) ok(await rerun.first(env));
      env.fault = { at: rerun.at, applied: published !== 'lacks it' };
      const before = failed(await rerun.before(env));
      // The run whose publish got no answer says that it may have been carried out, never that what runs is still as it was.
      // Off (mayHaveApplied always false): an app's row says that its publish failed, and a removal that the page still shows, also when it is gone.
      assert.match(before.error, /HTTP 504 .*(?:so it may have taken effect: whether the page is live is not known|that publish may still take effect)/);
      assert.strictEqual(before.code, rerun.at === 'app' ? 'publish-owed' : undefined, JSON.stringify(before));
      if (rerun.name.includes('remove')) assert.match(before.error, /so it is not known whether the page still shows in the app that runs\..*run the same command again: it reads the published navigation first, and publishes the app only when that still names the page/);
      assert.strictEqual(env.fault, null, 'the publish was answered 504');
      const page = env.page();
      // Another maker's unrelated change of the app, saved and not published since.
      env.app.state.xml = env.app.state.xml.replace('</Group>', `<SubArea Id="s_draft" GenPageId="${DRAFT}"><Titles><Title LCID="1033" Title="Draft"/></Titles></SubArea></Group>`);
      env.server.seedPage(DRAFT, { name: 'Draft' });
      env.page = () => page;
      if (published === 'cannot be read') env.unread = rerun.at === 'page' ? unreadPage : rerun.views ? unreadViews : unreadNavigation;
      env.sent = [];
      const out = await rerun.again(env);
      const publishes = env.sent.filter((what) => what === `publish ${rerun.at}`).length;
      if (published === 'cannot be read') {
        failed(out);
        assert.ok(['publish-owed', 'GENPAGE_APP_UNREADABLE'].includes(out.code), JSON.stringify(out));
        assert.match(out.error, /could not (?:be )?read .*Nothing was changed.*[Rr]un the same command again/);
        assert.deepStrictEqual(env.sent, [], 'nothing was sent');
        // Read again, it is settled: what is published holds it.
        env.unread = null;
        ok(await (rerun.name.includes('update under a turn') ? env.upload('--page-id', page, '--turn-id', TURN) : rerun.again(env)));
        assert.strictEqual(env.sent.filter((what) => what === `publish ${rerun.at}`).length, 0, 'and then nothing is published either');
      } else {
        ok(out);
        assert.strictEqual(publishes, published === 'holds it' ? 0 : 1, env.sent.join(', '));
      }
      if (rerun.at === 'app' && published !== 'lacks it') assert.ok(!env.app.state.publishedXml.includes(DRAFT), 'the other maker\'s draft is not live');
      // The page is where the command wanted it, live.
      if (rerun.at === 'page') assert.strictEqual(Buffer.from(env.server.publishedPages.get(page).files.find((row) => row.filename === 'src/pages/page.tsx').content).toString(), fs.readFileSync(env.file, 'utf8'));
      else if (rerun.views) assert.strictEqual(env.app.state.publishedViews, null);
      else assert.strictEqual(env.app.state.publishedXml.includes(page), !rerun.name.includes('remove'));
    });
  }
}
// The same reruns over a page another maker changed since. Off (changedSinceSent left out of that call): their change is written over or, for what the update does not plan -
// the compiled output - published unseen. An update that repeats an applied turn with no marker is not held to the compiled output alone: nothing it can read keeps that hash.
const configOf = (env, page) => JSON.parse(env.server.rowText(page, 'config.json'));
const setConfig = (env, page, change) => env.server.otherWorkspaceDraft(page, 'config.json', JSON.stringify({ ...configOf(env, page), ...change }));
const CHANGES = {
  'a table they removed': { make: (env, page) => setConfig(env, page, { dataSources: [] }), held: (env, page) => configOf(env, page).dataSources, said: 'data sources' },
  'the model they set': { make: (env, page) => setConfig(env, page, { model: 'their-model' }), held: (env, page) => configOf(env, page).model, said: 'model' },
  'the compiled output alone': { make: (env, page) => env.server.otherWorkspaceDraft(page, 'src/pages/page.compiled', env.server.rowText(page, 'src/pages/page.compiled').replace('Stock', 'Theirs')), held: (env, page) => env.server.rowText(page, 'src/pages/page.compiled'), said: 'compiled output', runtime: true },
  // Off (`recompile` only when nothing else differs): the model is put back, and their compiled output is what is published.
  'the model and the compiled output': { make: (env, page) => { CHANGES['the model they set'].make(env, page); CHANGES['the compiled output alone'].make(env, page); }, held: (env, page) => env.server.rowText(page, 'src/pages/page.compiled'), said: 'model, compiled output', runtime: true, fields: true },
};
// Every file of the page as it is saved and as it is published.
const layersOf = (env, page) => [env.server.filesOf(page), (env.server.publishedPages.get(page) || { files: [] }).files].map((files) => Object.fromEntries(files.map((row) => [row.filename, Buffer.from(row.content).toString()])));
// A command a message prints, as a shell hands it on: words apart, and what is in single quotes one word.
const commandIn = (message, verb) => {
  const found = new RegExp(`node scripts/genpage\\.js ${verb}((?: (?:'[^']*'|[\\w./:-]*[\\w/-]))+)`).exec(message);
  assert.ok(found, message);
  return [...found[1].matchAll(/'([^']*)'|(\S+)/g)].map(([, quoted, bare]) => (quoted === undefined ? bare : quoted));
};
const TABLE = ['--data-sources', 'account', '--model', 'our-model'];
const WRITERS = [
  { name: 'the upload that finishes a create', at: 'page', before: (e) => e.upload(...PLACED, ...TABLE), again: (e, ...x) => e.upload(...PLACED, ...TABLE, '--page-id', e.page(), ...x) },
  { name: 'the upload that finishes a placement', at: 'app', before: (e) => e.upload(...PLACED, ...TABLE), again: (e, ...x) => e.upload(...PLACED, ...TABLE, '--page-id', e.page(), ...x) },
  { name: 'a create under a turn', at: 'app', turn: true, before: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN), again: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN), replace: (e, ...x) => e.upload(...PLACED, ...TABLE, '--page-id', e.page(), ...x) },
  { name: 'a create under a turn, with --page-id', at: 'page', turn: true, before: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN), again: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN, '--page-id', e.page()), replace: (e, ...x) => e.upload(...PLACED, ...TABLE, '--page-id', e.page(), ...x) },
  // Off (the marks compared only when there is nothing to write): the older model, or the tables, are written over theirs and published. What it does not write is not named.
  { name: 'an update whose publish failed', at: 'page', update: true, says: (c) => c.said.replace(', compiled output', ''), first: (e) => e.upload(...PLACED, ...TABLE), before: (e) => e.edit().upload('--page-id', e.page(), ...TABLE), again: (e, ...x) => e.upload('--page-id', e.page(), ...TABLE, ...x) },
  // Off (turnHeldIn in update): the turn, which the page's conversation holds already, writes its fields over theirs.
  { name: 'an update that was applied, under its turn', turn: true, update: true, applied: true, takes: (c) => !c.runtime, first: (e) => e.upload(...PLACED, ...TABLE), before: (e) => e.edit().upload('--page-id', e.page(), ...TABLE, '--turn-id', TURN), again: (e) => e.upload('--page-id', e.page(), ...TABLE, '--turn-id', TURN), replace: (e, ...x) => e.upload('--page-id', e.page(), ...TABLE, ...x) },
];
for (const writer of WRITERS) {
  for (const [what, change] of Object.entries(CHANGES).filter(([, c]) => !writer.takes || writer.takes(c))) {
    test(`${writer.name}, run again over ${what}: it stops with nothing sent, and each way it prints finishes the page`, async () => {
      for (const way of ['keep', 'replace']) {
        const env = world();
        if (writer.first) ok(await writer.first(env));
        if (!writer.applied) env.fault = { at: writer.at, applied: false };
        (writer.applied ? ok : failed)(await writer.before(env));
        const page = env.page();
        const compiled = env.server.rowText(page, 'src/pages/page.compiled');
        change.make(env, page);
        const theirs = change.held(env, page);
        const layers = layersOf(env, page);
        env.sent = [];
        const out = failed(await writer.again(env));
        assert.deepStrictEqual([out.code, out.outcome, env.sent], ['deployed-changed', 'nothing', []], JSON.stringify(out));
        assert.deepStrictEqual(layersOf(env, page), layers, 'what is saved and what is published are as they were');
        assert.ok(out.error.includes(`it does not hold the ${(writer.says || ((c) => c.said))(change)} that run sent`), out.error);
        if (way === 'keep') {
          assert.match(out.error, new RegExp(`To keep that change, review it and publish page ${page} in Maker`));
          env.server.otherWorkspacePublishes(page);
          if (!writer.update) ok(await commandMain(['add-to-app', ...commandIn(out.error, 'add-to-app')], env.deps));
          assert.deepStrictEqual(change.held(env, page), theirs, 'their change is live');
        } else {
          assert.match(out.error, new RegExp(` run this same command again with ${writer.turn && !writer.update && !writer.name.includes('--page-id') ? `--page-id ${page} and ` : ''}--overwrite-deployed added${writer.turn ? ' and --turn-id left out' : ''} `));
          ok(await (writer.replace || writer.again)(env, '--overwrite-deployed'));
          assert.notDeepStrictEqual(change.held(env, page), theirs, 'this command\u2019s value is back');
          if (change.runtime) assert.strictEqual(change.held(env, page), compiled, 'and it is what this command compiles to');
        }
        assert.ok(env.app.state.publishedXml.includes(page), `${way}: the page is in the app that runs`);
        assert.strictEqual(Buffer.from(env.server.publishedPages.get(page).files.find((row) => row.filename === 'src/pages/page.compiled').content).toString(), env.server.rowText(page, 'src/pages/page.compiled'), `${way}: what runs is what is saved`);
      }
    });
  }
}

// A run that has something new to write is an ordinary one: the same requests as without what an earlier run left, and a published copy that cannot be read does not stop it.
test('an edit after an update whose publish failed is an ordinary update: the same requests, and it goes through when the published copy cannot be read', async () => {
  const seen = [];
  for (const owed of [true, false]) {
    const env = world();
    ok(await env.upload(...PLACED));
    env.fault = { at: 'page', applied: false };
    failed(await env.edit().upload('--page-id', env.page()));
    if (!owed) forgetOwed(env);
    if (owed) env.unread = (route, plain) => unreadPage(route, plain) && !env.sent.includes('publish page'); // the publish reads it back
    env.sent = [];
    env.reads = [];
    // Off (the published copy read before the plan): publish-owed, nothing written.
    ok(await env.edit('Stock, edited again').upload('--page-id', env.page()));
    const ids = new Map();
    seen.push([...env.sent, ...env.reads].map((r) => r.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, (id) => { if (!ids.has(id)) ids.set(id, `<${ids.size}>`); return ids.get(id); })));
  }
  assert.deepStrictEqual(seen[0], seen[1]);

  // Over a model someone set since, which this edit does not name: it is kept. Off (`owed` left out of the write): deployed-changed, as for a run that has nothing to write.
  const env = world();
  ok(await env.upload(...PLACED));
  env.fault = { at: 'page', applied: false };
  failed(await env.edit().upload('--page-id', env.page()));
  CHANGES['the model they set'].make(env, env.page());
  ok(await env.edit('Stock, edited again').upload('--page-id', env.page()));
  assert.strictEqual(configOf(env, env.page()).model, 'their-model');
});

test('a placement the saved navigation lacks, a view the app lacks and a removal it still holds are ordinary: published though the published navigation cannot be read', async () => {
  const cases = [
    // Off (the published navigation read before the placement is planned): publish-owed.
    ['the upload that finishes a create', async (e) => { e.fault = { at: 'page', applied: true }; failed(await e.upload(...PLACED)); }, (e) => e.upload(...PLACED, '--page-id', e.page()), true],
    ['add-to-app', async (e) => { ok(await e.upload()); }, (e) => e.command('add-to-app', e.page()), true],
    // Off (`unread` for a call that has staged views): GENPAGE_APP_UNREADABLE.
    ['add-to-app for a view', async (e) => { ok(await e.upload(...PLACED)); setConfig(e, e.page(), { dataSources: ['account'] }); }, (e) => e.command('add-to-app', e.page()), true],
    ['remove-from-app', async (e) => { ok(await e.upload(...PLACED)); }, (e) => e.command('remove-from-app', e.page()), false],
  ];
  for (const [what, before, run, placed] of cases) {
    const env = world();
    await before(env);
    const page = env.page();
    env.unread = (route) => route === '/sitemaps'; // the published navigation alone, not the SDK's read of the row it is about to write
    env.sent = [];
    ok(await run(env));
    assert.deepStrictEqual([env.sent.filter((s) => s === 'publish app').length, env.app.state.publishedXml.includes(page)], [1, placed], what);
  }
});

// Runs the check --keep that a stop's words print.
async function runKeep(env, words) {
  const [, line] = /node scripts\/genpage-base\.js (check --keep(?: --[\w-]+ (?:'[^']*'|[\w./:-]*[\w/-]))+)/.exec(words) || assert.fail(words);
  const out = ok(await baseMain([...line.matchAll(/'([^']*)'|(\S+)/g)].map(([, quoted, bare]) => (quoted === undefined ? bare : quoted)), env.deps));
  assert.strictEqual(out.kept, true);
}
// The way of an ordinary update's stop whose turn is open, to where the same command is run again.
async function goOnWithTurn(env, words) {
  assert.match(words, /To go on, finish the turn first\..* What works in both cases: run node scripts\/genpage-base\.js check --keep .*, which takes the page as it is now, and then run this same command again, unchanged: it writes what it gives over what is there\. Make any other change after that, as an edit of its own\.$/);
  assert.doesNotMatch(words, /in Maker, set/);
  await runKeep(env, words);
}

test('an update whose send was refused, run again under its turn, was never applied: it is an ordinary update, which stops over a model someone set since and goes on once that is put back', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const page = env.page();
  env.prompt = 'edit it';
  env.fault = { at: '/$batch', refused: true };
  failed(await env.edit().upload('--page-id', page, ...TABLE, '--turn-id', TURN));
  assert.strictEqual(env.fault, null, 'the change set was refused');
  CHANGES['the model they set'].make(env, page);
  env.sent = [];
  const out = failed(await env.upload('--page-id', page, ...TABLE, '--turn-id', TURN));
  assert.deepStrictEqual([out.code, env.sent, configOf(env, page).model], ['deployed-changed', [], 'their-model'], JSON.stringify(out));
  await goOnWithTurn(env, out.error);
  // Off (a held record alone taken for an applied turn): deployed-changed.
  ok(await env.upload('--page-id', page, ...TABLE, '--turn-id', TURN));
  assert.match(sourceOf(env), /Stock, edited/);
});

test('an update whose publish is owed, over a changed model and compiled output, with --overwrite-deployed: both are what this command gives', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.fault = { at: 'page', applied: false };
  failed(await env.edit().upload('--page-id', env.page(), ...TABLE));
  const compiled = env.server.rowText(env.page(), 'src/pages/page.compiled');
  CHANGES['the model and the compiled output'].make(env, env.page());
  ok(await env.upload('--page-id', env.page(), ...TABLE, '--overwrite-deployed'));
  assert.deepStrictEqual([configOf(env, env.page()).model, env.server.rowText(env.page(), 'src/pages/page.compiled')], ['our-model', compiled]);
});

// Off (the compiled output of the backend's last push, instead of the page's own): both answers carry the one that was sent last.
test('two creates of one backend at the same time: each answer holds the marks of its own page, the compiled output included', async () => {
  const env = world();
  const genpage = env.deps.makeGenpageSdk(INSTANCE, {});
  const made = await Promise.all(['One', 'Two'].map((name) => genpage.create({ name, source: SOURCE.replace('Stock', name) })));
  const marks = await Promise.all(made.map((answer) => answer.held()));
  const pages = await Promise.all(made.map((answer) => genpage.read(answer.pageId)));
  await genpage.dispose();
  assert.deepStrictEqual(marks, pages.map((page) => contentMarks(page)));
  assert.ok(marks.every((m) => /^[0-9a-f]{64}$/.test(m.runtime)) && marks[0].runtime !== marks[1].runtime);
});

// An update that was written and whose publish then failed (`fault`), of the page of a placed upload, both with `args`. The retry is the test's.
const owedUpdate = async ({ args = TABLE, fault = {}, text = 'Stock, edited', turn = [] } = {}) => {
  const env = world();
  ok(await env.upload(...PLACED, ...args));
  env.fault = { at: 'page', applied: false, ...fault };
  failed(await env.edit(text).upload('--page-id', env.page(), ...args, ...turn));
  assert.strictEqual(env.fault, null, 'the publish failed');
  env.sent = [];
  env.reads = [];
  env.again = (...given) => env.upload('--page-id', env.page(), ...given);
  return env;
};
const stopsOver = (env, out, said) => {
  assert.deepStrictEqual([out.ok, out.code, out.outcome, env.sent], [false, 'deployed-changed', 'nothing', []], JSON.stringify(out));
  assert.ok(out.error.includes(`it does not hold the ${said} that run sent`), out.error);
  return out.error;
};
const sourceOf = (env) => env.server.rowText(env.page(), 'src/pages/page.tsx');
const liveConfig = (env) => JSON.parse(layersOf(env, env.page())[1]['config.json']);
const TABLES = CHANGES['a table they removed'];
const THEIR_MODEL = CHANGES['the model they set'];

test('an update whose publish may have been applied, run again over a model someone set since, stops before the published copy is read', async () => {
  for (const applied of [true, false]) {
    const env = await owedUpdate({ fault: { applied } });
    THEIR_MODEL.make(env, env.page());
    env.unread = unreadPage;
    stopsOver(env, await env.again(...TABLE), 'model');
    // Two reads of the page and one of the navigation, as every update makes before it writes: nothing is read for the comparison.
    assert.ok(env.reads.length < 25 && !env.reads.some((url) => /^published .*uxagentproject/.test(url)), env.reads.join('\n'));
  }
});

// Off (`leaveOut` offered for any changed field): the first command, followed, stops again; not offered at all: the maker has to give up the model or the edit.
test('leaving the changed field out is offered only to a command that has another edit, and there it saves the edit and keeps their change', async () => {
  for (const turn of [[], ['--turn-id', TURN]]) {
    for (const [change, flags, without] of [[THEIR_MODEL, ['--data-sources', 'account'], '--model'], [TABLES, ['--model', 'our-model'], '--data-sources']]) {
      const env = await owedUpdate();
      change.make(env, env.page());
      const theirs = change.held(env, env.page());
      const nothingElse = stopsOver(env, await env.again(...TABLE, ...turn), change.said);
      assert.doesNotMatch(nothingElse, /again without/);
      if (!turn.length) stopsOver(env, await env.again(...flags), change.said); // which is why it is not offered

      const said = stopsOver(env, await env.edit('Stock, edited again').again(...TABLE, ...(turn.length ? ['--turn-id', '7c9e6679-7425-40de-944b-e07fc1f90ae7'] : [])), change.said);
      assert.ok(said.includes(` run this same command again without ${without}${turn.length ? ' and --turn-id' : ''}: the page is then published with the ${change.said} it has now.`), said);
      ok(await env.again(...flags));
      assert.deepStrictEqual([change.held(env, env.page()), liveConfig(env)[change === TABLES ? 'dataSources' : 'model']], [theirs, theirs]);
      assert.ok(sourceOf(env).includes('Stock, edited again') && layersOf(env, env.page())[1]['src/pages/page.tsx'].includes('Stock, edited again'));
    }
  }
});

test('an update whose publish failed, run again with an edit of its own over what that run left, is written and published', async () => {
  for (const [args, text] of [[TABLE, 'Stock, edited again'], [['--data-sources', 'account', '--model', 'our-next-model']], [['--clear-data-sources', '--model', 'our-model']]]) {
    const env = await owedUpdate();
    if (text) env.edit(text);
    ok(await env.again(...args));
    assert.deepStrictEqual(env.sent.slice(0, 2), ['/$batch', 'publish page'].map((what, i) => (i ? what : `postRaw ${what}`)));
    assert.deepStrictEqual([sourceOf(env), liveConfig(env).model, liveConfig(env).dataSources], [fs.readFileSync(env.file, 'utf8'), args.at(-1), args[0] === '--clear-data-sources' ? [] : ['account']]);
  }
});

test('tables cleared on purpose are something to write over theirs; tables left out are not', async () => {
  const CLEARED = ['--clear-data-sources', '--model', 'our-model'];
  const theyAdd = async (args) => { const env = await owedUpdate({ args }); setConfig(env, env.page(), { dataSources: ['account'] }); return env; };
  const cleared = await theyAdd(CLEARED);
  stopsOver(cleared, await cleared.again(...CLEARED), 'data sources');
  assert.match(stopsOver(cleared, await cleared.edit('Again').again(...CLEARED), 'data sources'), / again without --clear-data-sources: /);
  const omitted = await theyAdd(['--model', 'our-model']);
  stopsOver(omitted, await omitted.again('--model', 'our-model'), 'data sources');
  ok(await omitted.edit('Again').again('--model', 'our-model'));
  assert.deepStrictEqual(liveConfig(omitted).dataSources, ['account'], 'an update leaves what it does not name');
});

// Off (the text of config.json compared, or the source's exact text): the run stops over a file nobody changed.
test('spacing and key order of the settings, and line endings of the source, are no change', async () => {
  const connectors = path.join(makeTempDir('republish-connectors-'), 'connectors.json');
  fs.writeFileSync(connectors, JSON.stringify([{ name: 'shared_office365', connectionId: 'c1' }]));
  const args = [...TABLE, '--connectors', connectors];
  const reordered = async () => {
    const env = await owedUpdate({ args });
    const { connectorBindings, ...rest } = configOf(env, env.page());
    env.server.otherWorkspaceDraft(env.page(), 'config.json', JSON.stringify(Object.fromEntries(Object.entries({ ...rest, connectorBindings: connectorBindings.map((b) => Object.fromEntries(Object.entries(b).reverse())) }).reverse()), null, 4));
    return env;
  };
  ok(await (await reordered()).again(...args));
  ok(await (await reordered()).edit('Again').again(...args));
  for (const text of [null, 'Again']) {
    const env = await owedUpdate();
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', `\uFEFF${sourceOf(env).replace(/\n/g, '\r\n')}`);
    if (text) env.edit(text);
    ok(await env.again(...TABLE));
    assert.strictEqual(sourceOf(env), fs.readFileSync(env.file, 'utf8'));
  }
});

// The failed run reads the page back for its marker. Off (what it read recorded as what it sent): a save made before that is taken for its own, and written over.
// A service that itself rewrote the model would look the same, so that stops too, and --overwrite-deployed is the way on.
test('a save made between the failed publish and the read after it is noticed', async () => {
  for (const args of [TABLE, ['--data-sources', 'account', '--model', 'our-next-model']]) {
    const env = await owedUpdate({ fault: { then: (e) => THEIR_MODEL.make(e, e.page()) } });
    stopsOver(env, await env.again(...args), 'model');
    assert.strictEqual(configOf(env, env.page()).model, 'their-model');
    ok(await env.again(...args, '--overwrite-deployed'));
    assert.strictEqual(liveConfig(env).model, args.at(-1));
  }
});

// Off (`sourceSha256` not checked by the update): their source, saved after the upload compared it, is written over.
test('a source someone saved after the upload compared it, and before the update read the page, stops the retry', async () => {
  for (const [their, stops] of [['Theirs', true], [null, false]]) {
    const env = await owedUpdate();
    const page = env.page();
    let reads = 0;
    env.onRead = (route) => {
      if (route.toLowerCase() !== `/uxagentprojects(${page})` || ++reads !== 2) return; // the upload's own read of the page is the first
      env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', their ? SOURCE.replace('Stock', their) : sourceOf(env).replace(/\n/g, '\r\n'));
    };
    const out = await env.edit('Again').again(...TABLE);
    assert.ok(reads >= 2);
    if (stops) assert.doesNotMatch(stopsOver(env, out, 'source'), /again without/);
    else ok(out);
  }
});

// The source or the tables written again are compiled again. Off (the runtime left out of what an edit is held to): their compiled output goes without a word.
test('an edit that is compiled again stops over a compiled output someone replaced; one that is not leaves it alone', async () => {
  const replaced = async () => { const env = await owedUpdate(); CHANGES['the compiled output alone'].make(env, env.page()); return env; };
  let env = await replaced();
  assert.doesNotMatch(stopsOver(env, await env.edit('Again').again(...TABLE), 'compiled output'), /again without/);
  env = await replaced();
  stopsOver(env, await env.again('--clear-data-sources', '--model', 'our-model'), 'compiled output');
  env = await replaced();
  ok(await env.again('--data-sources', 'account', '--model', 'our-next-model'));
  assert.ok(env.server.rowText(env.page(), 'src/pages/page.compiled').includes('Theirs'));
});

// What the marker of the unfinished create says was compiled is evidence for the run that resumes it, and only that. Off (a missing hash taken for a changed one): a create
// an older version left, or one stopped before its marker, is refused.
test('a create under its turn, run again with no usable record of its compiled output, goes on as it did, with the same requests', async () => {
  const seen = {};
  for (const [what, damage] of Object.entries({
    kept: () => {},
    missing: (e) => fs.rmSync(path.join(path.dirname(e.file), `.${path.basename(e.file)}.genpage-base.json`)),
    older: (e) => { const { sent, ...marker } = readMarker(e.file); writeMarker(e.file, marker); },
    'no hash': (e) => { const marker = readMarker(e.file); writeMarker(e.file, { ...marker, sent: { ...marker.sent, runtime: null } }); },
    'another page': (e) => writeMarker(e.file, { ...readMarker(e.file), pageId: DRAFT }),
  })) {
    for (const replaced of what === 'kept' ? [false] : [false, true]) {
      const env = world();
      env.fault = { at: 'page', applied: false };
      failed(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
      damage(env);
      if (replaced) CHANGES['the compiled output alone'].make(env, env.page());
      env.sent = [];
      env.reads = [];
      ok(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
      if (!replaced) seen[what] = [...env.sent, env.reads.length];
      assert.strictEqual(env.sent.filter((s) => s === 'publish page').length, 1, what);
    }
  }
  for (const what of ['older', 'no hash']) assert.deepStrictEqual(seen[what], seen.kept, what);
  // With no marker for this page the app is asked what it shows, as before, and nothing else is.
  assert.deepStrictEqual(seen.missing.slice(0, -1), seen.kept.slice(0, -1));
});

test('a create under a turn whose placement alone is left stops over a replaced compiled output too: its marker does not say which is left', async () => {
  const env = world();
  env.fault = { at: 'app', applied: false };
  failed(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
  assert.strictEqual(readMarker(env.file).unfinished, 'place');
  CHANGES['the compiled output alone'].make(env, env.page());
  env.server.otherWorkspacePublishes(env.page()); // live as well, so the page itself has nothing left to publish
  env.sent = [];
  stopsOver(env, await env.upload(...PLACED, ...TABLE, '--turn-id', TURN), 'compiled output');
});

const TOO_MANY = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };
test('a write or a publish refused with 429: the write is sent again only over the page it was made for, and a retry of the publish recovers or stops as any other', async () => {
  for (const changed of [false, true]) {
    const env = await owedUpdate({ fault: { status: 429, body: TOO_MANY } });
    if (changed) THEIR_MODEL.make(env, env.page());
    const out = await env.again(...TABLE);
    if (changed) stopsOver(env, out, 'model');
    else assert.deepStrictEqual([ok(out).ok, env.sent], [true, ['publish page']]);

    const write = await owedUpdate();
    write.fault = { at: '/$batch', status: 429, headers: { 'retry-after': '1' }, body: TOO_MANY, then: () => { if (changed) THEIR_MODEL.make(write, write.page()); } };
    const sent = await write.edit('Again').again('--data-sources', 'account', '--model', 'our-next-model');
    if (changed) assert.deepStrictEqual([sent.code, sent.outcome, write.sent.includes('publish page'), configOf(write, write.page()).model], ['VERSION_CONFLICT', 'nothing', false, 'their-model'], JSON.stringify(sent));
    else ok(sent);
  }
});

// A second write of the retry whose answer was lost. Off (`later` left out of what the page is held to): the maker's own save is taken for someone else's.
test('a write sent after the failed publish, whose answer was lost, is the maker\u2019s own: any next run goes on over it, and still stops over another maker\u2019s', async () => {
  const B = ['--data-sources', 'account', '--model', 'model-b'];
  const C = ['--data-sources', 'account', '--model', 'model-c'];
  const lost = async (args, { applied = true, text } = {}) => {
    const env = await owedUpdate();
    if (text) env.edit(text);
    env.fault = { at: '/$batch', applied };
    const out = failed(await env.again(...args));
    assert.deepStrictEqual([out.code, out.outcome, env.fault], ['PUSH_OUTCOME_UNKNOWN', 'unknown', null], JSON.stringify(out));
    env.sent = [];
    return env;
  };
  for (const applied of [true, false]) {
    for (const next of [B, C]) {
      const env = await lost(B, { applied });
      ok(await env.again(...next));
      assert.strictEqual(liveConfig(env).model, next.at(-1));
      assert.strictEqual(readMarker(env.file).later, undefined, 'an answered run leaves no doubt behind');
    }
  }
  // Tables, and the source: both are compiled again, and what was compiled is part of what was sent.
  for (const [args, text] of [[['--clear-data-sources', '--model', 'our-model']], [TABLE, 'Stock, sent and lost']]) {
    for (const again of [text, 'Stock, once more']) {
      const env = await lost(args, { text });
      if (again) env.edit(again);
      ok(await env.again(...args));
      assert.strictEqual(sourceOf(env), fs.readFileSync(env.file, 'utf8'));
    }
  }
  // Two in a row, then another maker's.
  const env = await lost(B);
  env.fault = { at: '/$batch', applied: true };
  failed(await env.again(...C));
  assert.strictEqual(readMarker(env.file).later.length, 2);
  THEIR_MODEL.make(env, env.page());
  env.sent = [];
  stopsOver(env, await env.again('--data-sources', 'account', '--model', 'model-d'), 'model');
});

// Off (the ways of a finished turn given for one that is not): the edit goes out a second way, the first send arrives after it, and the history holds it twice.
test('while an earlier send of the turn may still arrive, the stop offers only what finishes the turn', async () => {
  const stopped = async () => {
    const env = await owedUpdate();
    env.edit('Stock, under the turn');
    env.prompt = 'the edit of the turn';
    env.fault = { at: '/$batch', strand: true };
    const run = () => env.again(...TABLE, '--turn-id', TURN);
    assert.strictEqual(failed(await run()).outcome, 'unknown');
    THEIR_MODEL.make(env, env.page());
    env.sent = [];
    const said = stopsOver(env, await run(), 'model');
    assert.doesNotMatch(said, /run this same command again with/); // with a flag added, or without one
    assert.match(said, /What works in both cases: put the page back - run the command of your last answered upload of the page again, with its code file as it was then, --overwrite-deployed added and --turn-id left out - and then run this same command again, unchanged/);
    return { env, run };
  };
  const turns = (env) => env.server.messagesOf(env.page()).filter((m) => m.message === 'the edit of the turn').length;
  {
    const { env, run } = await stopped();
    env.prompt = 'the last answered upload';
    ok(await env.edit().again(...TABLE, '--overwrite-deployed'));
    env.prompt = 'the edit of the turn';
    ok(await run(env.edit('Stock, under the turn')));
    assert.deepStrictEqual([turns(env), layersOf(env, env.page())[1]['src/pages/page.tsx']], [1, fs.readFileSync(env.file, 'utf8')]);
    await env.land();
    assert.strictEqual(turns(env), 1, 'the first send, arriving now, meets its own ids');
  }
  const { env, run } = await stopped();
  await env.land(); // it arrives, and they set their model again
  THEIR_MODEL.make(env, env.page());
  const said = stopsOver(env, await run(), 'model');
  assert.match(said, /--overwrite-deployed added and --turn-id left out/);
  ok(await env.again(...TABLE, '--overwrite-deployed'));
  assert.deepStrictEqual([liveConfig(env).model, turns(env)], ['our-model', 2], 'the turn, and then an edit of its own');
});

// Off (the recorded output compared only with a page read before the send): the create meets the page it made, and publishes a compiled output that is not its own.
test('a create under its turn that reads its page as absent, and then meets it, is held to the compiled output it sent all the same', async () => {
  for (const replaced of [true, false]) {
    const env = world();
    const run = () => env.upload(...PLACED, ...TABLE, '--turn-id', TURN);
    env.fault = { at: 'page', applied: false };
    failed(await run());
    if (replaced) CHANGES['the compiled output alone'].make(env, env.page());
    env.sent = [];
    env.absent = (route) => { if (env.sent.some((s) => s.includes('$batch'))) env.absent = null; return env.absent && route.toLowerCase().startsWith(`/uxagentprojects(${env.page()})`); };
    const out = await run();
    assert.ok(env.sent[0].includes('$batch'), 'the create was sent, and collided');
    if (!replaced) ok(out);
    else {
      assert.deepStrictEqual([out.code, out.outcome, env.sent.length], ['deployed-changed', 'nothing', 1], JSON.stringify(out));
      assert.ok(out.error.includes('it does not hold the compiled output that run sent'), out.error);
    }
  }
});

// The SDK keeps a compiled output it can run, and compiles over one it cannot. Off (that guessed from the source and the tables): an edit of the model writes over theirs.
test('an edit of the model alone stops over a compiled output the SDK would compile over', async () => {
  const env = await owedUpdate();
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.compiled', 'theirs();');
  stopsOver(env, await env.again('--data-sources', 'account', '--model', 'our-next-model'), 'compiled output');
  assert.strictEqual(env.server.rowText(env.page(), 'src/pages/page.compiled'), 'theirs();');
});

// Off (a missing output taken for one there is nothing to say of): the page is published with nothing to run.
test('--overwrite-deployed over a page whose compiled output is gone compiles it again', async () => {
  for (const gone of ['row', 'content']) {
    for (const create of [false, true]) {
      let env;
      if (create) { env = world(); env.fault = { at: 'page', applied: false }; failed(await env.upload(...PLACED, ...TABLE)); env.again = (...a) => env.upload('--page-id', env.page(), ...PLACED, ...a); } else env = await owedUpdate();
      const row = env.server.filesOf(env.page()).find((file) => file.filename === 'src/pages/page.compiled');
      const was = env.server.rowText(env.page(), row.filename);
      if (gone === 'row') env.server.state.files.delete(row.id); else row.content = undefined;
      env.sent = [];
      stopsOver(env, await env.again(...TABLE), 'compiled output');
      ok(await env.again(...TABLE, '--overwrite-deployed'));
      assert.deepStrictEqual(layersOf(env, env.page()).map((files) => files['src/pages/page.compiled']), [was, was], gone);
    }
  }
});

test('a page whose placement was left, finished in Maker and with add-to-app: the stop said that the same command then finishes the turn', async () => {
  const env = world();
  const run = () => env.upload(...PLACED, ...TABLE, '--turn-id', TURN);
  env.fault = { at: 'app', applied: false };
  failed(await run());
  CHANGES['the compiled output alone'].make(env, env.page());
  env.sent = [];
  const said = stopsOver(env, await run(), 'compiled output');
  assert.match(said, / After that, this command, run again under its turn id, finishes the turn\./);
  env.server.otherWorkspacePublishes(env.page());
  stopsOver(env, await run(), 'compiled output'); // published alone, it is not kept
  ok(await commandMain(['add-to-app', ...commandIn(said, 'add-to-app')], env.deps));
  assert.ok(env.app.state.publishedXml.includes(env.page()));
  env.sent = [];
  ok(await run());
  assert.deepStrictEqual(env.sent, []);
});

// Off (the source held to its exact text when there is nothing to write): the same bytes here and there are reported as a change.
test('a source that has the same new line endings here and on the page is no change for a run that only publishes', async () => {
  const crlf = SOURCE.replace(/\n/g, '\r\n');
  const env = await owedUpdate({ text: 'Stock' , args: [...TABLE, '--name', 'Overview 2'] });
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', crlf);
  fs.writeFileSync(env.file, crlf);
  ok(await env.again(...TABLE, '--name', 'Overview 2'));
  assert.deepStrictEqual(env.sent, ['publish page']);
});

const LOST = { at: '/$batch', applied: true };
// Off (every field the command names taken for sent): their model, which the lost write only happened to name, is taken for this maker's, and the next run writes over it.
test('a write whose answer was lost vouches for the fields it changed, not for one it named and the page held already', async () => {
  const env = await owedUpdate();
  THEIR_MODEL.make(env, env.page());
  env.edit('Stock, edited again');
  env.fault = LOST;
  assert.strictEqual(failed(await env.again('--data-sources', 'account', '--model', 'their-model')).outcome, 'unknown');
  const { sent, later: [record] } = readMarker(env.file);
  assert.deepStrictEqual(Object.keys(record).filter((key) => record[key] !== sent[key]), ['source', 'model', 'runtime']);
  assert.match(record.model, /^0{64}$/, 'theirs, which no page is taken to hold for us'); // off: the hash of their model
  env.sent = [];
  stopsOver(env, await env.again('--data-sources', 'account', '--model', 'model-c'), 'model');
  assert.strictEqual(configOf(env, env.page()).model, 'their-model');
});

// The columns of a table are read to compile the page. Off (a failed preparation passed over): the push reads them again and sends an output that is on no record.
test('a page that cannot be prepared is not sent, and the stop says why', async () => {
  const failsOnce = (env) => { env.unread = (route) => { if (!route.startsWith("/EntityDefinitions(LogicalName='account')")) return false; env.unread = null; return true; }; };
  const env = await owedUpdate();
  env.edit('Stock, edited again');
  failsOnce(env);
  const out = failed(await env.again(...TABLE));
  assert.deepStrictEqual([env.unread, env.sent, out.outcome, out.code], [null, [], 'nothing', 'VALIDATION_ERROR'], JSON.stringify(out));
  assert.match(out.error, /failed and wrote nothing: [^]*data source 'account' could not be read/);
  ok(await env.again(...TABLE));
});

test('the same lost write is on record once, and its source is its own with other line endings too', async () => {
  const env = await owedUpdate();
  env.edit('Stock, sent and lost');
  for (const applied of [false, false, true]) { env.fault = { ...LOST, applied }; failed(await env.again(...TABLE)); }
  assert.strictEqual(readMarker(env.file).later.length, 1);
  const crlf = `\uFEFF${sourceOf(env).replace(/\n/g, '\r\n')}`;
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', crlf);
  ok(await env.edit('Stock, once more').again(...TABLE));
  assert.strictEqual(sourceOf(env), fs.readFileSync(env.file, 'utf8'));
});

test('a lost write the marker could not record says so, and what to look at before the next run', async () => {
  const env = await owedUpdate();
  const marker = path.join(path.dirname(env.file), `.${path.basename(env.file)}.genpage-base.json`);
  env.edit('Stock, sent and lost');
  env.fault = { ...LOST, then: () => { fs.rmSync(marker); fs.mkdirSync(marker); } }; // a folder at its name: it cannot be written
  const out = failed(await env.again(...TABLE));
  assert.strictEqual(out.outcome, 'unknown');
  assert.match(out.error, new RegExp(`could not record this write either \\(.+\\), .*Before you run it again, open page ${env.page()} in Maker and look at its code and its settings`));
});

// Off (each field held to any of our sends by itself): the source of the lost send and the model of the one before it pass together, and the model they set is written over.
test('a page that holds the source of a lost send and the model of the send before it was changed by someone else: the same command again stops', async () => {
  const B = ['--data-sources', 'account', '--model', 'model-b'];
  const env = await owedUpdate();
  env.edit('Stock, sent and lost');
  env.fault = LOST;
  assert.strictEqual(failed(await env.again(...B)).outcome, 'unknown');
  setConfig(env, env.page(), { model: 'our-model' });
  env.sent = [];
  const layers = layersOf(env, env.page());
  assert.doesNotMatch(stopsOver(env, await env.again(...B), 'model'), /again without/);
  // Another edit beside it changes nothing: left out, the model is still not the one that source was sent with, so leaving it out is not offered.
  env.edit('Stock, once more');
  assert.doesNotMatch(stopsOver(env, await env.again(...B), 'model'), /again without/);
  stopsOver(env, await env.again('--data-sources', 'account'), 'model');
  assert.deepStrictEqual(layersOf(env, env.page()), layers);
  ok(await env.again(...B, '--overwrite-deployed'));
  assert.strictEqual(liveConfig(env).model, 'model-b');
});

// The same table as finishing-page-states.test.js, one field at a time, through the upload, the SDK and the page tables: two sends that change every field the marker holds.
test('two sends in a row, for each field and whatever came of the second: a page with that field of the other send stops, and each state a send left goes on', async () => {
  const dir = makeTempDir('republish-bindings-');
  const bindings = (n) => ['connectors', 'actions'].flatMap((kind) => { const file = path.join(dir, `${kind}-${n}.json`); fs.writeFileSync(file, JSON.stringify([{ name: `${kind}_${n}` }])); return [`--${kind}`, file]; });
  const command = (n) => ['--name', `Overview ${n}`, '--model', `model-${n}`, ...(n === 2 ? ['--clear-data-sources'] : ['--data-sources', 'account']), ...bindings(n)];
  const files = { source: 'src/pages/page.tsx', runtime: 'src/pages/page.compiled' };
  const settings = ['dataSources', 'model', 'connectorBindings', 'actionBindings'];
  const stateOf = (env) => ({ name: env.server.state.projects.get(env.page()).name, ...Object.fromEntries(Object.entries(files).map(([key, row]) => [key, env.server.rowText(env.page(), row)])), ...Object.fromEntries(settings.map((key) => [key, configOf(env, env.page())[key]])) });
  const put = (env, state) => {
    Object.assign(env.server.state.projects.get(env.page()), { name: state.name, etag: env.server.nextEtag(), version: env.server.nextVersion(), draft: true });
    for (const [key, row] of Object.entries(files)) env.server.otherWorkspaceDraft(env.page(), row, state[key]);
    setConfig(env, env.page(), Object.fromEntries(settings.map((key) => [key, state[key]])));
  };
  const text = (n) => SOURCE.replace('Stock', `Stock, the ${n === 2 ? 'second' : 'third'}`);
  const given = (n) => ({ source: text(n), name: `Overview ${n}`, dataSources: n === 2 ? [] : ['account'], model: `model-${n}`, connectorBindings: [{ name: `connectors_${n}` }], actionBindings: [{ name: `actions_${n}` }] });
  // Whether `command` has something to write to `page`, and writes over nothing that is not of `state` - the compiled output included, when it compiles the page again. The source is
  // held to the marker whatever the command gives. A compiled output beside tables that are not of `state` was made of them and of this source, and is made again.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const agrees = (page, state, command) => {
    const writes = Object.keys(command).filter((key) => !same(page[key], command[key]));
    return writes.length > 0 && ['source', ...writes, ...(writes.some((key) => ['source', 'dataSources'].includes(key)) && same(page.dataSources, state.dataSources) ? ['runtime'] : [])].every((key) => same(page[key], state[key]));
  };
  let two;
  for (const [outcome, fault, own] of [
    ['its answer was lost, committed', LOST, ['one', 'two']],
    ['its answer was lost, not committed', { ...LOST, applied: false }, ['one', 'two']],
    ['it was committed, and its publish failed', { at: 'page', applied: false }, ['two']],
    ['it was refused', { at: '/$batch', refused: true }, ['one']],
  ]) {
    const env = await owedUpdate({ args: command(1) });
    const states = { one: stateOf(env) };
    env.edit('Stock, the second');
    env.fault = fault;
    env.sent = [];
    failed(await env.again(...command(2)));
    // One change set holds all of it, so a send leaves nothing in between.
    assert.deepStrictEqual(env.sent.filter((what) => what !== 'publish page'), ['postRaw /$batch'], outcome);
    states.two = two = two || stateOf(env);
    const marker = readMarker(env.file);
    for (const [base, other] of [['one', 'two'], ['two', 'one']]) {
      for (const field of ['source', 'name', ...settings, 'runtime']) {
        for (const n of [2, 3]) {
          const page = { ...states[base], [field]: states[other][field] };
          writeMarker(env.file, marker);
          put(env, page);
          env.edit(`Stock, the ${n === 2 ? 'second' : 'third'}`);
          env.sent = [];
          const out = await env.again(...command(n));
          const what = `${outcome}: ${base} with the ${field} of ${other}, command ${n}: ${JSON.stringify(out)}`;
          // With one state of ours, a value that is not of it is someone else's whichever send gave it too. One this command gives as well is not written over, so an update
          // that writes something else goes on beside it, as always. What must not be lost is still there.
          if (own.length === 1 && agrees(page, states[own[0]], given(n))) {
            ok(out);
            assert.deepStrictEqual({ ...stateOf(env), runtime: null }, { ...page, ...given(n), runtime: null }, what);
            continue;
          }
          assert.deepStrictEqual([out.ok, out.code, env.sent], [false, 'deployed-changed', []], what);
        }
      }
    }
    for (const state of own) {
      for (const n of [2, 3]) {
        writeMarker(env.file, marker);
        put(env, states[state]);
        env.edit(`Stock, the ${n === 2 ? 'second' : 'third'}`);
        ok(await env.again(...command(n)));
        assert.strictEqual(liveConfig(env).model, `model-${n}`, `${outcome}: from state ${state}`);
      }
    }
  }
});

test('a page write that cannot go as one change set is refused, so no upload leaves part of one', async () => {
  const env = await owedUpdate();
  delete env.http.postRaw;
  const out = failed(await env.edit('Again').again(...TABLE));
  assert.deepStrictEqual([out.code, out.outcome, env.sent], ['GENPAGE_TURN_NOT_ATOMIC', 'nothing', []], JSON.stringify(out));
});

const RELEASED = RELEASES[0];
test(`markers across versions: what ${RELEASED.version} wrote is read here, and ${RELEASED.version} reads this one's as one with no lost send`, { skip: skipWithoutRelease(RELEASED) }, async () => {
  const released = requireRelease(RELEASED, 'genpage-base.js');
  const B = ['--data-sources', 'account', '--model', 'model-b'];
  const lost = async () => { const env = await owedUpdate(); env.edit('Stock, sent and lost'); env.fault = LOST; failed(await env.again(...B)); env.sent = []; return env; };

  // Written there, read here: held to what was sent, as before.
  for (const changed of [false, true]) {
    const env = await owedUpdate();
    const { settings, ...marker } = readMarker(env.file); // which it does not know, and drops
    released.writeMarker(env.file, marker);
    assert.deepStrictEqual(readMarker(env.file), { ...marker, recordedAt: readMarker(env.file).recordedAt });
    if (changed) THEIR_MODEL.make(env, env.page());
    const out = await env.again(...TABLE);
    if (changed) stopsOver(env, out, 'model'); else ok(out);
  }

  // An entry that is no whole state: the run stops whatever the page holds, and replacing it is the way on.
  {
    const env = await lost();
    const marker = readMarker(env.file);
    const { source, model, runtime } = marker.later[0];
    for (const later of [[{ source, model, runtime }], 'damaged', [null]]) {
      fs.writeFileSync(path.join(path.dirname(env.file), `.${path.basename(env.file)}.genpage-base.json`), JSON.stringify({ ...marker, later }));
      assert.deepStrictEqual(readMarker(env.file).later, [{}]);
      const out = await env.again(...B);
      assert.deepStrictEqual([out.ok, out.code, env.sent], [false, 'deployed-changed', []], JSON.stringify(out));
    }
    ok(await env.again(...B, '--overwrite-deployed'));
    assert.strictEqual(readMarker(env.file).later, undefined);
  }

  // Written here, read there: the same reading with a lost send on record and with none, and it stops over the page as it does without them.
  const env = await lost();
  const marker = readMarker(env.file);
  const { later, ...none } = marker;
  assert.strictEqual(later.length, 1);
  const readings = [marker, none].map((one) => { writeMarker(env.file, one); return released.readMarker(env.file); });
  assert.deepStrictEqual(readings[0], readings[1]);
  assert.ok(readings[0].publishOwed && readings[0].sent);
  writeMarker(env.file, marker);
  setConfig(env, env.page(), { model: 'our-model' });
  const there = requireRelease(RELEASED, 'genpage-sdk.js').makeGenpageSdk;
  const out = await requireRelease(RELEASED, 'scripts/genpage-upload.js').main(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', '--page-id', env.page(), ...B],
    { emit: (o, p) => ({ ok: o, ...p }), reportCompletion: async () => {}, stderr: () => {}, makeGenpageSdk: (e, d) => there(INSTANCE, { ...d, httpClient: env.http, sleep: async () => {}, random: () => 0 }) });
  assert.deepStrictEqual([out.ok, out.code, env.sent], [false, 'deployed-changed', []], JSON.stringify(out));
});

// Every stop of an upload run again, and each way it names, followed to the letter: the command goes on, or the page is finished with their change in it. Off (the ways before):
// a turn that was never sent is told to wait for it, and stops for ever; the ways of a turn whose command cannot change name flags it refuses.
test('each way a stop names works: with no turn, with one refused before its send, refused by the service, or sent and lost, for each field', async () => {
  const dir = makeTempDir('republish-ways-');
  const list = (kind, name) => { const file = path.join(dir, `${kind}-${name}.json`); fs.writeFileSync(file, JSON.stringify([{ name }])); return [`--${kind}`, file]; };
  const commandOf = (n) => ['--name', `Overview ${n}`, '--data-sources', 'account', '--model', `model-${n}`, ...list('connectors', `c${n}`), ...list('actions', `a${n}`)];
  const [A, B] = [commandOf('a'), commandOf('b')];
  const [SOURCE_A, SOURCE_B] = ['Stock, edited', 'Stock, edited again'].map((text) => SOURCE.replace('Stock', text));
  const rename = (env, name) => Object.assign(env.server.state.projects.get(env.page()), { name, etag: env.server.nextEtag(), version: env.server.nextVersion(), draft: true });
  const FIELDS = {
    name: { change: (env) => rename(env, 'Theirs'), back: (env, n) => rename(env, `Overview ${n}`) },
    model: { change: (env) => setConfig(env, env.page(), { model: 'theirs' }), back: (env, n) => setConfig(env, env.page(), { model: `model-${n}` }) },
    'data sources': { change: (env) => setConfig(env, env.page(), { dataSources: [] }) },
    'connector bindings': { change: (env) => setConfig(env, env.page(), { connectorBindings: [{ name: 'theirs' }] }) },
    'Custom API bindings': { change: (env) => setConfig(env, env.page(), { actionBindings: [{ name: 'theirs' }] }) },
    'compiled output': { change: (env) => env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.compiled', 'export const theirs = 1;') },
    source: { change: (env) => env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs')) },
  };
  const copy = (map) => new Map([...map].map(([id, row]) => [id, { ...row }]));
  const CASES = {
    'no turn': { before: async () => {} },
    'a turn that stops before its first send': { turn: true, before: async () => {} },
    'a turn that stopped before its send, twice': { turn: true, open: true, stopped: 2, before: async () => {} },
    'a turn the service refused': { turn: true, open: true, before: async (env, run) => { env.fault = { at: '/$batch', refused: true }; failed(await run()); } },
    'a turn sent and lost': { turn: true, open: true, late: true, before: async (env, run) => { env.fault = { at: '/$batch', strand: true }; failed(await run()); } },
    'a turn sent, lost and arrived': { turn: true, before: async (env, run) => { env.fault = LOST; failed(await run()); } },
  };
  for (const [name, { turn, open, stopped = 0, late, before }] of Object.entries(CASES)) {
    const env = await owedUpdate({ args: A });
    env.prompt = 'the edit of the turn';
    const run = (...extra) => { fs.writeFileSync(env.file, SOURCE_B); return env.again(...B, ...extra); };
    const TURN_ID = turn ? ['--turn-id', TURN] : [];
    await before(env, () => run(...TURN_ID));
    const record = path.join(env.dir, '.maker-workspace', 'turns', `${TURN}.json`);
    const saved = { record: fs.existsSync(record), state: Object.fromEntries(Object.entries(env.server.state).map(([key, value]) => [key, value instanceof Map ? copy(value) : value])), live: new Map(env.server.publishedPages), marker: readMarker(env.file) };
    for (const [field, { change, back }] of Object.entries(FIELDS)) {
      const what = `${name}, ${field}`;
      const reset = () => {
        env.server.state = Object.fromEntries(Object.entries(saved.state).map(([key, value]) => [key, value instanceof Map ? copy(value) : value]));
        env.server.publishedPages = new Map(saved.live);
        writeMarker(env.file, saved.marker);
        if (!saved.record) fs.rmSync(record, { force: true });
        change(env);
        env.sent = [];
      };
      reset();
      for (let n = 0; n < stopped; n += 1) failed(await run(...TURN_ID));
      const out = failed(await run(...TURN_ID));
      assert.deepStrictEqual([out.code, env.sent], ['deployed-changed', []], `${what}: ${JSON.stringify(out)}`);
      const said = out.error;
      // A changed source is found before the turn is recorded, so a turn with no record yet is not bound to this command by the stop.
      const bound = Boolean(turn) && (saved.record || field !== 'source');
      // The stop over a source leaves it to the maker to see whether the turn arrived, and names the way for each; here the history is looked at.
      const settles = bound && (open || field === 'source');
      const finished = (how) => {
        const live = layersOf(env, env.page())[1];
        const { model, dataSources, connectorBindings, actionBindings } = JSON.parse(live['config.json']);
        assert.deepStrictEqual([live['src/pages/page.tsx'], env.server.publishedPages.get(env.page()).project.name, model, dataSources, connectorBindings, actionBindings], [SOURCE_B, 'Overview b', 'model-b', ['account'], [{ name: 'cb' }], [{ name: 'ab' }]], `${what}, ${how}`);
        assert.ok(!live['src/pages/page.compiled'].includes('theirs'), what);
      };
      const edits = () => env.server.messagesOf(env.page()).filter((m) => m.message === 'the edit of the turn').length;
      const arrived = turn && edits() > 0;
      let ways = 0;

      if (/To keep (?:that change|it), review (?:it|the page) and publish/.test(said)) {
        ways += 1;
        env.server.otherWorkspacePublishes(env.page());
        assert.deepStrictEqual(layersOf(env, env.page())[0], layersOf(env, env.page())[1], `${what}: their page is live`);
      }
      assert.strictEqual(/What works in both cases/.test(said), settles, `${what}: ${said}`);
      if (settles && !arrived) {
        assert.match(said, /either stopped before it sent this edit, or sent it and got no answer; then it can still arrive/);
        for (const arrives of late ? ['before', 'after'] : ['never']) {
          ways += 1;
          reset();
          const inMaker = /put the page back - in Maker, set the (.+?) to what (this command|your last answered upload of the page) gives, and save it - and then run this same command again, unchanged/.exec(said);
          if (inMaker) { assert.strictEqual(inMaker[1], field); back(env, inMaker[2] === 'this command' ? 'b' : 'a'); } else {
            assert.match(said, /put the page back - run the command of your last answered upload of the page again, with its code file as it was then, --overwrite-deployed added and --turn-id left out - and then run this same command again, unchanged/);
            fs.writeFileSync(env.file, SOURCE_A);
            env.prompt = 'the upload before';
            ok(await env.again(...A, '--overwrite-deployed'));
            env.prompt = 'the edit of the turn';
          }
          const land = env.land;
          if (arrives === 'before') await land();
          const last = await run(...TURN_ID);
          // It arrived over the page that was put back, whose marker knows nothing of it.
          if (arrives === 'before' && !inMaker) {
            assert.match(failed(last).error, /holds the very source of .* If it holds this edit, run this command again with --overwrite-deployed added and --turn-id left out\./);
            ok(await run('--overwrite-deployed'));
          } else ok(last);
          if (arrives === 'after') await land();
          finished(`finishing the turn, the lost send arriving ${arrives}`);
          assert.strictEqual(edits(), 1, `${what}: the history holds the edit once`);
        }
      } else {
        const over = / --overwrite-deployed added/.test(said);
        assert.ok(over, `${what}: ${said}`);
        ways += 1;
        reset();
        assert.strictEqual(/--turn-id left out/.test(said), bound, `${what}: ${said}`);
        ok(await run('--overwrite-deployed', ...(/--turn-id left out/.test(said) ? [] : TURN_ID)));
        finished('replacing it');
      }
      const without = /run this same command again without ((?:--[a-z-]+)(?: and --[a-z-]+)*)/.exec(said);
      if (without) {
        ways += 1;
        reset();
        fs.writeFileSync(env.file, SOURCE_B);
        const left = without[1].split(' and ').filter((flag) => flag !== '--turn-id');
        ok(await uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', env.prompt, '--agent-message', 'm', '--page-id', env.page(), ...B.filter((_, at) => !left.includes(B[at - (at % 2)]))], env.deps));
        assert.strictEqual(sourceOf(env), SOURCE_B);
      }
      assert.ok(ways >= 2, `${what}: a way to keep it and one to replace it`);
    }
  }
});

// The page then holds the very source of the code file, and the base marker vouches for none of it. Off (a source that is the command's own taken for the turn's work, by the prompt
// in the page's history): the first two publish someone's draft, the last two do too, or write over their model, and report a turn that never arrived as done.
for (const [what, { prompt, fault, args, change }] of Object.entries({
  'its own prompt, their compiled output': { prompt: 'an edit', fault: LOST, args: TABLE, change: (env) => CHANGES['the compiled output alone'].make(env, env.page()) },
  'its own prompt, their model, which the command leaves out': { prompt: 'an edit', fault: LOST, args: ['--data-sources', 'account'], change: (env) => THEIR_MODEL.make(env, env.page()) },
  'a prompt used before, their model, which the command gives': { prompt: 'p', fault: { at: '/$batch', refused: true }, args: [...TABLE, '--agent-message', 'another reply'], change: (env) => { env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', fs.readFileSync(env.file, 'utf8')); THEIR_MODEL.make(env, env.page()); } },
  'a prompt used before, their model, which the command leaves out': { prompt: 'p', fault: { at: '/$batch', refused: true }, args: ['--data-sources', 'account'], change: (env) => { env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', fs.readFileSync(env.file, 'utf8')); THEIR_MODEL.make(env, env.page()); } },
})) {
  test(`a turn run again over a page that holds its source and someone's change beside it stops, with nothing sent: ${what}`, async () => {
    const env = world();
    ok(await env.upload(...PLACED, ...TABLE));
    env.prompt = prompt;
    const run = (...extra) => env.edit().upload('--page-id', env.page(), ...args, ...extra);
    env.fault = fault;
    failed(await run('--turn-id', TURN));
    change(env);
    env.sent = [];
    const layers = layersOf(env, env.page());
    const out = failed(await run('--turn-id', TURN));
    assert.deepStrictEqual([out.code, env.sent, layersOf(env, env.page())], ['deployed-changed', [], layers], JSON.stringify(out));
    assert.match(out.error, /holds the very source of .*, saved by an earlier run of this command whose answer was lost or by someone else/);
    assert.doesNotMatch(out.error, /0 lines added|would discard/);
    assert.match(out.error, / --overwrite-deployed added and --turn-id left out/);
    ok(await run('--overwrite-deployed'));
    assert.strictEqual(layersOf(env, env.page())[1]['src/pages/page.tsx'], fs.readFileSync(env.file, 'utf8'));
  });
}

// A maker's change after an update whose publish failed: of a field the command gives, or of the compiled output.
const THEIRS = {
  name: { make: (env) => Object.assign(env.server.state.projects.get(env.page()), { name: 'Theirs', etag: env.server.nextEtag(), version: env.server.nextVersion(), draft: true }), given: '--name' },
  model: { make: (env) => setConfig(env, env.page(), { model: 'their-model' }), given: '--model' },
  'data sources': { make: (env) => setConfig(env, env.page(), { dataSources: [] }), given: '--data-sources' },
  'compiled output': { make: (env) => CHANGES['the compiled output alone'].make(env, env.page()) },
};
const TURNS = { 'without a turn': [], 'under a turn': ['--turn-id', TURN] };
const OTHER_TURN = ['--turn-id', '7c9e6679-7425-40de-944b-e07fc1f90ae7'];
const nameOf = (env) => [env.server.state.projects.get(env.page()).name, env.server.publishedPages.get(env.page()).project.name];
const wholePage = (env) => [nameOf(env), layersOf(env, env.page())];
const owedOf = (env) => { const { publishOwed, sent, later } = readMarker(env.file) || {}; return { publishOwed, sent, later }; };
// Follows the words' way to keep the change: publishes the page as Maker does, then runs each command printed for it, in order. Answers how many there were after the publish.
const keepIt = async (env, words) => {
  const way = /To keep that change, review it and publish page \S+ in Maker(.*?)(?= To replace it| To keep it and still|$)/.exec(words);
  assert.ok(way, words);
  env.server.otherWorkspacePublishes(env.page());
  const commands = [...way[1].matchAll(/node scripts\/(genpage|genpage-base)\.js ([\w-]+(?: --(?:views-only|keep)| --[\w-]+ (?:'[^']*'|[\w./:-]*[\w/-]))+)/g)];
  for (const [, script, line] of commands) {
    const args = [...line.matchAll(/'([^']*)'|(\S+)/g)].map(([, quoted, bare]) => (quoted === undefined ? bare : quoted));
    ok(await (script === 'genpage' ? commandMain : baseMain)(args, env.deps));
  }
  return commands.length;
};

for (const [how, turn] of Object.entries(TURNS)) {
  for (const [field, { make, given }] of Object.entries(THEIRS)) {
    // Off (a draft not held to the publish that is owed): the draft writes the command's value over theirs, and forgets that a publish is owed.
    if (given) test(`a draft run ${how} while a publish is owed stops over the ${field} someone changed, and each way it names works`, async () => {
      const stopped = async () => {
        const env = await owedUpdate({ turn });
        make(env);
        env.server.otherWorkspacePublishes(env.page());
        const before = [wholePage(env), readMarker(env.file)];
        const finish = failed(await env.again(...TABLE));
        env.sent = [];
        const out = failed(await env.again(...TABLE, '--draft', ...(turn.length ? OTHER_TURN : [])));
        assert.deepStrictEqual([out.code, env.sent, [wholePage(env), readMarker(env.file)]], ['deployed-changed', [], before], JSON.stringify(out));
        const unturned = (words) => words.replace(' and --turn-id left out', '').replace(/ That finishes the page, not the turn:[^.]*\./, '');
        assert.strictEqual(unturned(out.error), finish.error, 'the words of the finishing run');
        return { env, words: out.error, theirs: before[0] };
      };
      {
        const { env, words, theirs } = await stopped();
        await keepIt(env, words);
        assert.deepStrictEqual(wholePage(env), theirs);
        ok(await env.edit('Stock, the next edit').again(...TABLE));
      }
      {
        const { env, words, theirs } = await stopped();
        assert.match(words, / --overwrite-deployed added/);
        ok(await env.again(...TABLE, '--draft', '--overwrite-deployed'));
        assert.deepStrictEqual([nameOf(env)[1], liveConfig(env)], [theirs[0][1], JSON.parse(theirs[1][1]['config.json'])], 'theirs is still what is live');
        assert.strictEqual(owedOf(env).publishOwed, true);
        env.sent = [];
        ok(await env.again(...TABLE));
        assert.deepStrictEqual(env.sent.filter((what) => what.endsWith('/$batch')), []);
        assert.deepStrictEqual([nameOf(env), liveConfig(env).model, liveConfig(env).dataSources], [['Overview', 'Overview'], 'our-model', ['account']]);
      }
    });

    // Off (the page not settled by the command the words print): the next edit is refused for the very change its maker has just kept.
    test(`keeping the ${field} someone changed, ${how}, as the stop says: the next edit goes on, and a later change is still caught`, async () => {
      const env = await owedUpdate({ turn });
      make(env);
      const out = failed(await env.again(...TABLE, ...turn));
      assert.strictEqual(out.code, 'deployed-changed');
      const owed = owedOf(env);
      // That somebody published it settles nothing.
      env.server.otherWorkspacePublishes(env.page());
      assert.deepStrictEqual([failed(await env.again(...TABLE, ...turn)).code, owedOf(env)], ['deployed-changed', owed]);
      const theirs = wholePage(env);
      assert.ok(await keepIt(env, out.error) >= 1);
      assert.deepStrictEqual(wholePage(env), theirs, 'the page is as they left it');
      const settled = readMarker(env.file);

      // Changed once more after it was kept.
      setConfig(env, env.page(), { model: 'a-third-model' });
      env.sent = [];
      const later = failed(await env.edit('Stock, the next edit').again(...TABLE));
      assert.deepStrictEqual([later.code, env.sent], ['deployed-changed', []]);
      setConfig(env, env.page(), { model: JSON.parse(theirs[1][0]['config.json']).model });

      if (turn.length) {
        // The turn is another matter, as the words say: it does not go on over a field it gives, and is finished where it gives none.
        fs.writeFileSync(env.file, sourceOf(env));
        const again = await env.again(...TABLE, ...turn);
        if (given) { assert.match(out.error, /this command, run again under its turn id, still stops here/); assert.strictEqual(failed(again).code, 'deployed-changed'); } else { assert.match(out.error, /this command, run again under its turn id, finishes the turn/); ok(again); }
        writeMarker(env.file, settled);
      }
      env.server.otherWorkspacePublishes(env.page());
      ok(await env.edit('Stock, the next edit').again(...TABLE));
      assert.match(sourceOf(env), /the next edit/);
      assert.strictEqual(owedOf(env).publishOwed, undefined);
    });
  }

  test(`a draft run ${how} that goes on keeps the publish that is owed, and what the next run is held to`, async () => {
    const draft = ['--draft', ...(turn.length ? OTHER_TURN : [])];
    // Nothing to write: nothing is learned, and nothing is stopped - a draft neither writes nor publishes what someone changed beside it.
    const env = await owedUpdate({ turn });
    const before = readMarker(env.file);
    ok(await env.again(...TABLE, ...draft));
    assert.deepStrictEqual(readMarker(env.file), before);
    THEIRS['compiled output'].make(env);
    env.sent = [];
    ok(await env.again(...TABLE, '--draft'));
    assert.deepStrictEqual([env.sent.filter((what) => /batch|publish/.test(what)), readMarker(env.file)], [[], before]);
    assert.strictEqual(failed(await env.again(...TABLE)).code, 'deployed-changed');

    // An edit: the next run is held to the page as the draft leaves it, and publishes it.
    const edited = await owedUpdate({ turn });
    ok(await edited.edit('Stock, a draft').again('--data-sources', 'account', '--model', 'draft-model', ...draft));
    assert.strictEqual(owedOf(edited).publishOwed, true);
    assert.match(layersOf(edited, edited.page())[1]['src/pages/page.tsx'], /<div>Stock<\/div>/);
    setConfig(edited, edited.page(), { model: 'their-model' });
    edited.sent = [];
    assert.deepStrictEqual([failed(await edited.again('--data-sources', 'account', '--model', 'draft-model')).code, edited.sent], ['deployed-changed', []]);
    setConfig(edited, edited.page(), { model: 'draft-model' });
    ok(await edited.again('--data-sources', 'account', '--model', 'draft-model'));
    assert.deepStrictEqual([liveConfig(edited).model, owedOf(edited).publishOwed], ['draft-model', undefined]);
    assert.match(layersOf(edited, edited.page())[1]['src/pages/page.tsx'], /Stock, a draft/);

    // One whose answer is lost is this maker's own, as in a run that publishes.
    const lost = await owedUpdate({ turn });
    lost.fault = LOST;
    failed(await lost.edit('Stock, a lost draft').again(...TABLE, '--draft'));
    assert.deepStrictEqual([owedOf(lost).publishOwed, owedOf(lost).later.length], [true, 1]);
    ok(await lost.again(...TABLE));
  });
}

test('a page that reads no table is kept with the one command left, and only what is owed on a page whose source is ours can be', async () => {
  const env = await owedUpdate({ args: ['--model', 'our-model'] });
  const keep = (...more) => baseMain(['check', '--keep', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file, ...more], env.deps);
  THEIRS.model.make(env);
  const out = failed(await env.again('--model', 'our-model'));
  const owed = readMarker(env.file);
  const source = sourceOf(env);
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', source.replace('Stock', 'Theirs'));
  const refused = failed(await keep());
  assert.deepStrictEqual([refused.code, refused.kept, readMarker(env.file)], ['deployed-changed', undefined, owed], JSON.stringify(refused));
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', source);
  env.sent = [];
  assert.strictEqual(await keepIt(env, out.error), 1);
  assert.deepStrictEqual(env.sent, [], 'it writes the marker alone');
  ok(await env.edit('Stock, the next edit').again('--model', 'our-model'));
  const none = failed(await keep());
  assert.match(none.error, /nothing to keep/);
});

// A draft's edit that leaves a field someone changed as it is. Off (the page recorded as the draft leaves it, their field included): theirs counts as sent, and the next upload publishes it
// unseen, or writes the older value over it.
for (const [how, turn] of Object.entries(TURNS)) {
  const draft = ['--draft', ...(turn.length ? OTHER_TURN : [])];
  const NO_MODEL = ['--data-sources', 'account'];
  const drafted = async (args = NO_MODEL, ...more) => {
    const env = await owedUpdate({ turn });
    THEIR_MODEL.make(env, env.page());
    ok(await env.edit('Stock, a draft').again(...args, ...draft, ...more));
    assert.strictEqual(configOf(env, env.page()).model, 'their-model');
    env.sent = [];
    return env;
  };
  for (const [next, args] of Object.entries({ 'that leaves it out again': NO_MODEL, 'that gives it': TABLE })) {
    test(`a draft ${how} beside a model someone set: the next upload ${next} stops, and each way it names ends`, async () => {
      for (const way of ['keep', 'replace']) {
        const env = await drafted();
        const layers = layersOf(env, env.page());
        const out = failed(await env.again(...args));
        assert.deepStrictEqual([out.code, env.sent, layersOf(env, env.page())], ['deployed-changed', [], layers], JSON.stringify(out));
        if (way === 'keep') await keepIt(env, out.error);
        else assert.match(out.error, / --overwrite-deployed added/);
        ok(await (way === 'keep' ? env.again(...NO_MODEL) : env.again(...args, '--overwrite-deployed')));
        assert.deepStrictEqual([liveConfig(env).model, owedOf(env).publishOwed], [way === 'replace' && args === TABLE ? 'our-model' : 'their-model', undefined]);
        assert.match(layersOf(env, env.page())[1]['src/pages/page.tsx'], /Stock, a draft/);
      }
    });
  }

  test(`a draft ${how} told to leave a changed model out, one that replaces the page, and one after the change was kept: each ends`, async () => {
    // The way of the stop that leaves the field out, and then the publish.
    const env = await owedUpdate({ turn });
    THEIR_MODEL.make(env, env.page());
    const out = failed(await env.edit('Stock, a draft').again(...TABLE, ...draft));
    assert.match(out.error, /run this same command again without --model(?: and --turn-id)?: the page is then saved with the model it has now,/);
    ok(await env.again(...NO_MODEL, '--draft'));
    await keepIt(env, failed(await env.again(...NO_MODEL)).error);
    ok(await env.again(...NO_MODEL));
    assert.strictEqual(liveConfig(env).model, 'their-model');
    // What a command that replaces the page leaves out stays as the page has it, as the words say: that page is the maker's choice.
    const replaced = await drafted(NO_MODEL, '--overwrite-deployed');
    ok(await replaced.again(...NO_MODEL));
    assert.strictEqual(liveConfig(replaced).model, 'their-model');
    // Kept first: the draft leaves the model as its maker accepted it.
    const kept = await owedUpdate({ turn });
    THEIR_MODEL.make(kept, kept.page());
    await keepIt(kept, failed(await kept.again(...TABLE)).error);
    ok(await kept.edit('Stock, a draft').again(...NO_MODEL, ...draft));
    ok(await kept.again(...NO_MODEL));
    assert.deepStrictEqual([liveConfig(kept).model, owedOf(kept).publishOwed], ['their-model', undefined]);
  });
}

// Off (the turn said to finish whenever the command gives no field that was changed): the same command under its turn stops again, or writes over what was kept.
test('a stop says that the command finishes its turn once the change is kept only where it does', async () => {
  const unreadable = (env) => { const marker = readMarker(env.file); fs.writeFileSync(path.join(path.dirname(env.file), `.${path.basename(env.file)}.genpage-base.json`), JSON.stringify({ ...marker, later: [{}] })); };
  const compiled = (env) => THEIRS['compiled output'].make(env);
  const model = (env) => THEIRS.model.make(env);
  const applied = ['--turn-id', TURN];
  const CASES = {
    'the compiled output, its turn in the history': { first: applied, change: compiled, turn: applied, finishes: true },
    'the compiled output, a turn of its own': { change: compiled, turn: OTHER_TURN, finishes: true },
    'a model the command leaves out': { change: model, args: ['--data-sources', 'account'], turn: OTHER_TURN, finishes: true },
    'a record that cannot be read, and nothing to write': { change: unreadable, turn: OTHER_TURN, finishes: true },
    'the compiled output, and an edit': { change: compiled, edit: true, turn: OTHER_TURN },
    'a record that cannot be read, and a model it gives': { change: (env) => { unreadable(env); model(env); }, turn: OTHER_TURN },
    'a record that cannot be read, and a model it gives, its turn in the history': { first: applied, change: (env) => { unreadable(env); model(env); }, turn: applied },
  };
  for (const [name, { first = [], change, edit, args = TABLE, turn, finishes = false }] of Object.entries(CASES)) {
    const env = await owedUpdate({ turn: first });
    change(env);
    if (edit) env.edit('Stock, edited once more');
    const out = failed(await env.again(...args, ...turn));
    assert.strictEqual(out.code, 'deployed-changed', name);
    assert.strictEqual(/this command, run again under its turn id, finishes the turn/.test(out.error), finishes, `${name}: ${out.error}`);
    assert.strictEqual(/That finishes the page, not the turn: /.test(out.error), !finishes, name);
    const words = out.error.replace('To keep what it holds', 'To keep that change');
    await keepIt(env, words);
    const kept = wholePage(env);
    if (finishes) {
      ok(await env.again(...args, ...turn));
      assert.deepStrictEqual(wholePage(env), kept, `${name}: what was kept is live`);
      assert.strictEqual(owedOf(env).publishOwed, undefined, name);
    } else {
      if (/still stops here/.test(out.error)) assert.strictEqual(failed(await env.again(...args, ...turn)).code, 'deployed-changed', name);
      ok(await env.edit('Stock, the next edit').again('--data-sources', 'account'));
      assert.deepStrictEqual(liveConfig(env), JSON.parse(kept[1][1]['config.json']), name);
    }
  }
});

test('check --keep is a switch like the others: with =false it keeps nothing', async () => {
  const env = await owedUpdate();
  THEIRS.model.make(env);
  const before = readMarker(env.file);
  const check = (keep) => baseMain(['check', keep, '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps);
  for (const no of ['--keep=false', '--keep=no']) assert.deepStrictEqual([ok(await check(no)).kept, readMarker(env.file)], [undefined, before], no);
  assert.strictEqual(ok(await check('--keep=true')).kept, true);
  assert.notDeepStrictEqual(readMarker(env.file).sent, before.sent);
});

// Off (the field the draft left alone said to be one a value in Maker can put back; or the draft run again to replace the page, which writes nothing, leaving the marker as it is): the turn stops for ever.
for (const [field, { left, gives }] of Object.entries({
  model: { left: ['--data-sources', 'account'], gives: TABLE },
  'data sources': { left: ['--model', 'our-model'], gives: TABLE },
  name: { left: TABLE, gives: TABLE },
})) {
  for (const given of [true, false]) {
    test(`an open turn after a draft that left the ${field} someone changed alone, ${given ? 'given' : 'left out'} by the turn: each way it names ends`, async () => {
      // The upload without --name where the name is what is left out.
      const upload = (env, args, named, ...more) => (named ? env.again(...args, ...more)
        : uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', env.prompt, '--agent-message', 'm', '--page-id', env.page(), ...args, ...more], env.deps));
      const stopped = async () => {
        const env = await owedUpdate();
        THEIRS[field].make(env);
        env.edit('Stock, a draft');
        const draft = (...more) => upload(env, left, field !== 'name', '--draft', ...more);
        env.prompt = 'the draft';
        ok(await draft());
        env.prompt = 'the edit of the turn';
        const turn = () => upload(env, given ? gives : left, given || field !== 'name', ...OTHER_TURN);
        failed(await turn());
        env.sent = [];
        const out = failed(await turn());
        assert.deepStrictEqual([out.code, env.sent], ['deployed-changed', []], JSON.stringify(out));
        return { env, words: out.error, turn, draft };
      };
      const valueOf = (env) => ({ model: liveConfig(env).model, 'data sources': liveConfig(env).dataSources, name: nameOf(env)[1] })[field];
      const [ours, theirs] = { model: ['our-model', 'their-model'], 'data sources': [['account'], []], name: ['Overview', 'Theirs'] }[field];

      const replaced = await stopped();
      assert.match(replaced.words, /put the page back - run the command of your last answered upload of the page again, with its code file as it was then, --overwrite-deployed added and --turn-id left out - and then run this same command again, unchanged/);
      replaced.env.prompt = 'the draft';
      replaced.env.sent = [];
      ok(await replaced.draft('--overwrite-deployed'));
      assert.deepStrictEqual([replaced.env.sent.filter((what) => /batch|publish/.test(what)), owedOf(replaced.env).publishOwed], [[], true], 'the draft again writes and publishes nothing, and the publish stays owed');
      replaced.env.prompt = 'the edit of the turn';
      ok(await replaced.turn());
      assert.deepStrictEqual([valueOf(replaced.env), owedOf(replaced.env).publishOwed], [given ? ours : theirs, undefined]);

      const kept = await stopped();
      await keepIt(kept.env, kept.words);
      kept.env.prompt = 'the next edit';
      ok(await upload(kept.env.edit('Stock, the next edit'), left, field !== 'name'));
      assert.deepStrictEqual([valueOf(kept.env), owedOf(kept.env).publishOwed], [theirs, undefined]);
    });
  }
}

// What the base marker knows of the page's settings (state/genpage-base.js `settings`): what this maker gave or downloaded, and nothing the page was merely found to hold.
const known = (env) => readMarker(env.file).settings;
const marksOf = (fields) => settingsMarks(fields, Object.keys(fields));
test('an upload records the settings it gives, keeps what was known of those it leaves out, and never takes over what the page holds', async () => {
  const env = world();
  ok(await uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', 'p', '--agent-message', 'm', ...PLACED, ...TABLE], env.deps));
  const created = { ...marksOf({ name: 'Generative page', dataSources: ['account'], model: 'our-model' }), connectorBindings: null, actionBindings: null };
  assert.deepStrictEqual(known(env), created, 'a create: every setting, the name it fills in included');
  THEIR_MODEL.make(env, env.page());
  ok(await env.edit().upload('--page-id', env.page(), '--data-sources', 'account'));
  assert.strictEqual(configOf(env, env.page()).model, 'their-model');
  assert.deepStrictEqual(known(env), { ...created, ...marksOf({ name: 'Overview' }) }, 'an update without --model');
  // One that replaces the page: what it leaves out stays as the page has it, as its words say, and is the maker's choice from then on.
  ok(await env.edit('Stock, a draft').upload('--page-id', env.page(), '--draft', '--overwrite-deployed', '--clear-data-sources'));
  assert.deepStrictEqual(known(env), { ...created, ...marksOf({ name: 'Overview', dataSources: [], model: 'their-model' }) });
  // The marker of an earlier version knows none; an upload fills in what it gives.
  const { settings, ...older } = readMarker(env.file);
  writeMarker(env.file, older);
  assert.strictEqual(known(env), undefined);
  ok(await env.edit('Stock, later').upload('--page-id', env.page(), '--model', 'model-b'));
  assert.deepStrictEqual(known(env), marksOf({ name: 'Overview', model: 'model-b' }));
});

test('an update whose answer is lost records what it sent beside what was known, and the next answered write drops it', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const before = known(env);
  const lose = async (...args) => { env.fault = LOST; assert.strictEqual(failed(await env.upload('--page-id', env.page(), ...args)).code, 'PUSH_OUTCOME_UNKNOWN'); };
  await lose('--model', 'model-b');
  const sent = { source: readMarker(env.file).deployedSha256, settings: { ...before, ...marksOf({ model: 'model-b' }) }, runtime: require('node:crypto').createHash('sha256').update(env.server.rowText(env.page(), 'src/pages/page.compiled')).digest('hex') };
  assert.deepStrictEqual([known(env), readMarker(env.file).settingsSent], [before, [sent]]);
  // The page holds the lost write, so the same command writes nothing; its answer settles it.
  env.sent = [];
  ok(await env.upload('--page-id', env.page(), '--model', 'model-b'));
  assert.deepStrictEqual([env.sent.includes('postRaw /$batch'), known(env), readMarker(env.file).settingsSent], [false, sent.settings, undefined]);
  // A lost write of source and settings: recorded again (genpage-base.js record) over the page that holds it, the file's settings are the ones that write sent.
  env.edit();
  await lose('--model', 'model-c');
  await baseMain(['record', '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps);
  assert.deepStrictEqual(known(env), { ...before, ...marksOf({ model: 'model-c' }) });
});

test(`${RELEASED.version} reads a marker with settings as the one it knows`, { skip: skipWithoutRelease(RELEASED) }, async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const { settings, ...rest } = readMarker(env.file);
  assert.deepStrictEqual(Object.keys(settings), SETTINGS);
  assert.deepStrictEqual(requireRelease(RELEASED, 'genpage-base.js').readMarker(env.file), rest);
});

// An ordinary update: the upload before it was answered and published, so nothing is owed. Off (the settings not held to what is known of them): the older value goes back over theirs, and live.
for (const [what, change] of Object.entries({ 'the model they set': CHANGES['the model they set'], 'a table they removed': CHANGES['a table they removed'] })) {
  for (const [from, first] of Object.entries({
    'the create': async (env) => { ok(await env.upload(...PLACED, ...TABLE)); },
    'an update': async (env) => { ok(await env.upload(...PLACED, ...TABLE)); ok(await env.edit().upload('--page-id', env.page(), ...TABLE)); },
  })) {
    test(`an ordinary update after ${from}, over ${what}, stops with nothing sent`, async () => {
      const env = world();
      await first(env);
      change.make(env, env.page());
      const theirs = change.held(env, env.page());
      env.sent = [];
      const out = await env.edit('Stock, edited later').upload('--page-id', env.page(), ...TABLE);
      assert.deepStrictEqual([out.ok, out.code, env.sent, change.held(env, env.page())], [false, 'deployed-changed', [], theirs], JSON.stringify(out));
    });
  }
}

// What an answered run left alone is on record as sent when its own publish failed too: only the marker's settings say that it is another maker's.
test('the retry of a failed publish does not write over a model that a run in between left alone', async () => {
  const env = await owedUpdate();
  THEIR_MODEL.make(env, env.page());
  env.fault = { at: 'page', applied: false };
  failed(await env.edit('Stock, edited again').again('--data-sources', 'account')); // no --model: theirs stays, and this publish fails as well
  env.sent = [];
  const out = await env.again(...TABLE);
  assert.deepStrictEqual([out.ok, out.code, env.sent, configOf(env, env.page()).model], [false, 'deployed-changed', [], 'their-model'], JSON.stringify(out));
});

// Every way of the stop, followed to the letter, for a code file in a folder of its own and for one in a folder named after the page: the command goes on, and so does the next ordinary update.
// Off (the page's settings not taken over by check --keep; or the words without the flag to leave out): the next upload stops for the very change that was kept, or writes over it.
const FIELDS = {
  name: { args: ['--name', 'Mine'], theirs: (env) => THEIRS.name.make(env), flag: '--name', of: (env) => nameOf(env)[0] },
  model: { args: ['--model', 'model-b'], theirs: (env) => setConfig(env, env.page(), { model: 'their-model' }), flag: '--model' },
  dataSources: { args: ['--data-sources', 'account'], first: ['--data-sources', 'account'], theirs: (env) => setConfig(env, env.page(), { dataSources: [] }), flag: '--data-sources' },
  connectorBindings: { args: (env) => ['--connectors', json(env, 'c', [{ name: 'ours' }])], theirs: (env) => setConfig(env, env.page(), { connectorBindings: [{ name: 'theirs' }] }), flag: '--connectors' },
  actionBindings: { args: (env) => ['--actions', json(env, 'a', [{ name: 'ours' }])], theirs: (env) => setConfig(env, env.page(), { actionBindings: [{ name: 'theirs' }] }), flag: '--actions' },
};
const json = (env, name, value) => { const file = path.join(path.dirname(env.file), `${name}.json`); fs.writeFileSync(file, JSON.stringify(value)); return file; };
for (const [key, field] of Object.entries(FIELDS)) {
  for (const turn of [[], ['--turn-id', TURN]]) for (const way of ['keep', 'take', 'replace', 'alone']) {
    test(`a settings stop over the ${key}${turn.length ? ', under a turn' : ''}: ${way}`, async () => {
      const env = world();
      ok(await env.upload(...PLACED, ...(field.first || [])));
      const page = env.page();
      if (turn.length) {
        const dir = path.join(makeTempDir('republish-'), page);
        fs.mkdirSync(dir);
        for (const name of ['page.tsx', '.page.tsx.genpage-base.json']) fs.copyFileSync(path.join(path.dirname(env.file), name), path.join(dir, name));
        fs.writeFileSync(path.join(dir, 'config.json'), '{"dataSources":[],"model":"an-old-download"}');
        env.file = path.join(dir, 'page.tsx');
      }
      field.theirs(env);
      const valueOf = field.of || (() => configOf(env, page)[key]);
      const theirs = valueOf(env);
      const given = typeof field.args === 'function' ? field.args(env) : field.args;
      const edit = (text) => fs.writeFileSync(env.file, SOURCE.replace('Stock', text));
      const run = (args, ...more) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', env.prompt, '--agent-message', 'm', '--page-id', page, ...args, ...more], env.deps);
      if (way !== 'alone') edit('Stock, edited');
      env.prompt = 'the edit';
      env.sent = [];
      const out = failed(await run(given, ...turn));
      assert.deepStrictEqual([out.code, out.outcome, env.sent], ['deployed-changed', 'nothing', []], JSON.stringify(out));
      const without = `run this same command again without ${field.flag}:`;
      if (way === 'alone') { assert.ok(!out.error.includes(without)); assert.match(out.error, /do nothing: the page has everything else/); assert.deepStrictEqual(valueOf(env), theirs); return; }
      if (way === 'keep') { assert.ok(out.error.includes(without), out.error); ok(await run([], ...turn)); }
      if (way === 'take') {
        await runKeep(env, out.error);
        const it = ['name', 'model'].includes(key) ? 'it' : 'them';
        assert.ok(out.error.includes(`an upload after that, with ${field.flag} left out, keeps ${it}, and one that gives a value writes it`), out.error);
        ok(await run([], ...turn));
      }
      if (way === 'replace') { assert.match(out.error, /with --overwrite-deployed added/); ok(await run(given, '--overwrite-deployed', ...turn)); }
      const kept = way !== 'replace';
      assert.strictEqual(isDeepStrictEqual(valueOf(env), theirs), kept);
      assert.match(sourceOf(env), /Stock, edited/);
      edit('Stock, next');
      env.prompt = 'the next edit';
      ok(await run(kept ? [] : given));
      assert.strictEqual(isDeepStrictEqual(valueOf(env), theirs), kept);
      if (way !== 'take') return;
      edit('Stock, last');
      ok(await run(given));
      assert.ok(!isDeepStrictEqual(valueOf(env), theirs), 'a value that is given is written');
    });
  }
}

test('a turn sent and lost, and then a setting changed: the words settle the turn', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const run = () => env.upload('--page-id', env.page(), '--data-sources', 'account', '--model', 'model-b', '--turn-id', TURN);
  env.prompt = 'an edit of its own'; // the history tells a turn by its prompt
  env.fault = { at: '/$batch', strand: true };
  assert.strictEqual(failed(await run()).outcome, 'unknown');
  THEIR_MODEL.make(env, env.page());
  const out = failed(await run());
  assert.strictEqual(out.code, 'deployed-changed');
  assert.doesNotMatch(out.error, /without --model/);
  await goOnWithTurn(env, out.error);
  ok(await run());
  assert.strictEqual(configOf(env, env.page()).model, 'model-b');
});

test('a turn sent and lost that gives the tables someone changed, after an upload that left them out: the words settle the turn', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.prompt = 'the last answered upload';
  ok(await env.edit('Stock, answered').upload('--page-id', env.page(), '--model', 'our-model'));
  env.prompt = 'the edit of the turn';
  const run = () => env.edit('Stock, the turn').upload('--page-id', env.page(), ...TABLE, '--turn-id', TURN);
  env.fault = { at: '/$batch', strand: true };
  failed(await run());
  setConfig(env, env.page(), { dataSources: [] });
  const out = failed(await run());
  await goOnWithTurn(env, out.error);
  ok(await run());
  assert.deepStrictEqual([configOf(env, env.page()).dataSources, sourceOf(env)], [['account'], SOURCE.replace('Stock', 'Stock, the turn')]);
});

test('what goes on: a value the page holds, the page as known, their value in a field left out, and a third value after a lost write', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  THEIR_MODEL.make(env, env.page());
  ok(await env.edit('one').upload('--page-id', env.page(), '--model', 'their-model'));
  ok(await env.edit('two').upload('--page-id', env.page(), '--model', 'model-b'));
  env.fault = LOST;
  failed(await env.upload('--page-id', env.page(), '--model', 'model-c'));
  ok(await env.upload('--page-id', env.page(), '--model', 'model-d'));
  assert.strictEqual(configOf(env, env.page()).model, 'model-d');
  // The lost write's settings under another source are nobody's we know.
  env.fault = LOST;
  failed(await env.edit('three').upload('--page-id', env.page(), '--model', 'model-e'));
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'two'));
  assert.strictEqual(failed(await env.upload('--page-id', env.page(), '--model', 'model-f')).code, 'deployed-changed');
});

// What a prompt in Maker leaves in a page, as measured, with no model picked: its own model, two settings the SDK does not model, and the code as LF with no final newline.
const TOOLS = { configurableTools: ['generate_stock_images'], enabledTools: ['generate_stock_images', 'review_code_compliance'] };
const makerPrompt = (env, { code = (text) => text } = {}) => {
  setConfig(env, env.page(), { model: 'gpt-6-luna', ...TOOLS });
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', code(sourceOf(env)).replace(/\r\n/g, '\n').replace(/\n$/, ''));
};
const toolsOf = (env) => { const { configurableTools, enabledTools } = configOf(env, env.page()); return { configurableTools, enabledTools }; };

test('after a prompt in Maker that left the code as it was: line ends and the final newline are no edit, its settings survive an upload, and its model is not said to be a choice', async () => {
  const env = world();
  const crlf = SOURCE.replace(/\n/g, '\r\n');
  fs.writeFileSync(env.file, crlf);
  ok(await env.upload(...PLACED, ...TABLE));
  makerPrompt(env);
  ok(await env.upload('--page-id', env.page(), '--data-sources', 'account'));
  assert.deepStrictEqual([sourceOf(env), configOf(env, env.page()).model, toolsOf(env)], [crlf, 'gpt-6-luna', TOOLS]);
  const out = failed(await env.edit().upload('--page-id', env.page(), ...TABLE));
  assert.match(out.error, /its model is not what was given.*A prompt in Maker writes a model of its own to the page, also when nobody picked one/);
  ok(await env.upload('--page-id', env.page(), '--data-sources', 'account'));
  ok(await env.edit('Stock, replaced').upload('--page-id', env.page(), '--clear-data-sources', '--model', 'model-b', '--overwrite-deployed'));
  assert.deepStrictEqual(configOf(env, env.page()), { dataSources: [], model: 'model-b', ...TOOLS }, 'an upload that writes the settings keeps the two it does not know');
  assert.deepStrictEqual(liveConfig(env), configOf(env, env.page()));
});

// Off (the model kept over another source): the maker takes over the code the prompt wrote, and is stopped again by the model that came with it.
test('after a prompt in Maker that changed the code: once the maker has taken that code over, its model does not stop them again', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  makerPrompt(env, { code: (text) => text.replace('Stock', 'Stock, prompted') });
  env.edit('Stock, prompted and merged');
  const out = failed(await env.upload('--page-id', env.page(), ...TABLE));
  assert.ok(out.code === 'deployed-changed' && out.deployedCopy, JSON.stringify(out));
  ok(await baseMain(['record', '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file, '--deployed-sha256', pageHash(sourceOf(env))], env.deps));
  assert.deepStrictEqual(Object.keys(known(env)), ['name', 'dataSources', 'connectorBindings', 'actionBindings']);
  ok(await env.upload('--page-id', env.page(), ...TABLE));
  assert.deepStrictEqual(configOf(env, env.page()), { ...TOOLS, dataSources: ['account'], model: 'our-model' });
});

test('what is no change: a publish made elsewhere, no table where none was given, and the settings in another order beside two the SDK does not model', async () => {
  const env = world();
  ok(await env.upload(...PLACED));
  assert.deepStrictEqual(configOf(env, env.page()).dataSources, []);
  env.server.otherWorkspacePublishes(env.page());
  ok(await env.edit().upload('--page-id', env.page(), ...TABLE, '--actions', json(env, 'a', [{ name: 'ours', type: 'x' }])));
  env.server.otherWorkspaceDraft(env.page(), 'config.json', JSON.stringify({ dataSources: ['account'], actionBindings: [{ type: 'x', name: 'ours' }], model: 'our-model', ...TOOLS }));
  ok(await env.edit('Stock, later').upload('--page-id', env.page(), '--data-sources', 'account', '--model', 'model-b', '--actions', json(env, 'a', [{ name: 'new' }])));
  assert.deepStrictEqual(configOf(env, env.page()), { dataSources: ['account'], actionBindings: [{ name: 'new' }], model: 'model-b', ...TOOLS });
});

// The words of every way that keeps a change, to the letter: the next upload leaves out what they say. Off (the flag not named): an upload that gives the field as before writes over what was kept.
for (const [field, { make, given }] of Object.entries(THEIRS)) {
  test(`keeping the ${field} someone changed on a page whose publish is owed: the next upload, made as the words say, leaves it, and so do those after it`, async () => {
    const env = await owedUpdate();
    make(env);
    const out = failed(await env.again(...TABLE));
    const said = / which lets your next upload start from the page as it is then(?:: make that one with (--[\w-]+) left out, or it writes over what you kept)?\./.exec(out.error);
    assert.ok(said, out.error);
    assert.strictEqual(said[1], given);
    await keepIt(env, out.error);
    const theirs = { name: nameOf(env)[0], ...configOf(env, env.page()) };
    const args = ['--name', 'Overview', ...TABLE];
    const at = args.indexOf(said[1]);
    const left = at < 0 ? args : args.toSpliced(at, 2);
    for (const text of ['Stock, the next edit', 'Stock, and one more']) {
      fs.writeFileSync(env.file, SOURCE.replace('Stock', text));
      ok(await uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', text, '--agent-message', 'm', '--page-id', env.page(), ...left], env.deps));
      assert.deepStrictEqual([{ name: nameOf(env)[0], ...configOf(env, env.page()) }, { name: nameOf(env)[1], ...liveConfig(env) }], [theirs, theirs], text);
    }
  });
}

test('check --keep over a page whose source was changed too names what to leave out of the upload that replaces it, and that upload keeps it', async () => {
  for (const owes of [true, false]) {
    const env = owes ? await owedUpdate() : world();
    if (!owes) ok(await env.upload(...PLACED, ...TABLE));
    THEIRS.name.make(env);
    THEIR_MODEL.make(env, env.page());
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', sourceOf(env).replace('Stock', 'Theirs'));
    const before = readMarker(env.file);
    const out = failed(await baseMain(['check', '--keep', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps));
    assert.deepStrictEqual([out.code, readMarker(env.file)], ['deployed-changed', before]);
    assert.match(out.error, /take it into the file, and then upload it with --overwrite-deployed added and --name and --model left out, or it writes over what you want to keep\. Nothing was recorded\./);
    fs.writeFileSync(env.file, sourceOf(env).replace('Theirs', 'Theirs and mine'));
    ok(await uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', 'merged', '--agent-message', 'm', '--page-id', env.page(), '--data-sources', 'account', '--overwrite-deployed'], env.deps));
    assert.deepStrictEqual([nameOf(env), liveConfig(env).model], [['Theirs', 'Theirs'], 'their-model']);
    assert.match(sourceOf(env), /Theirs and mine/);
  }
});

test('the way that leaves a field out of a draft says that the upload that publishes it stops once more, and it does, and ends', async () => {
  const env = await owedUpdate();
  THEIR_MODEL.make(env, env.page());
  const out = failed(await env.edit('Stock, a draft').again(...TABLE, '--draft'));
  assert.match(out.error, /without --model: the page is then saved with the model it has now, and the upload that publishes it stops over that once more, for you to keep or to replace\./);
  ok(await env.again('--data-sources', 'account', '--draft'));
  const again = failed(await env.again('--data-sources', 'account'));
  await keepIt(env, again.error);
  ok(await env.again('--data-sources', 'account'));
  assert.deepStrictEqual([liveConfig(env).model, owedOf(env).publishOwed], ['their-model', undefined]);
});

// Off (a value that no page holds, or a model, said to be one Maker can put back): the way printed cannot be taken, or is taken and stops again for ever. Maker saves a model only with a prompt.
test('a stop under an open turn names a way that ends, whatever is known of the setting: nothing readable, an empty model, a name', async () => {
  const CASES = {
    'a record that cannot be read': { known: { model: 'not a hash' }, make: THEIRS.model.make, args: ['--model', 'model-b'] },
    'a model known to be empty': { known: { model: null }, make: THEIRS.model.make, args: ['--model', 'model-b'] },
    'a name whose record cannot be read': { known: { name: 7 }, make: THEIRS.name.make, args: ['--name', 'Mine'] },
    'a name': { make: THEIRS.name.make, args: ['--name', 'Mine'] },
  };
  for (const [what, { known: recorded = {}, make, args }] of Object.entries(CASES)) {
    const env = world();
    ok(await env.upload(...PLACED));
    const marker = readMarker(env.file);
    fs.writeFileSync(path.join(path.dirname(env.file), `.${path.basename(env.file)}.genpage-base.json`), JSON.stringify({ ...marker, settings: { ...marker.settings, ...recorded } }));
    env.edit('Stock, under the turn');
    env.prompt = 'the edit of the turn';
    const run = (...more) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', env.prompt, '--agent-message', 'm', '--page-id', env.page(), ...more, '--turn-id', TURN], env.deps);
    // The turn is bound by a run that gives what the page holds already, as far as is known, and is refused by the service: the record of it stays open.
    env.fault = { at: '/$batch', refused: true };
    const blocked = readMarker(env.file);
    writeMarker(env.file, { ...blocked, settings: undefined });
    failed(await run(...args));
    writeMarker(env.file, blocked);
    make(env);
    env.sent = [];
    const out = failed(await run(...args));
    assert.deepStrictEqual([out.code, env.sent], ['deployed-changed', []], `${what}: ${JSON.stringify(out)}`);
    await goOnWithTurn(env, out.error);
    ok(await run(...args));
    assert.deepStrictEqual([args[0] === '--name' ? nameOf(env) : liveConfig(env).model, sourceOf(env)], [args[0] === '--name' ? ['Mine', 'Mine'] : 'model-b', SOURCE.replace('Stock', 'Stock, under the turn')], what);
    assert.strictEqual(env.server.messagesOf(env.page()).filter((m) => m.message === 'the edit of the turn').length, 1, what);
  }
});

// Off (the marker written after a lost answer stamped as the one before it): the download that is older than the write is taken for the newer of the two.
test('a page recorded again after a write without an answer is recorded as that write sent it, not as the download before it', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const dir = path.join(makeTempDir('republish-'), env.page());
  fs.mkdirSync(dir);
  env.file = path.join(dir, 'page.tsx');
  fs.writeFileSync(env.file, sourceOf(env));
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, env.server.rowText(env.page(), 'config.json'));
  const record = () => baseMain(['record', '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps);
  const at = new Date(Date.parse(ok(await record()).recordedAt));
  fs.utimesSync(config, at, at); // downloaded and recorded in the same millisecond
  const run = (text, ...args) => { fs.writeFileSync(env.file, SOURCE.replace('Stock', text)); return uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', text, '--agent-message', 'm', '--page-id', env.page(), ...args], env.deps); };
  env.fault = LOST;
  failed(await run('Stock, lost', '--model', 'model-b'));
  ok(await record());
  assert.strictEqual(known(env).model, marksOf({ model: 'model-b' }).model);
  ok(await run('Stock, after it', '--model', 'model-c'));
  assert.strictEqual(liveConfig(env).model, 'model-c');
});

// Off (what was sent alone compared, over what was last given): the model is the one the run in between left alone, and the way printed writes over it without a word.
test('check --keep over a changed source names a setting that a run in between, whose publish failed too, had left alone', async () => {
  const env = await owedUpdate();
  THEIR_MODEL.make(env, env.page());
  env.fault = { at: 'page', applied: false };
  failed(await env.edit('Stock, edited again').again('--data-sources', 'account'));
  assert.strictEqual(failed(await env.again(...TABLE)).code, 'deployed-changed');
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', sourceOf(env).replace('Stock', 'Theirs'));
  const out = failed(await baseMain(['check', '--keep', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps));
  assert.match(out.error, /upload it with --overwrite-deployed added and --model left out, or it writes over what you want to keep\./);
  fs.writeFileSync(env.file, sourceOf(env).replace('Theirs', 'Theirs and mine'));
  ok(await env.again('--data-sources', 'account', '--overwrite-deployed'));
  assert.strictEqual(liveConfig(env).model, 'their-model');
  assert.match(layersOf(env, env.page())[1]['src/pages/page.tsx'], /Theirs and mine/);
});

// A turn is known by the ids of its two messages, not by what they say: a prompt and a reply are often those of an earlier edit ("p" and "m" here, as the create's).
const messageReads = (env) => env.reads.filter((read) => /agentconversationmessages\?\$select=agentconversationmessageid&/.test(read)).length;
for (const [what, fault] of Object.entries({ 'was refused': { at: '/$batch', refused: true }, 'was lost and did not arrive': { at: '/$batch', strand: true } })) {
  // Off (the turn looked up by its words): it reads as applied, and the same command stops for good though nobody changed the page.
  test(`an edit whose send ${what}, with the words of an earlier edit, goes on under its turn`, async () => {
    for (const theirs of [false, true]) {
      const env = world();
      ok(await env.upload(...PLACED, ...TABLE));
      const run = () => env.edit().upload('--page-id', env.page(), ...TABLE, '--turn-id', TURN);
      env.fault = fault;
      failed(await run());
      if (theirs) {
        THEIR_MODEL.make(env, env.page());
        const out = failed(await run());
        assert.deepStrictEqual([out.code, configOf(env, env.page()).model], ['deployed-changed', 'their-model']);
        await goOnWithTurn(env, out.error);
      }
      env.reads = [];
      ok(await run());
      assert.strictEqual(messageReads(env), 1);
      assert.match(sourceOf(env), /Stock, edited/);
      assert.deepStrictEqual(layersOf(env, env.page())[0], layersOf(env, env.page())[1]);
      assert.strictEqual(configOf(env, env.page()).model, 'our-model');
      env.reads = [];
      assert.strictEqual(ok(await run()).unchanged, true, 'and once more it is done');
      assert.strictEqual(messageReads(env), 0, 'a run with nothing to write asks nothing more');
    }
  });
}
test('a turn that was applied, with the words of an earlier edit, still stops over what someone changed since; so does one nobody can look up', async () => {
  for (const unread of [false, true]) {
    const env = world();
    ok(await env.upload(...PLACED, ...TABLE));
    const run = () => env.edit().upload('--page-id', env.page(), ...TABLE, '--turn-id', TURN);
    if (unread) { env.fault = { at: '/$batch', refused: true }; failed(await run()); env.unread = (route, plain, url) => /agentconversationmessages\?\$select=agentconversationmessageid&/.test(url); } else ok(await run());
    THEIR_MODEL.make(env, env.page());
    env.sent = [];
    const out = failed(await run());
    assert.deepStrictEqual([out.code, env.sent, configOf(env, env.page()).model], ['deployed-changed', [], 'their-model'], JSON.stringify(out));
    assert.match(out.error, unread ? /it does not hold the source, model that run sent/ : /it does not hold the model that run sent/);
  }
});

// The answer to an update was lost, the write had arrived, and then someone changed a setting: the page holds the file's own source. Each way, to its end.
for (const turn of [[], ['--turn-id', TURN]]) for (const [key, field] of Object.entries(FIELDS)) {
  // Off: "replace" says nothing of the setting it writes over, and check --keep asks for a change the file has.
  test(`a lost answer whose write arrived, and then ${key} changed${turn.length ? ', under a turn' : ''}: the stop names what replacing writes over, and keeping and replacing both end`, async () => {
    for (const way of ['keep', 'leave out', 'replace']) {
      const env = world();
      ok(await env.upload(...PLACED, ...(field.first || [])));
      const page = env.page();
      const given = typeof field.args === 'function' ? field.args(env) : field.args;
      env.prompt = 'the edit';
      const run = (args, ...more) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', env.prompt, '--agent-message', 'm', '--page-id', page, ...args, ...more], env.deps);
      env.edit();
      env.fault = { at: '/$batch', applied: true, then: (e) => { e.unread = (route, plain) => !plain && /^\/uxagentprojects\(/.test(route); } };
      failed(await run(given, ...turn));
      env.unread = null;
      field.theirs(env);
      const valueOf = field.of || (() => configOf(env, page)[key]);
      const theirs = valueOf(env);
      const marker = readMarker(env.file);
      env.sent = [];
      const out = failed(await run(given, ...turn));
      assert.deepStrictEqual([out.code, env.sent], ['deployed-changed', []], JSON.stringify(out));
      const words = { name: 'name', model: 'model', dataSources: 'data sources', connectorBindings: 'connector bindings', actionBindings: 'Custom API bindings' }[key];
      assert.ok(out.error.includes(`That also writes the ${words} this command gives over the ${words} the page has now; with ${field.flag} left out it keeps ${['name', 'model'].includes(key) ? 'it' : 'them'}.`), out.error);
      if (way === 'keep') {
        env.server.otherWorkspacePublishes(page);
        await runKeep(env, out.error);
        assert.ok(out.error.includes(`make that one with ${field.flag} left out, or it writes over what you kept`), out.error);
        assert.notDeepStrictEqual(readMarker(env.file), marker);
      } else ok(await run(way === 'replace' ? given : [], '--overwrite-deployed'));
      assert.strictEqual(isDeepStrictEqual(valueOf(env), theirs), way !== 'replace', way);
      assert.deepStrictEqual(layersOf(env, page)[0]['src/pages/page.tsx'], layersOf(env, page)[1]['src/pages/page.tsx']);
      env.edit('Stock, next');
      env.prompt = 'the next edit';
      ok(await run(way === 'replace' ? given : []));
      assert.strictEqual(isDeepStrictEqual(valueOf(env), theirs), way !== 'replace', way);
      assert.deepStrictEqual(layersOf(env, page)[0], layersOf(env, page)[1]);
    }
  });
}
test('check --keep over a page that holds the file\'s own source and nothing that was changed records that source, and no one else\'s code', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.edit();
  const keep = () => baseMain(['check', '--keep', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps);
  const before = readMarker(env.file);
  assert.match(failed(await keep()).error, /there is nothing to keep/);
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', fs.readFileSync(env.file, 'utf8'));
  assert.strictEqual(ok(await keep()).kept, true);
  assert.notStrictEqual(readMarker(env.file).deployedSha256, before.deployedSha256);
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
  assert.match(failed(await keep()).error, /your file does not have that change/);
});

// Changing the tables compiles the page again, so its compiled output differs too. It is made of the source the earlier run sent and their tables, and a run with an edit makes it again of both.
for (const turn of [[], ['--turn-id', TURN]]) {
  test(`tables someone changed after a publish that failed${turn.length ? ', under a turn' : ''}: the same command without --data-sources keeps them and saves the edit`, async () => {
    const env = await owedUpdate();
    const recompiled = (e) => { TABLES.make(e, e.page()); CHANGES['the compiled output alone'].make(e, e.page()); };
    recompiled(env);
    env.prompt = 'the next edit';
    env.edit('Stock, next');
    const out = failed(await env.again(...TABLE, ...turn));
    const said = stopsOver(env, out, 'data sources');
    assert.match(said, new RegExp(` run this same command again without --data-sources${turn.length ? ' and --turn-id' : ''}: the page is then published with the data sources it has now\\.`));
    ok(await env.again('--model', 'our-model'));
    assert.deepStrictEqual([liveConfig(env).dataSources, liveConfig(env).model], [[], 'our-model']);
    assert.match(layersOf(env, env.page())[1]['src/pages/page.tsx'], /Stock, next/);
    assert.match(layersOf(env, env.page())[1]['src/pages/page.compiled'], /Stock, next/);
  });
}
test('a compiled output someone replaced is still a change of its own: without changed tables, and beside changed code', async () => {
  const env = await owedUpdate();
  CHANGES['the compiled output alone'].make(env, env.page());
  env.edit('Stock, next');
  const said = stopsOver(env, failed(await env.again(...TABLE)), 'compiled output');
  assert.doesNotMatch(said, /run this same command again without/);
  // And a run that has nothing to write is held to all of it: tables and compiled output.
  const again = await owedUpdate();
  TABLES.make(again, again.page());
  CHANGES['the compiled output alone'].make(again, again.page());
  stopsOver(again, failed(await again.again()), 'data sources, compiled output');
  // Giving the tables is something to write, so their tables are the one change; left out, nothing is left to write, and that way is not offered.
  assert.doesNotMatch(stopsOver(again, failed(await again.again(...TABLE)), 'data sources'), /run this same command again without/);
});

// Off (the source the upload compared not handed on to the update): their code, saved between the two reads, is written over and published without --overwrite-deployed.
for (const [what, before] of Object.entries({
  'an ordinary update': null,
  'the retry of a turn that was refused, with the words of an earlier edit': { at: '/$batch', refused: true },
  'the retry of a turn that was lost and did not arrive, with the words of an earlier edit': { at: '/$batch', strand: true },
})) {
  test(`a source someone saved between the upload's comparison and the update's own read stops ${what}`, async () => {
    for (const their of ['Theirs', null]) {
      const env = world();
      ok(await env.upload(...PLACED, ...TABLE));
      const page = env.page();
      const run = () => env.edit().upload('--page-id', page, ...TABLE, ...(before ? ['--turn-id', TURN] : []));
      if (before) { env.fault = before; failed(await run()); }
      const theirs = their ? SOURCE.replace('Stock', their) : SOURCE.replace(/\n/g, '\r\n'); // line endings alone are no change
      let reads = 0;
      env.onRead = (route) => { if (route.toLowerCase() === `/uxagentprojects(${page})` && ++reads === 2) env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', theirs); };
      env.sent = [];
      const out = await run();
      assert.ok(reads >= 2);
      if (!their) { ok(out); continue; }
      failed(out);
      assert.deepStrictEqual([out.code, out.outcome, out.turnId, env.sent, sourceOf(env)], ['deployed-changed', 'nothing', before ? TURN : undefined, [], theirs], JSON.stringify(out));
      assert.match(out.error, /has changed since the base marker was recorded .* this upload would discard those edits/);
      assert.strictEqual(fs.readFileSync(out.deployedCopy, 'utf8'), theirs);
      assert.doesNotMatch(layersOf(env, page)[1]['src/pages/page.tsx'], /Theirs|edited/);
      // The run after it finds the change before anything else, and says the same.
      const { outcome, turnId, ...stop } = out;
      const { turnId: again, ...next } = failed(await run());
      assert.deepStrictEqual(next, stop);
      ok(await env.upload('--page-id', page, ...TABLE, '--overwrite-deployed'));
      assert.match(sourceOf(env), /Stock, edited/);
    }
  });
}

// A page of a list can be empty and lead to another. Off (no rows taken for none): the turn counts as never applied, and the code someone put back after it is written over.
for (const [what, more] of Object.entries({ 'a next link': { '@odata.nextLink': `${INSTANCE}/api/data/v9.2/agentconversationmessages?$skiptoken=1` }, 'more records': { '@Microsoft.Dynamics.CRM.morerecords': true } })) {
  test(`an empty answer with ${what} does not prove that a turn is not in the history`, async () => {
    const env = world();
    ok(await env.upload(...PLACED, ...TABLE));
    const marker = readMarker(env.file);
    const run = () => env.edit().upload('--page-id', env.page(), ...TABLE, '--turn-id', TURN);
    ok(await run());
    writeMarker(env.file, marker); // as if that run had ended before it could record its write
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE);
    let asked = 0;
    env.instead = (url) => (/agentconversationmessages\?\$select=agentconversationmessageid&/.test(url) ? (asked += 1, { value: [], ...more }) : undefined);
    env.sent = [];
    const out = failed(await run());
    assert.deepStrictEqual([asked, out.code, env.sent, sourceOf(env)], [1, 'deployed-changed', [], SOURCE], JSON.stringify(out));
  });
}

// What a maker does in Maker with a page an app may not have yet: Maker lists, renames and publishes it only from an app that has it, so it is added there first, under the name it has then.
const inTheDesigner = (env, page, { name } = {}) => {
  const { state } = env.app;
  const had = state.xml.includes(page);
  if (!had) state.xml = state.xml.replace('</Group>', `<SubArea Id="SubArea_added" GenPageId="${page}"><Titles><Title LCID="1033" Title="${name || env.server.state.projects.get(page).name}"/></Titles></SubArea></Group>`);
  if (name) env.server.state.projects.get(page).name = name; // saved alone
  else { env.server.otherWorkspacePublishes(page); state.publishedXml = state.xml; }
  return had;
};
const FROM_AN_APP = ` Maker publishes a page only from an app that has it: open app ${APP_ID} in the app designer, add the page there if it is not in it (Add page, Generative page, filter All), and publish it from there.`;

// Run again, a turn whose create ended well lost nothing. Off: it warns that the create's answer was lost.
test('a create under its turn, run again: nothing is said of one that ended, and of one that was not published that the page was there; neither says that an answer was lost', async () => {
  for (const how of [PLACED, ['--draft'], [...PLACED, '--draft']]) {
    const env = world();
    const run = () => env.upload(...how, ...TABLE, '--turn-id', TURN);
    const first = ok(await run());
    env.sent = [];
    const again = ok(await run());
    assert.deepStrictEqual([again.pageId, env.sent], [first.pageId, []]);
    assert.doesNotMatch(JSON.stringify(again.warnings || []), /was lost|was there already/, how.join(' '));
  }
  const env = world();
  env.fault = { at: 'page', applied: false };
  failed(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
  const again = ok(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
  assert.match(again.warnings.join('\n'), new RegExp(`page "Overview" \\(${env.page()}\\) was there already, from an earlier create under this id, and was not live \u2014 so it was not sent again, only published`));
  assert.doesNotMatch(again.warnings.join('\n'), /was lost/);
});

// A create under its turn whose page someone renamed. Off (`renamed` left out of the stop): it says to read the page and names no way on, and the --page-id the run before it printed stops the same way.
const RENAMED = {
  'whose answer was lost': { fault: { at: '/$batch', applied: true, then: (e) => { e.unread = (route, plain) => !plain && /^\/uxagentprojects\(/.test(route); } }, marker: false, back: 'command' },
  'whose page was not published': { fault: { at: 'page', applied: false }, marker: true, back: 'command' },
  'whose app was not published': { fault: { at: 'app', applied: false }, marker: true, back: 'command' },
  'that finished': { fault: null, marker: true, back: 'maker' },
  'whose code file is another page\'s by now': { fault: { at: 'page', applied: false }, marker: true, damage: (e) => writeMarker(e.file, { ...readMarker(e.file), pageId: DRAFT }), back: 'maker' },
};
for (const [what, { fault, marker, damage, back }] of Object.entries(RENAMED)) {
  test(`a create under its turn ${what}, run again after its page was renamed: nothing is sent, and keeping the name and putting it back both end`, async () => {
    for (const named of back === 'command' ? [false, true] : [false]) for (const way of ['keep', 'replace']) {
      const env = world();
      env.fault = fault && { ...fault };
      (fault ? failed : ok)(await env.upload(...PLACED, ...TABLE, '--turn-id', TURN));
      env.unread = null;
      const page = env.page();
      assert.strictEqual(Boolean(readMarker(env.file)), marker);
      if (damage) damage(env);
      const rename = (name) => { env.server.state.projects.get(page).name = name; };
      rename('Their name');
      env.sent = [];
      const run = (...more) => env.upload(...PLACED, ...TABLE, '--turn-id', TURN, ...more);
      const out = failed(await run(...(named ? ['--page-id', page] : [])));
      assert.deepStrictEqual([out.code, out.outcome, out.pageId, env.sent], ['GENPAGE_CREATE_DIVERGED', 'unknown', page, []], JSON.stringify(out));
      assert.match(out.error, /it is named "Their name", and the create sent "Overview"\./);
      if (way === 'keep') {
        assert.ok(out.error.includes(`To keep that change, review it and publish page ${page} in Maker, then run node scripts/genpage.js add-to-app `), out.error);
        assert.ok(out.error.includes(`${FROM_AN_APP} That finishes the page, not the turn: this command, run again under its turn id, still stops here.`), out.error);
        assert.strictEqual(inTheDesigner(env, page), /app was not|finished/.test(what));
        ok(await commandMain(['add-to-app', ...commandIn(out.error, 'add-to-app')], env.deps));
        assert.deepStrictEqual([env.app.state.xml.split(page).length, env.app.state.publishedXml.split(page).length], [2, 2], 'one entry: it found the page placed');
        env.sent = [];
        assert.strictEqual(failed(await run()).code, 'GENPAGE_CREATE_DIVERGED', 'as it says');
        assert.deepStrictEqual(env.sent, []);
      } else if (back === 'command') {
        assert.match(out.error, new RegExp(` run this same command again with ${named ? '' : `--page-id ${page} and `}--overwrite-deployed added and --turn-id left out \\(`));
        assert.doesNotMatch(out.error, /To put the name back/);
        ok(await env.upload(...PLACED, ...TABLE, '--page-id', page, '--overwrite-deployed'));
      } else {
        assert.doesNotMatch(out.error, /--overwrite-deployed/);
        assert.match(out.error, / To put the name back, set it in Maker to the one this command gives, save it, and run this same command again, unchanged\. Maker shows the name only in an app that has the page: if none has it, add it there first, and give its entry that title too\.$/);
        inTheDesigner(env, page, { name: 'Overview' });
        ok(await run());
      }
      assert.strictEqual(env.page(), page);
      assert.strictEqual(env.server.state.projects.size, 2, 'the app\'s own page and this one');
      assert.strictEqual(env.server.state.projects.get(page).name, way === 'keep' ? 'Their name' : 'Overview');
      assert.ok(env.app.state.publishedXml.includes(page) && env.server.publishedPages.has(page), 'the page is live, and in the app that runs');
    }
  });
}
test('a draft created under its turn and renamed since is kept by placing it as a draft, or goes on with its name put back; nothing is published', async () => {
  for (const way of ['keep', 'replace']) {
    const env = world();
    env.fault = { at: '/$batch', applied: true, then: (e) => { e.unread = (route, plain) => !plain && /^\/uxagentprojects\(/.test(route); } };
    const run = () => env.upload(...PLACED, '--draft', '--turn-id', TURN);
    failed(await run());
    env.unread = null;
    const page = env.page();
    env.server.state.projects.get(page).name = 'Their name';
    env.sent = [];
    const out = failed(await run());
    assert.deepStrictEqual([out.code, env.sent, readMarker(env.file)], ['GENPAGE_CREATE_DIVERGED', [], null], JSON.stringify(out));
    assert.doesNotMatch(out.error, /publish page|--overwrite-deployed/);
    if (way === 'keep') ok(await commandMain(['add-to-app', ...commandIn(out.error, 'add-to-app')], env.deps));
    else { env.server.state.projects.get(page).name = 'Overview'; ok(await run()); }
    assert.ok(env.app.state.xml.includes(page) && !env.app.state.publishedXml.includes(page) && !env.server.publishedPages.has(page), `${way}: ${env.sent}`);
  }
});

// A page an upload created and did not finish, finished with the command its stop prints. Off (add-to-app says nothing in the base marker): each next edit stops until it is run with --add-to-sitemap and
// --overwrite-deployed.
const edits = (env, ...given) => uploadMain(['--env', INSTANCE, '--app-id', APP_ID, '--app-dir', env.dir, '--code-file', env.file, '--prompt', 'the next edit', '--agent-message', 'm', '--page-id', env.page(), ...given], env.deps);
const place = (env, out) => commandMain(['add-to-app', ...commandIn(out.error, 'add-to-app')], env.deps);
for (const turn of [[], ['--turn-id', TURN]]) for (const [what, { theirs, holds, flag, kept }] of Object.entries({
  name: { theirs: (e) => { e.server.state.projects.get(e.page()).name = 'Their name'; }, holds: (e) => e.server.state.projects.get(e.page()).name === 'Their name', flag: '--name' },
  model: { theirs: (e) => THEIR_MODEL.make(e, e.page()), holds: (e) => configOf(e, e.page()).model === 'their-model', flag: '--model' },
  'compiled output': { theirs: (e) => CHANGES['the compiled output alone'].make(e, e.page()), holds: () => true },
})) {
  test(`a ${what} kept on a page whose create did not finish${turn.length ? ', under a turn' : ''}: add-to-app says so in the base marker, and the next edit goes on`, async () => {
    const env = world();
    env.fault = { at: 'page', applied: false };
    failed(await env.upload(...PLACED, ...TABLE, ...turn));
    theirs(env);
    const out = failed(await env.upload(...PLACED, ...TABLE, ...turn, '--page-id', env.page()));
    // Not published yet: the page is placed, and the marker stays.
    const before = readMarker(env.file);
    const early = ok(await place(env, out));
    assert.strictEqual(early.finished, undefined);
    assert.match(early.warnings.join(' '), new RegExp(`still says that it is unfinished.* What the page holds is not what is published: review it and publish page ${env.page()} in Maker, and then run this same command again\\.`));
    assert.deepStrictEqual(readMarker(env.file), before);
    env.server.otherWorkspacePublishes(env.page());
    env.sent = [];
    const done = ok(await place(env, out));
    assert.deepStrictEqual([done.finished, done.kept, env.sent], [true, [what], []]);
    assert.strictEqual(done.warnings.join(' ').includes(`with ${flag} left out, or it writes over what you kept`), Boolean(flag), done.warnings.join(' '));
    const { unfinished, sent, ...marker } = readMarker(env.file);
    assert.deepStrictEqual([unfinished, sent, marker.deployedSha256], [undefined, undefined, before.deployedSha256]);
    ok(await edits(env.edit('Stock, next')));
    assert.ok(holds(env) && /Stock, next/.test(layersOf(env, env.page())[1]['src/pages/page.tsx']));
    // What is changed after that is caught as ever.
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
    assert.strictEqual(failed(await edits(env.edit('Stock, last'))).code, 'deployed-changed');
  });
}
test('a page whose publish was applied all the same, placed with the command the stop prints, is finished; its next edit is an ordinary update', async () => {
  const env = world();
  env.fault = { at: 'page', applied: true };
  const done = ok(await place(env, failed(await env.upload(...PLACED, ...TABLE))));
  assert.deepStrictEqual([done.finished, done.kept, done.warnings], [true, undefined, undefined]);
  const twin = world();
  ok(await twin.upload(...PLACED, ...TABLE));
  const seen = [env, twin].map((e) => { e.sent = []; e.reads = []; return e; });
  for (const e of seen) ok(await edits(e.edit('Stock, next')));
  assert.deepStrictEqual(...seen.map((e) => [e.sent, e.reads.length]));
});
test('code someone changed on a page that is then finished is not taken over: the next upload of the file stops and shows it', async () => {
  const env = world();
  env.fault = { at: 'page', applied: false };
  const out = failed(await env.upload(...PLACED, ...TABLE));
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
  env.server.otherWorkspacePublishes(env.page());
  const done = ok(await place(env, out));
  assert.deepStrictEqual([done.finished, done.kept], [true, ['source']]);
  assert.match(done.warnings.join(' '), /does not have that change of the source: the next upload stops and shows it\./);
  env.sent = [];
  const next = failed(await edits(env.edit('Stock, next')));
  assert.deepStrictEqual([next.code, env.sent], ['deployed-changed', []]);
  assert.match(fs.readFileSync(next.deployedCopy, 'utf8'), /Theirs/);
});
test('add-to-app records a page as finished only when it is seen live in the app that runs, and reads nothing more for a file without an unfinished marker', async () => {
  const env = world();
  env.fault = { at: 'page', applied: true };
  const out = failed(await env.upload(...PLACED, ...TABLE));
  const marker = readMarker(env.file);
  ok(await place(env, out));
  // The placement reads the published navigation too, so only the reads after its own are refused.
  env.reads = [];
  ok(await env.command('add-to-app', env.page()));
  const navigations = () => env.reads.filter((read) => /^published .*\/sitemaps/.test(read)).length;
  const own = navigations();
  assert.ok(own > 0, env.reads.join('\n'));
  for (const [unread, why] of [[unreadPage, /That could not be settled: the published copy of page .* could not be read/], [(route) => unreadNavigation(route) && navigations() > own, /What the app that runs shows could not be read/]]) {
    writeMarker(env.file, marker);
    env.reads = [];
    env.unread = unread;
    const done = ok(await place(env, out));
    env.unread = null;
    assert.strictEqual(done.finished, undefined);
    assert.match(done.warnings.join(' '), why);
    assert.strictEqual(readMarker(env.file).unfinished, 'place');
  }
  const counts = [];
  for (const more of [[], ['--code-file', env.file], ['--code-file', path.join(env.dir, 'none.tsx')]]) {
    if (more[1] === env.file) { const { unfinished, sent, ...finished } = marker; writeMarker(env.file, finished); }
    env.reads = [];
    ok(await env.command('add-to-app', env.page(), ...more));
    counts.push(env.reads.length);
  }
  assert.strictEqual(new Set(counts).size, 1, counts.join());
  for (const other of ['--draft', '--views-only']) await assert.rejects(commandMain(['add-to-app', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--code-file', env.file, other], { ...env.deps, usageError: (message) => { throw new Error(message); } }), /finish no page: leave it out/);
});

// An ordinary update that arrived and whose answer was lost. Off (the write on record not looked at): the page is taken for someone else's, and the edit stays unpublished until it is uploaded over it.
const ARRIVED = { at: '/$batch', applied: true, then: (e) => { e.unread = (route, plain) => !plain && /^\/uxagentprojects\(/.test(route); } };
const lostUpdate = async (turn = []) => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.prompt = 'the edit';
  env.again = () => env.upload('--page-id', env.page(), '--data-sources', 'account', '--model', 'our-next-model', ...turn);
  env.fault = { ...ARRIVED };
  const out = failed(await env.edit().again());
  assert.strictEqual(out.outcome, 'unknown');
  env.unread = null;
  env.sent = [];
  env.reads = [];
  return env;
};
const liveSource = (env) => layersOf(env, env.page())[1]['src/pages/page.tsx'];
for (const turn of [[], ['--turn-id', TURN]]) {
  test(`an update whose answer was lost and that arrived${turn.length ? ', under a turn' : ''}, run again: it is this maker's own, and is published once`, async () => {
    const env = await lostUpdate(turn);
    const out = ok(await env.again());
    assert.deepStrictEqual([out.unchanged, env.sent], [true, ['publish page']]);
    assert.match(liveSource(env), /Stock, edited/);
    assert.strictEqual(liveConfig(env).model, 'our-next-model');
    env.sent = [];
    ok(await edits(env.edit('Stock, next'), '--model', 'our-last-model'));
    assert.deepStrictEqual([liveConfig(env).model, /Stock, next/.test(liveSource(env))], ['our-last-model', true], 'what that write gave is what this maker knows');
  });
}
test('the next edit after an update whose answer was lost goes on from it; what is live already is not published again, and what cannot be read is not guessed', async () => {
  const env = await lostUpdate();
  ok(await edits(env.edit('Stock, next')));
  assert.deepStrictEqual([liveConfig(env).model, /Stock, next/.test(liveSource(env))], ['our-next-model', true]);
  const live = await lostUpdate();
  live.server.otherWorkspacePublishes(live.page());
  live.unread = unreadPage;
  const unread = failed(await live.again());
  assert.deepStrictEqual([unread.code, live.sent], ['publish-owed', []]);
  live.unread = null;
  ok(await live.again());
  assert.deepStrictEqual(live.sent, []);
});
for (const [what, change] of Object.entries({
  'a setting': (env) => THEIR_MODEL.make(env, env.page()),
  'the code': (env) => env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs')),
  'the compiled output': (env) => CHANGES['the compiled output alone'].make(env, env.page()),
})) {
  test(`after an update whose answer was lost, ${what} someone changed since still stops the same command and the next edit`, async () => {
    for (const run of [(env) => env.again(), (env) => edits(env.edit('Stock, next'))]) {
      const env = await lostUpdate();
      change(env);
      assert.deepStrictEqual([failed(await run(env)).code, env.sent], ['deployed-changed', []]);
    }
  });
}
test('the same code saved by someone without such a write on record is not taken for this maker\'s', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.edit();
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', fs.readFileSync(env.file, 'utf8'));
  assert.strictEqual(failed(await env.upload('--page-id', env.page(), ...TABLE)).code, 'deployed-changed');
});

// A run with nothing to write over a page someone changed and published: what is saved is live, and nothing of theirs is written over. Off (the published copy not looked at before the stop): it stops for nothing.
const LIVE_CHANGES = {
  'the model they set': { ...THEIR_MODEL },
  'tables they removed, which compiles the page again': { make: (env, page) => { TABLES.make(env, page); CHANGES['the compiled output alone'].make(env, page); }, said: 'data sources, compiled output' },
};
// Under a turn that gives no tables, others on the page make the command another request (host/page-turn-intent.js), which is refused before this.
for (const turn of [[], ['--turn-id', TURN]]) for (const [what, { make, said }] of Object.entries(LIVE_CHANGES).filter(([, change]) => !turn.length || change.said === 'model')) {
  test(`${what}, published by someone after an update whose publish failed${turn.length ? ', under a turn' : ''}: a run with nothing to write goes on, and only then`, async () => {
    const env = world();
    ok(await env.upload(...PLACED, ...TABLE));
    env.prompt = 'the edit';
    const run = (...more) => env.upload('--page-id', env.page(), ...turn, ...more);
    env.fault = { at: 'page', applied: false };
    failed(await env.edit().upload('--page-id', env.page(), ...turn));
    make(env, env.page());
    env.sent = [];
    assert.strictEqual(failed(await run()).code, 'deployed-changed', 'saved and not published: a publish would put it live');
    env.server.otherWorkspacePublishes(env.page());
    env.unread = unreadPage;
    assert.strictEqual(failed(await run()).code, 'deployed-changed', 'what is live cannot be read');
    env.unread = null;
    const layers = layersOf(env, env.page());
    const out = ok(await run());
    assert.deepStrictEqual([out.unchanged, env.sent, layersOf(env, env.page())], [true, [], layers]);
    assert.match(out.warnings.join(' '), new RegExp(`keeps the ${said.replace(/, /g, ' and the ')} someone changed since the run that wrote it: that is live already`));
    assert.strictEqual(readMarker(env.file).publishOwed, undefined);
    ok(await edits(env.edit('Stock, next')));
    if (said.includes('model')) {
      assert.strictEqual(liveConfig(env).model, 'their-model');
      assert.strictEqual(failed(await edits(env.edit('Stock, last'), '--model', 'our-model')).code, 'deployed-changed', 'a model this maker gives is not written over theirs unseen');
    }
  });
}
test('a create whose page someone changed and published goes on to its placement when it has nothing to write over it; under its turn the stop before says so', async () => {
  for (const turn of [[], ['--turn-id', TURN]]) {
    const env = world();
    env.fault = { at: 'page', applied: false };
    failed(await env.upload(...PLACED, ...turn));
    const run = () => env.upload(...PLACED, ...turn, '--page-id', env.page());
    THEIR_MODEL.make(env, env.page());
    const out = failed(await run());
    if (turn.length) assert.match(out.error, / After that, this command, run again under its turn id, finishes the turn\./);
    env.server.otherWorkspacePublishes(env.page());
    const done = ok(await run());
    assert.strictEqual(done.addedToSitemap, true);
    assert.match(done.warnings.join(' '), /keeps the model someone changed/);
    assert.ok(env.app.state.publishedXml.includes(env.page()) && liveConfig(env).model === 'their-model' && !readMarker(env.file).unfinished);
  }
});

// Code and a setting changed by someone. Off (the setting named only over the file's own source): the maker merges the code as the stop says, and the upload writes the old setting over theirs unsaid.
for (const turn of [[], ['--turn-id', TURN]]) for (const [key, field] of Object.entries(FIELDS)) {
  test(`code and ${key} changed by someone${turn.length ? ', under a turn' : ''}: the stop names what merging and replacing writes over, and left out it stays`, async () => {
    for (const keep of [true, false]) {
      const env = world();
      ok(await env.upload(...PLACED, ...(field.first || [])));
      const given = typeof field.args === 'function' ? field.args(env) : field.args;
      field.theirs(env);
      env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
      env.server.otherWorkspacePublishes(env.page());
      const valueOf = field.of || (() => configOf(env, env.page())[key]);
      const theirs = valueOf(env);
      const out = failed(await edits(env.edit('Theirs and mine'), ...given, ...turn));
      assert.strictEqual(out.code, 'deployed-changed');
      const words = { name: 'name', model: 'model', dataSources: 'data sources', connectorBindings: 'connector bindings', actionBindings: 'Custom API bindings' }[key];
      assert.ok(out.error.includes(`That also writes the ${words} this command gives over the ${words} the page has now; with ${field.flag} left out it keeps ${['name', 'model'].includes(key) ? 'it' : 'them'}.`), out.error);
      ok(await edits(env, ...(keep ? [] : given), '--overwrite-deployed'));
      assert.strictEqual(isDeepStrictEqual(valueOf(env), theirs), keep);
      assert.match(liveSource(env), /Theirs and mine/);
    }
  });
}
test('a setting this command changes on purpose is not named in the stop over code someone changed', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
  assert.doesNotMatch(failed(await edits(env.edit('Mine'), '--model', 'our-next-model')).error, /That also writes/);
});
test('two settings to leave out are named as two, and the command that leaves them out keeps both', async () => {
  const env = await owedUpdate();
  TABLES.make(env, env.page());
  THEIR_MODEL.make(env, env.page());
  const said = stopsOver(env, await env.edit('Stock, next').again(...TABLE), 'data sources, model');
  assert.match(said, / again without --data-sources and --model: the page is then published with the data sources and the model it has now\./);
  ok(await env.again());
  assert.deepStrictEqual([liveConfig(env).dataSources, liveConfig(env).model, /Stock, next/.test(liveSource(env))], [[], 'their-model', true]);
});
// What was sent is saved and does not run. Off (the compiled output taken for a setting): the run reports an edit done that nobody sees.
for (const what of ['the compiled output alone', 'the model and the compiled output']) {
  test(`${what}, published by someone after an update or a create whose publish failed, still stops a run with nothing to write`, async () => {
    for (const created of [false, true]) {
      const env = world();
      if (!created) { ok(await env.upload(...PLACED)); env.edit(); }
      env.fault = { at: 'page', applied: false };
      const run = () => env.upload(...(created ? PLACED : []), ...(created && !env.page() ? [] : ['--page-id', env.page()]));
      failed(await run());
      CHANGES[what].make(env, env.page());
      env.server.otherWorkspacePublishes(env.page());
      env.sent = [];
      assert.deepStrictEqual([failed(await run()).code, env.sent], ['deployed-changed', []]);
      ok(await env.upload(...(created ? PLACED : []), '--page-id', env.page(), '--overwrite-deployed'));
    }
  });
}

// Off (what is left of an unfinished page not said in the stop over changed code): a maker who keeps that code and publishes it has a page that is in no app.
for (const [what, text] of Object.entries({ 'other code': SOURCE.replace('Stock', 'Theirs'), 'the very code of the file': null })) {
  test(`${what} on a page whose create did not finish, kept as the stop says: the page is placed and live, and the next edit says what it has to`, async () => {
    const env = world();
    env.fault = { at: 'page', applied: false };
    failed(await env.upload(...PLACED, ...TABLE));
    if (!text) env.edit();
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', text || fs.readFileSync(env.file, 'utf8'));
    env.sent = [];
    const out = failed(await env.upload(...PLACED, ...TABLE, '--page-id', env.page()));
    assert.deepStrictEqual([out.code, env.sent], ['deployed-changed', []]);
    assert.ok(out.error.includes(`To keep it, review the page and publish it in Maker, then run node scripts/genpage.js add-to-app `), out.error);
    env.server.otherWorkspacePublishes(env.page());
    const done = ok(await place(env, out));
    assert.deepStrictEqual([done.finished, done.kept], [true, ['source']]);
    assert.ok(env.app.state.publishedXml.includes(env.page()));
    const theirs = liveSource(env);
    if (text) {
      assert.doesNotMatch(out.error, /check --keep/);
      const next = failed(await edits(env.edit('Stock, next')));
      assert.deepStrictEqual([next.code, liveSource(env)], ['deployed-changed', theirs]);
      assert.doesNotMatch(next.error, /add-to-app/, 'a finished page has nothing left');
      assert.ok(fs.readFileSync(next.deployedCopy, 'utf8').includes('Theirs'));
    } else {
      await runKeep(env, out.error);
      ok(await edits(env.edit('Stock, next')));
      assert.match(liveSource(env), /Stock, next/);
    }
  });
}
test('the stop over changed code on an unfinished page names the solution, and for a page that is not to be placed the upload that finishes it', async () => {
  const { changedSource } = require('../../../../../../plugins/model-apps/engine/features/pages/page-upload-ways.js');
  const words = (left) => changedSource({ flags: { env: INSTANCE, 'app-id': APP_ID, 'page-id': DRAFT, 'code-file': 'page.tsx' }, lines: { added: 1, removed: 1 }, left });
  assert.match(words({ placing: true, solution: 'ContosoCore' }), / --code-file page\.tsx, and then node scripts\/add-page-to-solution\.js \S+ ContosoCore --page-ids \S+\. Maker publishes a page only from an app .* from there\. To replace/);
  assert.match(words(null), /publish it in Maker\. To replace/);
  for (const [flags, said] of [[PLACED, /in Maker, then run node scripts\/genpage\.js add-to-app [^,]* --code-file \S+\. Maker publishes/], [[], / To go on, run this command again with --overwrite-deployed added: that publishes the page and finishes it\. Take the change into your code file first to keep it; with the file as it is, it is replaced\.$/]]) {
    const env = world();
    env.fault = { at: 'page', applied: false };
    failed(await env.upload(...flags, ...TABLE));
    env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', SOURCE.replace('Stock', 'Theirs'));
    assert.match(failed(await env.upload(...flags, ...TABLE, '--page-id', env.page())).error, said);
    ok(await env.upload(...flags, ...TABLE, '--page-id', env.page(), '--overwrite-deployed'));
  }
});

// A page that is not to be placed, or was uploaded with no app at all, whose create did not finish and which someone changed: every way its stop prints, followed to its end. Off (add-to-app --views-only, or
// Maker alone, for the page to keep): the command ends well and the page stays unfinished, so the next upload stops with the same words.
const UNPLACED = { 'with an app': ['--app-id', APP_ID, ...TABLE], 'with no app': [] };
const unplaced = (env, more) => ['--env', INSTANCE, '--app-dir', env.dir, '--code-file', env.file, '--name', 'Overview', '--prompt', 'p', '--agent-message', 'm', ...more];
const THEIR_CODE = SOURCE.replace('Stock', 'Theirs');
const UNPLACED_CHANGES = {
  name: (env) => { env.server.state.projects.get(env.page()).name = 'Their name'; },
  model: (env) => THEIR_MODEL.make(env, env.page()),
  tables: (env) => CHANGES['a table they removed'].make(env, env.page()),
  'compiled output': (env) => CHANGES['the compiled output alone'].make(env, env.page()),
  code: (env) => env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', THEIR_CODE),
  'code and model': (env) => { THEIR_MODEL.make(env, env.page()); env.server.otherWorkspaceDraft(env.page(), 'src/pages/page.tsx', THEIR_CODE); },
};
// The flags the words add to the command and take out of it, in the sentence that starts with `way`: "... with --page-id <id> and --overwrite-deployed added and --name and --turn-id left out".
const asSaid = (words, way) => {
  const from = words.indexOf(way);
  assert.ok(from >= 0, `${way}: ${words}`);
  const [, added, out = ''] = /run this (?:same )?command again with (.*?) added(?: and ((?:--[a-z-]+(?: and )?)+) left out)?/.exec(words.slice(from));
  return { added: added.split(' and ').flatMap((flag) => flag.split(' ')), out: out.split(' and ').filter(Boolean) };
};
const without = (args, out) => args.filter((arg, i) => !out.includes(arg) && !(out.includes(args[i - 1]) && !arg.startsWith('--')));
for (const [where, more] of Object.entries(UNPLACED)) for (const turn of [[], ['--turn-id', TURN]]) for (const [what, change] of Object.entries(UNPLACED_CHANGES)) {
  if (what === 'tables' && !more.includes('--data-sources')) continue; // none to remove
  test(`a page uploaded ${where} and not to be placed${turn.length ? ', under a turn' : ''}, its ${what} changed by someone before it was finished: keeping it and replacing it both end, as the stop says`, async () => {
    for (const way of ['keep', 'replace']) {
      const env = world();
      env.fault = { at: 'page', applied: false };
      const first = unplaced(env, [...more, ...turn]);
      failed(await uploadMain(first, env.deps));
      const page = env.page();
      change(env);
      const theirs = layersOf(env, page)[0];
      env.sent = [];
      const run = [...first, ...(turn.length ? [] : ['--page-id', page])];
      const stopped = failed(await uploadMain(run, env.deps));
      assert.deepStrictEqual(env.sent, []);
      const words = stopped.error;
      assert.doesNotMatch(words, /--views-only/);
      const code = /code/.test(what);
      if (code && way === 'keep') fs.copyFileSync(stopped.deployedCopy, env.file);
      const given = [...words.matchAll(/--(?:name|model|data-sources)\b/g)].map(([flag]) => flag);
      if (what === 'compiled output' && way === 'keep') {
        inTheDesigner(env, page);
        const done = ok(await commandMain(['add-to-app', ...commandIn(words.replace("'<app-id>'", APP_ID), 'add-to-app')], env.deps));
        assert.deepStrictEqual([done.finished, done.kept], [true, ['compiled output']]);
      } else {
        const said = asSaid(words, what === 'compiled output' ? 'To replace it' : 'To ');
        const out = way === 'keep' ? [...said.out, ...(code ? given : [])] : said.out.filter((flag) => !given.includes(flag));
        ok(await uploadMain([...without(run, out), ...said.added], env.deps));
      }
      const marker = readMarker(env.file);
      assert.deepStrictEqual([marker.pageId, marker.unfinished], [page, undefined], words);
      const [saved, live] = layersOf(env, page);
      assert.deepStrictEqual(saved, live, 'what is saved is live');
      const holds = { name: () => env.server.state.projects.get(page).name === 'Their name', model: () => configOf(env, page).model === 'their-model', tables: () => configOf(env, page).dataSources.length === 0, 'compiled output': () => saved['src/pages/page.compiled'] === theirs['src/pages/page.compiled'] || JSON.stringify(saved) === JSON.stringify(theirs), code: () => /Theirs/.test(saved['src/pages/page.tsx']), 'code and model': () => /Theirs/.test(saved['src/pages/page.tsx']) && configOf(env, page).model === 'their-model' }[what];
      const replaces = way === 'replace' && !(where === 'with no app' && /model/.test(what)); // that command gives no model
      if (what === 'code and model' && way === 'replace') assert.doesNotMatch(saved['src/pages/page.tsx'], /Theirs/); else assert.strictEqual(holds(), !replaces, `${way}: ${words}`);
      if (!turn.length) continue;
      // The turn: what the stop says of it is so.
      if (code && way === 'keep') continue; // the code file is another one, so the command is no more that turn's
      env.sent = [];
      const again = await uploadMain(first, env.deps);
      const ends = way === 'replace' || / After that, this command, run again under its turn id, finishes the turn\./.test(words);
      assert.deepStrictEqual([again.ok, env.sent], [ends, []], `${way}: ${words}\n${JSON.stringify(again)}`);
      if (ends) assert.strictEqual(again.pageId, page);
    }
  });
}

// A create under its turn whose page someone gave other code. Its history holds the turn, so it is this create's page. Off: the stop says to read the page before going on, and names no way.
for (const [left, fault] of Object.entries({ 'was not published': { at: 'page', applied: false }, 'whose answer was lost': RENAMED['whose answer was lost'].fault, 'whose app was not published': { at: 'app', applied: false } })) {
  test(`a create under its turn ${left}, whose page has another name and other code now: with the code file as it is the turn ends, and with theirs taken in the page does`, async () => {
    for (const named of [false, true]) for (const way of ['keep', 'replace']) {
      const env = world();
      const first = unplaced(env, ['--app-id', APP_ID, ...PLACED, ...TABLE, '--turn-id', TURN]);
      env.fault = { ...fault };
      failed(await uploadMain(first, env.deps));
      env.unread = null;
      const page = env.page();
      env.server.state.projects.get(page).name = 'Their name';
      env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', THEIR_CODE);
      env.sent = [];
      const out = failed(await uploadMain([...first, ...(named ? ['--page-id', page] : [])], env.deps));
      assert.deepStrictEqual([out.code, out.outcome, env.sent], ['GENPAGE_CREATE_DIVERGED', 'unknown', []]);
      assert.strictEqual(fs.readFileSync(out.deployedCopy, 'utf8'), THEIR_CODE);
      assert.match(out.error, / Its history holds this turn, so this upload made it and someone changed its code since\./);
      assert.match(out.error, / The page has another name too: with --name left out as well, it keeps it\.$/);
      const said = asSaid(out.error, 'To go on');
      assert.deepStrictEqual([said.added.includes('--page-id'), said.out], [!named, ['--turn-id']]);
      if (way === 'keep') fs.copyFileSync(out.deployedCopy, env.file);
      ok(await uploadMain([...without([...first, ...(named ? ['--page-id', page] : [])], [...said.out, ...(way === 'keep' ? ['--name'] : [])]), ...said.added], env.deps));
      assert.strictEqual(readMarker(env.file).unfinished, undefined);
      assert.deepStrictEqual(nameOf(env), way === 'keep' ? ['Their name', 'Their name'] : ['Overview', 'Overview']);
      assert.strictEqual(/Theirs/.test(layersOf(env, page)[1]['src/pages/page.tsx']), way === 'keep');
      assert.ok(env.app.state.publishedXml.includes(page));
      env.sent = [];
      const again = await uploadMain(first, env.deps);
      if (way === 'replace') assert.deepStrictEqual([again.ok, again.pageId, env.sent], [true, page, []], JSON.stringify(again));
      else assert.deepStrictEqual([again.ok, again.code, env.sent], [false, 'GENPAGE_TURN_ID_REUSED', []], 'bound to the code given before');
      assert.strictEqual(env.server.state.projects.size, 2);
    }
  });
}
test('a create under its turn over a page with other code that no run can name: a draft is kept by placing it as one, a page whose history lacks the turn is left alone, and a new turn makes a page of its own', async () => {
  for (const [what, how] of Object.entries({ 'a draft': ['--draft'], 'a history without the turn': [] })) {
    const env = world();
    const first = [...PLACED, ...TABLE, ...how];
    env.fault = RENAMED['whose answer was lost'].fault;
    env.fault = { ...env.fault };
    failed(await env.upload(...first, '--turn-id', TURN));
    env.unread = null;
    const page = env.page();
    env.server.otherWorkspaceDraft(page, 'src/pages/page.tsx', THEIR_CODE);
    if (!how.length) env.server.state.messages.clear();
    env.sent = [];
    const out = failed(await env.upload(...first, '--turn-id', TURN));
    assert.deepStrictEqual([out.code, env.sent, readMarker(env.file)], ['GENPAGE_CREATE_DIVERGED', [], null], what);
    assert.match(out.error, / This turn cannot go on while the page is so\. A run with a new turn id makes a page of its own\.$/);
    assert.doesNotMatch(out.error, /--overwrite-deployed/);
    assert.strictEqual(/Its history holds this turn/.test(out.error), how.length > 0);
    if (how.length) { ok(await place(env, out)); assert.ok(env.app.state.xml.includes(page) && !env.app.state.publishedXml.includes(page)); }
    const other = ok(await uploadMain(unplaced(env, ['--app-id', APP_ID, ...TABLE, ...how, '--turn-id', '9b1de0f4-27c6-4b0e-8f55-6a3c1d7e2b90']), env.deps));
    assert.notStrictEqual(other.pageId, page);
    assert.match(env.server.rowText(page, 'src/pages/page.tsx'), /Theirs/);
  }
});

// A finished page whose compiled output alone was replaced: nothing of that is a stop, for it is most often the same code compiled by Maker or another tool.
const OUTPUT = 'src/pages/page.compiled';
const outputsIn = (env) => layersOf(env, env.page()).map((files) => files[OUTPUT]);
const replaceOutput = (env) => CHANGES['the compiled output alone'].make(env, env.page());
const finished = async (...more) => { const env = world(); ok(await env.upload(...PLACED, ...TABLE, ...more)); env.sent = []; env.reads = []; return env; };
const again = (env, ...more) => env.upload('--page-id', env.page(), ...TABLE, ...more);

// Off (the update not told what the last upload left): --overwrite-deployed publishes their output and says that nothing changed. Off (`theirs` left out): so does an upload without it.
// Off (the output that was found put on record): the second upload calls it unchanged, and --overwrite-deployed keeps it.
test('an upload over a finished page whose compiled output someone replaced: it is left and named, never called unchanged, and --overwrite-deployed compiles the page again', async () => {
  for (const published of [false, true]) {
    for (const edit of [[], ['--model', 'next-model']]) {
      const env = await finished();
      const [ours] = outputsIn(env);
      replaceOutput(env);
      if (published) env.server.otherWorkspacePublishes(env.page());
      const [theirs] = outputsIn(env);
      for (const time of ['first', 'second']) {
        const out = ok(await env.upload('--page-id', env.page(), '--data-sources', 'account', ...(edit.length ? edit : ['--model', 'our-model'])));
        assert.deepStrictEqual([out.unchanged, out.warnings.length, outputsIn(env)], [undefined, 1, [theirs, theirs]], time);
        assert.match(out.warnings[0], /does not hold the compiled output your last upload left.*It was left as it is\. To have the page compiled from its code again, run this same command again with --overwrite-deployed added\.$/);
      }
      env.sent = [];
      const out = ok(await env.upload('--page-id', env.page(), '--data-sources', 'account', ...(edit.length ? edit : ['--model', 'our-model']), '--overwrite-deployed'));
      assert.deepStrictEqual([out.unchanged, out.warnings, env.sent, outputsIn(env)], [undefined, undefined, ['postRaw /$batch', 'publish page'], [ours, ours]]);
      const after = ok(await env.upload('--page-id', env.page(), '--data-sources', 'account', ...(edit.length ? edit : ['--model', 'our-model'])));
      assert.deepStrictEqual([after.unchanged, after.warnings], [true, undefined]);
    }
  }
});

test('--overwrite-deployed over a page that holds what the last upload left sends and reads what an upload without it does; an edit, a draft and a lost answer leave their own output on record', async () => {
  const same = async (env) => {
    const runs = [];
    for (const flag of [[], ['--overwrite-deployed']]) {
      env.sent = []; env.reads = [];
      const out = ok(await again(env, ...flag));
      assert.deepStrictEqual([out.unchanged, out.warnings], [true, undefined], flag.join());
      runs.push([env.sent, env.reads]);
    }
    assert.deepStrictEqual(runs[1], runs[0]);
  };
  const env = await finished();
  await same(env);
  ok(await again(env.edit()));
  await same(env);
  ok(await again(env.edit('Drafted'), '--draft'));
  await same(env);
  env.fault = { at: '/$batch', applied: true, then: (e) => { e.unread = (route) => route.startsWith('/uxagentprojects'); } };
  failed(await again(env.edit('Lost')));
  env.unread = null;
  env.sent = [];
  assert.strictEqual(ok(await again(env, '--overwrite-deployed')).unchanged, true, 'the write that arrived is this maker\u2019s own');
  assert.ok(!env.sent.includes('postRaw /$batch'));
});

test('a marker that does not say what the last upload left, as an earlier release wrote it, changes nothing: their output is kept, with and without --overwrite-deployed', async () => {
  for (const flag of [[], ['--overwrite-deployed']]) {
    const env = await finished();
    const { runtime, ...older } = readMarker(env.file);
    assert.match(runtime, /^[0-9a-f]{64}$/);
    writeMarker(env.file, older);
    replaceOutput(env);
    const [theirs] = outputsIn(env);
    for (let run = 0; run < 2; run += 1) {
      env.sent = [];
      const out = ok(await again(env, ...flag));
      assert.deepStrictEqual([out.unchanged, out.warnings, env.sent, outputsIn(env), readMarker(env.file).runtime], [true, undefined, ['publish page'], [theirs, theirs], undefined]);
    }
  }
});

// Off (a turn that was applied not left out): the run sends the messages of its turn a second time.
test('a turn with --overwrite-deployed: run again once it was applied it sends nothing twice, and the words of one that left the output say to leave the turn ID out', async () => {
  const env = await finished();
  const before = readMarker(env.file);
  const [ours] = outputsIn(env);
  replaceOutput(env);
  ok(await again(env.edit(), '--overwrite-deployed', '--turn-id', TURN));
  writeMarker(env.file, before); // killed before its marker
  env.sent = [];
  const out = ok(await again(env, '--overwrite-deployed', '--turn-id', TURN));
  assert.deepStrictEqual([out.unchanged, out.warnings, env.sent, readMarker(env.file).runtime], [true, undefined, [], undefined], 'whose output it is cannot be told');
  const next = await finished();
  replaceOutput(next);
  const kept = ok(await again(next, '--turn-id', TURN));
  assert.match(kept.warnings[0], / run this same command again with --overwrite-deployed added and --turn-id left out\.$/);
  ok(await again(next, '--overwrite-deployed'));
  assert.deepStrictEqual(outputsIn(next), [ours, ours]);
});

test('once a page is kept as it is, its compiled output is the one on record: no later upload names it, and --overwrite-deployed leaves it', async () => {
  const env = await finished();
  replaceOutput(env);
  CHANGES['the model they set'].make(env, env.page());
  const [theirs] = outputsIn(env);
  ok(await baseMain(['check', '--keep', '--env', INSTANCE, '--app-id', APP_ID, '--page-id', env.page(), '--file', env.file], env.deps));
  for (const flag of [[], ['--overwrite-deployed']]) {
    const out = ok(await env.upload('--page-id', env.page(), '--data-sources', 'account', ...flag));
    assert.deepStrictEqual([out.unchanged, out.warnings, outputsIn(env)], [true, undefined, [theirs, theirs]]);
  }
});
