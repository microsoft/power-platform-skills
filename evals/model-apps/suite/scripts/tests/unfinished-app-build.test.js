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
const { BuildHalt } = require('../../../../../plugins/model-apps/engine/transport/halt.js');
const { reportMainFailure } = require('./helpers/build-host-for-test.js');

const UNIQUE = 'contoso_kitchensink';
const creates = (set) => (r) => r.method === 'POST' && r.where.split('?')[0] === `/${set}`;
const afterFirst = (is) => { let met = false; return (r) => { const before = met; met = met || is(r); return before && is(r); }; };
const publishesApp = (r) => r.xml !== undefined && /<appmodule>/.test(r.xml);

// The files of an app in the workspace: the copy, and what records that it was synced.
const APP_FILE = /[\\/]\.maker-workspace[\\/](?:\.metadata[\\/])?apps[\\/][^\\/]+\.json$/;
/**
 * An environment whose requests a case can meet: `stop({ when, how, after, times })` arms one for the next run; `first` is done before it is carried out.
 * `killedAtWrite`: from that request on, the run ends just before its n-th change to a file of an app in the workspace, and no later one is made.
 */
function world() {
  const env = environment();
  const forward = env.org.request;
  const attempted = [];
  let rule = null;
  let dead = null;
  env.org.request = async (req) => {
    if (dead && dead.now) return new Promise(() => {});
    const url = new URL(req.url);
    const seen = { method: req.method, where: decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, ''), ...(PUBLISH.test(url.pathname) ? { xml: JSON.parse(req.body).ParameterXml } : {}) };
    attempted.push(seen);
    const met = rule && rule.left > 0 && rule.when(seen);
    if (rule && rule.met && rule.after && req.method !== 'GET') return rule.after();
    if (!met) return forward(req);
    rule.met = true;
    rule.left -= 1;
    if (rule.first) { await rule.first(); return forward(req); }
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
      rule = stop && { ...stop, met: false, left: stop.times || 1 };
      // What a killed run had under way side by side reaches nothing after it, and no answer reaches the run: a run after it has its own.
      const mine = { over: false };
      const request = async (req) => { const answer = mine.over ? null : await env.org.request(req); return mine.over ? new Promise(() => {}) : answer; };
      const harness = createLifecycleHarness(Object.create(env.org, { request: { value: request } }), makeTempDir('unfinished-app-'));
      if (w.folder) {
        fs.cpSync(w.folder.appDir, harness.appDir, { recursive: true });
        for (const name of fs.readdirSync(harness.workspaceDir)) if (name.endsWith('.lock')) fs.rmSync(path.join(harness.workspaceDir, name), { recursive: true });
      }
      const files = fs.promises;
      const io = { rename: files.rename, unlink: files.unlink };
      let writes = 0;
      if (stop && stop.killedAtWrite) for (const name of Object.keys(io)) files[name] = async (...args) => {
        if (!rule || !rule.met || !APP_FILE.test(String(args[args.length - 1]))) return io[name].apply(files, args);
        writes += 1;
        if (writes < stop.killedAtWrite) return io[name].apply(files, args);
        if (dead) dead.end();
        return new Promise(() => {});
      };
      const mark = env.wire.length;
      const before = attempted.length;
      const killed = new Promise((resolve) => { dead = { now: false, end() { this.now = mine.over = true; resolve({ killed: true }); } }; });
      const ended = await Promise.race([killed, harness.build(spec, { sleep: async () => {}, authorize, ...options }).then((out) => ({ out }), (halt) => ({ halt }))]);
      dead = null;
      Object.assign(files, io);
      w.folder = harness;
      if (stop) assert.equal(rule.met, true, 'the case met its request');
      return { ...ended, sent: env.wire.slice(mark), attempted: attempted.slice(before), warnings: ended.out ? ended.out.warnings : [] };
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

const REFUSED = () => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) });
// What such a stop says last, of what the next run needs besides the same command. Off (not said): that run is refused, and nothing said it would be.
const NEEDS_ACCESS = / If this build stopped before it gave the spec\u2019s roles their access, the next run also asks for approval of that access, and lists the --authorize keys\.$/;
// Advice that is not for a maker, or that finishing the app makes wrong. Off (the SDK's words passed on).
const NOT_FOR_A_MAKER = /fetch the app|reconcile it|deleteRecord|maker portal|partial app/i;
// Off (finishUnfinished answering null): each of these runs is refused, on every run.
for (const [what, stop, says] of [
  ['killed as the app was created', { when: creates('appmodules'), how: 'killed after' }],
  ['killed as the navigation was created', { when: creates('sitemaps'), how: 'killed after' }],
  ['killed as the components were added', { when: creates('AddAppComponents'), how: 'killed after' }],
  ['killed before the first publish', { when: publishesApp, how: 'killed before' }],
  ['whose create lost its answer', { when: creates('appmodules'), how: 'lost' }],
  ['whose first publish, and the removal of the app after it, met the customization lock', { when: publishesApp, how: LOCKED, after: LOCKED }, /; whether the app was published is not confirmed\. Look in Power Apps whether the app is published\. When the other customization has finished, run the same command again: it publishes that and goes on with the rest of the build\. If somebody changed the app since, .*--allow-destructive/],
  ['whose first publish, and the removal of the app after it, was answered 503', { when: publishesApp, how: UNAVAILABLE, after: UNAVAILABLE }, /it may still take effect; it was not sent again, and the build stopped\..*Check the app once the cause is cleared, then publish it/],
  ['whose components, and the removal of the app after them, were refused', { when: creates('AddAppComponents'), how: REFUSED, after: REFUSED }, /\. The app was kept as it is\. Once the cause is cleared, run the same command again: it finishes that app\./],
]) {
  test(`the run after a build ${what} finishes that app`, async () => {
    const w = world();
    const first = await w.run(undefined, { stop, authorize: [] });
    assert.ok(first.killed || first.halt, 'the first run did not finish');
    const [[id, live], ...others] = w.apps();
    assert.deepEqual([live, others], [false, []], 'it left one app, never published');
    if (says) {
      for (const text of [says, NEEDS_ACCESS]) assert.match(first.halt.message, text);
      if (stop.how === UNAVAILABLE) {
        assert.equal(first.halt.code, 'publish-owed');
        assert.equal(first.attempted.filter(publishesApp).length, 1, 'an uncertain publish is not sent again');
        assert.ok(first.halt.message.indexOf('Check the app once the cause is cleared') < first.halt.message.indexOf('re-run the build'), 'checking the app comes before any advice to rerun');
      }
      assert.doesNotMatch(first.halt.message, NOT_FOR_A_MAKER);
      assert.equal(refusedBy(await w.run(undefined, { ...UNATTENDED, authorize: [] })).code, 'refused', 'the access of the roles is asked for, as said');
      assert.deepEqual(w.apps(), [[id, false]]);
    }
    const next = await w.run(undefined, UNATTENDED);
    finished(next, w, id);
    assert.equal(next.sent.filter(creates('appmodules')).length, 0, 'no second app is sent');
    assert.deepEqual(next.warnings.filter((warning) => /role|setting|component/i.test(warning)), control.run.warnings.filter((warning) => /role|setting|component/i.test(warning)), 'and it warns of nothing a rebuild does not');
    // As a build nobody interrupted leaves it: its navigation and settings once each, and as many components.
    for (const set of ['sitemaps', 'appsettings', 'appmodulecomponents']) assert.equal(w.env.org.rowsOf(set).size, healthy.w.env.org.rowsOf(set).size, set);
    if (says) finished(await w.run(undefined, { ...UNATTENDED, authorize: [], allowDestructive: true }), w, id); // the roles hold their access, so a rebuild asks for none
  });
}

// The SDK either removes a new app whose publish failed, or keeps it where it cannot show that publish refused ({ saved: true, publish: { kind: 'unknown' } }).
// Whichever it does: the build stops, says so with a code and one next step, sends that publish no more often than the client's own waits, and the same command
// then finishes with one app - the kept one, never a second create of its name. Off (the kept app taken for a finished one): "taken by", on every run.
const failedWith = (statusCode, code, headers = {}) => () => ({ statusCode, headers, body: JSON.stringify({ error: { code, message: 'An unexpected error occurred.' } }) });
test('at no write of the workspace after its first publish does an app read as finished before that publish is confirmed: the run after a stop at any of them makes no second app', { timeout: 10 * 60 * 1000 }, async () => {
  // Off (the copy recorded as synced and put back afterwards): the stop between the two is followed by a second create of the app's name, refused on every run.
  // Once it is confirmed the push writes the copy and the two files of its record; what is written after those belongs to the steps after the push.
  for (const [what, writes, answer] of [['not confirmed', 6, { how: failedWith(500, '0x80040216') }], ['confirmed', 3, { first: async () => {} }]]) {
    for (let at = 1; at <= writes; at += 1) {
      const w = world();
      const first = await w.run(undefined, { stop: { when: publishesApp, killedAtWrite: at, ...answer } });
      const [[id, live] = []] = w.apps();
      // Until its record is written whole the app is one to finish, live or not. Off (a live one not looked at): refused unattended.
      const next = await w.run(undefined, { ...UNATTENDED, ...(first.killed ? {} : { allowDestructive: true }) });
      const label = `the publish ${what}, a stop before write ${at}`;
      // The SDK records a synced copy in two files, of any artifact and at any push: a stop between them is told as a torn record. The app is live by then.
      const said = next.halt ? next.halt.message : next.out.log.slice(-1).join('');
      const torn = live && /baseline record of app '[^']+' is missing or corrupt/.test(said);
      assert.ok(torn || (!next.halt && next.out.result.ok), `${label}: ${said}`);
      assert.equal(next.attempted.filter(creates('appmodules')).length, id ? 0 : 1, `${label}: no second app`);
      assert.equal(w.apps().length, 1, label);
      if (id) assert.deepEqual(w.apps(), [[id, true]], label);
      if (!first.killed) break;
    }
  }
});

test('the app record hold leaves calls to storage untouched unless it owns their key', async () => {
  const { holdAppRecords } = require('../../../../../plugins/model-apps/engine/transport/sensitive-configuration.js');
  const promise = Promise.resolve(null);
  const failure = new Error('storage threw before returning');
  const calls = [];
  const methods = ['readText', 'exists', 'writeTextAtomic', 'deleteFile', 'replaceTextIf'];
  const original = Object.fromEntries(methods.map((method) => [method, function (...args) {
    assert.equal(this, original);
    calls.push([method, ...args]);
    if (args.at(-1) === failure) throw failure;
    return promise;
  }]));
  const { storage, hold } = holdAppRecords(original);
  const app = ['apps', 'a.json'];
  const other = ['tables', 'a.json'];
  const unchanged = (key) => {
    for (const method of methods) {
      const args = [key, ...({ writeTextAtomic: ['text'], replaceTextIf: ['draft', 'text'] }[method] || [])];
      assert.equal(storage[method](...args, 123), promise);
      assert.throws(() => storage[method](...args, failure), (error) => error === failure);
      assert.deepEqual(calls.splice(0), [[method, ...args, 123], [method, ...args, failure]]);
    }
  };
  unchanged(app);
  const record = hold();
  unchanged(other);
  assert.equal(storage.readText(app), promise, 'an app key not yet written still reads the storage');
  assert.deepEqual(calls.splice(0), [['readText', app]]);
  const write = storage.writeTextAtomic(app, 'draft', 321);
  assert.ok(write instanceof Promise);
  await write;
  assert.equal(await storage.readText(app), 'draft');
  assert.equal(await storage.exists(app), true);
  assert.equal(await storage.replaceTextIf(app, 'not the draft', 'wrong'), false);
  assert.equal(await storage.replaceTextIf(app, 'draft', 'published'), true);
  assert.equal(await storage.readText(app), 'published');
  await storage.deleteFile(app, 456);
  assert.equal(await storage.exists(app), false);
  assert.equal(await storage.readText(app), null);
  assert.deepEqual(calls, []);
  await record.confirm();
  assert.deepEqual(calls, [['deleteFile', app, 456]]);
});

test('an app that is live and cannot be recorded so in the workspace stops the build, which says what the next run needs', async () => {
  const { pushWithPublishProof } = require('../../../../../plugins/model-apps/engine/managed/push-outcome.js');
  const { holdAppRecords } = require('../../../../../plugins/model-apps/engine/transport/sensitive-configuration.js');
  const files = new Map([['apps/a.json', 'draft']]);
  let full = false;
  const { storage, hold } = holdAppRecords({
    readText: async (key) => files.get(key.join('/')) ?? null,
    writeTextAtomic: async (key, text) => { if (full) throw new Error('no space left'); files.set(key.join('/'), text); },
  });
  const push = async () => {
    await storage.writeTextAtomic(['.metadata', 'apps', 'a.meta.json'], 'synced');
    assert.equal(await storage.readText(['.metadata', 'apps', 'a.meta.json']), 'synced', 'the push reads back what it wrote');
    assert.deepEqual([...files], [['apps/a.json', 'draft']], 'and the workspace still holds an app that is not finished');
    return { type: 'app', id: 'a', saved: true, publish: { kind: 'submitted' } };
  };
  full = true;
  await assert.rejects(pushWithPublishProof(push, () => {}, () => {}, hold), (error) => error.code === 'PUSH_SAVED_NOT_RECORDED' && error.transient === false && /created and published.*no space left.*run the same command again.*--allow-destructive/.test(error.message));
  assert.deepEqual([...files], [['apps/a.json', 'draft']]);
  full = false;
  await pushWithPublishProof(push, () => {}, () => {}, hold);
  assert.equal(files.get('.metadata/apps/a.meta.json'), 'synced', 'a confirmed publish is recorded');
});

for (const [what, how, times, sends, code] of [
  ['was answered with a plain 500', failedWith(500, '0x80040216'), 1, 1, 'publish-owed'],
  ['was answered 200 with an error in its body', failedWith(200, '0x80040216'), 1, 1, 'publish-owed'],
  ['was answered 429 with no proof that it was refused', failedWith(429, '0x80040216'), 1, 1, 'publish-owed'],
  ['stayed throttled for all of the client\u2019s own waits', failedWith(429, '0x80072322', { 'retry-after': '1' }), 6, 6, 'PUSH_OUTCOME_UNKNOWN'],
]) {
  test(`a new app whose first publish ${what}: the build stops, and the same command finishes that one app`, async () => {
    const w = world();
    const first = await w.run(undefined, { stop: { when: publishesApp, how, times }, authorize: [] });
    assert.ok(first.halt, 'the publish is never passed as done');
    assert.deepEqual([first.halt.code, first.halt.retry, first.attempted.filter(publishesApp).length], [code, 'never', sends], first.halt.message);
    assert.match(first.halt.message, /re-run the build|run the same command again/);
    assert.doesNotMatch(first.halt.message, NOT_FOR_A_MAKER);
    const left = w.apps();
    assert.ok(left.every(([, live]) => !live), 'the app is not live');
    const next = await w.run(undefined, UNATTENDED);
    const [[id]] = w.apps();
    finished(next, w, id);
    assert.equal(next.attempted.filter(creates('appmodules')).length, left.length ? 0 : 1, 'a kept app is not created again');
    if (left.length) assert.equal(id, left[0][0], 'and it is the one that is finished');
    for (const set of ['sitemaps', 'appsettings', 'appmodulecomponents']) assert.equal(w.env.org.rowsOf(set).size, healthy.w.env.org.rowsOf(set).size, set);
  });
}
// Seen live: the service answered the app's first publish 204 and the answer was lost, so the app is live and the workspace holds its create as not confirmed.
/** A build whose app's first publish took effect with its answer lost: `{ w, id, map, halt }`. */
async function liveUnconfirmed() {
  const w = world();
  const first = await w.run(undefined, { stop: { when: publishesApp, how: 'lost' }, authorize: [] });
  const [[id, live]] = w.apps();
  assert.equal(live, true);
  return { w, id, map: mapsOf(w)[0], halt: first.halt };
}
// Off (the record looked for only when no app of the name is found): refused unattended, for good.
test('a new app whose first publish took effect and lost its answer is finished by the same command, unasked: one app, its own navigation', async () => {
  const { w, id, map, halt } = await liveUnconfirmed();
  assert.equal(halt.code, 'publish-owed', halt.message);
  assert.match(halt.message, / This build created the app, so the next run finishes it\. If somebody changed the app since, that run updates an app that exists: a run without prompts \(--non-interactive\) refuses that unless it is given --allow-destructive\./);
  const next = await w.run(undefined, UNATTENDED);
  finished(next, w, id);
  assert.deepEqual(mapsOf(w).map((m) => m.id), [map.id], 'the navigation the first run made, and no other');
  assert.equal(next.attempted.filter((r) => creates('appmodules')(r) || creates('sitemaps')(r)).length, 0);
  for (const set of ['sitemaps', 'appsettings', 'appmodulecomponents']) assert.equal(w.env.org.rowsOf(set).size, healthy.w.env.org.rowsOf(set).size, set);
  assert.ok(!next.out.log.some((line) => /app 'contoso_kitchensink'.* already exist/.test(line)), 'and is not warned of as an app that exists');
  // Finished, it is an app that exists as any other.
  const again = await w.run(undefined, UNATTENDED);
  assert.match(refusedBy(again).message, /app 'contoso_kitchensink' and solution '\w+' already exist\(s\) and this is a non-interactive run/);
});

// Off (looked at whatever the workspace says): two reads more, and the module loaded, on every rebuild.
test('a rebuild of a finished app asks and loads nothing for this, with an edit of its copy that was never sent too', async () => {
  const module = require.resolve('../../../../../plugins/model-apps/engine/features/app/unfinished-app.js');
  const w = world();
  await w.run(undefined, { authorize: [] });
  delete require.cache[module];
  const rebuild = await w.run(undefined, { ...UNATTENDED, authorize: [], allowDestructive: true });
  assert.equal(rebuild.out.result.ok, true);
  assert.equal(require.cache[module], undefined, 'the module is not loaded');
  assert.deepEqual(rebuild.sent.filter((r) => /RetrieveUnpublishedMultiple/.test(r.where) && r.where.includes(`uniquename eq '${UNIQUE}'`) && r.where.startsWith('/appmodules')), []);
  const [name] = fs.readdirSync(path.join(w.folder.workspaceDir, 'apps'));
  const copy = path.join(w.folder.workspaceDir, 'apps', name);
  fs.writeFileSync(copy, JSON.stringify({ ...JSON.parse(fs.readFileSync(copy, 'utf8')), description: 'Never sent.' }));
  const refusal = await w.run(undefined, UNATTENDED);
  assert.equal(refusedBy(refusal).code, 'refused', 'its unsent edit is no create to finish');
  assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), []);
  assert.equal(require.cache[module], undefined);
});
// An app that was there before: the same command reads it and writes what is missing. Off (no next step said, or the SDK's).
test('a rebuild whose write of the app\u2019s navigation has no answer says to run the same command again, and that finishes', async () => {
  const w = world();
  await w.run(undefined, { authorize: [] });
  const [[id]] = w.apps();
  const spec = kitchenSinkSpec();
  spec.appShell.areas[0].groups[0].subAreas[1].title = 'Steps';
  const options = { ...UNATTENDED, authorize: [], allowDestructive: true };
  const second = await w.run(spec, { ...options, stop: { when: (r) => r.method === 'PATCH' && r.where.startsWith('/sitemaps('), how: UNAVAILABLE } });
  assert.ok(second.halt, 'the build stops');
  assert.doesNotMatch(second.halt.message, NOT_FOR_A_MAKER);
  assert.match(second.halt.message, /It is not sent again\. Once the cause is cleared, run the same command again: it reads the app and writes what is missing\.$/);
  finished(await w.run(spec, options), w, id);
  assert.match(mapsOf(w)[0].published.sitemapxml, /Title="Steps"/);
});

// A list of a page's files or of a command bar's rows that says it is not whole: answered 202, counting more rows than it lists, or marking one removed.
// What was read of it proves no version, so nothing may be written over it. Off (the rows taken as the whole): the page is written or deleted over it.
const NOT_WHOLE = {
  'answered 202': (a) => ({ ...a, statusCode: 202 }),
  'counting more than it lists': (a) => { const list = JSON.parse(a.body); return { ...a, body: JSON.stringify({ ...list, '@odata.count': list.value.length + 1 }) }; },
  'with a removed row': (a) => { const list = JSON.parse(a.body); return { ...a, body: JSON.stringify({ ...list, value: list.value.map((row, i) => (i ? row : { ...row, '@removed': { reason: 'deleted' } })) }) }; },
};
test('a page or a command bar whose list is not whole: its update, its download and its delete stop, say why, and write nothing of it', { timeout: 6 * 60 * 1000 }, async () => {
  const w = world();
  const inner = w.env.org.request;
  let armed = null;
  let wrote = [];
  w.env.org.request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search).replace(/^\/api\/data\/v9\.\d/, '');
    if (armed && req.method !== 'GET' && /uxagentproject|appactions/.test(`${where} ${req.body || ''}`)) wrote.push(`${req.method} ${where}`);
    const answer = await inner(req);
    return armed && req.method === 'GET' && where.startsWith(armed.list) && answer.statusCode === 200 ? armed.as(answer) : answer;
  };
  const spec = kitchenSinkSpec();
  await w.run(spec, { authorize: [] });
  const [page] = [...w.env.org.pageServer.state.projects.values()].filter((p) => p.name === 'Kitchen Page');
  const WHY = { 'answered 202': /HTTP 202: it is not a completed read/, 'counting more than it lists': /it counts \d+ row\(s\) but lists \d+/, 'with a removed row': /as removed or with an error|no readable row or list/ };
  for (const [how, as] of Object.entries(NOT_WHOLE)) {
    armed = { list: '/uxagentprojectfiles?', as };
    wrote = [];
    fs.appendFileSync(path.join(w.folder.appDir, 'KitchenPage.tsx'), '\n// edited\n');
    const update = await w.run(spec, { ...UNATTENDED, authorize: [], allowDestructive: true });
    assert.ok(update.halt, `${how}: the build stops`);
    assert.equal(update.halt.code, 'GENPAGE_UNREADABLE', `${how}: ${update.halt.message}`);
    assert.match(update.halt.message, WHY[how]);
    assert.match(update.halt.message, /nothing was changed/);
    const download = await w.folder.download(UNIQUE, makeTempDir('not-whole-'));
    assert.equal(download.emitted.ok, false, how);
    assert.match(download.emitted.payload.error, WHY[how]);
    if (how === 'with a removed row') { // last: a teardown takes the app before it reaches the page
      const kept = await w.folder.teardown(spec, { apply: true });
      assert.deepEqual([kept.result.ok, kept.result.survivors.map((s) => s.id)], [false, [page.id]], how);
      assert.match(kept.result.errors[0].message, WHY[how]);
    }
    assert.deepEqual(wrote, [], `${how}: nothing of the page is written`);
    assert.ok(w.env.org.pageServer.state.projects.has(page.id));
    armed = null;
  }
  // The page's own row, read just before its delete: an answer that is no completed read of it proves no version either.
  const NOT_READ = {
    'answered 202': (a) => ({ ...a, statusCode: 202 }), 'answered 206': (a) => ({ ...a, statusCode: 206 }), 'answered 204': (a) => ({ ...a, statusCode: 204, body: '' }),
    'marked removed': (a) => { const read = JSON.parse(a.body); const gone = { '@removed': { reason: 'deleted' } }; return { ...a, body: JSON.stringify(Array.isArray(read.value) ? { ...read, value: read.value.map((row) => ({ ...row, ...gone })) } : { ...read, ...gone }) }; },
  };
  for (const [how, as] of Object.entries(NOT_READ)) {
    armed = { list: '/uxagentprojects', as };
    wrote = [];
    const kept = await w.folder.teardown(spec, { apply: true });
    // One survivor: the page, or - where the lookup that finds it is no completed read - its step.
    assert.deepEqual([kept.result.ok, kept.result.survivors.length], [false, 1], how);
    assert.match(kept.result.errors[0].message, /could not be read|not a completed read|no readable row|no readable result set|without completing|was not deleted|answered HTTP 20\d|HTTP 20\d/, how);
    assert.deepEqual([wrote, w.env.org.pageServer.state.projects.has(page.id)], [[], true], `${how}: the page is kept`);
    armed = null;
  }
  const bars = w.env.org.rowsOf('appactions').size;
  for (const [how, as] of Object.entries(NOT_WHOLE)) {
    armed = { list: '/appactions?', as };
    wrote = [];
    const kept = await w.folder.teardown(spec, { apply: true });
    assert.equal(kept.result.ok, false, how);
    // An SDK that holds the lookup of the bar to a completed read stops there, before the bar's own list is read.
    assert.deepEqual(kept.result.survivors.map((s) => s.step), ['command bar for contoso_project'], how);
    assert.match(kept.result.errors[0].message, how === 'answered 202' ? /HTTP 202/ : WHY[how]);
    assert.deepEqual(wrote.filter((r) => r.includes('appactions')), [], how);
    assert.equal(w.env.org.rowsOf('appactions').size, bars, how);
  }
});

// The skill tells its caller to act on these by their code. Off (the halt handed on as an error): stdout is empty.
test('a stop on a publish that is owed, or that failed, is printed as a result with its code', async () => {
  const w = world();
  const { halt } = await w.run(undefined, { authorize: [], stop: { when: afterFirst(publishesApp), how: LOCKED } });
  assert.equal(halt.code, 'publish-owed', halt.message);
  for (const stop of [halt, new BuildHalt('page "Overview" was saved, but publishing it failed.', { phase: 'pages', code: 'pages-publish-failed' })]) {
    const printed = [];
    await reportMainFailure(stop, { emit: (...args) => printed.push(args) });
    assert.deepEqual(printed, [[false, { ok: false, code: stop.code, error: stop.message }]]);
  }
});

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
    finished(await w.run(undefined, UNATTENDED), w, id);
  });
}

// The SDK's own words for an app its create could not remove tell the reader to delete it. Off (those words passed on).
test('an app taken over whose publish is refused outright is not advised to be deleted', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const second = await w.run(undefined, { ...UNATTENDED, stop: { when: publishesApp, how: async () => ({ statusCode: 400, headers: {}, body: JSON.stringify({ error: { code: '0x80040216', message: 'refused' } }) }) } });
  assert.match(second.halt.message, / The app was kept as it is\. Once the cause is cleared, run the same command again: it finishes that app\./);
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
    assert.ok(refusedBy(refusal).message.includes(`(created by this build and not finished; since then ${change})`), refusedBy(refusal).message);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], 'nothing at all is written');
    assert.equal(state(), as);
    finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  });
}

test('an unfinished app a maker published as it was, before the next run or as it finishes the app, is finished unasked', async () => {
  for (const during of [false, true]) {
    const { w, id } = await stoppedAt(publishesApp, 'killed before');
    if (!during) await publish(w, id);
    finished(await w.run(undefined, { ...UNATTENDED, ...(during ? { stop: { when: creates('AddAppComponents'), first: () => publish(w, id) } } : {}) }), w, id);
  }
});

// Everything a live app holds, each removed, added or changed, in the saved copy, in both or in the published one alone (where the thing has two): [what, the words it is told by, edit].
const appRow = (w, id) => w.env.org.rowsOf('appmodules').get(id);
const membersOf = (w, id) => [...w.env.org.rowsOf('appmodulecomponents').values()].filter((c) => c.data._appmoduleidunique_value === appRow(w, id).data.appmoduleidunique);
const isDashboard = (w, id) => w.env.org.rowsOf('systemforms').get(id).data.type === 0;
const COMPONENTS = {
  table: { type: 1, ref: (x) => ({ '@odata.id': `contoso_tables(${x})` }), other: () => 'abcdef00-0000-4000-8000-0000000000e1' },
  form: { type: 60, set: 'systemforms', kind: 'systemform', key: 'formid', is: (w, x) => !isDashboard(w, x) },
  dashboard: { type: 60, set: 'systemforms', kind: 'systemform', key: 'formid', is: isDashboard, other: (w) => { const row = [...w.env.org.rowsOf('systemforms').values()].find((r) => r.data.type === 0); const id = 'abcdef00-0000-4000-8000-0000000000e2'; w.env.org.rowsOf('systemforms').set(id, { ...row, id, data: { ...row.data, formid: id, name: 'Another overview' }, published: { ...row.published, formid: id, name: 'Another overview' } }); return id; } },
  view: { type: 26, set: 'savedqueries', kind: 'savedquery', key: 'savedqueryid' },
  chart: { type: 59, set: 'savedqueryvisualizations', kind: 'savedqueryvisualization', key: 'savedqueryvisualizationid', other: () => 'abcdef00-0000-4000-8000-0000000000e3' },
};
const componentEdit = (name, action) => async (w, id) => {
  const { type, set, kind, key, is = () => true, ref = (x) => ({ '@odata.type': `Microsoft.Dynamics.CRM.${kind}`, [key]: x }), other } = COMPONENTS[name];
  const held = membersOf(w, id).filter((c) => c.data.componenttype === type && (type !== 60 || is(w, c.data.objectid))).map((c) => c.data.objectid);
  const which = action === 'Remove' ? held[0] : other ? other(w) : [...w.env.org.rowsOf(set).keys()].find((x) => is(w, x) && !held.includes(x));
  assert.ok(which, `${name} to ${action}`);
  await send(w, 'POST', `/${action}AppComponents`, { AppId: id, Components: [ref(which)] });
};
const rolesOf = (w, id) => w.env.org.request({ method: 'GET', url: `${w.env.org.origin}/api/data/v9.0/appmodules(${id})/appmoduleroles_association?$select=roleid`, headers: {} }).then((answer) => JSON.parse(answer.body).value.map((row) => row.roleid));
const settingNamed = (w, id, name) => settingsOf(w, id).find((row) => w.env.org.rowsOf('settingdefinitions').get(row.data._settingdefinitionid_value).data.uniquename === name);
const addSetting = (w, id, name, value) => send(w, 'POST', '/appsettings', { 'parentappmoduleid@odata.bind': `/appmodules(${id})`, 'settingdefinitionid@odata.bind': `/settingdefinitions(${[...w.env.org.rowsOf('settingdefinitions').values()].find((s) => s.data.uniquename === name).id})`, value });
const addRole = async (w, id) => { const held = await rolesOf(w, id); await send(w, 'POST', `/appmodules(${id})/appmoduleroles_association/$ref`, { '@odata.id': `${w.env.org.origin}/api/data/v9.0/roles(${[...w.env.org.rowsOf('roles').keys()].find((x) => !held.includes(x))})` }); };
const [FORM_SINCE, VIEW_SINCE] = ['abcdef00-0000-4000-8000-0000000000f1', 'abcdef00-0000-4000-8000-0000000000f2'];
/** A Main form or a public view of a table of the app, made now: a copy of the first the table has. */
const madeSince = async (w, set, key, id, is) => {
  const { data } = [...w.env.org.rowsOf(set).values()].find((row) => is(row.data));
  const { createdon, modifiedon, versionnumber, publishedon, componentstate, ...rest } = data;
  await send(w, 'POST', `/${set}`, { ...rest, [key]: id, name: 'Made since', isdefault: false });
  return id;
};
const formMadeSince = (w) => madeSince(w, 'systemforms', 'formid', FORM_SINCE, (d) => d.objecttypecode === 'contoso_project' && Number(d.type) === 2);
const viewMadeSince = (w) => madeSince(w, 'savedqueries', 'savedqueryid', VIEW_SINCE, (d) => d.returnedtypecode === 'contoso_project' && Number(d.querytype) === 0);
const chartMadeSince = (w) => madeSince(w, 'savedqueryvisualizations', 'savedqueryvisualizationid', 'abcdef00-0000-4000-8000-0000000000f4', (d) => d.primaryentitytypecode === 'contoso_project');
/** The file the first run's create left of what it sent (features/app/app-sent-record.js). */
const sentFile = (w, id) => path.join(w.folder.workspaceDir, '.metadata', 'apps', `${id}.sent.json`);
/** The saved copy of the app given a layer of its own, and a view taken out of that layer or of the published one. */
async function inOneLayer(w, id, layer) {
  const app = appRow(w, id);
  const [published, own] = [app.data.appmoduleidunique, 'abcdef00-0000-4000-8000-0000000000f3'];
  const rows = w.env.org.rowsOf('appmodulecomponents');
  for (const row of membersOf(w, id)) { const copy = `${row.id.slice(0, -2)}${row.id.endsWith('ee') ? 'ef' : 'ee'}`; rows.set(copy, { ...row, id: copy, data: { ...row.data, appmodulecomponentid: copy, _appmoduleidunique_value: own } }); }
  app.data = { ...app.data, appmoduleidunique: own };
  const from = layer === 'saved' ? own : published;
  rows.delete([...rows.values()].find((row) => row.data._appmoduleidunique_value === from && row.data.componenttype === 26).id);
}
const settingsOf = (w, id) => [...w.env.org.rowsOf('appsettings').values()].filter((row) => row.data._parentappmoduleid_value === id);
const iconOf = (w, id) => [...w.env.org.rowsOf('webresourceset').keys()].find((icon) => icon !== appRow(w, id).data.webresourceid);
const patchApp = (body) => (w, id) => send(w, 'PATCH', `/appmodules(${id})`, typeof body === 'function' ? body(w, id) : body);
const LAYERED = [
  ['its name changed', 'its name was changed', edits['its name was changed']],
  ['its description changed', 'its description was changed', edits['its description was changed']],
  ['its description removed', 'its description was changed', patchApp({ description: null })],
  ['a routing description added', 'its routing description was changed', patchApp({ aiappdescription: 'For projects.' })],
  ['its navigation style changed', 'its navigation style or form factor was changed', patchApp({ navigationtype: 1 })],
  ['its icon changed', 'its icon was changed', patchApp((w, id) => ({ webresourceid: iconOf(w, id) }))],
  ['an entry of its navigation changed', 'its navigation was changed', edits['its navigation was changed']],
  ['an entry of its navigation removed', 'its navigation was changed', (w) => editNavigation(w, (xml) => xml.replace(/<SubArea [^>]*Entity="contoso_task"[\s\S]*?<\/SubArea>/, ''))],
  ['an entry added to its navigation', 'its navigation was changed', (w) => editNavigation(w, (xml) => xml.replace('</Group>', '<SubArea Id="mine" Url="https://contoso.com" /></Group>'))],
  ['a setting changed', 'its settings were changed', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'HeaderAndNavigationRefresh').id})`, { value: '0' })],
];
const PLAIN = [
  ...Object.keys(COMPONENTS).flatMap((name) => [[`a ${name} removed`, 'a component of it was removed', componentEdit(name, 'Remove')],
    [`a ${name} added`, COMPONENTS[name].type === 60 ? 'a form or dashboard was added to it' : 'a component was added to it', componentEdit(name, 'Add')]]),
  ['the access of a role removed', 'the access of a role to it was removed', async (w, id) => send(w, 'DELETE', `/appmodules(${id})/appmoduleroles_association(${(await rolesOf(w, id)).find((role) => w.env.org.rowsOf('roles').get(role).data.name === 'System Administrator')})/$ref`)],
  ['a setting removed', 'its settings were changed', (w, id) => send(w, 'DELETE', `/appsettings(${settingNamed(w, id, 'HeaderAndNavigationRefresh').id})`)],
  ['a setting the spec declares set', 'its settings were changed', async (w, id) => { await addSetting(w, id, 'NewLookAlwaysOn', 'false'); await publish(w, id); }],
  ['a setting nobody published yet', 'its settings were changed', (w, id) => send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'AppChannel').id})`, { value: '2' })],
  // Made after the app, and put in it: a create made now would send it as well. Off (what was sent worked out from today's tables): taken for one the create sent, and an exact list takes it out.
  ['a form made since added', 'a form or dashboard was added to it', async (w, id) => send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: await formMadeSince(w) }] })],
  ['a view made since added', 'a component was added to it', async (w, id) => send(w, 'POST', '/AddAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: await viewMadeSince(w) }] })],
  // An edit that is not published gives the saved copy a layer of its own, with components of its own. Off (one layer read): the other's change is not seen.
  ['a view removed from its published layer alone', 'a component of it was removed', (w, id) => inOneLayer(w, id, 'published')],
  ['a view removed from its saved layer alone', 'a component of it was removed', (w, id) => inOneLayer(w, id, 'saved')],
];
// The saved copy put back once the edit is published: only the copy people use has it.
const publishedAlone = (edit) => async (w, id) => {
  const rows = () => [appRow(w, id), mapsOf(w)[0], ...settingsOf(w, id)];
  const before = rows().map((row) => [row, { ...row.data }]);
  await edit(w, id);
  await publish(w, id);
  for (const [row, data] of before) row.data = data;
};
const MATRIX = [...PLAIN.map((row) => [...row]), ...LAYERED.flatMap(([what, told, edit]) => [
  [`${what}, saved`, told, edit],
  [`${what}, saved and published`, told, async (w, id) => { await edit(w, id); await publish(w, id); }],
  [`${what}, published alone`, /setting|style/.test(what) ? told : 'its published copy was changed', publishedAlone(edit)],
])];
/** All a live app is, as one text: its rows, its navigation, what it holds, who may open it. */
const stateOf = async (w, id) => JSON.stringify([appRow(w, id).data, appRow(w, id).published, mapsOf(w).map((m) => [m.data, m.published]), membersOf(w, id).map((c) => `${c.data.componenttype}:${c.data.objectid}`).sort(), (await rolesOf(w, id)).sort(), settingsOf(w, id).map((row) => [row.data, row.published])]);

// Off (each comparison left out): written over, put back or taken out, with nobody asked.
for (const [what, told, edit] of MATRIX) {
  test(`a live app whose create was never confirmed, ${what}: refused unattended before anything is written, and kept when it happens after that look`, async () => {
    const { w, id } = await liveUnconfirmed();
    await edit(w, id);
    const as = await stateOf(w, id);
    const refusal = await w.run(undefined, UNATTENDED);
    assert.equal(refusedBy(refusal).code, 'refused', refusedBy(refusal).message);
    assert.match(refusedBy(refusal).message, /non-interactive run . refusing to overwrite an existing app\. Re-run with --allow-destructive/);
    assert.ok(/created by this build and not finished; since then ([^)]*)/.exec(refusedBy(refusal).message)[1].split(', ').includes(told), refusedBy(refusal).message);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], 'nothing at all is written');
    assert.equal(await stateOf(w, id), as);

    const later = await liveUnconfirmed();
    let edited;
    const second = await later.w.run(undefined, { ...UNATTENDED, stop: { when: (r) => r.method === 'GET' && r.where.startsWith('/webresourceset'), first: async () => { await edit(later.w, later.id); edited = await stateOf(later.w, later.id); } } });
    assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
    assert.match(refusedBy(second).message, / That was kept\. Run the same command again/);
    assert.equal(await stateOf(later.w, later.id), edited, 'nothing of the app is written');
    assert.equal(refusedBy(await later.w.run(undefined, UNATTENDED)).code, 'refused');
  });
}

// The service gives every new app a role and a setting by itself (the fake does too). Off (an added role or setting counted): refused unattended, on every healthy run.
test('a role given access, a setting nobody declares and a form, a view and a chart nobody put in the app, all since its create, ask nothing, and the first two stay', async () => {
  const { w, id } = await liveUnconfirmed();
  assert.equal(settingNamed(w, id, 'AppChannel').data.value, '1');
  await addRole(w, id);
  await send(w, 'PATCH', `/appsettings(${settingNamed(w, id, 'AppChannel').id})`, { value: '2' });
  await publish(w, id);
  for (const made of [formMadeSince, viewMadeSince, chartMadeSince]) await made(w);
  const roles = await rolesOf(w, id);
  assert.equal(roles.length, 3, 'the role its create sent, the one of the service and the added one');
  finished(await w.run(undefined, UNATTENDED), w, id);
  const after = await rolesOf(w, id);
  assert.deepEqual(roles.filter((role) => !after.includes(role)), []);
  assert.equal(settingNamed(w, id, 'AppChannel').data.value, '2');
});

test('what the create sent is in the workspace before its publish goes out, holds what the app then has, and is gone once the app is confirmed', async () => {
  const w = world();
  let atPublish = null;
  let folder = null;
  const seen = (r) => { if (publishesApp(r) && !atPublish) atPublish = fs.readdirSync(folder(), { recursive: true }).map(String).filter((name) => name.endsWith('.sent.json')); return publishesApp(r); };
  // The run's own folder is known only once it has ended, so the newest of this file's is looked at.
  folder = () => { const root = process.env.TEMP || require('node:os').tmpdir(); const [newest] = fs.readdirSync(root).filter((name) => name.startsWith('unfinished-app-')).map((name) => path.join(root, name)).sort((a, b) => fs.statSync(b).birthtimeMs - fs.statSync(a).birthtimeMs); return newest; };
  await w.run(undefined, { stop: { when: seen, how: 'lost' }, authorize: [] });
  assert.equal(atPublish.length, 1, 'written before the publish reached the service');
  const [[id]] = w.apps();
  const kept = JSON.parse(fs.readFileSync(sentFile(w, id), 'utf8'));
  assert.deepEqual(kept.components.map(([x, type]) => `${type}:${x}`).sort(), membersOf(w, id).map((c) => `${c.data.componenttype}:${c.data.objectid}`).sort());
  assert.ok(kept.components.filter(([, type]) => type === 60).length > 3, 'several forms, and a dashboard');
  assert.deepEqual([kept.version, kept.app, kept.roles.length, kept.settings.map(([, value]) => value)], [1, id, 1, ['2']]);
  finished(await w.run(undefined, UNATTENDED), w, id);
  assert.equal(fs.existsSync(sentFile(w, id)), false);
  assert.equal(fs.readdirSync(healthy.w.folder.workspaceDir, { recursive: true }).filter((name) => String(name).endsWith('.sent.json')).length, 0, 'a healthy build leaves none');
});

// Off (a record that does not read taken for an empty or a whole one): finished with nothing compared, or refused for a change nobody made.
test('a live app with no record of what its create sent, or one that is damaged, is not compared: the build asks, and --allow-destructive updates it', async () => {
  const ways = {
    missing: (file) => fs.rmSync(file),
    empty: (file) => fs.writeFileSync(file, ''),
    'cut short': (file) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, -20)),
    ...Object.fromEntries(Object.entries({
      'of another version': (kept) => ({ ...kept, version: 2 }),
      'of another app': (kept) => ({ ...kept, app: OTHER }),
      'with no navigation': (kept) => ({ ...kept, components: kept.components.filter(([, type]) => type !== 62) }),
      'with no roles': ({ roles, ...kept }) => kept,
      'with an id that is none': (kept) => ({ ...kept, components: [...kept.components, ['form-1', 60]] }),
    }).map(([what, edit]) => [what, (file) => fs.writeFileSync(file, JSON.stringify(edit(JSON.parse(fs.readFileSync(file, 'utf8')))))])),
  };
  for (const [what, damage] of Object.entries(ways)) {
    const { w, id } = await liveUnconfirmed();
    damage(sentFile(w, id));
    const refusal = await w.run(undefined, UNATTENDED);
    assert.match(refusedBy(refusal).message, /since then it could not be compared with what its create sent\)/, `${what}: ${refusedBy(refusal).message}`);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], what);
    if (what === 'missing') finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  }
});

// A maker publishes what a run stopped in the middle of the create left. Off (a record of a part taken for a whole one): finished, though it may hold less than its create would have sent.
test('an app whose create was stopped before its publish, and that is live all the same, has no record and is asked about', async () => {
  const { w, id } = await stoppedAt(creates('AddAppComponents'), 'killed after');
  assert.equal(fs.existsSync(sentFile(w, id)), false);
  await publish(w, id);
  assert.match(refusedBy(await w.run(undefined, UNATTENDED)).message, /since then it could not be compared with what its create sent\)/);
});

// What a push notes, by what each write is answered. Off (each): a role the app never had counts as removed, on every run; a lost one does not; or the build stops for a note.
test('the record of a create leaves out a role the service refused, keeps one that is there already or whose answer was lost, holds a setting as the push leaves it, and stops nothing when it cannot be written', async () => {
  const { notingSent, sentRecord } = require('../../../../../plugins/model-apps/engine/features/app/app-sent-record.js');
  const { AUTHORIZED_VIEW } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const { APP_SENT_RECORD } = require('../../../../../plugins/model-apps/engine/transport/sensitive-configuration.js');
  const [APP, MAP, DEFINITION, ...ROLES] = ['01', '02', '03', '04', '05', '06', '07'].map((n) => `abcdef00-0000-4000-8000-0000000001${n}`);
  const refusal = (statusCode, code) => ({ status: statusCode, headers: {}, body: { error: { code, message: '' } } });
  const answers = { [ROLES[0]]: { status: 204 }, [ROLES[1]]: refusal(403, '0x80040220'), [ROLES[2]]: refusal(400, '0x80040237') };
  const files = new Map();
  const transport = {
    get: async () => ({ status: 200, body: { value: [{ appsettingid: ROLES[0], value: '1' }] } }),
    patch: async () => ({ status: 204 }),
    post: async (url, body) => { const role = ROLES.find((id) => String((body || {})['@odata.id']).includes(id)); if (role === ROLES[3]) throw cut(); return answers[role] || { status: 204 }; },
  };
  for (const writable of [true, false]) {
    let through;
    const view = { [APP_SENT_RECORD]: async (op, id, text) => { if (op === 'read') return files.get(id); if (!writable) throw new Error('EACCES'); files.set(id, text); return undefined; }, [AUTHORIZED_VIEW]: (wrap) => { through = wrap(transport); return {}; } };
    files.clear();
    notingSent(view, APP);
    await through.post('/AddAppComponents', { AppId: APP, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: MAP }, { '@odata.id': `contoso_tables(${ROLES[0]})` }] });
    for (const role of ROLES) await through.post(`/appmodules(${APP})/appmoduleroles_association/$ref`, { '@odata.id': `https://contoso.crm.dynamics.com/api/data/v9.0/roles(${role})` }).catch(() => {});
    await through.get(`/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid%2Cvalue&$filter=_parentappmoduleid_value%20eq%20${APP}%20and%20_settingdefinitionid_value%20eq%20${DEFINITION}`);
    await through.patch(`/appsettings(${ROLES[0]})`, { value: '2' });
    assert.equal((await through.post('/PublishXml', { ParameterXml: '' })).status, 204, 'the publish goes out');
    const kept = await sentRecord(view, APP);
    if (!writable) assert.equal(kept, null);
    else assert.deepEqual([[...kept.components], [...kept.roles], [...kept.settings]], [[[MAP, 62], [ROLES[0], 1]], [ROLES[0], ROLES[2], ROLES[3]], [[DEFINITION, '2']]]);
  }
});

// The run that finishes a draft notes what IT sends. Off (only a create noted): the run after it asks, or compares with the first run's.
test('an app finished from its draft whose publish answer is lost again is finished by the next run', async () => {
  for (const stopped of [creates('AddAppComponents'), publishesApp]) {
    const { w, id } = await stoppedAt(stopped, 'killed before');
    await formMadeSince(w); // the second run's push adds it to the app
    const second = await w.run(undefined, { ...UNATTENDED, stop: { when: publishesApp, how: 'lost' } });
    assert.equal(second.halt.code, 'publish-owed', second.halt.message);
    assert.ok(membersOf(w, id).some((c) => c.data.objectid === FORM_SINCE));
    // The setting is there from the first run where that got so far, and is not sent again: it is noted all the same.
    assert.deepEqual(JSON.parse(fs.readFileSync(sentFile(w, id), 'utf8')).settings.map(([, value]) => value), ['2']);
    finished(await w.run(undefined, UNATTENDED), w, id);
  }
});

test('a live app changed since its create was never confirmed is updated with --allow-destructive', async () => {
  for (const edit of [edits['its name was changed'], componentEdit('form', 'Add'), publishedAlone(edits['its navigation was changed'])]) {
    const { w, id } = await liveUnconfirmed();
    await edit(w, id);
    finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
  }
});

test('a live app of this name the workspace has no record of making is an app that exists, and so is one whose navigation is another\u2019s or is shared', async () => {
  const cases = {
    'no record': async (w) => { w.folder = null; },
    // The app of the name is somebody else's, and the record in the folder is of another app.
    'the record of another app': async (w, id) => {
      await send(w, 'DELETE', `/appmodules(${id})`);
      await send(w, 'POST', '/appmodules', { appmoduleid: 'abcdef00-0000-4000-8000-000000000079', name: 'Kitchen Sink', uniquename: UNIQUE, clienttype: 4 });
      await publish(w, 'abcdef00-0000-4000-8000-000000000079');
    },
    'another navigation': async (w, id) => {
      const app = w.env.org.rowsOf('appmodules').get(id);
      await send(w, 'POST', '/sitemaps', { sitemapid: 'abcdef00-0000-4000-8000-000000000077', sitemapname: 'Other', sitemapnameunique: 'contoso_other', sitemapxml: mapsOf(w)[0].data.sitemapxml });
      await send(w, 'POST', '/RemoveAppComponents', { AppId: app.id, Components: [{ sitemapid: mapsOf(w)[0].id, '@odata.type': 'Microsoft.Dynamics.CRM.sitemap' }] });
      await send(w, 'POST', '/AddAppComponents', { AppId: app.id, Components: [{ sitemapid: 'abcdef00-0000-4000-8000-000000000077', '@odata.type': 'Microsoft.Dynamics.CRM.sitemap' }] });
    },
    'a shared navigation': async (w) => {
      await send(w, 'POST', '/appmodules', { appmoduleid: 'abcdef00-0000-4000-8000-000000000078', name: 'Neighbour', uniquename: 'contoso_neighbour', clienttype: 4 });
      await send(w, 'POST', '/AddAppComponents', { AppId: 'abcdef00-0000-4000-8000-000000000078', Components: [{ sitemapid: mapsOf(w)[0].id, '@odata.type': 'Microsoft.Dynamics.CRM.sitemap' }] });
    },
  };
  for (const [what, change] of Object.entries(cases)) {
    const { w, id } = await liveUnconfirmed();
    await change(w, id);
    const refusal = await w.run(undefined, UNATTENDED);
    assert.match(refusedBy(refusal).message, /^app 'contoso_kitchensink' and solution '\w+' already exist\(s\) and this is a non-interactive run/, `${what}: ${refusedBy(refusal).message}`);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), [], what);
  }
});

// Compared by the guard, as the app is taken over, and before the build's own first write of its navigation. What the build has pinned itself by then is no change of anybody's.
// Off (the last comparison left out): each is written over, put back, or taken out by an exact list.
const BEFORE_ITS_NAVIGATION = (r) => r.method === 'POST' && r.where === '/$batch';
for (const [what, , edit] of MATRIX.filter(([row]) => !/^a (table|view|chart|view made since) added|setting|style|layer alone/.test(row))) {
  test(`a live app being finished, ${what}, before the build writes its navigation: stops there with that kept, and the next run asks`, async () => {
    const { w, id } = await liveUnconfirmed();
    let edited;
    const second = await w.run(undefined, { ...UNATTENDED, stop: { when: BEFORE_ITS_NAVIGATION, first: async () => { await edit(w, id); edited = [appRow(w, id).data, mapsOf(w)[0].data, membersOf(w, id).map((c) => c.data.objectid)].map((x) => JSON.stringify(x)); } } });
    assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
    assert.match(refusedBy(second).message, / That was kept\. Run the same command again/);
    assert.equal(second.sent.filter((r) => r.method === 'PATCH' && /^\/sitemaps\([^)]*\)\?/.test(r.where)).length, 0, 'the build writes no navigation');
    assert.deepEqual([JSON.parse(edited[0]).name, JSON.parse(edited[0]).description, JSON.parse(edited[1]).sitemapxml], [appRow(w, id).data.name, appRow(w, id).data.description, mapsOf(w)[0].data.sitemapxml]);
    const members = membersOf(w, id).map((c) => c.data.objectid);
    assert.deepEqual(JSON.parse(edited[2]).filter((x) => !members.includes(x)), [], 'nothing it held then is taken out');
    assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  });
}
test('a view a maker pins to the live app while the build finishes it stays, and an edit as the navigation is written is kept by its version', async () => {
  const { w, id } = await liveUnconfirmed();
  let held;
  finished(await w.run(undefined, { ...UNATTENDED, stop: { when: BEFORE_ITS_NAVIGATION, first: async () => { await componentEdit('view', 'Add')(w, id); held = membersOf(w, id).map((c) => c.data.objectid); } } }), w, id);
  assert.deepEqual(held.filter((x) => !membersOf(w, id).some((c) => c.data.objectid === x)), []);
  const other = await liveUnconfirmed();
  const second = await other.w.run(undefined, { ...UNATTENDED, stop: { when: (r) => r.method === 'PATCH' && r.where.startsWith('/sitemaps('), first: () => edits['its navigation was changed'](other.w) } });
  assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
  assert.match(mapsOf(other.w)[0].data.sitemapxml, /Title="My tasks"/);
});

// Off (what the comparison makes the SDK note not dropped, or the live app taken into the workspace by the refusal): the app is asked about for good.
test('a live app that was refused for a change is finished unasked once the change is undone', async () => {
  const { w, id } = await liveUnconfirmed();
  const added = async () => { const held = membersOf(w, id).map((c) => c.data.objectid); await componentEdit('form', 'Add')(w, id); return membersOf(w, id).map((c) => c.data.objectid).find((x) => !held.includes(x)); };
  const form = await added();
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
  await send(w, 'POST', '/RemoveAppComponents', { AppId: id, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: form }] });
  finished(await w.run(undefined, UNATTENDED), w, id);
});

// The run starts its steps again after a passing failure. Off (what it took over forgotten, or its own pins compared): the second attempt writes over the edit, or stops with nothing changed.
test('a live app being finished, when the build has to try again: finished in the same run, and an edit made in between still stops it', async () => {
  const writesNavigation = (r) => r.method === 'PATCH' && r.where.startsWith('/sitemaps(');
  for (const [after, edit, set = '/webresourceset'] of [[creates('AddAppComponents'), null], [creates('AddAppComponents'), componentEdit('form', 'Remove')], [writesNavigation, null, '/roles']]) {
    const { w, id } = await liveUnconfirmed();
    let failures = 0;
    let pinned = false; // the build has taken the app over, and pinned what `app.tables` names; or has written its navigation
    const fails = (r) => { pinned = pinned || after(r); return pinned && r.method === 'GET' && r.where.startsWith(set) && (failures += 1) > 0; };
    const run = await w.run(undefined, { ...UNATTENDED, maxRetries: 3, stop: { when: fails, times: 6, how: async () => { if (edit && failures === 1) await edit(w, id); return UNAVAILABLE(); } } });
    if (edit) assert.equal(refusedBy(run).code, 'app-name-taken', refusedBy(run).message);
    else {
      assert.ok(run.out.log.some((line) => /retrying \(attempt 1\/3\)/.test(line)), run.out.log.join('\n').slice(-900));
      finished(run, w, id);
    }
  }
});

// The exact list takes the other Main forms out of an app that was there. Off (the forms not compared): the maker's form is taken out, unasked.
test('an exact Main-form list: a live app as its create left it is finished unasked, and one a maker added a form to is asked about', async () => {
  const spec = kitchenSinkSpec();
  spec.app.mainForms = { contoso_project: ['Project'] };
  spec.app.mainFormsOnUpdate = 'exact';
  const w = world();
  await w.run(spec, { stop: { when: publishesApp, how: 'lost' }, authorize: [] });
  const [[id, live]] = w.apps();
  assert.equal(live, true);
  await componentEdit('form', 'Add')(w, id);
  const as = await stateOf(w, id);
  assert.equal(refusedBy(await w.run(spec, UNATTENDED)).code, 'refused');
  assert.equal(await stateOf(w, id), as);
  const other = world();
  await other.run(spec, { stop: { when: publishesApp, how: 'lost' }, authorize: [] });
  finished(await other.run(spec, UNATTENDED), other, other.apps()[0][0]);
});

// Off (the published copy left out after the recovery's own publish, as it was): the edit is written over. Off (`behind`): a healthy recovery stops.
test('an app finished from its draft: an edit published right after that publish, its saved copy put back, is kept; a published copy that is not there yet stops nothing', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const second = await w.run(undefined, { ...UNATTENDED, stop: { when: afterThePublish(), first: () => publishedAlone(edits['its description was changed'])(w, id) } });
  assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
  assert.equal(appRow(w, id).published.description, 'Edited by hand.');

  const slow = await stoppedAt(publishesApp, 'killed before');
  let published = false;
  const behind = (r) => { published = published || publishesApp(r); return published && r.method === 'GET' && /^\/sitemaps\?\$select=sitemapid,sitemapname,sitemapxml&/.test(r.where); };
  finished(await slow.w.run(undefined, { ...UNATTENDED, stop: { when: behind, how: () => ({ statusCode: 200, headers: {}, body: JSON.stringify({ value: [] }) }) } }), slow.w, slow.id);
});

const OTHER = 'abcdef00-0000-4000-8000-00000000007a';
/** Somebody else's app of this name, live, with a navigation of its own. */
const appears = async (w) => {
  const MAP = 'abcdef00-0000-4000-8000-00000000007b';
  await send(w, 'POST', '/appmodules', { appmoduleid: OTHER, name: 'Kitchen Sink', uniquename: UNIQUE, clienttype: 4 });
  await send(w, 'POST', '/sitemaps', { sitemapid: MAP, sitemapname: 'Theirs', sitemapnameunique: UNIQUE, sitemapxml: '<SiteMap><Area Id="a" ShowGroups="true"><Titles><Title LCID="1033" Title="Theirs" /></Titles><Group Id="g"><Titles><Title LCID="1033" Title="Theirs" /></Titles><SubArea Id="s" Entity="contact" /></Group></Area></SiteMap>' });
  await send(w, 'POST', '/AddAppComponents', { AppId: OTHER, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: MAP }] });
  await publish(w, OTHER);
};
// Where the guard found no app, the one that appears is as one it had found. Off (stopped whatever was approved): a run a maker sits at is stopped, which 2.30.0 finished.
test('an app that appears after the guard found none is updated by a run with prompts, or with --allow-destructive', async () => {
  for (const options of [{}, { ...UNATTENDED, allowDestructive: true }]) {
    const w = world();
    const run = await w.run(undefined, { ...options, stop: { when: (r) => r.method === 'GET' && r.where.startsWith('/webresourceset'), first: () => appears(w) } });
    assert.equal(run.halt, undefined, run.halt && run.halt.message);
    assert.equal(run.out.result.ok, true);
    assert.deepEqual(w.apps(), [[OTHER, true]]);
  }
});
// Off (the app this run made not noted as the one it goes on with): its own second attempt is stopped as if somebody else had made the app.
test('a new app this run made is its own in a second attempt of the run', async () => {
  const w = world();
  let live = false;
  const fails = (r) => { live = live || publishesApp(r); return live && r.method === 'GET' && r.where.startsWith('/roles'); };
  const run = await w.run(undefined, { ...UNATTENDED, maxRetries: 3, stop: { when: fails, times: 6, how: UNAVAILABLE } });
  assert.equal(run.halt, undefined, run.halt && run.halt.message);
  assert.ok(run.out.log.some((line) => /retrying \(attempt 1\/3\)/.test(line)));
  finished(run, w, w.apps()[0][0]);
});
// Off (an app this run took over no longer held to its id): the second attempt writes the other app, unasked.
test('an app that takes the place of the one this run took over, before the run tries again, is not written', async () => {
  for (const options of [UNATTENDED, {}]) {
    const { w, id } = await liveUnconfirmed();
    let [taken, failures, as] = [false, 0, null];
    const fails = (r) => { taken = taken || creates('AddAppComponents')(r); return taken && r.method === 'GET' && r.where.startsWith('/webresourceset') && (failures += 1) > 0; };
    const run = await w.run(undefined, { ...options, maxRetries: 3, stop: { when: fails, times: 6, how: async () => {
      if (failures === 1) { await send(w, 'DELETE', `/appmodules(${id})`); for (const map of mapsOf(w)) await send(w, 'DELETE', `/sitemaps(${map.id})`); await appears(w); as = await stateOf(w, OTHER); }
      return UNAVAILABLE();
    } } });
    assert.equal(refusedBy(run).code, 'app-name-taken', refusedBy(run).message);
    assert.match(refusedBy(run).message, /found now \(app id abcdef00-0000-4000-8000-00000000007a\)/);
    assert.equal(await stateOf(w, OTHER), as);
  }
});

// Off (the step's app not held to the one the guard judged): the other app is updated, unasked.
test('an app of the name that is not the one the guard judged is not written: one that appears, and one in the place of the live app', async () => {
  const atIcon = (r) => r.method === 'GET' && r.where.startsWith('/webresourceset');
  const fresh = world();
  const { w, id } = await liveUnconfirmed();
  for (const [world_, first] of [[fresh, () => appears(fresh)], [w, async () => { await send(w, 'DELETE', `/appmodules(${id})`); await appears(w); }]]) {
    const run = await world_.run(undefined, { ...UNATTENDED, stop: { when: atIcon, first } });
    assert.equal(refusedBy(run).code, 'app-name-taken', refusedBy(run).message);
    assert.match(refusedBy(run).message, /found now \(app id abcdef00-0000-4000-8000-00000000007a\) is not what was checked before this build began writing/);
    assert.deepEqual(world_.apps(), [[OTHER, true]]);
    assert.equal(membersOf(world_, OTHER).length, 1, 'its own navigation, and nothing of this build');
  }
});

// Off (an entry of one kind not looked at): it is taken out of a live app, unasked.
test('a spec that leaves out an entry of the live app\u2019s navigation, whatever its kind, is asked about before anything is written; one that changes a text is not', async () => {
  const { subAreas } = kitchenSinkSpec().appShell.areas[0].groups[0];
  assert.ok(subAreas.some((s) => s.entity) && subAreas.some((s) => s.dashboard), 'the navigation has a table and a dashboard');
  const with_ = (edit) => { const spec = kitchenSinkSpec(); edit(spec, spec.appShell.areas[0].groups[0].subAreas); return spec; };
  for (const [at, entry] of subAreas.entries()) {
    if (entry.page) continue; // its create could not send a page that was not there
    const { w } = await liveUnconfirmed(); // its own: the refusal takes the live app into the workspace, which is then one that exists
    const refusal = await w.run(with_((spec, list) => list.splice(at, 1)), UNATTENDED);
    assert.equal(refusedBy(refusal).code, 'refused', `${JSON.stringify(entry)}: ${refusedBy(refusal).message}`);
    assert.deepEqual(refusal.sent.filter((r) => r.method !== 'GET'), []);
  }
  const other = await liveUnconfirmed();
  finished(await other.w.run(with_((spec) => { spec.app.description = 'Said after the first run.'; }), UNATTENDED), other.w, other.id);
  assert.equal(appRow(other.w, other.id).published.description, 'Said after the first run.');
  // A navigation of pages alone is made with its pages, so its create did send them.
  const pagesOnly = (list) => with_((spec) => { spec.appShell.areas[0].groups[0].subAreas = list; if (!list.some((s) => s.page)) spec.pages = []; });
  const [page, entity] = [subAreas.find((s) => s.page), subAreas.find((s) => s.entity)];
  for (const [list, asks] of [[[page], false], [[page, entity], false], [[entity], true]]) {
    const w = world();
    await w.run(pagesOnly([page]), { stop: { when: publishesApp, how: 'lost' }, authorize: [] });
    const [[id, live]] = w.apps();
    assert.equal(live, true);
    assert.match(mapsOf(w)[0].data.sitemapxml, /GenPageId=/);
    const run = await w.run(pagesOnly(list), UNATTENDED);
    if (!asks) finished(run, w, id);
    else assert.deepEqual([refusedBy(run).code, run.sent.filter((r) => r.method !== 'GET')], ['refused', []], refusedBy(run).message), assert.match(refusedBy(run).message, /already exist\(s\)/);
  }
});

// The build command itself (runBuildCommand) in a maker's folder: what it wrote on stderr, and its result. Its requests go to the fake over an in-memory socket, each through `answer`.
async function commandIn(w, folder, spec, options, answer = (req) => w.env.org.request(req)) {
  const host = require('../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const auth = require('../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const was = [host.processSocket, auth.getAuthToken, process.stderr.write];
  const socket = require('./helpers/in-memory-https.js').inMemoryHttps((req) => answer({ ...req, body: req.body === undefined ? undefined : req.body.toString('utf8') }));
  let said = '';
  let ended;
  // Every request of the command, its own reads before the build among them, goes out on Node's own agent when it is given none.
  const https = require('node:https');
  const agent = https.globalAgent;
  https.globalAgent = socket.agent;
  try {
    host.processSocket = () => Object.freeze({ agents: Object.freeze({ https: socket.agent }) });
    auth.getAuthToken = () => 'test-token';
    const { runBuildCommand } = require('../../../../../plugins/model-apps/scripts/build-model-app.js');
    process.stderr.write = (text) => { said += text; return true; };
    const env = w.env.org.origin;
    ended = await runBuildCommand({ env, spec, workspaceDir: folder.workspaceDir, opts: { env, appDir: folder.appDir, workspaceDir: folder.workspaceDir, ...UNATTENDED, ...options } }).catch((error) => ({ error }));
  } finally {
    [host.processSocket, auth.getAuthToken, process.stderr.write] = was;
    https.globalAgent = agent;
    socket.close();
  }
  return { said, ...ended };
}
/** The closing line of its dry run. */
const dryRunOf = async (w, options = {}) => { const { said } = await commandIn(w, w.folder, kitchenSinkSpec(), { apply: false, ...options }); return said.split('\n').find((line) => line.includes('dry run \u2014')) || said; };

// The writer is handed its SDK by the command's own write root, over leases of its own. Off (the record noted only on a session a test opens): nothing is kept where makers run it.
test('the command itself, over its own write root: a lost first publish leaves the record, and the same command finishes the app unasked', async () => {
  const w = world();
  const appDir = makeTempDir('unfinished-app-command-');
  const folder = { appDir, workspaceDir: path.join(appDir, '.maker-workspace') };
  fs.copyFileSync(path.join(healthy.w.folder.appDir, 'KitchenPage.tsx'), path.join(appDir, 'KitchenPage.tsx'));
  const spec = kitchenSinkSpec();
  delete spec.personas;
  delete spec.roleGrants;
  for (const form of spec.forms) delete form.securityRoles;
  let lost = 0;
  const first = await commandIn(w, folder, spec, { apply: true }, async (req) => {
    const answer = await w.env.org.request(req);
    if (/PublishXml$/.test(new URL(req.url).pathname) && /<appmodule>/.test(String(req.body)) && (lost += 1) === 1) return { reset: true };
    return answer;
  });
  assert.equal(first.error && first.error.code, 'publish-owed', first.error ? first.error.message : JSON.stringify(first.payload) + first.said.slice(-1500));
  const [[id, live]] = w.apps();
  assert.equal(live, true);
  assert.equal(fs.existsSync(path.join(folder.workspaceDir, '.metadata', 'apps', `${id}.sent.json`)), true, 'the record is kept');
  const map = mapsOf(w)[0].id;
  const second = await commandIn(w, folder, spec, { apply: true });
  assert.equal(second.error, undefined, second.error && second.error.message);
  assert.equal(second.ok, true, JSON.stringify(second.payload) + second.said.slice(-1500));
  assert.deepEqual([w.apps(), mapsOf(w).map((m) => m.id)], [[[id, true]], [map]]);
  assert.equal(fs.existsSync(path.join(folder.workspaceDir, '.metadata', 'apps', `${id}.sent.json`)), false);
});
// Off (the workspace not asked): the dry run says of the app the next run finishes unasked that it will be refused.
test('a dry run, verify and a teardown say the same of that live app', async () => {
  const { w } = await liveUnconfirmed();
  const NEEDS = 'app \'contoso_kitchensink\' already exists, and updating it needs --allow-destructive.';
  const MAY = ` An unattended apply (--non-interactive) may refuse: ${NEEDS} An earlier run in this workspace created it and stopped before its first publish was confirmed. The apply needs no flag only while the app holds exactly what that run made (its name, texts, icon, navigation and components, saved and published, with the role access and settings that run gave it) and this spec keeps every entry of its navigation. Pass that flag only`;
  for (const options of [{}, { phases: require('../../../../../plugins/model-apps/engine/support/stages.js').STAGES.data }]) {
    const said = await dryRunOf(w, options);
    assert.ok(said.includes(MAY), said);
  }
  finished(await w.run(undefined, UNATTENDED), w, w.apps()[0][0]);
  const after = await dryRunOf(w);
  assert.ok(after.includes(` An unattended apply (--non-interactive) will refuse: ${NEEDS} Pass that flag only`), after);
  assert.equal((await w.folder.verify(kitchenSinkSpec())).ok, true);
  const other = await liveUnconfirmed();
  await other.w.folder.teardown(kitchenSinkSpec());
  assert.deepEqual([other.w.apps(), mapsOf(other.w)], [[], []]);
});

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
  assert.match(refusedBy(second).message, /is no longer as it left it: its description was changed\. That was kept\. Run the same command again/);
  assert.equal(w.env.org.rowsOf('appmodules').get(id).data.description, 'Edited by hand.');
  assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
});

// What lands after that comparison. Off (not compared again before the publish, before the navigation's first write; that write not bound to what was
// read): it goes live, or is written over, with nobody asked.
const afterThePublish = () => { let live = false; return (r) => { if (live && r.method !== 'GET') return true; live = live || publishesApp(r); return false; }; };
for (const [when, at] of [['as its components are added', () => creates('AddAppComponents')], ['after its publish', afterThePublish], ['as its navigation is written', () => (r) => r.method === 'PATCH' && r.where.startsWith('/sitemaps(')]]) {
  for (const [change, edit] of Object.entries(edits)) {
    if (when === 'as its navigation is written' && change !== 'its navigation was changed') continue; // no write of the app's own row is left to meet it
    test(`an app being finished, when ${change} ${when}, stops there with that kept, and the next run asks`, async () => {
      const { w, id } = await stoppedAt(publishesApp, 'killed before');
      const [map] = mapsOf(w);
      let as;
      const state = () => JSON.stringify([w.env.org.rowsOf('appmodules').get(id).data, map.data].map(({ name, description, sitemapxml }) => [name, description, sitemapxml]));
      const second = await w.run(undefined, { ...UNATTENDED, stop: { when: at(), first: async () => { await edit(w, id); as = state(); } } });
      assert.equal(refusedBy(second).code, 'app-name-taken', refusedBy(second).message);
      for (const text of [/ That was kept\. Run the same command again: it is then an app that exists, which a run without prompts updates only with --allow-destructive\. /, NEEDS_ACCESS]) assert.match(refusedBy(second).message, text);
      assert.equal(state(), as);
      if (when === 'after its publish') assert.deepEqual([w.apps(), second.sent.filter((r) => r.method === 'PATCH' && /^\/(appmodules|sitemaps)\(/.test(r.where)).length], [[[id, true]], 1], 'the edit is the only write to either row');
      if (when === 'as its components are added') assert.equal(second.sent.filter(publishesApp).length, 0, 'the build does not make it live');
      assert.equal(refusedBy(await w.run(undefined, UNATTENDED)).code, 'refused');
      finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
    });
  }
}

test('finishing an app that is as its create left it writes neither its row nor its navigation before it is published', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const next = await w.run(undefined, UNATTENDED);
  finished(next, w, id);
  const before = next.sent.slice(0, next.sent.findIndex(publishesApp)).filter((r) => r.method !== 'GET');
  assert.deepEqual(before.filter((r) => /^\/(appmodules|sitemaps)(\([^)]*\))?(\?|$)/.test(r.where)), []);
});

// Off (the approval taken from the guard's list alone, which it did not make for this app): the run stops, and so may each one after it.
test('an app edited after the guard\u2019s read is finished when the run was given --allow-destructive', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  const lookup = (r) => r.method === 'GET' && r.where.startsWith('/webresourceset');
  finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true, stop: { when: lookup, first: () => edits['its description was changed'](w, id) } }), w, id);
});

// The same navigation and texts, written another way. Off (compared as written): the build asks about an app nobody changed.
const respelled = (xml) => xml.replace(/<(\w+)((?:\s+\w+="[^"]*")+)/g, (_, name, attrs) => `<${name} ${attrs.match(/\w+="[^"]*"/g).reverse().join('  ')}`).replace(/></g, '>\n  <');
const DECLARED = '<?xml version="1.0" encoding="utf-8"?>\n';
test('an unfinished app whose navigation and texts are only written another way is finished unasked', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  await editNavigation(w, respelled);
  await send(w, 'PATCH', `/appmodules(${id})`, { name: 'Kitchen Sink ', description: ' One app that uses every feature. ' });
  finished(await w.run(undefined, UNATTENDED), w, id);
});

// The SDK reads no such navigation. Off (left as it is): every run stops at it, whatever is approved.
test('a changed navigation with a declaration and a comment is updated with --allow-destructive', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  await editNavigation(w, (xml) => DECLARED + respelled(xml.replace('Title="Tasks"', 'Title="My tasks"').replace('</Group>', '<!-- mine --><SubArea Id="mine" Entity="account" Title="Mine" /></Group>')));
  const refusal = await w.run();
  assert.match(refusedBy(refusal).message, /without --allow-destructive[\s\S]*entity:account/);
  finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, id);
});

// Off (that write not bound to the version compared): the edit is written over.
test('a navigation the build has to write again is not written over an edit made meanwhile', async () => {
  const { w, id } = await stoppedAt(publishesApp, 'killed before');
  await editNavigation(w, (xml) => DECLARED + xml);
  const writes = (r) => r.method === 'PATCH' && r.where.startsWith('/sitemaps(');
  const second = await w.run(undefined, { ...UNATTENDED, allowDestructive: true, stop: { when: writes, first: () => edits['its navigation was changed'](w) } });
  assert.match(refusedBy(second).message, /was changed as the build was writing it\. That was kept\./);
  assert.match(mapsOf(w)[0].data.sitemapxml, /Title="My tasks"/);
  assert.deepEqual(w.apps(), [[id, false]]);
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
    assert.match(refusedBy(stopped).message, how === 'killed before' ? /Either if the app and that navigation are yours, publish the app .* needs --allow-destructive .*; or give the spec another unused app\.uniqueName/ : /Either once you have checked .* delete that navigation, not the app, and run the same command again.*; or give the spec another unused app\.uniqueName/);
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

// Off (the link offered as a navigation to update): publishing that app ends in a stop of its own.
test('an unfinished app linked to a navigation that is not there is not advised to be published', async () => {
  const { w, id } = await stoppedAt(creates('appmodules'));
  const gone = '66666666-0000-4000-8000-000000000006';
  w.env.org.seedRow('appmodulecomponents', { objectid: gone, componenttype: 62, rootcomponentbehavior: 0, _appmoduleidunique_value: w.env.org.rowsOf('appmodules').get(id).data.appmoduleidunique });
  const stopped = await w.run(undefined, UNATTENDED);
  assert.equal(refusedBy(stopped).code, 'app-name-taken', refusedBy(stopped).message);
  assert.match(refusedBy(stopped).message, /linked to a navigation that is not there, so publishing it does not help: give the spec another unused app\.uniqueName/);
  await renamedApart(w, id, gone);
});

// Off (taken for a change an approval covers): the other app's navigation is written over and published.
for (const [what, stop] of [['before the run', null], ['as the app is being finished', { when: creates('AddAppComponents') }]]) {
  test(`a navigation another app uses as well, since ${what}, stops the build whatever is approved, and that app is named`, async () => {
    const { w, id } = await stoppedAt(publishesApp, 'killed before');
    const [map] = mapsOf(w);
    const as = JSON.stringify(map);
    const other = '55555555-0000-4000-8000-000000000005';
    const share = async () => {
      await send(w, 'POST', '/appmodules', { appmoduleid: other, name: 'Other', uniquename: 'contoso_other', clienttype: 4 });
      await send(w, 'POST', '/AddAppComponents', { AppId: other, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: map.id }] });
    };
    if (!stop) await share();
    for (const options of [{ ...UNATTENDED, allowDestructive: true }, UNATTENDED, {}]) {
      const stopped = await w.run(undefined, { ...options, ...(stop && !w.env.org.rowsOf('appmodules').has(other) ? { stop: { ...stop, first: share } } : {}) });
      assert.equal(refusedBy(stopped).code, 'app-name-taken', refusedBy(stopped).message);
      assert.ok(refusedBy(stopped).message.includes(`is also used by "Other" (app id ${other}), which would change with it`), refusedBy(stopped).message);
      assert.deepEqual([w.apps(), JSON.stringify(mapsOf(w)[0])], [[[id, false]], as]);
    }
    await renamedApart(w, id, map.id);
  });
}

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
for (const [what, before, map] of [
  ['with no create of this build before', null, '77777777-0000-4000-8000-000000000007'],
  ['with a create of this build that never arrived, and without a navigation', { when: creates('appmodules'), how: 'killed before' }, null],
]) {
  test(`somebody else's unpublished app of this unique name, ${what}, is named and left as it is`, async () => {
    const w = world();
    if (before) await w.run(undefined, { stop: before, authorize: [] });
    const theirs = '33333333-0000-4000-8000-000000000003';
    const made = await w.env.org.request({ method: 'POST', url: `${w.env.org.origin}/api/data/v9.0/appmodules`, headers: {}, body: JSON.stringify({ appmoduleid: theirs, name: 'Their Kitchen', uniquename: UNIQUE, clienttype: 4 }) });
    assert.equal(made.statusCode, 204);
    if (map) {
      await send(w, 'POST', '/sitemaps', { sitemapid: map, sitemapname: 'Theirs', sitemapnameunique: 'contoso_theirs', sitemapxml: '<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Entity="account" /></Group></Area></SiteMap>' });
      await send(w, 'POST', '/AddAppComponents', { AppId: theirs, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: map }] });
    }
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
      // Off (the advice to publish given without a look): an app with no navigation is published, and the build stops at it again.
      if (!map) assert.match(run.halt.message, /No navigation was found in it that a build could update, so publishing it is not enough\. Delete it only once you have checked whose it is/);
      else assert.match(run.halt.message, /publish it in Power Apps, which also makes its unpublished edits live, and run the build again; a run without prompts then still needs --allow-destructive to update it\. Delete it only once you have checked whose it is and what uses it\. Another unused app\.uniqueName in the spec avoids the clash, and leaves that app where it is\. /);
      assert.match(run.halt.message, NEEDS_ACCESS);
      assert.deepEqual(run.sent.filter((r) => r.method !== 'GET' && (r.where.includes(theirs) || (r.xml || '').includes(theirs))), [], 'nothing is sent for it');
      assert.equal(row(), as);
    }
    assert.deepEqual(w.apps(), [[theirs, false]]);
    if (!map) return;
    await publish(w, theirs);
    finished(await w.run(undefined, { ...UNATTENDED, allowDestructive: true }), w, theirs);
  });
}

// The forms and views of an app are created side by side, so a killed build leaves several of them sent and never confirmed. Off (the draft
// edited to the spec before it is held against the row): the run after it stops at the first of them, and so does every run after that.
for (const [set, id, kinds, change, holds] of [
  ['systemforms', 'formid', ['Project', 'Task'], (spec) => { spec.entities[1].columns.push({ schemaName: 'contoso_later', displayName: 'Later', type: 'Text' }); }, (r) => r.name !== 'Task' || /contoso_later/.test(r.formxml)],
  ['savedqueries', 'savedqueryid', ['Open Projects', 'Open Tasks', 'My Open Tasks'], (spec) => { spec.views[1].columns.push('contoso_done'); }, (r) => r.name !== 'Open Tasks' || /contoso_done/.test(r.layoutxml)],
]) {
  test(`a whole build killed as its ${set} were created is finished by the same command, with one of each, and what the spec says now`, async () => {
    // Only a Main form can be held against what was sent (rebuild-writes-real-bundle.test.js has the other kinds).
    const spec = () => { const all = kitchenSinkSpec(); all.forms = all.forms.filter((f) => !f.formType).map(({ quickViews, ...form }) => form); return all; };
    const w = world();
    let sent = 0;
    const first = await w.run(spec(), { stop: { when: (r) => creates(set)(r) && ++sent === kinds.length, how: 'killed after' }, authorize: [] });
    assert.ok(first.killed);
    const rows = () => [...w.env.org.rowsOf(set).values()].filter((r) => kinds.includes(r.data.name));
    const left = rows().map((r) => [r.data.name, r.data[id]]).sort();
    assert.equal(left.length, kinds.length, 'every create the killed build sent was carried out');
    // The service answers `formpresentation` 0 on a form made through the Web API (measured), and the SDK takes over no row without it. The
    // shared fake leaves the column out; it is given here, because the recorded traces hold the answers of that fake.
    if (set === 'systemforms') for (const row of rows()) row.data.formpresentation = 0;
    const changed = spec();
    change(changed);
    for (const options of [{}, { ...UNATTENDED, authorize: [], allowDestructive: true }]) {
      const next = await w.run(changed, options);
      assert.equal(next.halt, undefined, next.halt && next.halt.message);
      assert.equal(next.out.result.ok, true, JSON.stringify(next.out.result).slice(0, 400));
      assert.deepEqual(rows().map((r) => [r.data.name, r.data[id]]).sort(), left, 'the ones the killed build made, and no other');
      assert.ok(rows().every((r) => r.published && holds(r.published)), 'all published, as the spec has them now');
    }
  });
}
