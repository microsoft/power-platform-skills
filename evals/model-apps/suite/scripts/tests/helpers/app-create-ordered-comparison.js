'use strict';
// The unnamed `apps.js create` held to its parent revision run by run and event by event: the app half of the ordered comparison, built
// around the SAME comparison infrastructure as the page half (helpers/create-ordered-comparison.js firstTraceDifference, over
// helpers/create-ordered-trace-preload.js), which it does not change. Each scenario is one command line, run as a fresh process on each tree
// in the SAME case folder with the same fake environment, clock, ids and process id, under ONE fault layer for both trees
// (helpers/app-create-ordered-preload.js over helpers/app-rerun-preload.js): the injected answer is the same bytes on both, and is checked.
//
// WHAT IS COMPARED, strictly and in order: the trace (every module load, environment read, process-id read, file-system call, clock read,
// draw, wait, process started, request dispatched - method, URL, the caller's headers, the body - and its answer), stdout and stderr byte for
// byte, the exit, every file the run left in its case folder (work, config, temp) by content, the writes the fake environment applied, in
// order, and the environment it holds afterwards.
//
// WHAT MAY DIFFER, and nothing else. The case folder and each plugin tree are written as tokens (<ROOT>, <PLUGIN>); nothing found in text is
// renamed. Then, on every scenario (each is an unnamed create from the command line, the one route that keeps a record):
//   - the record's own events: what helpers/create-ordered-trace-preload.js marks for the record's file modules (RECORD_FILES), and the loads
//     of the modules the record brings (RECORD_MODULES) and of what they load first - a module the record loads first is not loaded again
//     where the parent loads it (firstTraceDifference's own rule);
//   - the record's own files: exactly the folders config/model-apps/ and config/model-apps/app-create/ and, where the run's outcome keeps
//     its record (EXPECT), exactly one `<64 hex>.json` there - never another file, never one elsewhere.
// And on a scenario EXPECT names an approved stop (an uncertain role or setting write, which the parent went past; a malformed successful
// lookup, which the parent went past with a warning: the head stops there, keeps its record and names it), only:
//   - the downstream requests that the stop omits: the trace is compared strictly up to and including the answer of the last request before
//     the parent's next write; after it the head sends only the parent's own reaction to a failed write there (refs), and the parent's
//     requests from that write on are listed by name and must be exactly a reference's - its healthy run's after the same point, or its run
//     with the same lookup failing outright (EXPECT `omit`);
//   - the output, which must be exactly the head's unresolved answer (APP_CREATE_UNRESOLVED, the record's path, the guidance), and exit 1;
//     stderr up to the stop is the parent's;
//   - the environment's writes: the head's must be exactly the parent's, cut where the omitted requests begin.
// Initial requests, already completed work and every other file effect must still match. A run whose trace does not end, a process that
// outlives its run, and a scenario that is missing are differences too.
//
//   node app-create-ordered-comparison.js diff --base <commit> [--head <commit>] [--only <id,...>] [--out <file>]
//     every scenario on both trees, one process at a time; exit 1 on any difference, every difference printed.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { firstTraceDifference } = require('./create-ordered-comparison.js');
const { runFolderNormaliser } = require('./run-folder.js');
const { ROLE, SETTING } = require('./app-rerun-preload.js');

const TRACE_PRELOAD = path.join(__dirname, 'create-ordered-trace-preload.js');
const APP_PRELOAD = path.join(__dirname, 'app-create-ordered-preload.js');

// The record's file work: an event a frame of these causes is the record's (the preload's stack attribution). Not the record's wrappers
// (app-create-record.js) or its ledger: the run's own draws, clock reads and requests pass through those, and must stay the run's.
const RECORD_FILES = ['/scripts/host/app-create-journal.js', '/scripts/host/create-intent-store.js', '/scripts/host/private-folder.js', '/scripts/host/private-file-parts.js'];
// The modules the record brings: their loads, and the loads they make first, are the record's.
const RECORD_MODULES = [
  'scripts/host/app-create-record.js', 'scripts/host/app-create-ledger.js', 'scripts/host/app-create-journal.js',
  'engine/features/app/create-canonical.js', 'engine/features/app/create-contract.js', 'engine/features/app/create-observe.js',
  'engine/features/app/create-reconcile.js', 'engine/features/app/create-resume.js', 'engine/features/app/create-sitemap-xml.js',
].map((m) => `<PLUGIN>/${m}`);
const RECORD_NAME = /^config\/model-apps\/app-create\/[0-9a-f]{64}\.json [0-9a-f]{16}:\d+$/;
const RECORD_LOCK = /^config\/model-apps\/app-create\/[0-9a-f]{64}\.lock e3b0c44298fc1c14:0$/;
const RECORD_FOLDERS = ['config/model-apps/', 'config/model-apps/app-create/'];

// ---- the scenarios --------------------------------------------------------------------------------------------------------------------
const ENV = 'https://contoso.crm.dynamics.com';
const PAGE_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const PAGE_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const SOLUTION_ID = '5c8f3e4a-7d6f-4a0b-9c9d-3e4f5a6b7c8d';
const DEFAULT_SOLUTION_ID = 'fd140aaf-4df4-11dd-bd17-0019b9312238';
const NAME = 'Account Metrics';
const argsOf = ({ name = NAME, publish = true } = {}) => ['create', '--env', ENV, '--name', name, '--solution', 'ContosoCore', '--page-id', PAGE_A, '--page-id', PAGE_B, ...(publish ? ['--publish'] : [])];
const ORG = {
  pages: [{ id: PAGE_A, name: 'Overview' }, { id: PAGE_B, name: 'Details' }],
  baseLanguage: 1033,
  draftRolesHidden: true,
  solutions: [{ solutionid: SOLUTION_ID, uniquename: 'ContosoCore', friendlyname: 'Contoso Core', ismanaged: false },
    { solutionid: DEFAULT_SOLUTION_ID, uniquename: 'Default', friendlyname: 'Default Solution', ismanaged: false }],
};

// The ways a write's answer can fail, as helpers/app-rerun-preload.js injects them. A coded refusal's body is
//   {"error":{"code":"0x80040216","message":"The request was refused."}}
const ANSWERS = {
  coded: { status: 400, code: '0x80040216', message: 'The request was refused.' },
  uncoded: { status: 400, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: '{"error":{}}' },
  intermediary: { status: 502, headers: { 'content-type': 'text/html' }, body: '<html><body><h1>502 Bad Gateway</h1></body></html>' },
  lost: 'lost',
  truncated: 'cut',
};
const KINDS = Object.keys(ANSWERS);
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
// The answer event each injected answer must show (helpers/app-create-ordered-preload.js `answer`), on both trees.
function injectedEvent(kind) {
  const a = ANSWERS[kind];
  if (kind === 'coded') {
    const body = JSON.stringify({ error: { code: a.code, message: a.message } });
    return ['answer', a.status, JSON.stringify({ 'content-type': 'application/json' }), `${sha(body)}:${Buffer.byteLength(body)}`];
  }
  if (kind === 'lost') return ['answer', 'error', 'ECONNRESET', 'socket hang up'];
  if (kind === 'truncated') return null; // its status is the applied write's: checked by shape below
  return ['answer', a.status, JSON.stringify(a.headers), `${sha(a.body)}:${Buffer.byteLength(a.body)}`];
}

// The writes of a create, in the order a healthy one sends them, and the create's own rollbacks: a rollback is reached by refusing the write
// before it (coded), and then the rollback's own answer fails.
const ROUTES = [
  { id: 'app', method: 'POST', path: '^/appmodules$' },
  { id: 'sitemap', method: 'POST', path: '^/sitemaps(\\?|$)' },
  { id: 'attach', method: 'POST', path: '^/AddAppComponents$' },
  { id: 'role', method: 'POST', path: '/appmoduleroles_association/\\$ref$' },
  { id: 'setting', method: 'POST', path: '^/appsettings$' },
  // The platform made the header setting's row with the app, holding another value: the create updates it.
  { id: 'setting-update', method: 'PATCH', path: '^/appsettings\\(', org: { autoSetting: '1' } },
  ...[1, 2, 3, 4].map((nth) => ({ id: `member-${nth}`, method: 'POST', path: '^/AddSolutionComponent$', nth })),
  { id: 'publish', method: 'POST', path: '^/PublishXml$' },
  { id: 'rollback-batch', before: { method: 'POST', path: '^/AddAppComponents$' }, method: 'POST', path: '^/\\$batch$' },
  { id: 'rollback-delete', before: { method: 'POST', path: '^/sitemaps(\\?|$)' }, method: 'DELETE', path: '^/appmodules\\(' },
];
const faultOf = (route, kind) => [
  ...(route.before ? [{ ...route.before, answer: ANSWERS.coded }] : []),
  { method: route.method, path: route.path, ...(route.nth ? { nth: route.nth } : {}), answer: ANSWERS[kind] },
];

const SCENARIOS = [
  { id: 'healthy' },
  ...ROUTES.flatMap((route) => KINDS.map((kind) => ({ id: `${route.id}:${kind}`, route, kind, faults: faultOf(route, kind), org: route.org }))),
];

// The required extensions beside the 66.
const LOOKUPS = [
  { id: 'role-template', method: 'GET', path: '^/roles\\?' },
  { id: 'setting-definition', method: 'GET', path: '^/settingdefinitions\\?' },
  { id: 'setting-row', method: 'GET', path: '^/appsettings/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\)\\?' },
];
const EXTENSIONS = [
  // The role association refused with a code (the create goes on, as the parent did), and then the second solution membership refused too.
  { id: 'role-plus-second-add', faults: [{ method: 'POST', path: '/appmoduleroles_association/\\$ref$', answer: ANSWERS.coded }, { method: 'POST', path: '^/AddSolutionComponent$', nth: 2, answer: ANSWERS.coded }] },
  // Each optional lookup failing (the create warns and goes on), and answering a malformed success.
  ...LOOKUPS.map((l) => ({ id: `lookup-failed:${l.id}`, lookup: l, faults: [{ method: l.method, path: l.path, answer: ANSWERS.coded }] })),
  ...LOOKUPS.map((l) => ({ id: `lookup-malformed:${l.id}`, lookup: l, faults: [{ method: l.method, path: l.path, answer: 'html' }] })),
  // The platform made the header setting's row with the app holding the value the create would write: nothing to write.
  { id: 'setting-no-op', org: { autoSetting: '2' } },
  // Business text that looks like an id, in upper case, in the name and in a page's title.
  { id: 'uppercase-business-guid', args: { name: 'Metrics 0F8FAD5B-D9CB-469F-A165-70867728950E' }, org: { pages: [{ id: PAGE_A, name: 'Overview 1F8FAD5B-D9CB-469F-A165-70867728950E' }, { id: PAGE_B, name: 'Details' }] } },
  // A page with no name: the original fallback.
  { id: 'missing-page-name', org: { pages: [{ id: PAGE_A, name: null }, { id: PAGE_B, name: 'Details' }] } },
  // A draft (no --publish).
  { id: 'draft', args: { publish: false } },
  // The app's POST refused with a code: nothing made (the residual N), and the same command line run again.
  { id: 'residual-n', faults: [{ method: 'POST', path: '^/appmodules$', answer: ANSWERS.coded }], rerun: {} },
  // Interrupted (the process killed once a write is applied and before its answer is read), at each write.
  ...['app', 'sitemap', 'attach', 'role', 'setting', 'member-1', 'publish'].map((id) => {
    const route = ROUTES.find((r) => r.id === id);
    return { id: `interrupted:${id}`, route, faults: [{ method: route.method, path: route.path, ...(route.nth ? { nth: route.nth } : {}), answer: 'kill-after' }] };
  }),
];

// What each scenario's head run is expected to do where the parent did something else, and nothing more - from the design, not from a run:
//   stop   an approved stop: an uncertain (dispatched, not refused with a code) role or setting write, which the parent went past;
//   keeps  the head's record is kept: the run neither proved the create finished nor proved it made nothing (a refused app POST).
// A scenario whose head does other than this is a difference.
//   omit   which requests the stop omits, and what they are held to (see `differences`): 'healthy' (default), the healthy run's after the
//          same point; `lookup-failed:<id>`, what the parent sends after the same lookup failing outright (it treats a malformed answer as a
//          failed one).
// An uncertain navigation or attach answer is no stop: the parent's SDK enters its own rollback branch there (a 400 of any shape for the
// navigation, any failed answer for the attach), and the head sends that same rollback - the DELETE of the app, or the change set removing
// the app and its navigation - and prints the same failure, so those scenarios are held to the parent exactly, record kept.
const STOPS = new Set(['role', 'setting', 'setting-update']);
function expectationOf(sc) {
  if (sc.route && sc.kind && sc.route.id !== 'rollback-batch' && sc.route.id !== 'rollback-delete') {
    if (STOPS.has(sc.route.id) && sc.kind !== 'coded') return { stop: sc.faults[sc.faults.length - 1], keeps: true };
    if (STOPS.has(sc.route.id) && sc.kind === 'coded') return { keeps: false };
    if (sc.route.id === 'app' && sc.kind === 'coded') return { keeps: false };
    return { keeps: true };
  }
  if (sc.route && sc.kind) return { keeps: true };
  // A malformed successful lookup stops the head; the parent went past it with a warning.
  if (sc.id.startsWith('lookup-malformed:')) return { stop: sc.faults[0], keeps: true, omit: sc.id.replace('malformed', 'failed') };
  if (sc.id.startsWith('interrupted:')) return { keeps: true, killed: true };
  if (sc.id === 'role-plus-second-add') return { keeps: true };
  return { keeps: false };
}
const EXPECT = new Map([...SCENARIOS, ...EXTENSIONS].map((sc) => [sc.id, expectationOf(sc)]));

// ---- one run --------------------------------------------------------------------------------------------------------------------------
function listFiles(root, tokenise) {
  const out = [];
  const walk = (at, rel) => {
    let names;
    try { names = fs.readdirSync(at).sort(); } catch { return; }
    for (const name of names) {
      const abs = path.join(at, name);
      const r = `${rel}/${name}`;
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) { out.push(`${r}/`); walk(abs, r); continue; }
      const text = tokenise(fs.readFileSync(abs).toString('latin1'));
      out.push(`${r} ${sha(text)}:${st.size}`);
    }
  };
  for (const top of ['work', 'config', 'tmp']) { out.push(`${top}/`); walk(path.join(root, top), top); }
  return out;
}

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

/**
 * Runs scenario `sc` on the plugin tree `tree` in the case folder `root` and returns what it did, every machine path written as its token.
 * `again`: a second run over what the first left (its config folder and its environment); otherwise the case folder is emptied first.
 */
async function runOnce(sc, tree, root, { perturb, seed = 'ordered', again = false } = {}) {
  const keep = again ? ['config', 'harness'] : [];
  for (const d of ['work', 'config', 'tmp', 'harness']) if (!keep.includes(d)) fs.rmSync(path.join(root, d), { recursive: true, force: true, maxRetries: 5 });
  for (const d of ['work', 'config', 'tmp', 'harness']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const harness = path.join(root, 'harness');
  const n = again ? 2 : 1;
  const trace = path.join(harness, `trace-${n}.jsonl`);
  const world = path.join(harness, 'world.jsonl');
  const applied0 = readLines(world).length;
  const caseFile = path.join(harness, 'case.json');
  fs.writeFileSync(caseFile, JSON.stringify({ perturb }));
  fs.rmSync(path.join(harness, 'attempts.jsonl'), { force: true });
  const roots = [['<PLUGIN>', tree], ['<ROOT>', root]];
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(APP_RERUN_|APP_ORDERED_|ORDERED_TRACE|FAKE_|WRITE_PIN_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
  Object.assign(env, {
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(root, 'config'), TMP: path.join(root, 'tmp'), TEMP: path.join(root, 'tmp'), TMPDIR: path.join(root, 'tmp'),
    ORDERED_TRACE: trace, ORDERED_TRACE_SEED: `${seed}-${n}`, ORDERED_TRACE_ROOTS: JSON.stringify(roots), ORDERED_TRACE_ATTRIBUTE: JSON.stringify(RECORD_FILES),
    APP_ORDERED_CASE: caseFile,
    APP_RERUN_PLUGIN_ROOT: tree,
    APP_RERUN_ORG: JSON.stringify({ ...ORG, ...(sc.org || {}) }),
    APP_RERUN_FAULTS: JSON.stringify(again ? (sc.rerun.faults || []) : (sc.faults || [])),
    APP_RERUN_JOURNAL: world,
    APP_RERUN_STATE: path.join(harness, `state-${n}.json`),
  });
  const argv = argsOf(sc.args);
  const child = spawn(process.execPath, ['--require', TRACE_PRELOAD, '--require', APP_PRELOAD, path.join(tree, 'scripts', 'apps.js'), ...argv],
    { cwd: path.join(root, 'work'), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const out = { stdout: [], stderr: [] };
  child.stdout.on('data', (d) => out.stdout.push(d));
  child.stderr.on('data', (d) => out.stderr.push(d));
  const timer = setTimeout(() => child.kill(), 120000);
  const ran = await new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal })));
  clearTimeout(timer);
  const pids = fs.existsSync(`${trace}.pids`) ? fs.readFileSync(`${trace}.pids`, 'utf8').split('\n').filter(Boolean).map(Number) : [];
  const alive = (p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  for (const deadline = Date.now() + 30000; pids.some(alive) && Date.now() < deadline;) await new Promise((r) => setTimeout(r, 50));
  const replacers = roots.map(([token, dir]) => runFolderNormaliser(dir, token));
  const tokenise = (text) => replacers.reduce((t, r) => r(t), String(text)).replace(/<[A-Z]+>(?:\\\\|\\|\/|[\w.@$ -])*/g, (p) => p.replace(/\\\\|\\/g, '/'));
  const children = {};
  for (const name of fs.readdirSync(harness).sort()) {
    const m = new RegExp(`^trace-${n}\\.jsonl\\.((?:run|record)-\\d+)$`).exec(name);
    if (m) children[m[1]] = readLines(path.join(harness, name));
  }
  const state = fs.existsSync(path.join(harness, `state-${n}.json`)) ? JSON.parse(tokenise(fs.readFileSync(path.join(harness, `state-${n}.json`), 'utf8'))) : null;
  return {
    events: markRecordLoads(readLines(trace)),
    children,
    outlived: pids.filter(alive).length,
    stdout: tokenise(Buffer.concat(out.stdout).toString('latin1')),
    stderr: tokenise(Buffer.concat(out.stderr).toString('latin1')),
    exit: ran,
    files: listFiles(root, tokenise),
    applied: readLines(world).slice(applied0).map((r) => JSON.parse(tokenise(JSON.stringify(r)))),
    state,
  };
}

// A load of a module the record brings, or one such a module loads first, is the record's: marked as the preload marks the record's events,
// and so is the module loader's read of its source, the event right after it:
//   [42,0,"load","<PLUGIN>/scripts/host/app-create-record.js","<PLUGIN>/scripts/apps.js","record"]
//   [43,0,"fs","readFileSync","<PLUGIN>/scripts/host/app-create-record.js","ok"]
function markRecordLoads(events) {
  const theirs = new Set(RECORD_MODULES);
  let source = null;
  return events.map((e) => {
    const reading = source;
    source = null;
    if (e[2] === 'fs' && e[3] === 'readFileSync' && reading && e[4] === reading && !isRecord(e)) return [...e, 'record'];
    if (e[2] !== 'load') return e;
    const marked = isRecord(e);
    if (theirs.has(e[3]) || theirs.has(e[4]) || marked) {
      theirs.add(e[3]);
      source = e[3];
      return marked ? e : [...e, 'record'];
    }
    return e;
  });
}

// A module the head's record loaded first is not loaded again where the parent loads it: firstTraceDifference passes over that one load, and
// this passes over the module loader's read of its source that follows it in the parent - the same moved load, nothing else.
function movedLoads(base, head) {
  const byRecord = new Set(head.filter((e) => e[2] === 'load' && isRecord(e)).map((e) => e[3]));
  let source = null;
  return base.map((e) => {
    const reading = source;
    source = null;
    if (e[2] === 'load' && byRecord.has(e[3]) && !isRecord(e)) { source = e[3]; return [...e, 'record']; }
    if (e[2] === 'fs' && e[3] === 'readFileSync' && reading && e[4] === reading && !isRecord(e)) return [...e, 'record'];
    return e;
  });
}

// ---- the comparison --------------------------------------------------------------------------------------------------------------------
function isRecord(e) { return e[e.length - 1] === 'record'; }
const factsOf = (e) => e.slice(2, isRecord(e) ? -1 : undefined);
// The run's end: its exit, or the kill the fault layer sent it - not a liveness probe (`process.kill(pid, 0)`, written as `kill "0"`).
const ended = (events) => events.some((e) => e[1] === 0 && (e[2] === 'exit' || (e[2] === 'kill' && e[3] !== '0')));
const byThread = (events) => {
  const by = new Map();
  for (const e of events) {
    const name = e[1] === 0 ? 'main' : `thread-${e[1]}`;
    if (!by.has(name)) by.set(name, []);
    by.get(name).push(e);
  }
  return by;
};
const whereOf = (url) => { const u = new URL(url); return u.pathname.replace(/^\/api\/data\/v9\.\d/, '') + decodeURIComponent(u.search); };
const isDispatch = (e) => e[2] === 'dispatch';
// The index of the answer to the `nth` request matching `rule` in a thread's events, or -1.
function answerIndex(events, rule) {
  let seen = 0;
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (!isDispatch(e) || e[3] !== rule.method || !new RegExp(rule.path).test(whereOf(e[4]))) continue;
    seen += 1;
    if (seen !== (rule.nth || 1)) continue;
    for (let j = i + 1; j < events.length; j += 1) if (events[j][2] === 'answer') return j;
    return -1;
  }
  return -1;
}
const label = (e) => `${e[3]} ${whereOf(e[4])}`;
// A request's facts (as JSON) by its method and where it goes.
const named = (x) => { try { return label(['', '', ...JSON.parse(x)]); } catch { return x; } };

/** Every difference between two runs of scenario `sc`: [] when they are the same. `healthyBase`: the parent's healthy run, for a stop. */
function differences(sc, base, head, { expect = {}, healthyBase, refs = { reread: [], report: [] } } = {}) {
  const out = [];
  for (const [name, run] of [['base', base], ['head', head]]) {
    if (!run.events.length || !ended(run.events)) out.push({ section: 'incomplete', run: name, why: 'the trace does not reach the end of the run' });
    if (run.outlived) out.push({ section: 'incomplete', run: name, why: `${run.outlived} process(es) it started did not end` });
    for (const [child, events] of Object.entries(run.children || {})) if (!ended(events)) out.push({ section: 'incomplete', run: name, process: child, why: 'a started process\'s trace does not end' });
  }
  if (out.length) return out;
  // The injected answer, on both trees: the fault fired, with the bytes the scenario injects.
  if (sc.route && sc.kind) {
    const rule = sc.faults[sc.faults.length - 1];
    for (const [name, run] of [['base', base], ['head', head]]) {
      const main = byThread(run.events).get('main');
      const at = answerIndex(main, rule);
      const want = injectedEvent(sc.kind);
      const got = at < 0 ? null : factsOf(main[at]);
      const ok = got && (want ? JSON.stringify(got) === JSON.stringify(want) : got[1] === 'failed' && got[2] === 'Response aborted before it completed' && got[4] === true);
      if (!ok) out.push({ section: 'injected', run: name, why: 'the faulted request was not answered with the injected bytes', got });
    }
  }
  const bt = byThread(base.events);
  const ht = byThread(head.events);
  bt.set('main', movedLoads(bt.get('main') || [], ht.get('main') || []));
  let stopAt = null;
  if (expect.stop) {
    // An approved stop. The uncertain write's answer is not where the head stops: the SDK goes on, reading, until its next write, and that
    // write is the one the head refuses before it is sent. So: the parent's next write after the stopping answer is found; every request
    // before it is compared strictly, with the whole trace up to the answer of the last of them. After it the head sends no write, and the
    // only requests it sends are the parent's own reaction to a failed write there, named in `refs` and taken from the parent's own runs:
    //   - before a refused setting POST, the SDK's re-read of the setting row (refs.reread: the parent's `setting:coded`, between the refused
    //     POST's answer and its next write);
    //   - then the create's failure report, reading back what the name holds (refs.report: the parent's `member-1:coded`, after the refused
    //     membership's answer).
    // What the parent sent from its next write on are the omitted requests: exactly what its healthy run sent from its first write after the
    // same request.
    const rule = expect.stop;
    const b = bt.get('main');
    const h = ht.get('main');
    const bi = answerIndex(b, rule);
    let bw = b.findIndex((e, k) => k > bi && isDispatch(e) && e[3] !== 'GET');
    if (bw < 0) bw = b.length;
    const before = b.slice(0, bw).filter(isDispatch).length;
    const nthAnswer = (events, n) => {
      let seen = 0;
      for (let k = 0; k < events.length; k += 1) {
        if (isDispatch(events[k])) seen += 1;
        if (seen === n && events[k][2] === 'answer') return k;
      }
      return -1;
    };
    const bEnd = nthAnswer(b, before);
    const hEnd = nthAnswer(h, before);
    if (bi < 0 || bEnd < 0 || hEnd < 0) {
      out.push({ section: 'stop', why: 'the stopping request, or the requests before the next write, are not in both runs', base: bEnd, head: hEnd });
    } else {
      const d = firstTraceDifference(b.slice(0, bEnd + 1), h.slice(0, hEnd + 1), true, 'main');
      if (d) out.push(d);
      const next = b[bw] ? label(b[bw]) : null;
      const tail = [...(next === 'POST /appsettings' ? refs.reread : []), ...refs.report];
      const sent = h.slice(hEnd + 1).filter(isDispatch).map((e) => JSON.stringify(factsOf(e)));
      if (JSON.stringify(sent) !== JSON.stringify(tail)) out.push({ section: 'stop', why: 'after its stop the head sent other than the parent\'s own reaction to a failed write there', refused: next, sent: sent.map((x) => named(x)), tail: tail.map((x) => named(x)) });
      const hb = healthyBase && byThread(healthyBase.events).get('main');
      const hbi = hb ? answerIndex(hb, rule) : -1;
      const hbw = hb ? hb.findIndex((e, k) => k > hbi && isDispatch(e) && e[3] !== 'GET') : -1;
      const omitted = b.slice(bw).filter(isDispatch).map((e) => JSON.stringify(factsOf(e)));
      const held = hbi < 0 || hbw < 0 ? ['<the reference run has no such request>'] : hb.slice(hbw).filter(isDispatch).map((e) => JSON.stringify(factsOf(e)));
      if (JSON.stringify(omitted) !== JSON.stringify(held)) out.push({ section: 'stop', why: 'the omitted requests are not the reference run\'s after the same point', omitted: omitted.map((x) => named(x)), held: held.map((x) => named(x)) });
      stopAt = { refused: next, omitted: omitted.map((x) => named(x)) };
    }
    for (const thread of new Set([...bt.keys(), ...ht.keys()])) if (thread !== 'main') out.push({ section: 'trace', thread, why: 'a thread beside the main one on a stop scenario' });
  } else {
    for (const thread of new Set([...bt.keys(), ...ht.keys()])) {
      const d = firstTraceDifference(bt.get(thread) || [], ht.get(thread) || [], true, thread);
      if (d) out.push(d);
    }
  }
  for (const name of new Set([...Object.keys(base.children || {}), ...Object.keys(head.children || {})])) {
    const d = firstTraceDifference((base.children || {})[name] || [], (head.children || {})[name] || [], false, name);
    if (d) out.push(d);
  }
  // The output and the exit.
  if (expect.stop) {
    let answer = null;
    try { answer = JSON.parse(head.stdout.trim().split('\n').pop()); } catch { /* judged below */ }
    const recordFile = head.files.find((f) => RECORD_NAME.test(f));
    const recordPath = recordFile ? `<ROOT>/config/model-apps/app-create/${recordFile.split(' ')[0].split('/').pop()}` : null;
    const ok = answer && answer.ok === false && answer.code === 'APP_CREATE_UNRESOLVED' && answer.record && answer.record.replace(/\\/g, '/') === recordPath
      && String(answer.error).includes('Check the environment before clearing this record.') && head.stdout.trim().split('\n').length === 1;
    if (!ok) out.push({ section: 'stdout', why: 'the head\'s stop is not its unresolved answer naming its record', head: head.stdout });
    // stderr: what the parent printed before the stop (a prefix of its stderr), then exactly the unresolved answer's message.
    const message = answer && typeof answer.error === 'string' ? `${answer.error}\n` : null;
    if (!message || !head.stderr.endsWith(message) || !base.stderr.startsWith(head.stderr.slice(0, -message.length))) out.push({ section: 'stderr', why: 'the head\'s stderr is not the parent\'s up to the stop and then its unresolved message', base: base.stderr, head: head.stderr });
    if (head.exit.status !== 1 || head.exit.signal !== null) out.push({ section: 'exit', base: base.exit, head: head.exit });
  } else {
    for (const stream of ['stdout', 'stderr']) {
      if (base[stream] !== head[stream]) {
        let k = 0;
        while (k < base[stream].length && base[stream][k] === head[stream][k]) k += 1;
        out.push({ section: stream, index: k, base: base[stream].slice(Math.max(0, k - 60), k + 60), head: head[stream].slice(Math.max(0, k - 60), k + 60) });
      }
    }
    if (JSON.stringify(base.exit) !== JSON.stringify(head.exit)) out.push({ section: 'exit', base: base.exit, head: head.exit });
  }
  // The files: the head's record folders, and its one record where its outcome keeps it, and nothing else - but for a run killed while it
  // held its record: the record's empty lock file stays where the kill left it (the lock is the open handle, not the file; the next run
  // takes it over).
  const baseFiles = new Set(base.files);
  const missing = base.files.filter((f) => !head.files.includes(f));
  const extra = head.files.filter((f) => !baseFiles.has(f));
  const records = extra.filter((f) => RECORD_NAME.test(f));
  const locks = extra.filter((f) => RECORD_LOCK.test(f));
  const unexplained = extra.filter((f) => !RECORD_FOLDERS.includes(f) && !RECORD_NAME.test(f) && !(expect.killed && RECORD_LOCK.test(f)));
  if (missing.length || unexplained.length) out.push({ section: 'files', missing, extra: unexplained });
  if (records.length !== (expect.keeps ? 1 : 0)) out.push({ section: 'files', why: expect.keeps ? 'the head keeps no record (or more than one)' : 'the head keeps a record its outcome does not keep', records });
  if (expect.killed && (locks.length > 1 || (locks.length && (!records.length || locks[0].split(' ')[0].replace(/\.lock$/, '') !== records[0].split(' ')[0].replace(/\.json$/, ''))))) out.push({ section: 'files', why: 'a lock that is not the kept record\'s', locks, records });
  // The environment: the same writes applied, in order - on a stop, exactly the parent's up to the omitted ones - and the same end state.
  const ba = base.applied.map((r) => JSON.stringify(r));
  const ha = head.applied.map((r) => JSON.stringify(r));
  if (expect.stop) {
    if (JSON.stringify(ha) !== JSON.stringify(ba.slice(0, ha.length))) out.push({ section: 'service', why: 'the head\'s applied writes are not the parent\'s, cut at the stop', base: ba, head: ha });
    const rest = base.applied.slice(ha.length).map((r) => `${r.method} ${whereOf(r.url)}`);
    const omittedWrites = stopAt ? stopAt.omitted.filter((l) => !l.startsWith('GET ')) : [];
    if (JSON.stringify(rest) !== JSON.stringify(omittedWrites)) out.push({ section: 'service', why: 'what the parent applied after the stop is not the omitted writes', rest, omittedWrites });
  } else {
    if (JSON.stringify(ba) !== JSON.stringify(ha)) out.push({ section: 'service', why: 'the applied writes differ', base: ba, head: ha });
    if (JSON.stringify(base.state) !== JSON.stringify(head.state)) out.push({ section: 'service', why: 'the environment differs afterwards' });
  }
  return out;
}

module.exports = {
  SCENARIOS, EXTENSIONS, ROUTES, ANSWERS, LOOKUPS, EXPECT, RECORD_FILES, RECORD_MODULES, RECORD_NAME, RECORD_FOLDERS,
  ENV, PAGE_A, PAGE_B, NAME, ROLE, SETTING, argsOf, injectedEvent, runOnce, markRecordLoads, movedLoads, firstTraceDifference, differences, answerIndex,
  compareScenario, references, byThread, ended, isRecord,
};

/**
 * Runs `sc` on `baseTree` then on `headTree` in `root` (one process at a time) and compares them; a scenario with a `rerun` runs again over
 * what each tree's first run left, and that second run is compared too. `healthyBase`: the parent's healthy run, for a stop.
 */
async function compareScenario(sc, { baseTree, headTree, root, perturb, healthyBase, refs, expect = EXPECT.get(sc.id) || {} }) {
  fs.mkdirSync(root, { recursive: true });
  const base = await runOnce(sc, baseTree, root);
  const baseAgain = sc.rerun ? await runOnce(sc, baseTree, root, { again: true }) : null;
  const head = await runOnce(sc, headTree, root, { perturb });
  const headAgain = sc.rerun ? await runOnce(sc, headTree, root, { again: true }) : null;
  // A stop's omitted requests are held to a reference run of the parent in the same environment (the same org, the same command line): its
  // healthy run, or the run its `omit` names.
  const all = [...SCENARIOS, ...EXTENSIONS];
  let healthy = null;
  if (expect.stop && expect.omit) healthy = await runOnce(all.find((s) => s.id === expect.omit), baseTree, path.join(root, 'reference'));
  else if (expect.stop && !expect.omit) healthy = sc.org || sc.args ? await runOnce({ id: `${sc.id}/healthy`, org: sc.org, args: sc.args }, baseTree, path.join(root, 'healthy')) : healthyBase;
  const diffs = differences(sc, base, head, { expect, healthyBase: healthy, refs });
  if (sc.rerun) for (const d of differences({ id: `${sc.id}/again` }, baseAgain, headAgain, { expect: { keeps: false } })) diffs.push({ run: 'again', ...d });
  return { id: sc.id, expect, differences: diffs, base, head };
}

/**
 * What the parent tree itself does around a stop, from its own runs in `root`: its healthy run, and the requests it sends in reaction to a
 * failed write (see `differences`): `reread`, after a refused setting POST until its next write; `report`, after a refused membership.
 */
async function references(baseTree, root) {
  const all = [...SCENARIOS, ...EXTENSIONS];
  const healthyBase = await runOnce(all[0], baseTree, path.join(root, 'healthy'));
  const after = async (id, untilWrite) => {
    const sc = all.find((s) => s.id === id);
    const run = await runOnce(sc, baseTree, path.join(root, id.replace(':', '-')));
    const main = byThread(run.events).get('main');
    const rest = main.slice(answerIndex(main, sc.faults[sc.faults.length - 1]) + 1).filter(isDispatch);
    const stop = untilWrite ? rest.findIndex((e) => e[3] !== 'GET') : -1;
    return (stop < 0 ? rest : rest.slice(0, stop)).map((e) => JSON.stringify(factsOf(e)));
  };
  return { healthyBase, refs: { reread: await after('setting:coded', true), report: await after('member-1:coded', false) } };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : undefined; };
  if (args[0] !== 'diff' || !opt('--base')) {
    process.stderr.write('usage: node app-create-ordered-comparison.js diff --base <commit> [--head <commit>] [--only <id,...>] [--out <file>]\n');
    process.exit(2);
  }
  const { extractTree } = require('./cli-differential.js');
  const cache = path.join(os.tmpdir(), 'ordered-trees');
  const base = extractTree(opt('--base'), cache);
  const head = opt('--head') ? extractTree(opt('--head'), cache) : { commit: 'checkout', plugin: PLUGIN_ROOT };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aoc-'));
  const only = opt('--only') ? opt('--only').split(',') : null;
  const all = [...SCENARIOS, ...EXTENSIONS];
  const chosen = only ? all.filter((sc) => only.includes(sc.id)) : all;
  (async () => {
    const results = [];
    // The parent's healthy run and its own reaction to a failed write, which every stop is held to.
    const { healthyBase, refs } = await references(base.plugin, path.join(scratch, 'refs'));
    process.stdout.write(`refs: reread=${refs.reread.length} report=${refs.report.length}\n`);
    for (const [k, sc] of chosen.entries()) {
      const r = await compareScenario(sc, { baseTree: base.plugin, headTree: head.plugin, root: path.join(scratch, String(k)), healthyBase, refs });
      results.push(r);
      process.stdout.write(`${r.differences.length ? 'DIFF' : 'same'} ${sc.id}${r.expect.stop ? ' (stop)' : ''}${r.expect.keeps ? ' (keeps)' : ''} events=${r.base.events.length}/${r.head.events.length} record-events=${r.head.events.filter(isRecord).length} exit=${r.base.exit.status}/${r.head.exit.status}\n`);
    }
    for (const id of only || []) if (!all.some((sc) => sc.id === id)) results.push({ id, differences: [{ section: 'absent' }] });
    const report = { base: base.commit, head: head.commit, node: process.version, platform: process.platform,
      scenarios: results.map((r) => ({ id: r.id, expect: r.expect, events: r.base ? r.base.events.length : 0, headEvents: r.head ? r.head.events.length : 0, recordEvents: r.head ? r.head.events.filter(isRecord).length : 0, exit: r.head ? r.head.exit : null, differences: r.differences })) };
    if (opt('--out')) fs.writeFileSync(opt('--out'), `${JSON.stringify(report, null, 1)}\n`);
    const failing = results.filter((r) => r.differences.length);
    for (const r of failing) process.stdout.write(`\n${r.id}\n${JSON.stringify(r.differences, null, 1).slice(0, 6000)}\n`);
    process.stdout.write(`\n${results.length - failing.length}/${results.length} scenarios the same\n`);
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    process.exit(failing.length ? 1 : 0);
  })();
}
