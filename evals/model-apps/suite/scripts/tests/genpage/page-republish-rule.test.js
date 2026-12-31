'use strict'; // @test area=genpage layer=root kind=behaviour
// THE RULE of engine/features/app/finishing-page.js, held over every publish of the page code. "Publishing again" is a run that has nothing new to write: only that run reads
// the published copy first, stops when it cannot tell, and publishes only what is missing. A run that has something new to write is an ordinary one.
// A publish puts live whatever is saved by then, another maker's unrelated draft included.
// The first test names every place the page code publishes from, so a new one has to be put on a list here; the others run each rerun over the real SDK and the stateful
// tables, three times: what is published lacks the change (published once), holds it already (not published), and cannot be read (nothing sent, and the run says so).
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir, ownConfigDir } = require('../helpers/temp-dirs.js');
const { contentMarks } = require('../../../../../../plugins/model-apps/engine/state/page-content-marks.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { readMarker, writeMarker } = require('../../../../../../plugins/model-apps/scripts/host/genpage-base.js');
const uploadMain = require('../../../../../../plugins/model-apps/scripts/genpage-upload.js').main;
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
        const plain = !Object.keys((rest[0] && rest[0].headers) || {}).some((name) => name.toLowerCase() === 'mscrm.includeunpublished');
        env.reads.push(`${plain ? 'published' : 'saved'} ${decodeURIComponent(url)}`);
        return env.unread && env.unread(route, plain, decodeURIComponent(url)) ? { status: 403, headers: {}, body: { error: { message: 'read denied' } } } : send(url, ...rest);
      }
      const what = route === '/PublishXml' ? (/<appmodules>/.test(rest[0].ParameterXml) ? 'publish app' : 'publish page') : `${verb} ${route.replace(/\(.*/, '')}`;
      env.sent.push(what);
      if (env.fault && (what === `publish ${env.fault.at}` || what.endsWith(env.fault.at))) {
        const { applied, refused } = env.fault;
        env.fault = null;
        if (refused) return { status: 403, headers: {}, body: { error: { message: 'write denied' } } };
        if (applied) await send(url, ...rest);
        return { status: 504, headers: {}, body: { error: { message: 'gateway timeout' } } };
      }
      return send(url, ...rest);
    };
  }
  const deps = { emit: (ok, payload) => ({ ok, ...payload }), reportCompletion: async () => {}, stderr: () => {}, makeGenpageSdk: (e, d) => makeGenpageSdk(INSTANCE, { ...d, httpClient: http, sleep: async () => {}, random: () => 0 }) };
  const file = path.join(makeTempDir('republish-'), 'page.tsx');
  fs.writeFileSync(file, SOURCE);
  env.file = file;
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
// the compiled output - published unseen. What is not held to it: the compiled output alone, for a turn's retry (`fields`), and the fields an update gives whose publish is owed
// (`runtime`): it has those to write, so it is an ordinary update.
const configOf = (env, page) => JSON.parse(env.server.rowText(page, 'config.json'));
const setConfig = (env, page, change) => env.server.otherWorkspaceDraft(page, 'config.json', JSON.stringify({ ...configOf(env, page), ...change }));
const CHANGES = {
  'a table they removed': { make: (env, page) => setConfig(env, page, { dataSources: [] }), held: (env, page) => configOf(env, page).dataSources, said: 'data sources' },
  'the model they set': { make: (env, page) => setConfig(env, page, { model: 'their-model' }), held: (env, page) => configOf(env, page).model, said: 'model' },
  'the compiled output alone': { make: (env, page) => env.server.otherWorkspaceDraft(page, 'src/pages/page.compiled', env.server.rowText(page, 'src/pages/page.compiled').replace('Stock', 'Theirs')), held: (env, page) => env.server.rowText(page, 'src/pages/page.compiled'), said: 'compiled output', runtime: true },
  // Off (`recompile` only when nothing else differs): the model is put back, and their compiled output is what is published.
  'the model and the compiled output': { make: (env, page) => { CHANGES['the model they set'].make(env, page); CHANGES['the compiled output alone'].make(env, page); }, held: (env, page) => env.server.rowText(page, 'src/pages/page.compiled'), said: 'model, compiled output', runtime: true, fields: true },
};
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
  { name: 'a create under a turn', at: 'app', turn: true, takes: (c) => c.fields || !c.runtime, says: (c) => c.said.replace(', compiled output', ''), before: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN), again: (e) => e.upload(...PLACED, ...TABLE, '--turn-id', TURN), replace: (e, ...x) => e.upload(...PLACED, ...TABLE, '--page-id', e.page(), ...x) },
  { name: 'an update whose publish failed', at: 'page', update: true, takes: (c) => c.runtime && !c.fields, first: (e) => e.upload(...PLACED, ...TABLE), before: (e) => e.edit().upload('--page-id', e.page(), ...TABLE), again: (e, ...x) => e.upload('--page-id', e.page(), ...TABLE, ...x) },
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
        env.sent = [];
        const out = failed(await writer.again(env));
        assert.deepStrictEqual([out.code, out.outcome, env.sent], ['deployed-changed', 'nothing', []], JSON.stringify(out));
        assert.ok(out.error.includes(`it does not hold the ${(writer.says || ((c) => c.said))(change)} that run sent`), out.error);
        if (way === 'keep') {
          assert.match(out.error, new RegExp(`To keep that change, publish page ${page} in Maker`));
          env.server.otherWorkspacePublishes(page);
          if (!writer.update) ok(await commandMain(['add-to-app', ...commandIn(out.error, 'add-to-app')], env.deps));
          assert.deepStrictEqual(change.held(env, page), theirs, 'their change is live');
        } else {
          assert.match(out.error, new RegExp(` run this same command again with ${writer.turn && !writer.update ? `--page-id ${page} and ` : ''}--overwrite-deployed added${writer.turn ? ' and --turn-id left out' : ''} `));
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

test('an update whose send was refused, run again under its turn, was never applied: it is an ordinary update, written over what the page holds', async () => {
  const env = world();
  ok(await env.upload(...PLACED, ...TABLE));
  const page = env.page();
  env.prompt = 'edit it';
  env.fault = { at: '/$batch', refused: true };
  failed(await env.edit().upload('--page-id', page, ...TABLE, '--turn-id', TURN));
  assert.strictEqual(env.fault, null, 'the change set was refused');
  CHANGES['the model they set'].make(env, page);
  // Off (a held record alone taken for an applied turn): deployed-changed.
  ok(await env.upload('--page-id', page, ...TABLE, '--turn-id', TURN));
  assert.strictEqual(configOf(env, page).model, 'our-model');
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
