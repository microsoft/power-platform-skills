'use strict';
// The teardown apply's page step on its two routes, through the real entry (helpers/reach-cli.js runEntry) over the stateful fake
// organisation and one in-memory socket (helpers/teardown-engine-route.js overSocket), as teardown-apply-routes.test.js runs them:
// the older route ("today's" below: runOlder, what --apply ran before it moved to the engine) reads the page-ownership records from
// the disk itself (lib/page-ownership-records.js); the engine route — the command line's — hands the runner the engine's checked
// readers (host/teardown-records.js teardownPageReaders, the preview's composition).
//   - On the states both readers answer alike — pages the build made, a page whose creation was never confirmed, no pages, another
//     app's record beside this app's, a second key naming the page by the same name, an earlier teardown's record beside pending
//     creations under two names, and a table the managed debt holds (with its no-debt control) — the two routes send the same
//     requests and print, exit with and leave the same; a malformed spec is refused alike, before any reader is made.
//   - The record reads are made under the app's build lease, after the tombstone is written, by readers made once per run.
//   - Where only the checked readers refuse, the routes differ, as declared: records naming one page under two keys by two names
//     (ambiguous) and a listing past the bound (overflow). Today's route goes on; the engine route refuses in the words below, before
//     the app is deleted, and its end is the end of any failed run: the lease released, the tombstone and the workspace kept, exit 1,
//     the end said once — and nothing but reads is sent. Reads that fail while the page step resolves (a record that is not JSON, a
//     saved-layer answer that cannot be read, a reset connection, a refused second batch) end the same way.
//   - The repair the ambiguous refusal states, followed on its fixture beside another page's own record, which the refusal does not
//     list: the rerun refuses alike; with one listed file kept, the preview shows what it decides, the apply after the preview that
//     says "would delete" completes, and the other page goes as its record proves; with the other kept, both say the page is kept.
//   - A refusal at a completion scan, after the page and the app are deleted, keeps the page manifest and the solution instead.
//   - The environment named otherwise than its canonical origin (upper case, a trailing slash) is still the environment the records
//     bind: the readers canonicalise the same --env text the same way the run's transport does.

const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');
const { runEntry } = require('./helpers/reach-cli.js');
const { loadCli } = require('./helpers/cli-harness.js');
const { seededNames, named } = require('./helpers/reach-ids.js');
const { overSocket, removeAz } = require('./helpers/teardown-engine-route.js');
const { seedManagedDebt } = require('./helpers/managed-debt.js');
const { getAuthToken } = require('../lib/dataverse-auth.js');
const { readPageOwnership, recordPageCreation, recordPagePending, recordPageTeardown } = require('../lib/page-ownership-records.js');
const nodeCommandRun = require('../host/node-command-run.js');
const snapStore = require('../lib/apply-snapshot-store.js');
const realTempWorkspace = require('../lib/temp-workspace.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');

// This file's own temp folder (made and removed by the shared helper), so the SDK throwaway folders a run leaves (tempLeftovers) are
// counted against this file's runs alone: other test files make folders of that name.
const TEMP_KEYS = ['TEMP', 'TMP', 'TMPDIR'];
const ambientTemp = Object.fromEntries(TEMP_KEYS.map((k) => [k, process.env[k]]));
const OWN_TEMP = makeTempDir('contoso-page-readers-temp-');
for (const k of TEMP_KEYS) process.env[k] = OWN_TEMP;
after(() => removeAz());
after(() => { for (const k of TEMP_KEYS) { if (ambientTemp[k] === undefined) delete process.env[k]; else process.env[k] = ambientTemp[k]; } });

const APP = 'contoso_routes';
const PAGE = 'Overview Page';
const PAGES_STEP = 'generative pages proven for this app';
const TABLES = [{ schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }];
const base = (shell) => ({
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: 'ContosoRoutes', displayName: 'Contoso Routes', publisherPrefix: 'contoso' },
  app: { name: 'Routes', uniqueName: APP },
  entities: TABLES,
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: shell }] }] },
});
// The page's source is the file the lifecycle harness writes into the app folder (KitchenPage.tsx).
const PAGES_SPEC = {
  ...base([{ entity: 'contoso_item', title: 'Items' }, { page: 'overview', title: PAGE }]),
  pages: [{ key: 'overview', name: PAGE, purpose: 'A page over items.', dataSources: ['contoso_item'], source: { kind: 'tsx', codeFile: 'KitchenPage.tsx' } }],
};
// A second page beside the first, with its own entry in the navigation and its own record; its source is a copy of the first's.
const SUMMARY = 'Summary Page';
const TWO_PAGES_SPEC = {
  ...base([{ entity: 'contoso_item', title: 'Items' }, { page: 'overview', title: PAGE }, { page: 'summary', title: SUMMARY }]),
  pages: [...PAGES_SPEC.pages, { key: 'summary', name: SUMMARY, purpose: 'A summary of items.', dataSources: ['contoso_item'], source: { kind: 'tsx', codeFile: 'SummaryPage.tsx' } }],
};
const NO_PAGES_SPEC = base([{ entity: 'contoso_item', title: 'Items' }]);
// A child table under the item: tearing the relationship down first resets the child's default views, and that reset's publish is
// what a managed build's debt on the child withholds.
const DEBT_SPEC = {
  ...PAGES_SPEC,
  entities: [...TABLES, { schemaName: 'contoso_task', displayName: 'Task Item', pluralName: 'Task Items', primaryAttribute: { schemaName: 'contoso_title', displayName: 'Title' }, columns: [] }],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_item', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ItemId', displayName: 'Item' } }],
};
const HELD = 'a managed change of this table, made by a build, is not yet proved or may have been sent and is not confirmed';
const WITHHELD = `default-view reset for contoso_task is saved and was not published: ${HELD} — the next relationship delete may still report the lookup as still referenced; build the app again to settle the managed change, then rerun the teardown`;

const createdReceipts = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('page-ownership.created.')).sort();
const builtPage = (env) => readPageOwnership(env.workspaceDir, APP, env.org.origin).created.find((r) => r.key === 'overview');

// The states: what is done to the workspace after the build, before the teardown.
const STATES = {
  owned: { spec: PAGES_SPEC },
  // The build's create receipt replaced by the pending creation a run that stopped before confirming it leaves behind.
  pending: {
    spec: PAGES_SPEC,
    seed: (env) => {
      const page = builtPage(env);
      for (const name of createdReceipts(env.workspaceDir)) fs.rmSync(path.join(env.workspaceDir, name));
      recordPagePending(env.workspaceDir, APP, page.key, page.pageId, page.name, env.org.origin, 'c'.repeat(64));
    },
  },
  'no pages': { spec: NO_PAGES_SPEC },
  // The reset of the table a managed build withheld is saved and not published, on both routes.
  'managed debt': {
    spec: DEBT_SPEC,
    seed: (env) => seedManagedDebt({ workspaceDir: env.workspaceDir, environment: env.org.origin, appUniqueName: APP, solutionUniqueName: 'ContosoRoutes' }, { key: 'contoso_task/held', table: 'contoso_task' }),
    withheld: true,
  },
  // Its control: the same spec with no debt, whose reset is published.
  'no managed debt': { spec: DEBT_SPEC, withheld: false },
  // A second create receipt naming the built page under another key and by another name: which name the page is checked by depends
  // on the order the records are read in.
  ambiguous: {
    spec: PAGES_SPEC,
    seed: (env) => { const page = builtPage(env); recordPageCreation(env.workspaceDir, APP, 'elsewhere', page.pageId, 'Another Page', env.org.origin); },
  },
  // A second create receipt naming the built page under another key by the SAME name: in any order the page is decided alike, so
  // neither reader refuses (the spec's name for each key is what tells the two apart).
  'a second key, the same name': {
    spec: PAGES_SPEC,
    seed: (env) => { const page = builtPage(env); recordPageCreation(env.workspaceDir, APP, 'elsewhere', page.pageId, page.name, env.org.origin); },
  },
  // An earlier teardown's record for the built page, and two pending creations naming it under two keys by two names: the page is
  // marked for deletion by the teardown record, which the ownership scan hands on to the pending scan, so neither reader refuses.
  'an earlier teardown\'s record, with pending creations under two names': {
    spec: PAGES_SPEC,
    seed: (env) => {
      const page = builtPage(env);
      recordPageTeardown(env.workspaceDir, APP, [{ key: page.key, id: page.pageId, name: page.name }], env.org.origin);
      recordPagePending(env.workspaceDir, APP, page.key, page.pageId, page.name, env.org.origin, 'a'.repeat(64));
      recordPagePending(env.workspaceDir, APP, 'elsewhere', page.pageId, 'Another Page', env.org.origin, 'b'.repeat(64));
    },
  },
  // Another app's create receipt beside this app's: a record every listing of the folder counts, and no reader takes as this app's.
  'another app\'s record': {
    spec: PAGES_SPEC,
    seed: (env) => recordPageCreation(env.workspaceDir, 'contoso_other', 'overview', '99999999-9999-4999-8999-999999999999', PAGE, env.org.origin),
  },
};

async function built(spec, seed) {
  const root = makeTempDir('contoso-page-readers-');
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, root);
  for (const page of spec.pages || []) {
    const file = path.join(harness.appDir, page.source.codeFile);
    if (!fs.existsSync(file)) fs.copyFileSync(path.join(harness.appDir, 'KitchenPage.tsx'), file);
  }
  const build = await harness.build(spec, { verify: false });
  assert.equal(build.result.ok, true, `the build failed: ${build.stderr}`);
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const env = { root, org, specPath, workspaceDir: harness.workspaceDir };
  const pageIds = Object.fromEntries([...org.pageServer.state.projects.values()].map((p) => [`page "${p.name}"`, p.id]));
  env.names = seededNames(org, pageIds);
  if (seed) seed(env);
  return env;
}

// The workspace as each file's SHA-256 (sub-folders walked), read before a run and after it.
function workspaceHashes(dir, prefix = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) Object.assign(out, workspaceHashes(file, `${prefix}${name}/`));
    else out[`${prefix}${name}`] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }
  return out;
}
// What a run did to the workspace, against its own tree before it: each file kept byte for byte, changed or removed, and each file
// added. Only what is the run's or the build's own is normalised: a record's name holds its build's random page id (said by kind), a
// tombstone holds the run's ids and times (said by its shape), and a file a run adds is said by its size.
const recordLabel = (name) => name.replace(/^(page-ownership\.\w+\.)[0-9a-f]{64}/, '$1<hash>');
function workspaceDelta(dir, before, after) {
  const out = Object.keys(before).map((name) => `${recordLabel(name)}: ${!(name in after) ? 'removed' : after[name] === before[name] ? 'kept' : 'changed'}`);
  for (const name of Object.keys(after).filter((n) => !(n in before))) {
    const file = path.join(dir, name);
    if (name === snapStore.SNAPSHOT_FILE) {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      out.push(`${name}: added ${JSON.stringify({ eligible: doc.eligible, keys: Object.keys(doc).sort() })}`);
    } else {
      out.push(`${recordLabel(name)}: added, ${fs.statSync(file).size} bytes`);
    }
  }
  return out;
}
// The temp folders the SDK's throwaway workspaces are made in (lib/temp-workspace.js), as names: a run must leave none of its own.
function tempLeftovers() {
  const parent = realTempWorkspace.workspaceParent();
  return fs.existsSync(parent) ? fs.readdirSync(parent).filter((name) => name.startsWith('teardown-')).sort() : [];
}function rooted(root, value) {
  const forms = [root, JSON.stringify(root).slice(1, -1)];
  const walk = (v) => {
    if (typeof v === 'string') return forms.reduce((text, form) => text.split(form).join('<root>'), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

/**
 * The teardown's apply on `route` over a fresh build of the state's spec, seeded as the state says.
 * @param {'older'|'engine'} route
 * @param {{ spec: object, seed?: Function }} state
 * @param {{ requires?: object, envArg?: (origin: string) => string, answer?: Function, env?: object }} [options] `requires`: modules
 *   the entry requires, replaced; `answer(req, next)`: the service's answer to a request (helpers/in-memory-https.js shapes,
 *   `{ reset: true }` among them), `next()` being the fake service's own; `env`: a build already made (built), run on as it stands
 */
async function teardownOn(route, state, options = {}) {
  const env = options.env || await built(state.spec, state.seed);
  const socket = overSocket(route, (req) => (options.answer ? options.answer(req, () => env.org.request(req)) : env.org.request(req)));
  // The token memo is filled first, so each route's Azure CLI calls are its own.
  getAuthToken(env.org.origin);
  const receipts = fs.readdirSync(env.workspaceDir).filter((n) => n.startsWith('page-ownership.')).sort();
  const before = workspaceHashes(env.workspaceDir);
  const leftBefore = tempLeftovers();
  let result;
  try {
    result = await runEntry('teardown-model-app.js', {
      argv: ['--env', options.envArg ? options.envArg(env.org.origin) : env.org.origin, '--spec', `@${env.specPath}`, '--apply', '--allow-destructive'],
      request: () => { throw new Error('every request goes through the socket'); },
      requires: { ...socket.requires, ...(options.requires || {}) },
      enter: socket.enter,
    });
  } finally {
    socket.close();
  }
  assert.deepEqual(socket.denied, [], `the ${route} route called the other route's sender`);
  const wire = socket.wire.map((req) => ({
    method: req.method,
    url: req.url,
    headers: req.rawHeaders.map(([name, value]) => `${name}: ${value.replace(/boundary=batch_[0-9a-f-]+/i, 'boundary=<boundary>')}`),
    ...(req.body === undefined ? {} : { body: req.body.replace(/batch_[0-9a-f-]+/gi, '<boundary>') }),
  }));
  const after = workspaceHashes(env.workspaceDir);
  // The result the command line printed, read before ids are named (a name holds quotes).
  const line = result.stdout.split('\n').find((text) => text.startsWith('{'));
  // The run's folder before the ids, so a checkout or temp folder named by a GUID is not read as an unseeded id.
  const seen = named(env.names, rooted(env.root, { result: line ? JSON.parse(line) : null, exitCode: result.exitCode, thrown: result.thrown ? result.thrown.message : null, stdout: result.stdout, stderr: result.stderr, processStderr: result.processStderr, wire, workspace: workspaceDelta(env.workspaceDir, before, after), leftovers: tempLeftovers().filter((n) => !leftBefore.includes(n)), payload: result.payload }));
  // Sorted once named: a file's name can hold a record id, said by its name.
  seen.workspace.sort();
  return { seen, env, receipts, before, after };
}

const deletesPage = (req) => req.method === 'DELETE' && /\/uxagentprojects\(/.test(req.url);
const pageDeletes = (seen) => seen.wire.filter(deletesPage).length;
// The engine's refusal for records that disagree about a page (engine/features/pages/ownership-records.js), and the preview's line
// for the built page when it is to be deleted.
const disagreeWords = (files, page) => `This app's records (${files.join(', ')}) disagree about which names identify page ${page}; run the same teardown command again when no build or other teardown is using this workspace. If it refuses again, move aside all but one of the listed files (keep them, unedited; touch no other file) and preview without --apply. Apply only after a successful preview lists the page as "would delete"; if it fails or omits the page, stop; if not proven, try another listed file. If none says "would delete", the apply leaves the page: remove it only if yours. Re-preview after any change; unsure where a record came from? Check the page in Power Apps first.`;
const WOULD_DELETE = `${PAGES_STEP}: <page "${PAGE}"> "${PAGE}" (would delete)`;
const SUMMARY_WOULD_DELETE = `${PAGES_STEP}: <page "${SUMMARY}"> "${SUMMARY}" (would delete)`;
// The preview's line for the built page when no record of this app proves it (engine/teardown/page-preview.js, the kept reason).
const KEPT_NOT_PROVEN = `${PAGES_STEP}: <page "${PAGE}"> "${PAGE}" (kept — not proven to belong to this app`;
// The built page taken out of the app's navigation, in its saved and its published layer (the fake keeps each row's published copy
// beside it), so that nothing but the page-ownership records can prove the page this app's.
function offNavigation(env) {
  let changed = 0;
  for (const row of env.org.rowsOf('sitemaps').values()) {
    for (const layer of [row.data, row.published].filter((l) => l && typeof l.sitemapxml === 'string')) {
      const xml = layer.sitemapxml.replace(/\s+GenPageId="[^"]*"/g, '');
      if (xml !== layer.sitemapxml) changed += 1;
      layer.sitemapxml = xml;
    }
  }
  assert.ok(changed > 0, 'the page was in the navigation');
}

describe('the teardown apply\'s page step, both routes over one socket', () => {
  for (const [name, state] of Object.entries(STATES)) {
    if (name === 'ambiguous') continue;
    test(`${name}: the engine's checked readers answer as today's reader — the same requests, output, exit and workspace`, async () => {
      const older = await teardownOn('older', state);
      const engine = await teardownOn('engine', state);
      assert.deepEqual(engine.seen, older.seen);
      assert.equal(older.seen.exitCode, 0, older.seen.stderr);
      assert.deepEqual(older.seen.leftovers, [], 'no throwaway folder is left');
      assert.equal(pageDeletes(older.seen), state.spec === NO_PAGES_SPEC ? 0 : 1, 'the page is deleted when the build made one');
      if ('withheld' in state) {
        const publishes = older.seen.wire.filter((r) => /\/PublishXml$/.test(r.url) && /contoso_task/.test(r.body || '')).length;
        assert.equal(publishes, state.withheld ? 0 : 1, 'the child\'s reset is published only with no debt');
        assert.equal(older.seen.stderr.includes(WITHHELD), state.withheld, older.seen.stderr);
      }
    });
  }

  test('an --env in upper case with a trailing slash: the records still bind the environment the run talks to, on both routes', async () => {
    const envArg = (origin) => `${origin.toUpperCase()}/`;
    const older = await teardownOn('older', STATES.owned, { envArg });
    const engine = await teardownOn('engine', STATES.owned, { envArg });
    assert.deepEqual(engine.seen, older.seen);
    assert.equal(older.seen.exitCode, 0, older.seen.stderr);
    assert.equal(pageDeletes(older.seen), 1);
  });

  // The readers are made from the spec before the run validates it: made at the first read, they never meet a spec the run refuses.
  for (const [label, broken] of Object.entries({ 'pages that are not a list': { pages: {} }, 'no app': { app: null } })) {
    test(`a spec with ${label}: refused in the same words on both routes, and nothing is sent`, async () => {
      const state = { spec: PAGES_SPEC, seed: (env) => fs.writeFileSync(env.specPath, JSON.stringify({ ...PAGES_SPEC, ...broken })) };
      const older = await teardownOn('older', state);
      const engine = await teardownOn('engine', state);
      assert.deepEqual(engine.seen, older.seen);
      for (const run of [older, engine]) assert.deepEqual(run.after, run.before, 'the workspace is left byte for byte');
      assert.notEqual(older.seen.exitCode, 0, older.seen.stdout);
      assert.deepEqual(older.seen.wire, []);
    });
  }
});

// The end of an engine run a reader (or a read) refused while the page step resolves, before anything is deleted: the run is
// unclean — the tombstone and every record kept byte for byte, the build lease released — it exits 1, and the end is said once: one
// error in the result, one line for the failed step, one summary and one closing line. Not one destructive request is SENT (each is
// a GET; the app's deletion is a POST $batch), whatever the result reports, and the service still holds the app, its page manifest
// and its page. A refusal at a completion scan, after the deletes, is another end (below).
function assertRefusedEnd(engine, message) {
  const { seen, env } = engine;
  assert.equal(seen.exitCode, 1, seen.stdout);
  assert.deepEqual(seen.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`), [], 'nothing but reads is sent');
  assert.ok([...env.org.rowsOf('appmodules').values()].some((row) => row.data.uniquename === APP), 'the app is still there');
  assert.ok([...env.org.rowsOf('webresourceset').values()].some((row) => row.data.name === `${APP}_pagemanifest`), 'the page manifest is still there');
  assert.ok([...env.org.pageServer.state.projects.values()].some((p) => p.name === PAGE), 'the page is still there');
  assert.ok(seen.workspace.some((line) => line.startsWith(`${snapStore.SNAPSHOT_FILE}: added`)), 'the tombstone is kept');
  assert.deepEqual(Object.keys(engine.after).filter((n) => /lock|lease/i.test(n)), [], 'the build lease is released');
  for (const r of engine.receipts) assert.equal(engine.after[r], engine.before[r], `the record ${r} is kept byte for byte`);
  assert.deepEqual(seen.leftovers, [], 'no throwaway folder is left');
  const { result } = seen;
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, [{ step: PAGES_STEP, message }]);
  assert.deepEqual(result.deleted, {}, 'nothing is deleted: the page step is before the app');
  const count = (text, part) => text.split(part).length - 1;
  assert.equal(count(seen.stderr, `✗ ${PAGES_STEP} — ${message}`), 1, seen.stderr);
  assert.equal(count(seen.stderr, '✗ teardown finished with errors'), 1, seen.stderr);
  assert.equal(count(seen.stderr, 'Operation completed with 1 error(s)'), 1, seen.stderr);
}

describe('declared differences: where only the engine\'s checked readers refuse', () => {
  test('ambiguous: records naming one page under two keys by two names — today\'s route goes on; the engine route refuses in these words', async () => {
    const older = await teardownOn('older', STATES.ambiguous);
    const engine = await teardownOn('engine', STATES.ambiguous);
    // Today's route decides the page by whichever receipt the volume lists first (the page id is the build's, so the order is too):
    // what it does with the page is not pinned, only that it goes on.
    assert.equal(older.seen.exitCode, 0, older.seen.stderr);
    assert.deepEqual(older.seen.result.deleted.app, ['<appmodules "Routes">'], 'today\'s route deletes the app');
    const files = createdReceipts(engine.env.workspaceDir);
    assert.equal(files.length, 2);
    const words = disagreeWords(files, `<page "${PAGE}">`);
    assert.ok(!`${older.seen.stdout}${older.seen.stderr}`.includes('disagree about which names identify page'), 'today\'s route does not refuse');
    assertRefusedEnd(engine, words);
  });

  // The bound is this machine's (65,536 records, node-command-run.js LOCAL_RECORD_LIMITS); writing that many costs minutes, so the
  // engine route runs the REAL composition (host/teardown-records.js, loaded afresh) with only that bound lowered below the records
  // in the folder. Today's route reads every record with no bound, so it is run as it is.
  test('overflow: more page-ownership records than the bound — today\'s route reads them all and goes on; the engine route refuses in these words', async () => {
    const state = STATES['another app\'s record'];
    const older = await teardownOn('older', state);
    assert.equal(older.seen.exitCode, 0, older.seen.stderr);
    assert.equal(pageDeletes(older.seen), 1, 'today\'s route goes on and deletes the page');
    assert.equal(older.receipts.length, 2);
    const bounded = loadCli(path.join(__dirname, '..', 'host', 'teardown-records.js'), {
      requires: { './node-command-run.js': { ...nodeCommandRun, LOCAL_RECORD_LIMITS: Object.freeze({ ...nodeCommandRun.LOCAL_RECORD_LIMITS, matches: 1 }) } },
    }).exports;
    const engine = await teardownOn('engine', state, { requires: { './host/teardown-records.js': bounded } });
    assert.equal(engine.receipts.length, 2);
    assertRefusedEnd(engine, 'The workspace folder \'.maker-workspace\' has more than 1 names that look like page records; check that `--workspace` points to the workspace this app was built with.');
  });

  // The repair the refusal states, followed as a maker who reads only the message would, on an app of two pages. Both are taken out
  // of the app's navigation first, so the records alone decide them: the case where the choice of record matters (with the page in
  // the navigation, either record lets it be deleted — the last test). The second page's own record is the only proof it is this
  // app's and is not among the files the refusal lists, so it stays in the folder throughout, as the message says: the second page
  // is deleted once and its record consumed whichever listed file is kept. The rerun refuses alike, as a lasting disagreement does
  // on every retry; with one listed file kept the preview shows what it decides, and the apply after a preview listing the page
  // "would delete" completes: each page deleted once, the records kept consumed, the one set aside untouched.
  const twoPages = async () => {
    const env = await built(TWO_PAGES_SPEC, STATES.ambiguous.seed);
    offNavigation(env);
    const ids = Object.fromEntries(readPageOwnership(env.workspaceDir, APP, env.org.origin).created.map((r) => [r.key, r.pageId]));
    const recordOf = (name) => JSON.parse(fs.readFileSync(path.join(env.workspaceDir, name), 'utf8'));
    const listed = createdReceipts(env.workspaceDir).filter((n) => recordOf(n).pageId === ids.overview);
    const third = createdReceipts(env.workspaceDir).filter((n) => !listed.includes(n));
    assert.equal(listed.length, 2, 'the two records naming the overview page');
    assert.equal(third.length, 1, 'and the second page\'s own record');
    const own = listed.find((n) => recordOf(n).key === 'overview');
    return { env, listed, third, own, stray: listed.find((n) => n !== own) };
  };
  const deletesOf = (seen, name) => seen.wire.filter((r) => deletesPage(r) && r.url.includes(`<page "${name}">`)).length;
  const move = (name, from, to) => fs.renameSync(path.join(from, name), path.join(to, name));

  test('ambiguous, the stated repair: the rerun refuses alike; one listed file kept whose preview says "would delete", and the next apply completes, the unlisted record of another page left in place and used', async () => {
    const { env, listed, third, stray } = await twoPages();
    const words = disagreeWords(listed, `<page "${PAGE}">`);
    const first = await teardownOn('engine', STATES.ambiguous, { env });
    assertRefusedEnd(first, words);
    const again = await teardownOn('engine', STATES.ambiguous, { env });
    assert.equal(again.seen.exitCode, 1, again.seen.stdout);
    assert.deepEqual(again.seen.result.errors, [{ step: PAGES_STEP, message: words }], 'the rerun refuses in the same words');
    assert.deepEqual(again.seen.wire.filter((r) => r.method !== 'GET'), [], 'and sends nothing but reads');
    const both = await previewOn(env);
    assert.equal(both.exitCode, 1, both.stderr);
    assert.deepEqual(both.result.errors, [{ step: PAGES_STEP, message: words }], 'the preview says the same');
    assert.deepEqual(both.sent, [], 'before any request');

    const aside = makeTempDir('contoso-records-set-aside-');
    move(stray, env.workspaceDir, aside);
    assert.ok(third.every((n) => fs.existsSync(path.join(env.workspaceDir, n))), 'the unlisted record stays where it is');
    const ownKept = await previewOn(env);
    assert.equal(ownKept.exitCode, 0, ownKept.stderr);
    assert.ok(ownKept.stderr.includes(WOULD_DELETE), ownKept.stderr);
    assert.ok(ownKept.stderr.includes(SUMMARY_WOULD_DELETE), ownKept.stderr);

    const applied = await teardownOn('engine', STATES.ambiguous, { env });
    assert.equal(applied.seen.exitCode, 0, applied.seen.stderr);
    assert.equal(applied.seen.result.ok, true);
    assert.equal(deletesOf(applied.seen, PAGE), 1, 'the page is deleted once');
    assert.equal(deletesOf(applied.seen, SUMMARY), 1, 'and the other page, proved by its own record, once');
    assert.equal(pageDeletes(applied.seen), 2);
    assert.equal(env.org.pageServer.state.projects.size, 0, 'no page is left');
    assert.deepEqual(createdReceipts(env.workspaceDir), [], 'the records kept are consumed, the other page\'s among them');
    assert.deepEqual(fs.readdirSync(aside), [stray], 'the record set aside is untouched');
  });

  // The other listed file kept: it names the page by another key and another name, so it proves nothing about the page as it now is.
  // The preview names the page as not proven to belong to this app (what the message calls "not proven"), and the apply that follows
  // leaves it and says so in the same words, never deleting it, while the second page goes as its own record proves.
  test('ambiguous, the other listed file kept: the preview and the apply both say the page is kept, not proven, and it is never deleted', async () => {
    const { env, own } = await twoPages();
    const aside = makeTempDir('contoso-records-set-aside-');
    move(own, env.workspaceDir, aside);
    const preview = await previewOn(env);
    assert.equal(preview.exitCode, 0, preview.stderr);
    assert.ok(!preview.stderr.includes(WOULD_DELETE), preview.stderr);
    assert.ok(preview.stderr.includes(KEPT_NOT_PROVEN), preview.stderr);
    assert.ok(preview.stderr.includes(SUMMARY_WOULD_DELETE), preview.stderr);

    const applied = await teardownOn('engine', STATES.ambiguous, { env });
    assert.equal(applied.seen.exitCode, 0, applied.seen.stderr);
    assert.equal(deletesOf(applied.seen, PAGE), 0, 'the page is never deleted');
    assert.equal(deletesOf(applied.seen, SUMMARY), 1, 'the other page is');
    const kept = `<page "${PAGE}"> "${PAGE}" (kept — not proven to belong to this app`;
    assert.ok(applied.seen.result.skipped.some((line) => line.includes(kept)), JSON.stringify(applied.seen.result.skipped));
    assert.ok(applied.seen.stderr.includes(kept), applied.seen.stderr);
    assert.ok([...env.org.pageServer.state.projects.values()].some((p) => p.name === PAGE), 'the page is still there');
  });

  // With the page in the app's navigation, the navigation proves it whichever one record is kept, so either choice previews "would
  // delete": no choice the message allows has a page deleted that a single record of this app (or the navigation) would not prove.
  test('ambiguous, the stated repair with the page in the navigation: either record kept alone previews the page as "would delete"', async () => {
    for (const keep of ['overview', 'elsewhere']) {
      const env = await built(STATES.ambiguous.spec, STATES.ambiguous.seed);
      const aside = makeTempDir('contoso-records-set-aside-');
      for (const name of createdReceipts(env.workspaceDir)) {
        if (JSON.parse(fs.readFileSync(path.join(env.workspaceDir, name), 'utf8')).key !== keep) fs.renameSync(path.join(env.workspaceDir, name), path.join(aside, name));
      }
      const preview = await previewOn(env);
      assert.equal(preview.exitCode, 0, preview.stderr);
      assert.ok(preview.stderr.includes(WOULD_DELETE), `${keep}: ${preview.stderr}`);
    }
  });
});

// The teardown's preview (no --apply) over the fake service, as the command line runs it (host/app-teardown-plan.js planForTeardown):
// only its socket is this file's, handed to the plan's own Node port (node-transport.js nodeEngineHttp) with the token source the
// command line opens. Answers what the preview printed and the requests it sent.
const realPlan = require('../host/app-teardown-plan.js');
const { nodeEngineHttp } = require('../host/node-transport.js');
async function previewOn(env) {
  const socket = overSocket('engine', (req) => env.org.request(req));
  const planForTeardown = (options) => {
    const tokens = nodeCommandRun.commandTokens();
    if (typeof tokens.openRun === 'function') tokens.openRun();
    return realPlan.planForTeardown({ ...options, socket: { http: nodeEngineHttp(options.env, tokens, { agents: socket.agents }), reading: nodeCommandRun.SOCKET_READING } });
  };
  let result;
  try {
    result = await runEntry('teardown-model-app.js', {
      argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`],
      request: () => { throw new Error('every request goes through the socket'); },
      requires: { ...socket.requires, './host/app-teardown-plan.js': { ...realPlan, planForTeardown } },
      enter: socket.enter,
    });
  } finally {
    socket.close();
  }
  assert.deepEqual(socket.denied, []);
  const line = result.stdout.split('\n').find((text) => text.startsWith('{'));
  return named(env.names, rooted(env.root, { result: line ? JSON.parse(line) : null, exitCode: result.exitCode, stderr: result.stderr, sent: socket.wire.map((r) => r.method) }));
}

// The record reads are the run's own effects: each is made under the app's build lease (teardown-model-app.js withAppBuildLease), by
// readers made once per run, and only after the entry has fenced the tombstone. Read through the real composition, wrapped to look at
// the workspace when each read is made.
test('the engine route reads the page-ownership records under the build lease, with the tombstone written, from readers made once', async () => {
  const real = require('../host/teardown-records.js');
  const reads = [];
  let made = 0;
  let workspaceDir;
  const look = (what) => {
    const names = fs.readdirSync(workspaceDir);
    reads.push({ what, leased: names.some((n) => /^app-build\.[0-9a-f]{64}\.lock$/.test(n)), tombstone: names.includes(snapStore.SNAPSHOT_FILE) });
  };
  const wrapped = {
    ...real,
    teardownPageReaders: (options) => {
      made += 1;
      workspaceDir = options.workspaceDir;
      const readers = real.teardownPageReaders(options);
      return { ownership: () => { look('ownership'); return readers.ownership(); }, pendingCreations: () => { look('pendingCreations'); return readers.pendingCreations(); } };
    },
  };
  const engine = await teardownOn('engine', STATES.owned, { requires: { './host/teardown-records.js': wrapped } });
  assert.equal(engine.seen.exitCode, 0, engine.seen.stderr);
  assert.equal(made, 1);
  // The page step's resolution (ownership, then the pending creations) and the completion scan after the page is deleted.
  assert.deepEqual(reads.map((r) => r.what), ['ownership', 'pendingCreations', 'ownership']);
  assert.deepEqual(reads.filter((r) => !r.leased || !r.tombstone), [], JSON.stringify(reads));
  assert.deepEqual(Object.keys(engine.after).filter((n) => /lock/.test(n)), [], 'the lease is released after');
});

// Reads that fail while the page step resolves its candidates, on the engine route through the same entry and socket: a record that
// cannot be read, a saved-layer answer that cannot be, a connection reset until the attempts run out, and a refusal of the second
// saved-layer batch (fifty ids a batch). Each ends as a refused run does (assertRefusedEnd), before anything is deleted.
const isSavedLayers = (req) => req.method === 'GET' && req.url.includes('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()');
const CANDIDATES = (count) => `could not check which of the ${count} page(s) in '${APP}_pagemanifest' still exist`;
const NOT_DELETED = '— no page is deleted; re-run the teardown. Candidates:';
const BROKEN = `page-ownership.created.${'f'.repeat(64)}.json`;
// A url as a failure says it: the filter's spaces as spaces.
const spoken = (url) => url.replace(/%20/g, ' ');
const parserWords = (() => { try { JSON.parse('{ not json'); } catch (error) { return error.message; } return null; })();

describe('reads that fail while the page step resolves: the engine route ends refused, before anything is deleted', () => {
  // A record the run cannot read beside the build's good one. Both routes refuse before anything is sent, in different words:
  // today's route names the record by its path and gives the parser's words, the engine's checked readers (as the switched preview
  // does) name it by its name and say it is not valid JSON.
  test('a record that is not JSON beside a good one', async () => {
    const state = { spec: PAGES_SPEC, seed: (env) => fs.writeFileSync(path.join(env.workspaceDir, BROKEN), '{ not json') };
    const older = await teardownOn('older', state);
    const engine = await teardownOn('engine', state);
    assert.equal(engine.receipts.length, 2);
    assertRefusedEnd(older, `${['<root>', 'app', '.maker-workspace', BROKEN].join(path.sep)} is not a readable page-ownership record (${parserWords}) - inspect it; delete it only if no page it names still exists`);
    assertRefusedEnd(engine, `${BROKEN} is not a readable page-ownership record (not valid JSON: ${parserWords}) - inspect it; delete it only if no page it names still exists`);
  });

  test('a saved-layer answer of 200 that holds no readable result set: the same refusal on both routes', async () => {
    const answer = (req, ask) => (isSavedLayers(req) ? { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: '{"value":"x"}' } : ask());
    const older = await teardownOn('older', STATES.owned, { answer });
    const engine = await teardownOn('engine', STATES.owned, { answer });
    assert.deepEqual(engine.seen, older.seen);
    assertRefusedEnd(engine, `${CANDIDATES(1)} (the generative pages: no readable result set) ${NOT_DELETED} <page "${PAGE}"> "${PAGE}" (stored name unreadable)`);
  });

  // Six attempts, five backoffs (about 26 s of real waiting: the in-process route has no clock to freeze), so the engine route only;
  // today's route ends alike (teardown-plan-command-pairs.test.js pins the same exhaustion for the preview).
  test('a saved-layer read whose connection is reset on every attempt', async () => {
    const engine = await teardownOn('engine', STATES.owned, { answer: (req, ask) => (isSavedLayers(req) ? { reset: true } : ask()) });
    assert.equal(engine.seen.wire.filter(isSavedLayers).length, 6, 'the read is attempted six times');
    const url = spoken(engine.seen.wire.find(isSavedLayers).url);
    assertRefusedEnd(engine, `${CANDIDATES(1)} (Transport failure reaching ${url}: Request failed: socket hang up) ${NOT_DELETED} <page "${PAGE}"> "${PAGE}" (stored name unreadable)`);
  });

  test('fifty-one candidates, the second saved-layer batch answered 418: the same refusal on both routes', async () => {
    // The build's own record (named by its random page id, so listed anywhere among the others) is replaced by fifty with fixed ids,
    // so the two builds list them in one order and the two routes are compared whole; the manifest's page is the fifty-first.
    const state = {
      spec: PAGES_SPEC,
      seed: (env) => {
        for (const name of createdReceipts(env.workspaceDir)) fs.rmSync(path.join(env.workspaceDir, name));
        for (let i = 0; i < 50; i += 1) recordPageCreation(env.workspaceDir, APP, `extra${i}`, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, `Extra Page ${i}`, env.org.origin);
      },
    };
    const teapot = () => { let batches = 0; return (req, ask) => (isSavedLayers(req) && ++batches === 2 ? { statusCode: 418, headers: { 'Content-Type': 'application/json' }, body: '{"error":{"code":"0x0","message":"I am a teapot"}}' } : ask()); };
    const older = await teardownOn('older', state, { answer: teapot() });
    const engine = await teardownOn('engine', state, { answer: teapot() });
    assert.deepEqual(engine.seen, older.seen);
    assert.equal(engine.seen.wire.filter(isSavedLayers).length, 2, 'the second batch is the one refused');
    const [{ message }] = engine.seen.result.errors;
    const second = spoken(engine.seen.wire.filter(isSavedLayers)[1].url);
    assert.ok(message.startsWith(`${CANDIDATES(51)} (the generative pages: HTTP 418 from ${second}: I am a teapot) ${NOT_DELETED} `), message);
    assert.equal(message.split('(stored name unreadable)').length - 1, 51, message);
    assertRefusedEnd(engine, message);
  });
});
// A refusal at a completion scan is another end than a refusal while the page step resolves: the scan is made after the page is
// deleted (and the app before it), so those deletes are sent, and what the scan would have let go is kept — the page manifest and
// the solution — the run is unclean (the tombstone kept, the lease released) and exits 1. The second ownership read is refused here.
test('a reader refused at the completion scan: the app and the page are deleted, the manifest and the solution kept, exit 1', async () => {
  const real = require('../host/teardown-records.js');
  let reads = 0;
  const wrapped = {
    ...real,
    teardownPageReaders: (options) => {
      const readers = real.teardownPageReaders(options);
      return { ownership: () => (++reads === 2 ? Promise.reject(new Error('the records went away')) : readers.ownership()), pendingCreations: () => readers.pendingCreations() };
    },
  };
  const engine = await teardownOn('engine', STATES.owned, { requires: { './host/teardown-records.js': wrapped } });
  const { seen, env } = engine;
  assert.equal(reads, 2, 'the resolution\'s ownership read, then the scan\'s, refused');
  assert.equal(seen.exitCode, 1, seen.stdout);
  assert.deepEqual(seen.result.errors, [{ step: PAGES_STEP, message: 'the records went away' }]);
  assert.deepEqual(seen.result.deleted.app, ['<appmodules "Routes">']);
  assert.deepEqual(seen.result.deleted.genpage, [`<page "${PAGE}">`]);
  assert.equal(pageDeletes(seen), 1, 'the page delete is sent');
  assert.ok(seen.wire.some((r) => r.method === 'POST' && /\/\$batch$/.test(r.url)), 'the app delete is sent');
  assert.ok([...env.org.rowsOf('webresourceset').values()].some((row) => row.data.name === `${APP}_pagemanifest`), 'the page manifest is kept');
  assert.ok([...env.org.rowsOf('solutions').values()].some((row) => row.data.uniquename === 'ContosoRoutes'), 'the solution is kept');
  assert.deepEqual(seen.result.skipped.map((s) => s.split(' (kept')[0]), [`web resource ${APP}_pagemanifest (page manifest)`, 'solution ContosoRoutes']);
  assert.ok(seen.workspace.some((line) => line.startsWith(`${snapStore.SNAPSHOT_FILE}: added`)), 'the tombstone is kept');
  assert.deepEqual(Object.keys(engine.after).filter((n) => /lock|lease/i.test(n)), [], 'the build lease is released');
  assert.deepEqual(seen.leftovers, [], 'no throwaway folder is left');
  const count = (text, part) => text.split(part).length - 1;
  assert.equal(count(seen.stderr, `✗ ${PAGES_STEP} — the records went away`), 1, seen.stderr);
  assert.equal(count(seen.stderr, '✗ teardown finished with errors'), 1, seen.stderr);
  assert.equal(count(seen.stderr, 'Operation completed with 1 error(s)'), 1, seen.stderr);});