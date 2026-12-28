'use strict';
// Every command line and way in the app create's change could reach, held to the parent revision run by run and event by event: the families
// beside the unnamed create's own fault scenarios (helpers/app-create-ordered-comparison.js). It is built around the SAME comparison
// infrastructure, which it does not change: each run is traced by helpers/create-ordered-trace-preload.js, each thread compared by
// helpers/create-ordered-comparison.js firstTraceDifference, each catalog case run by helpers/cli-characterization.js runCases, each page
// command line by helpers/page-upload-rerun-child.js, and each request the scripts hand the Dataverse transport recorded, in order, by
// helpers/write-request-recorder-preload.js around the case's own fake.
//
// THE TREES. `prepare` extracts the parent's plugins (model-apps and pcf) and this checkout's HEAD plugins, each beside ONE harness (this
// checkout's HEAD evals/model-apps, so the catalogs, fakes and runner are the same on both sides and only the plugin differs), and copies
// helpers/app-create-family-routes.js into each as family-tools/ (it loads the modules of the tree it sits in).
//
// THE SCENARIOS (145, by name, `MANIFEST`): every case of the five write catalogs that reach an app or page (helpers/cli-cases-env-writes.js:
// genpage, genpageUpload, provisionSolution, provisionEntities, addPageToSolution); `apps.js` list, search, named and unnamed creates
// (published, draft, with a description) and its usage; the six other ways into the create (app-create-family-routes.js); the four pcf
// command lines three ways each (help, no arguments, an unknown flag); and nine page command lines by both ways in (the scripts and the
// dispatcher), four of them killed after a write and run again.
//
// WHAT IS COMPARED, strictly and in order: the trace of the process and of every Node process it started (module loads, environment reads,
// file-system calls, clock reads, draws, timers, processes, the page child's requests and answers, exit), the requests handed to the
// transport in order, the exit, stdout and stderr byte for byte (cli-characterization's record), every file the run left in its run folder
// by content, and its config folder. The case folder and each tree are tokens (<ROOT>, <PLUGIN>, <TREE>); nothing else is renamed. Each side
// runs once with the same seed; a difference is confirmed by running the parent again (up to BASE_RUNS) and is reported only when the head's
// run equals none of the parent's.
//
// WHAT MAY DIFFER: only on the three unnamed `apps.js create` command lines (the one route that keeps a record): the record's own events and
// loads (helpers/app-create-ordered-comparison.js RECORD_FILES, RECORD_MODULES, movedLoads) and its folders under the config folder - and no
// record file, since each of these creates finishes. Everywhere else a record event, a record module loaded or a record folder is a
// difference like any other. One write is compared by its path alone: the real process id the runner appends to `detached-<n>.pids`
// for each detached child (the listing still compares how many).
//
// `control` runs a handful of scenarios with ONE deliberate change made to the head's run (an extra call, a changed body, a record
// event on a route that keeps none, a changed output, an extra clock read); each must be found, or the comparison proves nothing.
//
//   node app-create-family-comparison.js prepare <root> --base <commit>
//   node app-create-family-comparison.js diff <root> [--only <id,...>] [--out <file>]
//   node app-create-family-comparison.js control <root> [--out <file>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { REPO_ROOT } = require('./plugin-root.js');
const { firstTraceDifference } = require('./create-ordered-comparison.js');
const { runFolderNormaliser } = require('./run-folder.js');
const { RECORD_FILES, markRecordLoads, movedLoads, byThread, ended, isRecord } = require('./app-create-ordered-comparison.js');

const TRACE_PRELOAD = path.join(__dirname, 'create-ordered-trace-preload.js');
const ROUTES_CHILD = path.join(__dirname, 'app-create-family-routes.js');
const BASE_RUNS = 5;
// On a command line that keeps no record, these are the app record's own files: an event they cause is marked, and a marked event is a
// difference. (The page record's store modules are not listed: both trees keep it, and its events are compared as the run's.)
const APP_RECORD_FILES = ['/scripts/host/app-create-journal.js', '/scripts/host/app-create-record.js', '/scripts/host/app-create-ledger.js'];
const RECORD_FOLDERS = ['config/case-0/model-apps/', 'config/case-0/model-apps/app-create/'];

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 16);
const helpersOf = (side) => path.join(side, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers');
const pluginOf = (side) => path.join(side, 'plugins', 'model-apps');

// ---- the trees ---------------------------------------------------------------------------------------------------------------------------
function git(args, opts = {}) {
  const r = spawnSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function extract(ref, paths, into) {
  fs.mkdirSync(into, { recursive: true });
  const tar = path.join(path.dirname(into), `${path.basename(into)}-${sha(ref + paths.join())}.tar`);
  git(['archive', '-o', tar, ref, ...paths]);
  const r = spawnSync('tar', ['-xf', tar, '-C', into], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`tar: ${r.stderr}`);
  fs.rmSync(tar);
}
function prepare(root, base) {
  const head = git(['rev-parse', 'HEAD']);
  const baseSha = git(['rev-parse', base]);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  for (const [side, ref] of [['base', baseSha], ['head', head]]) {
    const dir = path.join(root, side);
    extract(ref, ['plugins/model-apps', 'plugins/pcf'], dir);
    extract(head, ['evals/model-apps'], dir);
    fs.mkdirSync(path.join(dir, 'family-tools'), { recursive: true });
    fs.copyFileSync(ROUTES_CHILD, path.join(dir, 'family-tools', path.basename(ROUTES_CHILD)));
  }
  fs.writeFileSync(path.join(root, 'sides.json'), JSON.stringify({ base: baseSha, head }));
}

// ---- the scenarios -----------------------------------------------------------------------------------------------------------------------
const ENV = 'https://contoso.crm.dynamics.com';
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const APPS_ORG = {
  pages: [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }],
  baseLanguage: 1033,
  roleId: '3a6f1c2e-5b4d-4e8f-9a7b-1c2d3e4f5a6b',
  settingDefinitions: [{ uniquename: 'HeaderAndNavigationRefresh', settingdefinitionid: '4b7e2d3f-6c5e-4f9a-8b8c-2d3e4f5a6b7c' }],
  draftRolesHidden: true,
};
const CREATE = ['create', '--env', ENV, '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', PAGE_A, '--page-id', PAGE_B];
const CATALOGS = ['genpage', 'genpageUpload', 'provisionSolution', 'provisionEntities', 'addPageToSolution'];

/** The scenarios, as the tree `side` defines them (a catalog's preload and setup name that tree's files). */
function scenarios(side) {
  const catalogs = require(path.join(helpersOf(side), 'cli-cases-env-writes.js'));
  const fakeApps = path.join(helpersOf(side), 'fake-apps-org-preload.js');
  const appsEnv = { FAKE_APPS_ORG: JSON.stringify(APPS_ORG) };
  const list = [];
  const caseOf = (family, def, record = false) => list.push({ id: `${family}/${def.script.split(/[\\/]/).pop()}/${def.id}`, family, kind: 'case', record, def });
  for (const family of CATALOGS) for (const def of catalogs[family]()) caseOf(family, def);
  const apps = (id, argv, record) => caseOf('apps', { script: 'apps.js', id, argv, preload: fakeApps, env: appsEnv }, record);
  apps('list', ['list', '--env', ENV]);
  apps('list-search', ['list', '--env', ENV, '--search', 'Metrics']);
  apps('named-publish', [...CREATE, '--publish', '--unique-name', 'account_metrics']);
  apps('named-draft', [...CREATE, '--unique-name', 'account_metrics']);
  apps('unnamed-publish', [...CREATE, '--publish'], true);
  apps('unnamed-draft', CREATE, true);
  apps('unnamed-description', [...CREATE, '--publish', '--description', 'Metrics for accounts'], true);
  apps('usage', ['create', '--env', ENV]);
  for (const route of ['exported-unnamed', 'exported-named', 'engine-unnamed', 'engine-named', 'hosted-unnamed', 'sdk-direct']) {
    caseOf('routes', { script: path.join('..', '..', '..', 'family-tools', path.basename(ROUTES_CHILD)), id: route, argv: [route], preload: fakeApps, env: appsEnv });
  }
  for (const script of ['pcf-push.js', 'pcf-upgrade.js', 'pcf-inventory.js', 'verify-pcf.js']) {
    for (const [id, argv] of [['help', ['--help']], ['no-args', []], ['bogus', ['--bogus', 'x']]]) {
      caseOf('pcf', { script: path.join('..', '..', 'pcf', 'scripts', script), id, argv, env: { POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' } });
    }
  }
  const PLACED = ['--env', ENV, '--app-id', '__APP__', '--code-file', 'page.tsx', '--prompt', 'Show accounts', '--agent-message', 'Here it is', '--name', 'Accounts', '--data-sources', 'account', '--add-to-sitemap', '--app-dir', 'app'];
  const UNPLACED = PLACED.filter((a) => a !== '--add-to-sitemap');
  const TURN = ['--turn-id', '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63'];
  for (const route of ['script', 'dispatch']) {
    const page = (id, steps) => list.push({ id: `page/${route}/${id}`, family: 'page', kind: 'page', record: false, route, steps });
    page('placed', [{ argv: PLACED }]);
    page('placed-draft', [{ argv: [...PLACED, '--draft'] }]);
    page('unplaced', [{ argv: UNPLACED }]);
    page('page-id-update', [{ argv: [...UNPLACED, '--page-id', '__EXISTING__'] }]);
    page('placed-page-id-refused', [{ argv: [...PLACED, '--page-id', '__EXISTING__'] }]);
    page('turn-id', [{ argv: [...PLACED, ...TURN] }]);
    page('turn-id-kill1-rerun', [{ argv: [...PLACED, ...TURN], killAfterWrite: 1 }, { argv: [...PLACED, ...TURN] }]);
    page('turn-id-kill2-rerun', [{ argv: [...PLACED, ...TURN], killAfterWrite: 2 }, { argv: [...PLACED, ...TURN] }]);
    page('unplaced-kill1-rerun', [{ argv: UNPLACED, killAfterWrite: 1 }, { argv: UNPLACED }]);
  }
  return list;
}

// The 145 by name, as the earlier comparison of these trees named them (in its order; only the route child's file name is new, and a pcf
// script is named without its folder). `diff` refuses a scenario list that is not exactly this, name for name: a catalog case added,
// dropped or renamed since must be reconciled here, not counted.
const under = (prefix, names) => names.map((name) => `${prefix}/${name}`);
const MANIFEST = [
  ...under('genpage/genpage.js/contract', ['no-args', 'help', 'unknown-command', 'list-without-env', 'list-env-without-value', 'list-bad-env',
    'list-unknown-flag', 'list-bad-app-id', 'download-without-output-directory', 'download-bad-page-id', 'types-without-data-sources',
    'types-bad-detail', 'add-to-app-without-app-id', 'add-to-app-draft-with-value', 'delete-without-page-id', 'prepare-without-file', 'list-no-az']),
  ...under('genpage/genpage.js/fake', ['list', 'list-in-app', 'list-in-app-unpublished', 'download', 'download-missing-page', 'types',
    'types-unknown-table', 'add-to-app', 'add-to-app-draft', 'add-to-app-retitle', 'add-to-app-publish-fails', 'remove-from-app-last-page',
    'remove-from-app', 'delete-in-app', 'delete-unconfirmed', 'delete', 'prepare-compiler-refresh-differs', 'prepare-compiler-refresh',
    'list-refused-401', 'list-refused-403', 'list-refused-404', 'list-refused-429', 'list-refused-500']),
  ...under('genpageUpload/genpage-upload.js/contract', ['no-args', 'help', 'unknown-flag', 'env-without-value', 'bad-env', 'without-code-file',
    'without-prompt-file', 'without-agent-message-file', 'missing-code-file', 'name-and-name-file', 'page-id-without-app-id', 'bad-page-id',
    'bad-app-id', 'data-sources-and-clear', 'draft-with-value', 'no-az']),
  ...under('genpageUpload/genpage-upload.js/fake', ['create', 'update', 'update-not-in-app', 'refused-403']),
  ...under('provisionSolution/provision-solution.js/contract', ['no-args', 'help', 'without-friendly-name', 'unknown-flag', 'version-without-value',
    'bad-env', 'bad-unique-name', 'bad-version', 'no-az']),
  ...under('provisionSolution/provision-solution.js/fake', ['401', '404']),
  ...under('provisionEntities/provision-entities.js/contract', ['no-args', 'help', 'without-input', 'without-env', 'unknown-flag',
    'input-without-value', 'apply-with-value', 'bad-env', 'bad-language-code', 'missing-input', 'unparseable-input', 'bom-input', 'no-az',
    'apply-no-az']),
  ...under('provisionEntities/provision-entities.js/fake', ['401', '404']),
  ...under('addPageToSolution/add-page-to-solution.js/contract', ['no-args', 'help', 'without-solution', 'unknown-flag', 'page-ids-without-value',
    'bad-env', 'bad-app-id', 'bad-page-id', 'nothing-to-add', 'no-az']),
  ...under('addPageToSolution/add-page-to-solution.js/fake', ['401', '404', '429', 'no-answer']),
  ...under('apps/apps.js', ['list', 'list-search', 'named-publish', 'named-draft', 'unnamed-publish', 'unnamed-draft', 'unnamed-description',
    'usage']),
  ...under('routes/app-create-family-routes.js', ['exported-unnamed', 'exported-named', 'engine-unnamed', 'engine-named', 'hosted-unnamed',
    'sdk-direct']),
  ...under('pcf/pcf-push.js', ['help', 'no-args', 'bogus']),
  ...under('pcf/pcf-upgrade.js', ['help', 'no-args', 'bogus']),
  ...under('pcf/pcf-inventory.js', ['help', 'no-args', 'bogus']),
  ...under('pcf/verify-pcf.js', ['help', 'no-args', 'bogus']),
  ...under('page/script', ['placed', 'placed-draft', 'unplaced', 'page-id-update', 'placed-page-id-refused', 'turn-id', 'turn-id-kill1-rerun',
    'turn-id-kill2-rerun', 'unplaced-kill1-rerun']),
  ...under('page/dispatch', ['placed', 'placed-draft', 'unplaced', 'page-id-update', 'placed-page-id-refused', 'turn-id', 'turn-id-kill1-rerun',
    'turn-id-kill2-rerun', 'unplaced-kill1-rerun']),
];

// ---- one run -----------------------------------------------------------------------------------------------------------------------------
const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

function traceEnv(scenario, sideDir, caseRoot, trace, n) {
  return {
    ORDERED_TRACE: trace,
    ORDERED_TRACE_SEED: `family:${scenario.id}:${n}`,
    ORDERED_TRACE_ROOTS: JSON.stringify([['<PLUGIN>', pluginOf(sideDir)], ['<TREE>', sideDir], ['<ROOT>', caseRoot]]),
    ORDERED_TRACE_ATTRIBUTE: JSON.stringify(scenario.record ? RECORD_FILES : APP_RECORD_FILES),
  };
}

// Two files hold what the traced processes cannot fix: the detached-children list (real process ids) and nothing else - the telemetry
// sender runs under the trace, so its clock and ids are the run's. The list is compared by its length.
function listTree(dir, rel = '') {
  const out = [];
  let names;
  try { names = fs.readdirSync(path.join(dir, rel)).sort(); } catch { return out; }
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name;
    const abs = path.join(dir, r);
    if (fs.lstatSync(abs).isDirectory()) { out.push(`${r}/`); out.push(...listTree(dir, r)); continue; }
    const bytes = fs.readFileSync(abs);
    out.push(/(^|\/)detached-\d+\.pids$/.test(r) ? `${r} pids:${bytes.toString('utf8').split(/\r?\n/).filter(Boolean).length}` : `${r} ${sha(bytes)}:${bytes.length}`);
  }
  return out;
}

function childTraces(harness, base) {
  const children = {};
  for (const name of fs.readdirSync(harness).sort()) {
    const m = new RegExp(`^${base.replace(/\./g, '\\.')}\\.((?:run|record)-\\d+)$`).exec(name);
    if (m) children[m[1]] = readLines(path.join(harness, name));
  }
  return children;
}

async function waitFor(pidFile) {
  const pids = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : [];
  const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (const deadline = Date.now() + 30000; pids.some(alive) && Date.now() < deadline;) await new Promise((r) => setTimeout(r, 50));
  return pids.filter(alive).length;
}

async function runCaseScenario(scenario, sideDir, caseRoot) {
  const { runCases } = require(path.join(helpersOf(sideDir), 'cli-characterization.js'));
  const harness = path.join(caseRoot, 'harness');
  const work = path.join(caseRoot, 'cases');
  fs.mkdirSync(harness, { recursive: true });
  const trace = path.join(harness, 'trace.jsonl');
  const requests = path.join(harness, 'requests.json');
  const def = scenario.def;
  const wrapped = {
    ...def,
    preload: path.join(helpersOf(sideDir), 'write-request-recorder-preload.js'),
    env: (ctx) => ({
      ...(typeof def.env === 'function' ? def.env(ctx) : (def.env || {})),
      NODE_OPTIONS: `--require ${TRACE_PRELOAD}`,
      ...traceEnv(scenario, sideDir, caseRoot, trace, 1),
      WRITE_PIN_INNER_PRELOAD: def.preload || '',
      WRITE_PIN_REQUEST_LOG: requests,
    }),
  };
  const out = await runCases(work, [wrapped]);
  const outlived = await waitFor(`${trace}.pids`);
  return {
    result: out[def.script][def.id],
    requests: readJson(requests),
    events: readLines(trace),
    children: childTraces(harness, 'trace.jsonl'),
    outlived,
    files: listTree(work),
  };
}

function spawnNode(args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out = { stdout: [], stderr: [] };
    child.stdout.on('data', (d) => out.stdout.push(d));
    child.stderr.on('data', (d) => out.stderr.push(d));
    const timer = setTimeout(() => child.kill(), 120000);
    child.on('error', reject);
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout: Buffer.concat(out.stdout).toString('latin1'), stderr: Buffer.concat(out.stderr).toString('latin1') }); });
  });
}

// A page command line (or two, the second over what the first left) by helpers/page-upload-rerun-child.js, over the fake page tables and
// one app: the steps are chained by the pages the first left.
async function runPageScenario(scenario, sideDir, caseRoot) {
  const helpers = helpersOf(sideDir);
  const { APP_ID, APP_EXISTING_PAGE_ID } = require(path.join(helpers, 'fake-genpage-server.js'));
  const SEEDED = [
    { id: APP_EXISTING_PAGE_ID, name: 'Existing', config: { dataSources: ['account'], model: '' }, prompt: 'In the app' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Contacts', config: { dataSources: ['account'], model: '' }, prompt: 'Another' },
  ];
  const source = fs.readFileSync(path.join(pluginOf(sideDir), 'samples', '1-account-grid.tsx'), 'utf8').replace(/\r\n/g, '\n');
  const harness = path.join(caseRoot, 'harness');
  const cwd = path.join(caseRoot, 'work');
  const config = path.join(caseRoot, 'config');
  const tmp = path.join(caseRoot, 'tmp');
  for (const d of [harness, path.join(cwd, 'app'), config, tmp]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'page.tsx'), source);
  let pages = SEEDED;
  const steps = [];
  const events = [];
  const children = {};
  let outlived = 0;
  for (const [i, step] of scenario.steps.entries()) {
    const casefile = path.join(harness, `step-${i}.case.json`);
    const stepLog = path.join(harness, `step-${i}.log.json`);
    const trace = path.join(harness, `trace-${i}.jsonl`);
    const argv = step.argv.map((a) => (a === '__APP__' ? APP_ID : a === '__EXISTING__' ? APP_EXISTING_PAGE_ID : a));
    fs.writeFileSync(casefile, JSON.stringify({ route: scenario.route, argv, world: { pages, app: true }, killAfterWrite: step.killAfterWrite }));
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^(GENPAGE_ENABLE_|POWER_PLATFORM_SKILLS_|FAKE_|WRITE_PIN_|ORDERED_TRACE|APP_RERUN_|APP_ORDERED_|COPILOT_|CLAUDE|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
    Object.assign(env, {
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
      POWER_PLATFORM_SKILLS_CONFIG_DIR: config, TMP: tmp, TEMP: tmp, TMPDIR: tmp,
      ...traceEnv(scenario, sideDir, caseRoot, trace, i + 1),
    });
    const r = await spawnNode(['--require', TRACE_PRELOAD, path.join(helpers, 'page-upload-rerun-child.js'), casefile, stepLog], { cwd, env });
    outlived += await waitFor(`${trace}.pids`);
    const recorded = readJson(stepLog);
    if (recorded) {
      pages = [...SEEDED, ...recorded.pages.filter((p) => !SEEDED.some((s) => s.id === p.id))].map((p) => SEEDED.find((s) => s.id === p.id)
        || { id: p.id, name: p.name, config: { dataSources: ['account'], model: '' }, prompt: 'Show accounts' });
    }
    steps.push({ exit: r.signal ? `signal ${r.signal}` : r.code, stdout: r.stdout, stderr: r.stderr, log: recorded });
    events.push(...readLines(trace).map((e) => [e[0], e[1] === 0 ? `step-${i}` : `step-${i}/${e[1]}`, ...e.slice(2)]));
    for (const [name, list] of Object.entries(childTraces(harness, `trace-${i}.jsonl`))) children[`step-${i}/${name}`] = list;
  }
  return { result: steps, requests: null, events, children, outlived, files: [...listTree(cwd).map((f) => `work/${f}`), ...listTree(config).map((f) => `config/${f}`)], steps: scenario.steps.length };
}

async function runOne(root, sideName, scenario, rep) {
  const sideDir = path.join(root, sideName);
  // The side's own scenario object: its catalog's preload and setup name the files of the tree it was loaded from.
  const own = scenarios(sideDir).find((s) => s.id === scenario.id);
  // ONE case folder for every run, emptied first: a command line that looks above its folder (pcf-upgrade.js walks up for a project file)
  // then reads the same folders on both trees.
  const caseRoot = path.join(root, 'run');
  fs.rmSync(caseRoot, { recursive: true, force: true, maxRetries: 5 });
  fs.mkdirSync(caseRoot, { recursive: true });
  const run = own.kind === 'case' ? await runCaseScenario(own, sideDir, caseRoot) : await runPageScenario(own, sideDir, caseRoot);
  const replacers = [['<PLUGIN>', pluginOf(sideDir)], ['<TREE>', sideDir], ['<ROOT>', caseRoot]].map(([token, dir]) => runFolderNormaliser(dir, token));
  const tokenise = (text) => replacers.reduce((t, r) => r(t), String(text)).replace(/<[A-Z]+>(?:\\\\|\\|\/|[\w.@$ -])*/g, (p) => p.replace(/\\\\|\\/g, '/'));
  // Each string as it is (not the JSON text: a token's path ends where an escaped quote begins, `<RUN>/out/\"`).
  const deep = (v) => (typeof v === 'string' ? tokenise(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [tokenise(k), deep(x)])) : v);
  const plain = deep({ result: run.result, requests: run.requests, files: run.files });
  // The runner's helpers/detached-children.js appends the REAL process id of each detached child (the telemetry sender) to
  // `detached-<n>.pids`; the trace fixes the run's own id, not a child's. That one write is compared by its path alone:
  //   [0,"fs","appendFileSync","<ROOT>/cases/config/detached-0.pids",6,"7e575174e2127e01","ok"]
  const pidless = (e) => (e[2] === 'fs' && /\/detached-\d+\.pids$/.test(String(e[4])) && typeof e[5] === 'number' ? [...e.slice(0, 5), '<pid>', '<pid>', ...e.slice(7)] : e);
  // A step's main thread is named by its step (page scenarios); a single process's is thread 0.
  const events = (own.kind === 'case' ? markRecordLoads(run.events) : run.events).map(pidless);
  return { ...plain, events, children: run.children, outlived: run.outlived };
}

// ---- the comparison ----------------------------------------------------------------------------------------------------------------------
const threadsOf = (events) => (events.length && typeof events[0][1] === 'string'
  ? events.reduce((m, e) => m.set(e[1], [...(m.get(e[1]) || []), e]), new Map())
  : byThread(events));

/** Every difference between a parent run and a head run of `scenario`: [] when they are the same. */
function differences(scenario, base, head) {
  const out = [];
  for (const [name, run] of [['base', base], ['head', head]]) {
    for (const [thread, events] of threadsOf(run.events)) if (/^(main|step-\d+)$/.test(thread) && !ended(events.map((e) => [e[0], 0, ...e.slice(2)]))) out.push({ section: 'incomplete', run: name, thread, why: 'the trace does not reach the end of the run' });
    if (!run.events.length) out.push({ section: 'incomplete', run: name, why: 'no trace' });
    if (run.outlived) out.push({ section: 'incomplete', run: name, why: `${run.outlived} process(es) it started did not end` });
    for (const [child, events] of Object.entries(run.children)) if (!ended(events)) out.push({ section: 'incomplete', run: name, process: child, why: 'a started process\'s trace does not end' });
  }
  if (out.length) return out;
  const allowRecord = scenario.record;
  const bt = threadsOf(base.events);
  const ht = threadsOf(head.events);
  if (allowRecord) bt.set('main', movedLoads(bt.get('main') || [], ht.get('main') || []));
  for (const thread of new Set([...bt.keys(), ...ht.keys()])) {
    const d = firstTraceDifference(bt.get(thread) || [], ht.get(thread) || [], allowRecord, thread);
    if (d) out.push(d);
  }
  for (const name of new Set([...Object.keys(base.children), ...Object.keys(head.children)])) {
    const d = firstTraceDifference(base.children[name] || [], head.children[name] || [], false, name);
    if (d) out.push(d);
  }
  if (JSON.stringify(base.result) !== JSON.stringify(head.result)) out.push({ section: 'result', base: base.result, head: head.result });
  if (JSON.stringify(base.requests) !== JSON.stringify(head.requests)) out.push({ section: 'requests', base: base.requests, head: head.requests });
  const baseFiles = new Set(base.files);
  const missing = base.files.filter((f) => !head.files.includes(f));
  const extra = head.files.filter((f) => !baseFiles.has(f) && !(allowRecord && RECORD_FOLDERS.includes(f)));
  if (missing.length || extra.length) out.push({ section: 'files', missing, extra });
  return out;
}

const keyOf = (run) => sha(JSON.stringify(run));

async function compare(root, scenario, sides = { base: 'base', head: 'head' }) {
  const head = await runOne(root, sides.head, scenario, 0);
  const bases = [await runOne(root, sides.base, scenario, 0)];
  let diffs = differences(scenario, bases[0], head);
  // A run of the parent may itself vary (asynchronous work the thread pool completes in its own order): the head must equal one of its runs.
  while (diffs.length && bases.length < BASE_RUNS) {
    bases.push(await runOne(root, sides.base, scenario, bases.length));
    const d = differences(scenario, bases[bases.length - 1], head);
    if (!d.length) diffs = d;
  }
  const variants = new Set(bases.map((b) => keyOf({ ...b, children: Object.keys(b.children) }))).size;
  return {
    id: scenario.id,
    family: scenario.family,
    record: scenario.record,
    differences: diffs,
    events: head.events.length,
    childProcesses: Object.keys(head.children).length,
    requests: Array.isArray(head.requests) ? head.requests.length : head.events.filter((e) => e[2] === 'dispatch').length,
    recordEvents: head.events.filter(isRecord).length,
    baseRuns: bases.length,
    baseVariants: variants,
    // What the head answered, for the reader: the exit and the first of stdout (a page scenario: each step's).
    answered: Array.isArray(head.result) ? head.result.map((s) => ({ exit: s.exit, stdout: String(s.stdout).slice(0, 160) })) : { exit: head.result.exit, stdout: (typeof head.result.stdout === 'string' ? head.result.stdout : JSON.stringify(head.result.stdout)).slice(0, 160) },
  };
}

// The comparison's own controls: a copy of the head tree with one deliberate change each, which the comparison must find, as a
// difference, in the scenario named - each at another layer (a file call, a request body, record events on a route that keeps none,
// output, a clock read in a page command line).
const CONTROLS = [
  { name: 'extra-file-call', file: 'plugins/model-apps/engine/features/app/app-create.js', from: '    await sdk.initWorkspace();\n', to: '    await sdk.initWorkspace();\n    require(\'node:fs\').existsSync(__filename);\n', scenario: 'apps/apps.js/named-publish' },
  { name: 'changed-body', file: 'plugins/model-apps/engine/features/app/app-create.js', from: "    description: description || '',", to: "    description: description || ' ',", scenario: 'apps/apps.js/named-draft' },
  { name: 'record-every-route', file: 'plugins/model-apps/scripts/apps.js', from: 'require.main === module && !httpClient', to: '!httpClient', scenario: 'routes/app-create-family-routes.js/exported-unnamed' },
  { name: 'changed-output', file: 'plugins/pcf/scripts/pcf-push.js', from: 'const USAGE = `Usage:', to: 'const USAGE = `Usage :', scenario: 'pcf/pcf-push.js/help' },
  { name: 'extra-clock-read', file: 'plugins/model-apps/scripts/genpage-upload.js', from: 'async function main(argv = process.argv.slice(2), deps = {}) {\n', to: 'async function main(argv = process.argv.slice(2), deps = {}) {\n  Date.now();\n', scenario: 'page/script/placed' },
];
async function control(root, list) {
  const rows = [];
  for (const c of CONTROLS) {
    const side = `control-${c.name}`;
    const dir = path.join(root, side);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    fs.cpSync(path.join(root, 'head'), dir, { recursive: true });
    const file = path.join(dir, ...c.file.split('/'));
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (!text.includes(c.from)) throw new Error(`control ${c.name}: its anchor is not in ${c.file}`);
    fs.writeFileSync(file, text.replace(c.from, c.to));
    const row = await compare(root, list.find((s) => s.id === c.scenario), { base: 'head', head: side });
    rows.push({ control: c.name, scenario: c.scenario, found: row.differences.length > 0, first: row.differences[0] });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  return rows;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : undefined; };
  const root = args[1] && path.resolve(args[1]);
  if (args[0] === 'prepare' && root && opt('--base')) {
    prepare(root, opt('--base'));
    process.stdout.write(`${fs.readFileSync(path.join(root, 'sides.json'), 'utf8')}\n`);
  } else if (args[0] === 'diff' && root) {
    const sides = readJson(path.join(root, 'sides.json'));
    const list = scenarios(path.join(root, 'head'));
    const ids = list.map((s) => s.id);
    if (MANIFEST.length !== 145 || JSON.stringify(ids) !== JSON.stringify(MANIFEST)) {
      process.stderr.write(`the scenario list is not the 145: missing ${JSON.stringify(MANIFEST.filter((id) => !ids.includes(id)))}, extra ${JSON.stringify(ids.filter((id) => !MANIFEST.includes(id)))}\n`);
      process.exit(2);
    }
    const only = opt('--only') ? opt('--only').split(',') : null;
    (async () => {
      const rows = [];
      for (const scenario of list) {
        if (only && !only.some((o) => scenario.id === o || scenario.id.startsWith(`${o}/`))) continue;
        const row = await compare(root, scenario);
        rows.push(row);
        process.stdout.write(`${row.differences.length ? 'DIFF' : 'same'} ${row.id}${row.record ? ' (record)' : ''} events=${row.events} children=${row.childProcesses} requests=${row.requests} record-events=${row.recordEvents} base-runs=${row.baseRuns} answered=${JSON.stringify(row.answered)}\n`);
        if (row.differences.length) process.stdout.write(`${JSON.stringify(row.differences, null, 1).slice(0, 6000)}\n`);
      }
      const report = { base: sides.base, head: sides.head, node: process.version, platform: process.platform, manifest: list.map((s) => s.id), rows };
      if (opt('--out')) fs.writeFileSync(opt('--out'), `${JSON.stringify(report, null, 1)}\n`);
      const failing = rows.filter((r) => r.differences.length);
      process.stdout.write(`\n${rows.length - failing.length}/${rows.length} scenarios the same${only ? ' (a chosen subset)' : ''}\n`);
      process.exit(failing.length ? 1 : 0);
    })();
  } else if (args[0] === 'control' && root) {
    (async () => {
      const rows = await control(root, scenarios(path.join(root, 'head')));
      for (const r of rows) process.stdout.write(`${r.found ? 'FOUND' : 'MISSED'} ${r.control} in ${r.scenario}: ${JSON.stringify(r.first || null).slice(0, 600)}\n`);
      if (opt('--out')) fs.writeFileSync(opt('--out'), `${JSON.stringify(rows, null, 1)}\n`);
      process.exit(rows.every((r) => r.found) ? 0 : 1);
    })();
  } else {
    process.stderr.write('usage: node app-create-family-comparison.js prepare <root> --base <commit> | diff <root> [--only <id,...>] [--out <file>] | control <root> [--out <file>]\n');
    process.exit(2);
  }
}

module.exports = { scenarios, differences, MANIFEST, APP_RECORD_FILES };
