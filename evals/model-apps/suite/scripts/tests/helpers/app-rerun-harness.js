'use strict';
// The machine and environment the unnamed `apps.js create` rerun tests share (app-rerun-cli.test.js, app-rerun-histories.test.js). Each run is
// the REAL script in its own process, over a fake environment the runs of one machine share (helpers/app-rerun-preload.js): what one run
// applied is replayed into the next run's fake, as a rerun meets what the first run left. APP_RERUN_PLUGIN_ROOT names the plugin tree the
// runs use (this checkout's by default), so the same cases can be run against an earlier commit's tree.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PLUGIN_ROOT: HERE } = require('./plugin-root.js');
const { makeTempDir } = require('./temp-dirs.js');
const { ROLE, SETTING } = require('./app-rerun-preload.js');

const PLUGIN_ROOT = process.env.APP_RERUN_PLUGIN_ROOT || HERE;
const PRELOAD = path.join(__dirname, 'app-rerun-preload.js');
const APPS = path.join(PLUGIN_ROOT, 'scripts', 'apps.js');

const ENV = 'https://contoso.crm.dynamics.com';
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const SOLUTION_ID = '5c8f3e4a-7d6f-4a0b-9c9d-3e4f5a6b7c8d';
// The Default solution's id is the same in every environment.
const DEFAULT_SOLUTION_ID = 'fd140aaf-4df4-11dd-bd17-0019b9312238';
const VIEW_ACCOUNT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const VIEW_CONTACT = 'aaaaaaaa-0000-4000-8000-0000000000a2';
const NAME = 'Account Metrics';
const PAGE_TYPE = 10372;
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const UNRESOLVED = 'APP_CREATE_UNRESOLVED';
const GUIDANCE = 'Check the environment before clearing this record.';

/** The command line of a create: `pages` page ids, a draft unless `publish`, in `solution`. */
function createArgs({ pages = 2, publish = true, solution = 'ContosoCore', name = NAME, extra = [] } = {}) {
  return ['create', '--env', ENV, '--name', name, '--solution', solution, ...[PAGE_A, PAGE_B].slice(0, pages).flatMap((id) => ['--page-id', id]), ...(publish ? ['--publish'] : []), ...extra];
}

/** A machine: a folder, its config folder (where records are kept), and the journal of what its environment holds. */
function machine(org = {}, { views = false } = {}) {
  const dir = makeTempDir('arb-');
  return {
    dir,
    config: path.join(dir, 'config'),
    journal: path.join(dir, 'environment.jsonl'),
    runs: 0,
    org: {
      pages: views
        ? [{ id: PAGE_A, name: 'Overview', dataSources: ['account', 'contact'] }, { id: PAGE_B, name: 'Details', dataSources: ['contact'] }]
        : [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }],
      ...(views ? { views: [{ savedqueryid: VIEW_ACCOUNT, table: 'account' }, { savedqueryid: VIEW_CONTACT, table: 'contact' }] } : {}),
      baseLanguage: 1033,
      draftRolesHidden: true,
      solutions: [{ solutionid: SOLUTION_ID, uniquename: 'ContosoCore', friendlyname: 'Contoso Core', ismanaged: false },
        { solutionid: DEFAULT_SOLUTION_ID, uniquename: 'Default', friendlyname: 'Default Solution', ismanaged: false }],
      ...org,
    },
  };
}

const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const recordsDir = (m) => path.join(m.config, 'model-apps', 'app-create');
// The records only: on Windows and macOS a run also holds a `.lock` beside its record while it runs.
const records = (m) => (fs.existsSync(recordsDir(m)) ? fs.readdirSync(recordsDir(m)).filter((n) => n.endsWith('.json')).sort() : []);
const recordFile = (m) => {
  const kept = records(m);
  assert.equal(kept.length, 1, `the machine holds one record: ${JSON.stringify(kept)}`);
  return path.join(recordsDir(m), kept[0]);
};

/** A copy of a machine - its folder, its records and its environment - to run one of several reruns from the same point. */
function cloneMachine(m) {
  const dir = makeTempDir('arb-');
  fs.cpSync(m.dir, dir, { recursive: true });
  return { ...m, dir, config: path.join(dir, 'config'), journal: path.join(dir, 'environment.jsonl'), org: { ...m.org } };
}

// `METHOD /resource` of a request, each id `#` and the query dropped.
const labelOf = (req) => `${req.method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d/, '').replace(GUID, '#')}`;

/**
 * One run of the real script. `faults` are helpers/app-rerun-preload.js rules; `org` replaces machine options for this run only;
 * `killAtRetire` kills the run as it removes its record.
 */
function run(m, args, { faults = [], org, killAtRetire = false } = {}) {
  m.runs += 1;
  const n = m.runs;
  const cwd = path.join(m.dir, `run-${n}`);
  const tmp = path.join(m.dir, `tmp-${n}`);
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  const out = (name) => path.join(m.dir, `run-${n}.${name}`);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(APP_RERUN_(?!PLUGIN_ROOT)|FAKE_|WRITE_PIN_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
  Object.assign(env, {
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: m.config,
    TMP: tmp, TEMP: tmp, TMPDIR: tmp,
    APP_RERUN_PLUGIN_ROOT: PLUGIN_ROOT,
    APP_RERUN_ORG: JSON.stringify(org || m.org),
    APP_RERUN_FAULTS: JSON.stringify(faults),
    APP_RERUN_JOURNAL: m.journal,
    APP_RERUN_ATTEMPTS: out('attempts.jsonl'),
    APP_RERUN_STATE: out('state.json'),
    ...(killAtRetire ? { APP_RERUN_KILL_AT_RETIRE: '1' } : {}),
  });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', PRELOAD, APPS, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill(), 90000);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let result = null;
      try { result = JSON.parse(stdout.trim().split('\n').pop()); } catch { /* a killed run prints nothing */ }
      const attempts = lines(out('attempts.jsonl'));
      resolve({ code, signal, killed: signal === 'SIGKILL' || (code === null && !result) || (process.platform === 'win32' && code === 1 && !stdout), stdout, stderr, result, attempts,
        writes: attempts.filter((r) => r.method !== 'GET').map(labelOf), state: readJson(out('state.json')) });
    });
  });
}

// The environment's writes from every run, by `METHOD /resource`.
const applied = (m) => lines(m.journal).map(labelOf);
const appPosts = (m) => lines(m.journal).filter((r) => r.method === 'POST' && /\/appmodules$/.test(new URL(r.url).pathname)).map((r) => JSON.parse(r.body));

/**
 * One app of this name in the environment, finished: its navigation made and linked, its views linked, the System Administrator role, the
 * header setting, the app, the navigation and each page in the solution once each, and published when asked.
 */
function assertOneFinishedApp(state, { publish = true, solution = true, pages = 2, views = [], name = NAME, absent = [] } = {}) {
  const apps = state.apps.filter((app) => app.name === name);
  assert.equal(apps.length, 1, `one app of this name: ${JSON.stringify(state.apps.map((a) => [a.appmoduleid, a.uniquename]))}`);
  const [app] = apps;
  const appId = app.appmoduleid.toLowerCase();
  assert.equal(state.sitemaps.length, 1, 'one navigation');
  const sitemapId = state.sitemaps[0].sitemapid.toLowerCase();
  const links = state.appComponents.filter((c) => c._appmoduleidunique_value === app.appmoduleidunique);
  assert.deepEqual(links.filter((c) => c.componenttype === 62).map((c) => c.objectid), [sitemapId], 'the navigation linked once');
  assert.deepEqual(links.filter((c) => c.componenttype === 26).map((c) => c.objectid).sort(), [...views].sort(), 'each view linked once');
  assert.deepEqual(state.appRoles.filter((l) => l.appmoduleid === appId).map((l) => l.roleid), absent.includes('role') ? [] : [ROLE], 'the role associated once, or not at all when it could not be');
  assert.deepEqual(state.appSettings.filter((s) => s.parentappmoduleid === appId).map((s) => [s.settingdefinitionid, s.value]), absent.includes('setting') ? [] : [[SETTING, '2']], 'the header setting written once, or not at all when it could not be');
  const members = state.components.map((c) => `${c.type} ${c.objectid}`);
  const pageMembers = [PAGE_A, PAGE_B].slice(0, pages).map((id) => `${PAGE_TYPE} ${id}`);
  assert.deepEqual(members, solution ? [`80 ${appId}`, `62 ${sitemapId}`, ...pageMembers] : [], 'each member added once, in order');
  assert.equal(app.componentstate, publish ? 0 : 1, publish ? 'published' : 'left a draft, as asked');
  assert.equal(state.publishes.filter((id) => id === appId).length, publish ? 1 : 0, 'published once when asked');
  assert.deepEqual(state.unexpected, [], 'the fake was asked nothing it does not answer');
  return { app, appId, sitemapId };
}

/** A run that could not prove what its record names: exit 1, the record kept and named by path, and `writes` the only writes it sent. */
function assertUnresolved(m, r, what, { writes = [] } = {}) {
  assert.deepEqual(r.writes, writes, `${what}: ${writes.length ? 'only these were sent' : 'nothing was sent'}`);
  const file = recordFile(m);
  assert.equal(r.code, 1, `${what}: ${r.stdout}${r.stderr}`);
  assert.equal(r.result && r.result.ok, false, `${what}: ${r.stdout}`);
  assert.equal(r.result.code, UNRESOLVED, `${what}: ${r.stdout}`);
  assert.equal(r.result.record, file, `${what}: the record, by its path`);
  assert.ok(r.result.error.includes(file), `${what}: the message names the record: ${r.result.error}`);
  assert.ok(r.result.error.includes(GUIDANCE), `${what}: the message says what to check: ${r.result.error}`);
}

module.exports = {
  PLUGIN_ROOT, ENV, PAGE_A, PAGE_B, ROLE, SETTING, SOLUTION_ID, DEFAULT_SOLUTION_ID, VIEW_ACCOUNT, VIEW_CONTACT, NAME, PAGE_TYPE, UNRESOLVED, GUIDANCE,
  createArgs, machine, cloneMachine, run, lines, readJson, recordsDir, records, recordFile, labelOf, applied, appPosts, assertOneFinishedApp, assertUnresolved,
};
