'use strict'; // @test area=download layer=root kind=golden
// The download command line's route (download-model-app.js main): every download, --include-managed included, reads through the
// engine's app.read (host/app-read-download.js); a managed one runs its restore inside the same read-only session. These hold what
// the route is handed: no failure of it falls back to the older read, a double of the older read's parts is refused rather than
// ignored, and a caller's
// `{ request }` transport becomes the engine's http port (host/request-http.js) with makeRequest's failures read as the Node socket
// reads them. The record of what the route prints, writes and sends is download-oracle.test.js. Where it differs from the older read
// it replaced, the older read's outcome is golden/older-read/download-engine-route.json, recorded on that read before it was removed.
const { PLUGIN_ROOT, TESTS_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./helpers/lifecycle-harness.js');
const { main } = require('../../../../../plugins/model-apps/scripts/download-model-app.js');
const { requestHttp } = require('../../../../../plugins/model-apps/scripts/host/request-http.js');
const { REFUSED_DOUBLES } = require('../../../../../plugins/model-apps/scripts/host/app-read-download.js');
const { readBaseline } = require('../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { dataverseOrigin } = require('../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { recordedContentSha } = require('../../../../../plugins/model-apps/scripts/host/content-hash.js');
const { plant } = require('./helpers/inherited-send-names-preload.js');
const { byIdOrder } = require('./helpers/app-read-replay.js');
const OLDER = require('./golden/older-read/download-engine-route.json');

const roots = [];
test.after(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(d); return d; };

let built = null;
async function builtApp() {
  if (built) return built;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-engine-route-'));
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  built = { org, harness, spec };
  return built;
}

// The older read's outcome for one case, as recorded; the header says which route recorded it.
const older = (name) => {
  assert.equal(OLDER.source.route, 'older');
  assert.ok(OLDER.cases[name], name);
  return OLDER.cases[name];
};

async function run(argv, extra = {}) {
  const said = [];
  const results = [];
  let preflights = 0;
  await main({
    argv,
    stderr: { write: (t) => { said.push(String(t)); return true; } },
    exit: () => {},
    emitResult: (ok, payload) => results.push({ ok, payload }),
    preflightAuth: async () => { preflights += 1; return { ok: true }; },
    ...extra,
  });
  return { said: said.join(''), results, preflights };
}

test('a double of the older read\'s parts, handed to a plain download, is refused by name before anything is asked or written', async () => {
  const out = tmp('dl-engine-route-out-');
  let made = 0;
  await assert.rejects(
    run(['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out], { makeDownloadSdk: async () => { made += 1; return {}; }, httpClient: {} }),
    /download main: makeDownloadSdk, httpClient are doubles of the older read's parts, which this run does not take; hand the run a transport/,
  );
  assert.equal(made, 0);
  assert.deepEqual(fs.readdirSync(out), []);
});

// Each part only the older read takes, one by one: handed alone to a plain download, it is refused by its own name before the sign-in
// probe, before anything is read or written, and the double is never called. The list is written out here rather than read from the
// route, so a part added to (or dropped from) the route's list without a test of its own fails the last test below.
const OLDER_READ_PARTS = ['makeDownloadSdk', 'makeGenpageSdk', 'runDownload', 'validateAppSpec', 'httpClient', 'createHttpClient', 'createMakerSdk', 'createNodeWorkspaceStorage', 'mkdtempSync', 'rmSync', 'connections'];
for (const part of OLDER_READ_PARTS) {
  test(`a double of the older read's ${part}, handed alone to a plain download, is refused by its name`, async () => {
    const out = tmp('dl-engine-route-out-');
    let called = 0;
    const double = () => { called += 1; throw new Error(`the ${part} double was called`); };
    let preflights = null;
    await assert.rejects(
      run(['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out], { [part]: double, preflightAuth: async () => { preflights = (preflights || 0) + 1; return { ok: true }; } }),
      new RegExp(`^Error: download main: ${part} is a double of the older read's parts, which this run does not take; hand the run a transport$`),
    );
    assert.equal(called, 0);
    assert.equal(preflights, null, 'refused before the sign-in probe');
    assert.deepEqual(fs.readdirSync(out), []);
  });
}

test('every part the route refuses has its own test above', () => {
  assert.deepEqual([...REFUSED_DOUBLES].sort(), [...OLDER_READ_PARTS].sort());
});

// The older read and main's test seam to it (`deps.legacyRead`) are gone: the schedule-replay recordings, its last users, are of the
// engine's route. Every name of the seam in the plugin, as an identifier or a string, is counted (helpers/architecture.js tokenize:
// comments are not), and a file this list does not hold, or one that names it more often, fails: no product path and no test can
// bring the older read back. helpers/one-route.js names it among the removed words no product source may name again.
const OLDER_READ_SEAM_NAMES = {
  'scripts/tests/helpers/one-route.js': 1,
};
function olderReadSeamNames(root) {
  const { tokenize } = require('./helpers/architecture.js');
  const seam = ['legacy', 'Read'].join('');
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(abs); continue; }
      if (!/\.[cm]?js$/.test(entry.name)) continue;
      const n = tokenize(fs.readFileSync(abs, 'utf8')).filter((t) => (t.type === 'name' || t.type === 'string') && t.value === seam).length;
      if (n) found[path.relative(root, abs).split(path.sep).join('/')] = n;
    }
  };
  walk(root);
  return found;
}

test('no product path and no test names the older read\'s seam', () => {
  // The plugin and its suite (evals/model-apps/suite, where the tests live), each path relative to its own root.
  const found = { ...olderReadSeamNames(PLUGIN_ROOT), ...olderReadSeamNames(TESTS_ROOT) };
  const unlisted = Object.entries(found).filter(([rel, n]) => !(rel in OLDER_READ_SEAM_NAMES) || n > OLDER_READ_SEAM_NAMES[rel]).map(([rel, n]) => `${rel}: ${n}`);
  assert.deepEqual(unlisted, [], 'a file that takes the older read, which no product path and no other test may');
  // A file that names it less often, or no more, is taken out of the list by the change that removed it.
  assert.deepEqual(found, OLDER_READ_SEAM_NAMES);
});

test('--include-managed takes the engine\'s route too: a double of the older read is refused there, and only `connections` is taken', async () => {
  const store = path.join(tmp('dl-engine-route-store-'), 'bindings.json');
  const managed = ['--include-managed', '--managed-manifest', store];
  const out = tmp('dl-engine-route-out-');
  let made = 0;
  await assert.rejects(
    run(['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out, ...managed, '--include-capabilities'], { makeDownloadSdk: async () => { made += 1; return {}; } }),
    /^Error: download main: makeDownloadSdk is a double of the older read's parts, which this run does not take; hand the run a transport$/,
  );
  assert.equal(made, 0);
  assert.deepEqual(fs.readdirSync(out), []);
  // The environment's connections are the managed restore's own read (the configuration proof), so the managed run takes their
  // double, where a plain run refuses it (above): a store that cannot be read stops the restore before it asks for them.
  const { org, harness, spec } = await builtApp();
  const target = tmp('dl-engine-route-out-');
  let asked = 0;
  const mark = org.requests.length;
  const { results } = await run(['--env', org.origin, '--app', appUniqueName(spec), '--out', target, ...managed], {
    transport: harness.commandLineTransport(),
    connections: async () => { asked += 1; return []; },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.match(results[0].payload.error, /Nothing was written\.$/);
  assert.equal(asked, 0);
  assert.equal(org.requests.slice(mark)[0].path, '/organizations?$select=languagecode&$top=1', 'the engine\'s first read');
  assert.ok(org.requests.slice(mark).every((r) => r.method === 'GET'), 'the managed run only reads');
  assert.deepEqual(fs.readdirSync(target), []);
});

test('--include-managed or --managed-manifest alone is refused before sign-in, on either route', async () => {
  for (const flags of [['--include-managed'], ['--managed-manifest', path.join(os.tmpdir(), 'no-store.json')]]) {
    const out = tmp('dl-engine-route-out-');
    const { said, results, preflights } = await run(['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out, ...flags]);
    assert.equal(preflights, 0, flags[0]);
    assert.match(said, /--include-managed and --managed-manifest <file> are given together/, flags[0]);
    assert.deepEqual(results, [], flags[0]);
    assert.deepEqual(fs.readdirSync(out), [], flags[0]);
  }
});

test('a plain download that the engine refuses is not read again by the older route: nothing is asked twice, and nothing is written', async () => {
  const { org, harness } = await builtApp();
  const out = tmp('dl-engine-route-out-');
  const mark = org.requests.length;
  const { results } = await run(['--env', org.origin, '--app', 'contoso_nosuchapp', '--out', out], { transport: harness.commandLineTransport() });
  const sent = org.requests.slice(mark).map((r) => `${r.method} ${r.path}`);
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.match(JSON.stringify(results[0].payload), /contoso_nosuchapp/);
  // The engine's own reads, and only them: the language, then the app by unique name and, finding none, by display name (the
  // entity set is looked up once, then remembered). The older read, run after it, would begin again with its own language read.
  assert.deepEqual(sent, [
    'GET /organizations?$select=languagecode&$top=1',
    "GET /EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName",
    "GET /appmodules?$select=appmoduleid&$filter=uniquename eq 'contoso_nosuchapp'&$top=1",
    "GET /appmodules?$select=appmoduleid,uniquename,name&$filter=name eq 'contoso_nosuchapp'&$top=50",
  ]);
  assert.deepEqual(fs.readdirSync(out), []);
});

test('an app named by its display name is read again for the unique name it resolves to, and written as a download by that name is', async () => {
  const { org, harness, spec } = await builtApp();
  const byName = tmp('dl-engine-route-name-');
  const byUnique = tmp('dl-engine-route-unique-');
  const named = await run(['--env', org.origin, '--app', spec.app.name, '--out', byName], { transport: harness.commandLineTransport() });
  const unique = await run(['--env', org.origin, '--app', appUniqueName(spec), '--out', byUnique], { transport: harness.commandLineTransport() });
  assert.equal(named.results[0].ok, true, named.said);
  assert.match(named.said, new RegExp(`resolved display name '${spec.app.name}' to app unique name '${appUniqueName(spec)}'`));
  assert.equal(fs.readFileSync(path.join(byName, 'app-spec.json'), 'utf8'), fs.readFileSync(path.join(byUnique, 'app-spec.json'), 'utf8'));
  const masked = (r) => JSON.stringify(r.results[0].payload).split(JSON.stringify(byName).slice(1, -1)).join('<out>').split(JSON.stringify(byUnique).slice(1, -1)).join('<out>');
  assert.equal(masked(named), masked(unique));
});

// A write root's per-send identity travels under names (helpers/inherited-send-names-preload.js) the download's engine route never
// looks up on an object that does not own them: with a getter that throws planted on Object.prototype for each, the same app is
// read with the same requests and written as the same download. The builtins that would make an identity are planted too (a call
// of either from the gate run for a token throws): no read admission makes one.
test('a plain download reads, sends and writes the same with a throwing inherited getter for each name a write root\'s send identity travels under', async () => {
  const { org, harness, spec } = await builtApp();
  const plain = tmp('dl-engine-route-plain-');
  const planted = tmp('dl-engine-route-planted-');
  const sent = async (out, during = (fn) => fn()) => {
    const mark = org.requests.length;
    const ran = await during(() => run(['--env', org.origin, '--app', appUniqueName(spec), '--out', out], { transport: harness.commandLineTransport() }));
    return { ran, sent: org.requests.slice(mark).map((r) => `${r.method} ${r.path}`) };
  };
  const before = await sent(plain);
  const after = await sent(planted, async (fn) => {
    const unplant = plant();
    try {
      return await fn();
    } finally {
      unplant();
    }
  });
  assert.equal(after.ran.results[0].ok, true, after.ran.said);
  assert.deepEqual(after.sent, before.sent);
  assert.equal(fs.readFileSync(path.join(planted, 'app-spec.json'), 'utf8'), fs.readFileSync(path.join(plain, 'app-spec.json'), 'utf8'));
});

// The older read announced the display-name match as soon as its lookup found the app, before it sent anything else; the engine's
// route finds the app in a first run that is then opened again for the found name, and the announcement keeps its place: right after
// the lookup's answer, once, not after the second run's repeated reads.
test('the display-name match is announced as soon as the lookup finds the app, before anything else is sent, as the older read announced it', async () => {
  const { harness, spec } = await builtApp();
  {
    const route = 'engine';
    const base = harness.commandLineTransport();
    const timeline = [];
    const transport = { ...base, request: (req) => { timeline.push(`send ${decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search)}`); return base.request(req); } };
    const { results } = await run(['--env', built.org.origin, '--app', spec.app.name, '--out', tmp('dl-engine-route-announce-')], {
      transport,
      stderr: { write: (t) => { if (/resolved display name/.test(String(t))) timeline.push('announced'); return true; } },
    });
    assert.equal(results[0].ok, true, `${route}: ${JSON.stringify(results[0].payload)}`);
    assert.equal(timeline.filter((t) => t === 'announced').length, 1, `${route}: announced once`);
    const at = timeline.indexOf('announced');
    assert.match(timeline[at - 1], /appmodules\?\$select=appmoduleid,uniquename,name&\$filter=name eq /, `${route}: right after the display-name lookup:\n${timeline.join('\n')}`);
    assert.equal(timeline.slice(0, at).filter((t) => /\$filter=name eq /.test(t)).length, 1, `${route}: before anything else is sent:\n${timeline.join('\n')}`);
  }
});

// makeRequest (host/dataverse-auth.js) answers a failure as an object naming it rather than rejecting; the Node adapter
// (node/http-failures.js causeOfNodeError) reads the same Node codes as these causes.
test('a caller\'s transport is the engine\'s http port: a reply as lists and bytes, a failure as the cause the Node socket gives it', async () => {
  const answers = [
    { statusCode: 200, headers: { 'Content-Type': 'application/json', 'set-cookie': ['a=1', 'b=2'] }, body: '{"value":[]}' },
    { error: 'read ECONNRESET', code: 'ECONNRESET' },
    { error: 'Request timed out' },
    { error: 'getaddrinfo ENOTFOUND contoso.crm.dynamics.com', code: 'ENOTFOUND' },
    { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: 200 },
    { error: 'Request timed out before the response completed', incompleteResponse: true, statusCode: 200 },
  ];
  const seen = [];
  const port = requestHttp({ request: async (req) => { seen.push(req); const a = answers.shift(); if (a instanceof Error) throw a; return a; }, getToken: () => 'token-0123456789' });
  const call = { url: 'https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI', method: 'GET', headers: { accept: 'application/json' } };
  const reply = await port.send(call);
  assert.equal(reply.kind, 'reply');
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.headers, { 'content-type': ['application/json'], 'set-cookie': ['a=1', 'b=2'] });
  assert.ok(reply.body instanceof Uint8Array);
  assert.equal(Buffer.from(reply.body).toString('utf8'), '{"value":[]}');
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'timeout', phase: 'before-headers' });
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'dns-permanent', phase: 'before-headers' });
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'other', phase: 'during-body', status: 200 });
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'timeout', phase: 'during-body', status: 200 });
  answers.push(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
  assert.deepEqual(await port.send(call), { kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
  assert.deepEqual(seen[0], { url: call.url, method: 'GET', headers: { accept: 'application/json' } });
  assert.deepEqual(port.tokens.read({ resource: 'https://contoso.crm.dynamics.com' }), { token: 'token-0123456789' });
  assert.deepEqual(requestHttp({ request: async () => ({}), getToken: () => null }).tokens.read({ resource: 'x' }), { token: null, failure: 'failed' });
});

// A difference presented for approval, pinned against the older read's recorded lines. The hidden staging folder that cannot be
// removed is named in a warning by both. The older read removed it as soon as its read ended (runDownload), before main printed what
// it prints after the read (a lossy download's dropped subareas, validation warnings), so its warning came first. The engine's run
// gives those as warnings of the run, before its commit, and the Node staging port removes the folder at that commit, so its warning
// comes last. Every line is the same; only that one line moves.
test('a staging folder that cannot be removed: the older read\'s lines, the warning naming it after the run\'s', async (t) => {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp('dl-engine-route-stage-'));
  const spec = kitchenSinkSpec();
  assert.equal((await harness.build(spec)).result.ok, true);
  // The dashboard the navigation names is no longer there: its subarea cannot be round-tripped, which a lossy download warns of.
  for (const row of org.rowsOf('sitemaps').values()) {
    for (const layer of [row.data, row.published]) if (layer) layer.sitemapxml = layer.sitemapxml.replace(/DefaultDashboard="[^"]+"/, 'DefaultDashboard="00000000-0000-4000-8000-0000000000aa"');
  }
  const lines = {};
  {
    const route = 'engine';
    const out = tmp('dl-engine-route-stage-');
    const rm = fs.rmSync;
    t.mock.method(fs, 'rmSync', function (p) {
      if (/\.download-pages\.[^\\/]*$/.test(String(p))) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return rm.apply(this, arguments);
    });
    // Anything written to process.stderr itself is read too: the maker reads both.
    const said = [];
    const write = process.stderr.write;
    process.stderr.write = (text) => { said.push(String(text)); return true; };
    try {
      await main({
        argv: ['--env', org.origin, '--app', appUniqueName(spec), '--out', out, '--allow-lossy-download'],
        stderr: { write: (text) => { said.push(String(text)); return true; } },
        exit: () => {},
        emitResult: () => {},
        preflightAuth: async () => ({ ok: true }),
        transport: harness.commandLineTransport(),
      });
    } finally {
      process.stderr.write = write;
      t.mock.restoreAll();
    }
    // The output folder is checked and named by its real path (assertSafeOutputDir), which is not the path made under a temp folder
    // reached through a link or a short name: macOS's /var is /private/var, and a Windows runner's temp folder is C:\Users\RUNNER~1\...
    const real = fs.realpathSync.native(out);
    lines[route] = said.join('').split('\n').filter((l) => /^(WARNING|NOTE)/.test(l))
      .map((l) => l.split(real).join('<out>').split(out).join('<out>').replace(/\.download-pages\.[^\\/ ]+\.tmp/, '.download-pages.<id>.tmp'));
  }
  // The golden records the staging folder with '/' after <out>; the command line names it with this platform's separator (path.join),
  // so the expectation takes this platform's and the printed line is compared as printed.
  // The newer SDK's fetch of a dashboard reads its id alone first (`systemforms(<id>)?$select=formid`), so the missing dashboard's 404
  // is that read's, where the older read's recorded the saved layer's read after it: the same warnings, quoting the request that failed.
  const savedLayerRead = (id) => `systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid%2Cname%2Cdescription%2Cformxml%2Ctype%2Cobjecttypecode%2Cistabletenabled%2Ciscustomizable%2Ccomponentstate%2Cversionnumber: systemforms With Id = ${id} Does Not Exist`;
  // The address is quoted without the read's query, as the SDK names it.
  const idRead = (id) => `systemforms(${id}): systemform With Id = ${id} Does Not Exist`;
  const gone = '00000000-0000-4000-8000-0000000000aa';
  lines.older = older('a staging folder that cannot be removed').lines.map((l) => l.replace('<out>/.download-pages', `<out>${path.sep}.download-pages`).replace(savedLayerRead(gone), idRead(gone)));
  assert.equal(older('a staging folder that cannot be removed').lines.filter((l) => l.includes(savedLayerRead(gone))).length, 2, 'the recorded warnings quote the saved layer\'s read');
  const stage = (l) => l.startsWith('WARNING: the download\'s staging folder <out>');
  const dropped = (l) => l.startsWith('WARNING: 1 sitemap subarea(s) could not be round-tripped');
  assert.deepEqual([...lines.engine].sort(), [...lines.older].sort(), 'the same lines');
  assert.ok(lines.older.findIndex(stage) !== -1 && lines.older.findIndex(stage) < lines.older.findIndex(dropped), lines.older.join('\n'));
  assert.equal(lines.engine.findIndex(stage), lines.engine.length - 1, lines.engine.join('\n'));
  assert.ok(lines.engine.findIndex(dropped) !== -1);
  assert.deepEqual(lines.engine.filter((l) => !stage(l)), lines.older.filter((l) => !stage(l)), 'every other line in the same order');
});

// Every file a download left under `out`, by its path from there: the maker's folder as the next command reads it.
function treeOf(out) {
  const files = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(out, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(out);
  return files;
}

// An app built from the kitchen sink and then made a draft: its row has a saved layer and no published one, as an app that was
// never published has. `published: true` leaves it published.
async function draftApp(prefix, { published = false, harnessOptions } = {}) {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, tmp(prefix), harnessOptions);
  const spec = kitchenSinkSpec();
  const step = await harness.build(spec);
  assert.equal(step.result.ok, true, JSON.stringify(step.result.steps || step.result));
  const appRow = [...org.rowsOf('appmodules').values()].find((row) => row.data.uniquename === appUniqueName(spec));
  if (!published) {
    appRow.published = null;
    appRow.publishedVersion = null;
  }
  return { org, harness, spec, appRow };
}

// A draft app's id resolves (its row is found by id), but the published projection has no unique name for it: the saved layer is
// where the name is read. The older read published it; the engine's route opens the read again for the name it found there. Both
// name the app in the deployed baseline by that saved-layer name, as they name a published app, so the next build in this folder
// takes the baseline as this app's (deployed-baseline.js readBaseline); the whole folder is compared, not only the spec.
test('a draft app named by its id is read again for the unique name its saved layer gives, and its baseline is recorded under that name', async () => {
  const { org, harness, spec, appRow } = await draftApp('dl-engine-route-draft-');
  const out = tmp('dl-engine-route-draft-');
  // Anything written to process.stderr itself is read too: the maker reads both.
  const direct = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { direct.push(String(text)); return true; };
  let ran;
  try {
    ran = await run(['--env', org.origin, '--app', appRow.id, '--out', out], { transport: harness.commandLineTransport() });
  } finally {
    process.stderr.write = write;
  }
  const tree = treeOf(out);
  assert.deepEqual(ran.results.map((r) => r.ok), [true], ran.said);
  assert.ok(tree['app-spec.json'] && tree['.maker-workspace/last-applied.json'], Object.keys(tree).join('\n'));
  assert.equal(JSON.parse(tree['.maker-workspace/last-applied.json']).__appUniqueName, appUniqueName(spec));
  // The older read's folder and lines, recorded with the fake's ids named by order of appearance (they are made afresh each run).
  const named = byIdOrder({ '<said>': (direct.join('') + ran.said).split(out).join('<out>'), ...Object.fromEntries(Object.entries(tree).map(([name, text]) => [`file:${name}`, text])) });
  const was = older('a draft app named by its id');
  assert.deepEqual(was.ok, [true]);
  assert.equal(was.lastAppliedName, appUniqueName(spec));
  assert.equal(was.baselineUniqueName, appUniqueName(spec));
  assert.deepEqual(Object.fromEntries(Object.entries(named).filter(([k]) => k.startsWith('file:')).map(([k, v]) => [k.slice(5), crypto.createHash('sha256').update(v).digest('hex')])), was.files);
  assert.equal(named['<said>'], was.said);
  // Read back as the build reads it (build-model-app.js): for this app in this environment, the baseline is accepted.
  const accepted = readBaseline(path.join(out, '.maker-workspace'), { environment: org.origin, appUniqueName: appUniqueName(spec) });
  assert.ok(accepted, 'the baseline is taken as this app\'s');
  assert.equal(accepted.app.uniqueName, appUniqueName(spec));
});

// What trusting that baseline does in the next build. The download reads every app from its saved (current) layer, published or not
// (engine/managed/app-components.js readAppComponentInventory), and the build reads the live sitemap it merges into from that same
// layer, so a draft's baseline is compared like a published app's. Here the maker publishes the app after the download and then
// renames a nav entry in the designer: the build of the downloaded spec keeps that rename, as it does for a published app, instead of
// reverting it to the spec's stale title. And a page's recorded source hash is the downloaded file's, so the page check judges an edit
// against the bytes the download wrote (sdk-build.js griffelStanding).
test('the next build trusts a draft app\'s downloaded baseline: a nav title renamed in the designer since the download is kept', async () => {
  const { org, harness, appRow } = await draftApp('dl-engine-route-draft-build-');
  const out = tmp('dl-engine-route-draft-build-out-');
  const ran = await run(['--env', org.origin, '--app', appRow.id, '--out', out], { transport: harness.commandLineTransport() });
  assert.deepEqual(ran.results.map((r) => r.ok), [true], ran.said);
  const workspace = path.join(out, '.maker-workspace');
  const downloaded = JSON.parse(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'));
  // As the command line reads it before an apply (build-model-app.js runBuildCommand), for the spec it builds and this environment.
  const baselineSpec = readBaseline(workspace, { environment: dataverseOrigin(org.origin), appUniqueName: appUniqueName(downloaded) });
  assert.ok(baselineSpec, 'the build takes the downloaded baseline as this app\'s');
  const page = downloaded.pages.find((p) => p.key === 'overview');
  assert.equal(recordedContentSha(baselineSpec, 'overview'), crypto.createHash('sha256').update(fs.readFileSync(path.join(out, page.source.codeFile))).digest('hex'));

  // The maker publishes the app, then renames the Tasks entry in the designer (its saved sitemap).
  appRow.published = structuredClone(appRow.data);
  appRow.publishedVersion = appRow.version;
  const [sitemap] = [...org.rowsOf('sitemaps').values()].filter((row) => /Title="Tasks"/.test(row.data.sitemapxml));
  assert.ok(sitemap, 'the app\'s sitemap names the Tasks entry');
  sitemap.data.sitemapxml = sitemap.data.sitemapxml.replace('Title="Tasks"', 'Title="Task list"');
  sitemap.version += 1;
  sitemap.data.versionnumber = sitemap.version;

  const step = await harness.build(downloaded, { appFolder: out, workspace, baselineSpec });
  assert.equal(step.result.ok, true, JSON.stringify(step.result.errors || step.result));
  assert.match(sitemap.data.sitemapxml, /Title="Task list"/, 'the designer\'s rename is kept');
  assert.doesNotMatch(sitemap.data.sitemapxml, /Title="Tasks"/);
  assert.ok(step.warnings.some((w) => /kept the environment's title 'Task list'/.test(w)), step.warnings.join('\n'));
});

// A published app whose saved layer spells its unique name in another letter case (the build's baseline reader compares it without
// case). The older read stamped the baseline with the published row's name, byte for byte (recorded); the command line stamps it
// with the saved layer's spelling, as it names the spec — a difference in case only, which the build's reader takes as this app's.
test('a published app whose saved layer cases its unique name otherwise: its baseline is stamped with that spelling, which the build takes as this app\'s', async () => {
  const { org, harness, spec, appRow } = await draftApp('dl-engine-route-case-', { published: true });
  appRow.data.uniquename = appUniqueName(spec).toUpperCase();
  assert.notEqual(appRow.data.uniquename, appUniqueName(spec));
  const out = tmp('dl-engine-route-case-out-');
  const write = process.stderr.write;
  process.stderr.write = () => true;
  let ran;
  try {
    ran = await run(['--env', org.origin, '--app', appRow.id, '--out', out], { transport: harness.commandLineTransport() });
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(ran.results.map((r) => r.ok), [true], ran.said);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8')).app.uniqueName, appRow.data.uniquename, 'the spec carries the saved layer\'s casing');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, '.maker-workspace', 'last-applied.json'), 'utf8')).__appUniqueName, appRow.data.uniquename);
  const accepted = readBaseline(path.join(out, '.maker-workspace'), { environment: org.origin, appUniqueName: appUniqueName(spec) });
  assert.ok(accepted, 'the build takes the baseline as this app\'s');
  assert.deepEqual(older('a published app whose saved layer cases its unique name otherwise'),
    { ok: [true], specName: appRow.data.uniquename, lastAppliedName: appUniqueName(spec) }, 'the older read stamped the published name');
});

// A rebuild of a downloaded app whose PublishXml the service refuses for the app. The build warns and goes on (its result stays ok),
// so its verify decides the exit code and whether the baseline is written (build-model-app.js runBuildCommand). Verify reads the
// PUBLISHED sitemap: after the refusal that still holds the icon published before the download, not the downloaded one the build
// saved, and it must fail rather than pass as an icon the build kept from the designer (verify-spec.js keptByBuild). When the publish
// goes through, the downloaded icon is the published one and verify passes.
const SAVED_ICON = '$webresource:contoso_projecticon.svg';
const PUBLISHED_ICON = '/_imgs/published_icon.svg';
for (const kind of ['draft', 'published']) {
  for (const refused of [true, false]) {
    test(`a rebuild of a downloaded ${kind} app ${refused ? 'whose app publish is refused fails verify on the nav icon still published' : 'that publishes passes verify with the downloaded nav icon live'}`, async () => {
      let refuse = false;
      const refusing = (request) => async (req) => {
        if (refuse && /\/PublishXml$/.test(new URL(req.url).pathname) && /appmodule/i.test(String(req.body))) {
          return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'publish refused' } }) };
        }
        return request(req);
      };
      const { org, harness, spec, appRow } = await draftApp(`dl-engine-route-icon-${kind}-`, { published: kind === 'published', harnessOptions: { observer: { transport: refusing } } });
      // The Tasks entry carries one icon in the saved sitemap and another in the published one.
      const [sitemap] = [...org.rowsOf('sitemaps').values()].filter((row) => /Title="Tasks"/.test(row.data.sitemapxml));
      const withIcon = (xml, icon) => xml.replace(/(<SubArea Id="sub_0_0_1" Entity="contoso_task")/, `$1 VectorIcon="${icon}"`);
      sitemap.data.sitemapxml = withIcon(sitemap.data.sitemapxml, SAVED_ICON);
      sitemap.published = { ...sitemap.data, sitemapxml: withIcon(sitemap.published.sitemapxml, PUBLISHED_ICON) };
      const out = tmp(`dl-engine-route-icon-${kind}-out-`);
      const ran = await run(['--env', org.origin, '--app', kind === 'draft' ? appRow.id : appUniqueName(spec), '--out', out], { transport: harness.commandLineTransport() });
      assert.deepEqual(ran.results.map((r) => r.ok), [true], ran.said);
      const downloaded = JSON.parse(fs.readFileSync(path.join(out, 'app-spec.json'), 'utf8'));
      assert.equal(downloaded.appShell.areas[0].groups[0].subAreas.find((s) => s.entity === 'contoso_task').vectorIcon, SAVED_ICON);
      if (kind === 'draft') {
        appRow.published = structuredClone(appRow.data);
        appRow.publishedVersion = appRow.version;
      }
      const workspace = path.join(out, '.maker-workspace');
      const baselineSpec = readBaseline(workspace, { environment: dataverseOrigin(org.origin), appUniqueName: appUniqueName(downloaded) });
      assert.ok(baselineSpec, 'the build takes the downloaded baseline as this app\'s');

      refuse = refused;
      const step = await harness.build(downloaded, { appFolder: out, workspace, baselineSpec });
      assert.equal(step.result.ok, true, JSON.stringify(step.result.errors || step.result));
      const publishedTasks = /<SubArea Id="sub_0_0_1"[^>]*>/.exec(sitemap.published.sitemapxml)[0];
      const missing = step.result.verify.missing.map((m) => (typeof m === 'string' ? m : `${m.kind}:${m.name}`));
      if (refused) {
        assert.ok(step.warnings.some((w) => /^publish app .* FAILED: HTTP 400/.test(w)), step.warnings.join('\n'));
        assert.ok(publishedTasks.includes(`VectorIcon="${PUBLISHED_ICON}"`), publishedTasks);
        assert.equal(step.result.verify.ok, false);
        assert.deepEqual(missing, ['subarea-vectorIcon:Tasks']);
      } else {
        assert.ok(publishedTasks.includes(`VectorIcon="${SAVED_ICON}"`), publishedTasks);
        assert.equal(step.result.verify.ok, true, missing.join('\n'));
      }
    });
  }
}
