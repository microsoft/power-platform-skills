'use strict';
// The DIFFERENTIAL ORACLE of the command line's teardown PLAN: what `node scripts/teardown-model-app.js` (no --apply: the dry run) does,
// run as a maker runs it — a process of its own, its own argument parsing, Azure CLI token, socket and SDK scratch workspace — against
// a fake environment on a loopback TLS server, recorded whole, so that another implementation of the plan (the engine's
// app.teardown.plan behind the same command line) can be held against it request for request and byte for byte.
//
// It is the download oracle's technique (download-oracle.js: the same server, socket spy, one-socket preload, seeded GUIDs, record
// fields and normalization), with what a plan needs besides:
//   effects    every file-system mutation the process ATTEMPTED (fs-effects-preload.js), in order: a plan deletes nothing and its only
//              writes are the SDK's scratch workspace under the temporary folder, made and removed again — which leaves no trace in
//              `files` and is still a write. The process's TEMP/TMP/TMPDIR is a folder of the work folder, so that scratch is inside
//              what the record normalizes and shows.
//   workspace  the build's workspace beside the spec (`app/.maker-workspace`), as the case leaves it: the page-ownership receipts the
//              build wrote, none, an empty folder, or receipts the case writes with today's writers (host/page-ownership-records.js) —
//              a teardown receipt, a pending creation, staging and unrelated names, a malformed or misnamed receipt, a name in another
//              case, more receipts than a bounded listing takes, a folder that is a link.
// The plan reads the receipts to decide which generative pages the app's teardown would remove; the record pins that decision through
// the streams (the plan's step labels on stderr, the result on stdout), the requests it then sends, and its exit code.
//
// The goldens are written by record-teardown-plan-oracle.js only (golden/teardown-plan-oracle/<case>.json) and are IMMUTABLE: the
// recorder writes a missing one, after two runs answered the same record, and refuses to change one that exists. They were recorded
// from the command line's own plan before any of it moved; a later route must answer each case exactly as its golden, except where
// an approved difference says otherwise.
const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const download = require('./download-oracle.js'); // seeds the GUID stream before the fakes load (see there)
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, kitchenSinkSpec, appUniqueName } = require('./lifecycle-harness.js');
const { installFakePac, envWithOnlyOnPath } = require('./fake-pac.js');
const pages = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { install } = require('./stub-listing.js');

const { ORG, TOKEN, requestRecord, bytesRecord, filesOf, assertConsistent, restartGuids, exchangeDrawn, serve, normalizer, socketRecord } = download;
const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const TEARDOWN = path.join(SCRIPTS, 'teardown-model-app.js');
const SPY = path.join(__dirname, 'socket-spy-preload.js');
const ONE_SOCKET = path.join(__dirname, 'download-oracle-preload.js');
const EFFECTS = path.join(__dirname, 'fs-effects-preload.js');
const GOLDEN_DIR = path.join(TESTS_ROOT, 'scripts', 'tests', 'golden', 'teardown-plan-oracle');
const ARGV = ['--env', ORG, '--spec', '@app/app-spec.json'];
// A case's arguments: the recorded ones, with `def.target` as the --env value when it gives one (an origin written another way).
const argvOf = (def) => (def.target === undefined ? ARGV : ['--env', def.target, ...ARGV.slice(2)]);

// ---- the workspaces ---------------------------------------------------------------------------------------------------------------

const RECEIPT = /^page-ownership\.(created|teardown|pending)\.[0-9a-f]{64}\.json$/;
const receiptsOf = (dir) => fs.readdirSync(dir).filter((name) => RECEIPT.test(name)).sort();
// The build's receipts, copied as files (one name each), into the maker's workspace.
function copyBuilt(built, workspace) {
  fs.mkdirSync(workspace, { recursive: true });
  const names = receiptsOf(built.workspace);
  for (const name of names) fs.copyFileSync(path.join(built.workspace, name), path.join(workspace, name));
  return names;
}
const createdReceipts = (workspace) => receiptsOf(workspace).filter((name) => name.startsWith('page-ownership.created.'))
  .map((name) => ({ name, record: JSON.parse(fs.readFileSync(path.join(workspace, name), 'utf8')) }));
const OTHER_PAGE = '33333333-0000-4000-8000-000000000001';
const SOURCE_SHA = 'a'.repeat(64);

// The page taken out of the app's navigation (both layers of its sitemap) and out of the page manifest, after the build: the page is
// then this app's only by a local receipt (a creation receipt corroborated by its name, a teardown receipt, or a pending creation whose
// sent name it holds), so what the plan says about it is decided by the workspace alone. Every receipt case runs here; `pages` and
// `no-workspace` also run in the built environment as it is (`-navigated`), where the navigation proves the page whatever the receipts.
function unnavigated(org) {
  const dropPage = (xml) => String(xml).replace(/<SubArea\b[^>]*\bGenPageId=[^>]*>[\s\S]*?<\/SubArea>/g, '');
  let dropped = 0;
  for (const row of org.rowsOf('sitemaps').values()) {
    for (const layer of [row.data, row.published].filter(Boolean)) {
      const before = layer.sitemapxml;
      layer.sitemapxml = dropPage(before);
      if (layer.sitemapxml !== before) dropped += 1;
    }
  }
  assert.ok(dropped > 0, 'the page is in the app\'s navigation after the build');
  const manifests = [...org.rowsOf('webresourceset').values()].filter((row) => /_pagemanifest$/.test(row.data.name));
  assert.equal(manifests.length, 1, 'one page manifest');
  const manifest = JSON.parse(Buffer.from(manifests[0].data.content, 'base64').toString('utf8'));
  manifests[0].data.content = Buffer.from(JSON.stringify({ ...manifest, pages: [] }, null, 2), 'utf8').toString('base64');
}

const CASES = {};
function add(name, def) { CASES[name] = Object.freeze({ name, environment: unnavigated, ...def }); }

// The built app as it is, with every receipt its build wrote, and with no workspace: its navigation proves the page either way.
add('pages-navigated', { environment: null, workspace: (built, ws) => { copyBuilt(built, ws); } });
add('no-workspace-navigated', { environment: null, workspace: () => {} });
// The page off the navigation and the manifest, with every receipt its build wrote: the plan finds its page by its creation receipt.
add('pages', { workspace: (built, ws) => { copyBuilt(built, ws); } });
// No workspace beside the spec at all, and an empty one: no receipt, so no page is the app's by receipt.
add('no-workspace', { workspace: () => {} });
add('empty-workspace', { workspace: (built, ws) => { fs.mkdirSync(ws); } });
// The build's creation receipt replaced by a teardown receipt for the same page, with no key (what an earlier teardown leaves when it
// recorded the page before deleting it).
add('teardown-receipt', {
  workspace: (built, ws) => {
    fs.mkdirSync(ws);
    for (const { record } of createdReceipts(built.workspace)) {
      pages.recordPageTeardown(ws, record.appUniqueName, [{ key: null, id: record.pageId, name: record.name }], ORG);
    }
  },
});
// The receipts and a pending creation of another page under the same key: intent, never ownership.
add('pending', {
  workspace: (built, ws) => {
    copyBuilt(built, ws);
    for (const { record } of createdReceipts(ws)) pages.recordPagePending(ws, record.appUniqueName, record.key, OTHER_PAGE, record.name, ORG, SOURCE_SHA);
  },
});
// A pending creation alone, with no creation receipt.
add('pending-only', {
  workspace: (built, ws) => {
    fs.mkdirSync(ws);
    for (const { record } of createdReceipts(built.workspace)) pages.recordPagePending(ws, record.appUniqueName, record.key, record.pageId, record.name, ORG, SOURCE_SHA);
  },
});
// The receipts, beside names that are not receipts: a staging file, an editor backup, notes, a receipt-like name of another kind.
add('unrelated-names', {
  workspace: (built, ws) => {
    const [first] = copyBuilt(built, ws);
    const bytes = fs.readFileSync(path.join(ws, first));
    fs.writeFileSync(path.join(ws, `${first}.tmp`), bytes);
    fs.writeFileSync(path.join(ws, first.replace(/\.json$/, '.backup.json')), bytes);
    fs.writeFileSync(path.join(ws, 'notes.txt'), 'not a receipt\n');
    fs.writeFileSync(path.join(ws, `page-ownership.adopted.${'b'.repeat(64)}.json`), bytes);
  },
});
// A canonical receipt name whose bytes are not a receipt (JSON, of another version: a parse error's wording is Node's and changes
// between versions, so the case stays on what the record can pin), and one whose (valid) record does not hash to its name.
add('malformed-receipt', {
  workspace: (built, ws) => { copyBuilt(built, ws); fs.writeFileSync(path.join(ws, `page-ownership.created.${'c'.repeat(64)}.json`), '{"schemaVersion":1}\n'); },
});
add('misnamed-receipt', {
  workspace: (built, ws) => {
    const [first] = copyBuilt(built, ws);
    fs.copyFileSync(path.join(ws, first), path.join(ws, `page-ownership.created.${'d'.repeat(64)}.json`));
  },
});
// The build's receipt under its name in upper case — on a volume that folds case it is the same file, and the plan's listing (which
// matches the exact lower-case spelling) does not see it.
add('alias-receipt', {
  workspace: (built, ws) => {
    fs.mkdirSync(ws);
    for (const name of receiptsOf(built.workspace)) fs.copyFileSync(path.join(built.workspace, name), path.join(ws, name.replace(/^page-ownership\.created\./, 'PAGE-OWNERSHIP.created.')));
  },
});
// The built receipt and 257 creation receipts of other apps (258 in all): more matching names than a bounded listing takes (256).
add('overflow', {
  workspace: (built, ws) => {
    copyBuilt(built, ws);
    for (let i = 1; i <= 257; i += 1) {
      const id = `44444444-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
      pages.recordPageCreation(ws, `other_app_${i}`, 'page', id, `Other ${i}`, ORG);
    }
  },
});
// The workspace is a link to a folder holding the receipts: receipts authorize deletes, so a linked folder is refused.
add('linked-workspace', {
  workspace: (built, ws) => {
    const real = `${ws}-real`;
    copyBuilt(built, real);
    fs.symlinkSync(real, ws, process.platform === 'win32' ? 'junction' : 'dir');
  },
});
// The environment answers 401 to everything: the plan cannot read what the app is.
add('unauthorized', {
  workspace: (built, ws) => { copyBuilt(built, ws); },
  answers: () => async () => ({ statusCode: 401, headers: { 'content-type': 'application/json' }, body: { error: { code: '0x80072560', message: 'The user is not a member of the organization.' } } }),
});
// A spec the structural validation refuses: nothing is sent.
add('invalid-spec', { workspace: (built, ws) => { copyBuilt(built, ws); }, spec: (spec) => { delete spec.solution; return spec; } });

// What a scratch name holds that differs from run to run, and only that (host/temp-workspace.js names them): the hold file of the
// plugin's temporary folder (.hold-<machine>-<pid>-<6 hex>), the folder-permission probe (power-platform-skills-acl-<pid>-<hex>.txt),
// the scratch prefix (	eardown-<pid>-), and an atomic write's staging name (<file>.<pid or time>.<base 36>.tmp). The rest of a
// line is kept as it is, so a write to any other name, or anywhere else, is in the record.
const EFFECT_NOISE = [
  [/\.hold-[0-9a-f]{8}-\d{1,10}-[0-9a-f]{6}\b/g, '.hold-<machine>-<pid>-<hex>'],
  [/power-platform-skills-acl-\d+-[0-9a-f]+\.txt/g, 'power-platform-skills-acl-<pid>-<hex>.txt'],
  [/\/teardown-\d+-/g, '/teardown-<pid>-'],
  [/\.\d+\.[0-9a-z]+\.tmp\b/g, '.<n>.<random>.tmp'],
];
const effectLine = (line) => EFFECT_NOISE.reduce((out, [pattern, as]) => out.replace(pattern, as), line.replace(/\\/g, '/'));

// ---- the run ----------------------------------------------------------------------------------------------------------------------

// Each case is planned against a fresh environment (a plan sends no write, but the fake counts what it was asked).
async function builtEnvironment(root) {
  const org = createLifecycleOrg({});
  assert.equal(org.origin, ORG);
  const harnessRoot = path.join(root, 'build');
  const harness = createLifecycleHarness(org, harnessRoot);
  const spec = kitchenSinkSpec();
  const built = await harness.build(spec);
  assert.ok(built.result && built.result.ok, `the app is built: ${JSON.stringify(built.result && (built.result.steps || built.result))}`);
  exchangeDrawn(org, appUniqueName(spec));
  return { org, spec, appUnique: appUniqueName(spec), workspace: harness.workspaceDir, appDir: harness.appDir };
}

// One case on the spawned command line, against a fresh fake environment and a fake Azure CLI that hands out `def.token` (the
// oracle's token when none). What a case may add — the spawned old/new pairs (teardown-plan-command-pairs.test.js) use these; of the
// recorded cases only 'unauthorized' answers its own way:
//   def.answers({ az, bin, tmp })  the fake environment's answering script (download-oracle.js serve), made with the fake CLI's
//                             handle, its folder on PATH and the run's TEMP, so a scenario can change the signed-in account or
//                             take the CLI away mid-run, or leave something in TEMP before the run starts;
//   def.holds()               what the environment HOLDS, where the fake does not model it: `(sent, answer) => answer`, made afresh
//                             for the run and for the apply's candidate resolver (deleteMembership), and applied to every answer of
//                             either after `answers` (a reset is not an answer) — so the resolver reads what the run read;
//   def.extra                 arguments after the recorded ones (the record's argv says them too);
//   def.target                the --env value in place of the oracle's origin (the record's argv says it too);
//   entry                     the script that is run in place of the command line, with the same arguments;
//   environ(env, { work })    the spawned process's environment, from the one made here;
//   def.lock(workspace)       done just before the run (after the work folder's before-record), answering what undoes it, done
//                             before the after-record is taken: a receipt this account may not read, which no record could read;
//   preloads                  more `--require`d files, after the socket spy and the file-effects trap (a frozen clock, a stream log);
//   membership                true: when the run's plan succeeded, hold the pages it marks for deletion to the apply's own
//                             candidate resolver's on the same inputs (deleteMembership, below).
// Answers `{ record, before, azCalls, membership? }` — azCalls is how many times the fake CLI was run — or `{ skipped }`.
async function runCase(def, options) {
  const { root, scripts = SCRIPTS, entry = null, environ = null, preloads = [] } = options;
  restartGuids();
  const work = fs.mkdtempSync(path.join(root, `${def.name}-`));
  const built = await builtEnvironment(`${work}-env`);
  if (def.environment) def.environment(built.org);
  const app = path.join(work, 'app');
  fs.mkdirSync(app);
  const spec = def.spec ? def.spec(JSON.parse(JSON.stringify(built.spec))) : built.spec;
  fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify(spec, null, 2)}\n`);
  for (const name of fs.readdirSync(built.appDir)) {
    if (name.endsWith('.tsx')) fs.copyFileSync(path.join(built.appDir, name), path.join(app, name));
  }
  try {
    def.workspace(built, path.join(app, '.maker-workspace'));
  } catch (error) {
    // A link this machine may not make (a symbolic link needs a privilege on Windows; a junction does not).
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) return { skipped: `the case's workspace cannot be made here (${error.code})` };
    throw error;
  }
  const tmp = path.join(work, 'tmp');
  fs.mkdirSync(tmp);
  const bin = `${work}-bin`;
  fs.mkdirSync(bin, { recursive: true });
  const az = installFakePac(bin, { name: 'az', responses: [{ match: ['account', 'get-access-token', '--resource', ORG], stdout: `${def.token || TOKEN}\n` }] });
  const answers = def.answers ? def.answers({ az, bin, tmp }) : undefined;
  const hold = def.holds ? def.holds() : null;
  const server = await serve(built.org, hold ? async (sent, ask) => {
    const answer = await (answers ? answers(sent, ask) : ask());
    return answer && answer.reset === true ? answer : hold(sent, answer);
  } : answers);
  const log = `${work}-spy.json`;
  const effectsLog = `${work}-fs.json`;
  try {
    let spawned = null;
    const env = envWithOnlyOnPath(process.env, bin, {
      FAKE_PAC_CONFIG: az.configPath, SOCKET_SPY_PORT: String(server.port), SOCKET_SPY_CA: server.ca, SOCKET_SPY_LOG: log,
      FS_EFFECTS_LOG: effectsLog, TEMP: tmp, TMP: tmp, TMPDIR: tmp,
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    });
    delete env.NODE_TEST_CONTEXT;
    // The work folder as the case left it, before the command line runs: what a platform whose file effects are not the recorded
    // ones is held to (fileEffectProblems). Its own normalizer, so the record's is not advanced by it.
    const before = filesOf(work, normalizer({ work, port: server.port }));
    const unlock = def.lock ? def.lock(path.join(app, '.maker-workspace')) : null;
    spawned = environ ? environ(env, { work }) : env;
    const ran = await new Promise((resolve) => {
      execFile(process.execPath, ['--require', SPY, '--require', ONE_SOCKET, '--require', EFFECTS, ...preloads.flatMap((file) => ['--require', file]), entry || path.join(scripts, path.basename(TEARDOWN)), ...argvOf(def), ...(def.extra || [])], { cwd: work, timeout: 180000, env: spawned, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (error, stdout, stderr) => {
        resolve({ exit: error ? (typeof error.code === 'number' ? error.code : String(error.code || error.signal)) : 0, stdout, stderr });
      });
    }).finally(() => unlock && unlock());
    const normalize = normalizer({ work, port: server.port });
    const spied = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
    const effects = fs.existsSync(effectsLog) ? JSON.parse(fs.readFileSync(effectsLog, 'utf8')) : ['<no effects log: the process did not exit normally>'];
    assert.deepEqual(built.org.unexpected, [], `${def.name}: the fake was asked what it does not model`);
    const record = {
      case: def.name,
      argv: ['teardown-model-app.js', ...argvOf(def), ...(def.extra || [])],
      exit: ran.exit,
      stdout: bytesRecord(ran.stdout, normalize),
      stderr: bytesRecord(ran.stderr, normalize),
      files: filesOf(work, normalize),
      effects: effects.map((line) => effectLine(normalize(line))),
      ...requestRecord(server.received, normalize, spied),
      sockets: socketRecord(spied),
    };
    assertConsistent(record, def.name);
    const membership = options.membership ? await deleteMembership(def, record, built.org, { app, work, env: spawned }) : null;
    return { record, before, azCalls: az.calls().length, ...(membership ? { membership } : {}) };
  } finally {
    await server.close();
  }
}

// ---- what the preview says it would delete, against what the apply would ------------------------------------------------------------
// A preview that may refuse but must never under-report: when the run's plan SUCCEEDED, the pages it marks "(would delete)" are
// exactly the pages the apply's own candidate resolver selects (host/sdk-teardown.js KIND_HANDLERS.genpage.resolve, which the apply
// freezes its page step's deletions by) over the same environment, spec and workspace — run here in-process, read-only: any request
// other than a GET is refused before the fake sees it, so it can delete nothing. The fake is asked directly: a case's `answers` change
// only how the environment answers (throttles, resets, refusals, the account), never what it holds — what it holds beyond the fake is
// `holds`, applied here too — so the resolver reads what the run read. The workspace folder lists to the resolver as it listed to the
// run (helpers/stub-listing.js, over the run's own STUB_LISTING_* variables: records that appear between the plan's two listings appear
// between the resolver's), and the resolver runs in both listing orders (resolveIn). Answers null when the plan did not succeed (a refusal under-reports
// nothing), else { preview, apply } — the ids, sorted.
async function deleteMembership(def, record, org, { app, work, env }) {
  let answer = null;
  try { answer = JSON.parse(record.stdout); } catch { /* not a plan */ }
  if (record.exit !== 0 || !answer || answer.ok !== true || !Array.isArray(answer.plan)) return null;
  const deletes = new RegExp(`^${PAGES_STEP}: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) .* \\(would delete\\)$`);
  const preview = answer.plan.map((label) => deletes.exec(label)).filter(Boolean).map((m) => m[1].toLowerCase()).sort();
  const { planTeardown, KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { migrateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
  const spec = migrateAppSpec(JSON.parse(fs.readFileSync(path.join(app, 'app-spec.json'), 'utf8')));
  const at = (def.extra || []).indexOf('--workspace');
  const workspaceDir = at >= 0 ? path.resolve(work, def.extra[at + 1]) : path.join(app, '.maker-workspace');
  const hold = def.holds ? def.holds() : null;
  const request = async (sent) => {
    if (sent.method !== 'GET') throw new Error(`the apply's candidate resolver sent ${sent.method} ${sent.url}`);
    const answer = await org.request(sent);
    return hold ? hold(sent, answer) : answer;
  };
  const scratch = fs.mkdtempSync(`${work}-resolver-`);
  try {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(scratch), instanceUrl: org.origin, httpClient: createAzHttpClient(org.origin, { getToken: () => TOKEN, request, sleep: async () => {} }) });
    await sdk.initWorkspace();
    // The apply reads the records in the order the volume lists them (host/page-ownership-records.js, fs.readdirSync), and that order
    // can decide which key a page is taken under; the preview reads them in name order. So the resolver runs in the order the run's
    // folder listed in and in its reverse, and the preview must match both: a preview that succeeds says what the apply deletes in any
    // order. Only the order and the records that appear later are taken from the run's listing: the names a listing is padded with
    // (STUB_LISTING_MATCHES, _SCANNED) are of nothing, so the resolver would only fail to open each.
    const resolveIn = async (reversed) => {
      const given = (env && env.STUB_LISTING_DIR) || workspaceDir;
      const uninstall = install({
        STUB_LISTING_DIR: given,
        STUB_LISTING_REVERSE: (env && env.STUB_LISTING_REVERSE === '1') !== reversed ? '1' : '',
        STUB_LISTING_LATER: (env && env.STUB_LISTING_LATER) || '',
      });
      try {
        const ids = [];
        for (const step of planTeardown(spec).filter((p) => p.kind === 'genpage')) {
          const resolved = await KIND_HANDLERS.genpage.resolve(sdk, { ...step.target, workspaceDir, env: org.origin });
          ids.push(...(Array.isArray(resolved) ? resolved : resolved.items).map((item) => String(item.id).toLowerCase()));
        }
        return ids.sort();
      } finally {
        uninstall();
      }
    };
    const apply = await resolveIn(false);
    const reversed = await resolveIn(true);
    assert.deepEqual(org.unexpected, [], `${def.name}: the fake was asked what it does not model`);
    assert.deepEqual(preview, apply, `${def.name}: the preview marks for deletion exactly the pages the apply's resolver selects`);
    assert.deepEqual(preview, reversed, `${def.name}: ... and the pages it selects with the workspace listed in reverse`);
    return { preview, apply };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const goldenFile = (name) => path.join(GOLDEN_DIR, `${name}.json`);
const recordText = (record) => `${JSON.stringify(record, null, 2)}\n`;

// ---- what a record is held to, by platform ------------------------------------------------------------------------------------------
// A record has two parts. The NEUTRAL part is what the command line said and sent: its arguments, exit code, both streams, every
// request with its raw headers, and its sockets. It is the same on every platform and is compared exactly everywhere. The FILE
// EFFECTS are the files the work folder holds afterwards and every mutation the process attempted. They were recorded on Windows,
// where the plugin's temporary folder gets an access list (a probe file) and is held while it is judged (a hold file); elsewhere
// that folder is `-<uid>`-suffixed and made with neither (host/temp-workspace.js), so the same run attempts other writes there.
// They are compared exactly on Windows only. On every platform they are held to what they prove: the work folder outside its
// temporary folder is exactly as the case left it; nothing the run made is left in the temporary folder; every attempted write is in the
// temporary folder; and the plan makes its scratch with `mkdtemp` in the plugin's folder there, and every scratch folder mkdtemp
// made is tracked from its making, named by some later effect, and finally removed after its last use.
const FILE_FIELDS = Object.freeze(['files', 'effects']);
const neutralOf = (record) => Object.fromEntries(Object.entries(record).filter(([key]) => !FILE_FIELDS.includes(key)));
const IN_PLUGIN_TEMP = /^<work>\/tmp\/power-platform-skills-model-apps(?:-\d+)?\//;
// A path an effect line names (fs-effects-preload.js: `<op> <path>[ -> <path>]`, an open's flags after its path, a descriptor's as
// `fd:<path>`, a file handle's as `handle:<path>`): in the temporary folder, or in a scratch folder mkdtemp made (`<mkdtempN>`).
const IN_TEMP = /^(?:fd:|handle:)?(?:<work>\/tmp\/|<mkdtemp\d+>(?:\/|$))/;

// `before` is the work folder as the case left it (runCase); a golden alone has none, and is then held to the rest only. `scratch`
// false holds a record of the ENGINE's plan (an approved record, below): it makes no scratch folder at all, so every effect it
// attempted is a problem.
function fileEffectProblems(record, before, { scratch = true } = {}) {
  const problems = [];
  const outsideTemp = (files) => JSON.stringify(Object.entries(files).filter(([name]) => !name.startsWith('tmp/')));
  if (before && outsideTemp(record.files) !== outsideTemp(before)) problems.push('the work folder outside its temporary folder is not as the case left it');
  // What the case itself left in the temporary folder before the run (a killed run's workspace, say) is not the run's to answer for —
  // except that the engine's plan, which touches no file, must leave it exactly as it was.
  const had = new Set(before ? Object.keys(before) : []);
  if (!scratch && before && JSON.stringify(record.files) !== JSON.stringify(before)) problems.push('the temporary folder is not as the case left it');
  for (const name of Object.keys(record.files)) {
    if (name.startsWith('tmp/') && name !== 'tmp/' && !had.has(name)) problems.push(`left in the temporary folder: ${name}`);
  }
  if (!scratch) return [...problems, ...record.effects.map((line) => `an attempted file effect: ${line}`)];
  const lastUse = new Map();
  const removedAt = new Map();
  // Every scratch folder mkdtemp made — its `  = <mkdtempN>` line, logged only when the call succeeded — is tracked from that line,
  // so one made and never named again is still found, not slipped past because no later line names it; and each is finally removed.
  // `named`: some later effect names a path inside the folder (a copyFile SOURCE there counts) — not a proven write into it.
  const created = new Set();
  const named = new Set();
  record.effects.forEach((line, at) => {
    const made = /^ {2}= (<mkdtemp\d+>)$/.exec(line);
    if (made) { created.add(made[1]); lastUse.set(made[1], at); return; }
    const shape = /^(\S+) (.+)$/.exec(line);
    if (!shape) { problems.push(`an effect of no known shape: ${line}`); return; }
    const [, op, rest] = shape;
    const target = op === 'open' ? rest.replace(/ \S+$/, '') : rest;
    if (!target.split(' -> ').every((p) => IN_TEMP.test(p))) problems.push(`a write outside the temporary folder: ${line}`);
    if (op === 'mkdtemp' && !IN_PLUGIN_TEMP.test(rest)) problems.push(`a scratch folder outside the plugin's temporary folder: ${line}`);
    for (const [scratch] of rest.matchAll(/<mkdtemp\d+>/g)) {
      if (line === `rm ${scratch}`) removedAt.set(scratch, at);
      else lastUse.set(scratch, at);
      if (rest.includes(`${scratch}/`)) named.add(scratch);
    }
  });
  if (!record.effects.some((line) => line.startsWith('mkdtemp '))) problems.push('no scratch folder is made');
  for (const scratch of created) {
    if (!named.has(scratch)) problems.push(`${scratch} is made and no later effect names a path in it`);
  }
  for (const [scratch, at] of lastUse) {
    if (!(removedAt.get(scratch) > at)) problems.push(`${scratch} is not removed after its last use`);
  }
  return problems;
}

// What a run differs from its golden in, as `platform` holds it: each neutral field that differs; on Windows each file-effects
// field that differs; and, on every platform, each problem fileEffectProblems finds. Empty when the run answers its golden.
// `expected` is a golden, or (`scratch: false`) the approved record of the engine's plan for the case.
function recordDifferences(record, golden, { before, platform = process.platform, scratch = true } = {}) {
  const out = [];
  const fields = platform === 'win32' ? Object.keys({ ...record, ...golden }) : Object.keys({ ...neutralOf(record), ...neutralOf(golden) });
  for (const key of fields) if (JSON.stringify(record[key]) !== JSON.stringify(golden[key])) out.push(key);
  return [...out, ...fileEffectProblems(record, before, { scratch })];
}

// ---- the command line's plan through the engine: the approved records ------------------------------------------------------------------
// Since the switch, the command line's plan is the engine's app.teardown.plan (host/app-teardown-plan.js); the goldens stay what the
// command line's own plan answered before it (that plan is retired, so they can no longer be written; a golden is now a fixed
// input). The switched command line answers each case's APPROVED record: its golden with the approved
// differences applied, DERIVED from the golden alone, by the rules below, and pinned by <case>.approved.json (the derivation's facts
// and the digest of the record it derives — the record itself would be a copy of the golden), so a change to a golden, a rule or the
// switched command line's answer is seen. The differences, and only these:
//   scratch      (every case) the plan's scratch is in memory: the process attempts NO file effect, where the older plan made, wrote
//                and removed an SDK scratch folder in the temporary folder. The work folder is left exactly as before.
//   record-name  a record the plan cannot read is named by its record name, not by its path in the workspace (the engine is handed a
//                records port, never the folder's path): `<work>/app/.maker-workspace/` is gone from both streams.
//   refused      ownership evidence the older plan read past is a FAILED preview, stopped at the pages step before anything is sent:
//                a name spelt like a receipt in another case (`why` names it, from the golden's own files). The pages step's label
//                says why, the result is `ok: false` with that one error, stderr ends with the error count, the exit is 1, and no
//                request is sent (no headers, no socket). More page-ownership names than a hosted runtime's listing reads (the
//                overflow case's 258 receipts: the built one and 257 of other apps) is NOT one: the command line's listing has its
//                own, far higher, bounds (host/node-command-run.js LOCAL_RECORD_LIMITS), so it plans as the older plan did; past
//                those bounds is a declared pair of the command line's (teardown-plan-command-pairs.test.js).
//   manifest-last (every case whose plan deletes the page manifest) the plugin's SDK guards its deletes, and on such an SDK the
//                page manifest is moved after the last step (engine/teardown/run-guard.js planFor), so it is deleted only by a run no
//                survivor stopped: its label leaves the web-resources section, a section of its own is printed after the last one, and
//                the steps are numbered again. The older plan deleted it among the web resources.
//   query        (every case whose golden quotes a failed request) a diagnostic quotes the request it failed on WITHOUT its query: the
//                SDK's `HTTP <status> from <url>?<query>: <words>` is said `HTTP <status> from <url>: <words>` (engine/support/err-msg.js
//                rebuilds it from the error's own url). Only the query goes, in both streams; the words around it stay.
const PAGES_STEP = 'generative pages proven for this app';
const WORKSPACE_PREFIX = '<work>/app/.maker-workspace/';
const ALIAS = /^app\/\.maker-workspace\/(PAGE-OWNERSHIP\.created\.[0-9a-f]{64}\.json)$/;
const MANIFEST_LABEL = /^web resource \S+ \(page manifest\)$/;
const APPROVED = Object.freeze(Object.fromEntries(Object.keys(CASES).map((name) => [name, Object.freeze(['scratch',
  ...(['malformed-receipt', 'misnamed-receipt'].includes(name) ? ['record-name'] : []),
  ...(name === 'alias-receipt' ? ['refused'] : []),
  ...(name === 'invalid-spec' ? [] : ['manifest-last']),
  ...(name === 'unauthorized' ? ['query'] : [])])])));

// A failed request as a golden quotes it, e.g.
//   HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='webresource')?$select=EntitySetName: The user is …
// The query is what follows the path's `?` up to the `: ` that opens the service's words (a query these goldens quote holds no `: `).
const QUOTED_QUERY = /(HTTP \d{3} from https:\/\/[^\s?"]+)\?[^\s"]*?(?=: )/g;
const withoutQuotedQuery = (text) => text.replace(QUOTED_QUERY, '$1');

// The page manifest moved after the last step, in both streams. The progress stream prints each step under its phase's section,
// a blank line before every section but the first:
//   <blank line>
//   ▶ web-resources
//     [25/27] ▢ web resource contoso_kitchensink_pagemanifest (page manifest)
// so the manifest's line leaves its section (and the section, were it left empty), a web-resources section holding it alone is
// printed after the last step's line (before an error count, when the run ends with one), and every `[i/N]` is numbered again in
// order. Null when the golden's plan has no page manifest.
function manifestLast(stdout, stderr) {
  const said = JSON.parse(stdout);
  const label = said.plan.find((l) => MANIFEST_LABEL.test(l));
  if (label === undefined) return null;
  const step = /^ {2}\[\d+\/\d+\] ▢ (.*)$/;
  const lines = stderr.split('\n');
  const at = lines.findIndex((l) => step.test(l) && step.exec(l)[1] === label);
  assert.ok(at > 0 && lines.findIndex((l, i) => i > at && step.test(l) && step.exec(l)[1] === label) < 0, 'the page manifest is printed once');
  const own = lines[at];
  lines.splice(at, 1);
  if (/^▶ /.test(lines[at - 1]) && !step.test(lines[at] || '') && lines[at - 2] === '') lines.splice(at - 2, 2);
  let last = -1;
  lines.forEach((l, i) => { if (step.test(l)) last = i; });
  lines.splice(last + 1, 0, '', '▶ web-resources', own);
  let n = 0;
  const renumbered = lines.map((l) => (step.test(l) ? l.replace(/\[\d+\//, () => `[${n += 1}/`) : l));
  return {
    stdout: `${JSON.stringify({ ...said, plan: [...said.plan.filter((l) => l !== label), label] })}\n`,
    stderr: renumbered.join('\n'),
  };
}

// Why a refused case's preview fails, from its golden: the one aliased receipt name its workspace holds.
function refusedWhy(name, golden) {
  const aliases = Object.keys(golden.files).map((file) => ALIAS.exec(file)).filter(Boolean).map((m) => m[1]);
  assert.equal(aliases.length, 1, `${name}: the golden's workspace holds one receipt name in another case`);
  return `The capitalisation of ${aliases[0]} differs from the name a build writes; check its original filename in a backup of this workspace before renaming it.`;
}

function approvedRecord(name, golden) {
  const differences = APPROVED[name];
  assert.ok(differences, `${name}: an approved record`);
  const record = { ...golden, effects: [] };
  const approved = { case: name, differences };
  if (differences.includes('record-name')) {
    assert.ok(golden.stdout.includes(WORKSPACE_PREFIX) && golden.stderr.includes(WORKSPACE_PREFIX), `${name}: the golden names a record by its path`);
    record.stdout = golden.stdout.split(WORKSPACE_PREFIX).join('');
    record.stderr = golden.stderr.split(WORKSPACE_PREFIX).join('');
  }
  if (differences.includes('query')) {
    assert.ok(golden.stdout.search(QUOTED_QUERY) >= 0 && golden.stderr.search(QUOTED_QUERY) >= 0, `${name}: the golden quotes a failed request's query`);
    record.stdout = withoutQuotedQuery(record.stdout);
    record.stderr = withoutQuotedQuery(record.stderr);
  }
  if (differences.includes('manifest-last')) {
    const moved = manifestLast(record.stdout, record.stderr);
    assert.ok(moved, `${name}: the golden's plan deletes the page manifest`);
    Object.assign(record, moved);
  }
  if (differences.includes('refused')) {
    const why = refusedWhy(name, golden);
    const said = JSON.parse(record.stdout);
    assert.equal(said.ok, true, `${name}: the older plan read past it`);
    const at = said.plan.findIndex((label) => label.startsWith(PAGES_STEP));
    assert.ok(at >= 0, `${name}: the plan has a pages step`);
    const failed = `${PAGES_STEP} (page discovery failed: ${why})`;
    const line = (label) => `] ▢ ${label}\n`;
    assert.equal(record.stderr.split(line(said.plan[at])).length, 2, `${name}: the pages step's line is printed once`);
    Object.assign(record, {
      exit: 1,
      stdout: `${JSON.stringify({ ok: false, dryRun: true, plan: said.plan.map((label, i) => (i === at ? failed : label)), errors: [{ step: PAGES_STEP, message: why }] })}\n`,
      stderr: `${record.stderr.split(line(said.plan[at])).join(line(failed))}Operation completed with 1 error(s); see stdout JSON\n`,
      headerSets: {},
      requests: [],
      sockets: [],
    });
    approved.why = why;
  }
  assertConsistent(record, `${name}.approved`);
  return { ...approved, record };
}

const approvedFile = (name) => path.join(GOLDEN_DIR, `${name}.approved.json`);
// What <case>.approved.json keeps: the derivation's facts and the digest of the record it derives.
function approvedPin(approved) {
  const { record, ...rest } = approved;
  return { ...rest, recordSha256: crypto.createHash('sha256').update(recordText(record)).digest('hex') };
}

module.exports = {
  CASES, runCase, goldenFile, recordText, GOLDEN_DIR, ORG, TOKEN, TEARDOWN, FILE_FIELDS, neutralOf, fileEffectProblems, recordDifferences,
  PAGES_STEP, APPROVED, approvedRecord, approvedFile, approvedPin, withoutQuotedQuery,
};
