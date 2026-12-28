'use strict';
// What each publish route asks of the product from the moment its process starts, on the build before this change and on this one, so a
// test can hold that every route whose publish is answered as before is unchanged in every part, and that a publish whose answer failed
// differs by nothing but the one module loaded to classify that answer. Each route is ONE fresh child process started as a maker starts it (route-oracle-recorder.js runEntry): its command
// line, its working folder, the fixed clock, ids and randomness of the route oracle, and a fake service answering every request. Nothing
// of the product is loaded in this process: a module is loaded once per process, so a route traced after another would not show its loads.
//
// A route's trace has these parts, each compared whole:
//   stream   the recorder's events file as the child wrote it, in the order it wrote it: every request as sent (method, URL, headers,
//            the body bytes) and its answer, every file write and its data (each in order, not a snapshot at the end), the raw stdout and
//            stderr, every process the run started, and the files, temporary folder and home the run left
//   exit     the child's real exit status and signal
//   modules, exports, client, waits, counts
//            from the first preload (helpers/publish-trace-preload.js), loaded BEFORE the recorder, so its record starts before any
//            module of the plugin loads: the order of first module loads (each with the number of answers the HTTP client had been given
//            then, and the last one's status), each read of an SDK bundle export and of a member of the HTTP client the SDK is handed
//            (with the file that read it), each wait asked for, and the clock, randomness and id calls per file
//
// What is not the run's own is substituted, and nothing else: two checkouts live in two folders and each run gets fresh temporary
// folders, so each absolute root (run folder, temp, home, the fake `az` folder, the plugin, Node's folder: rootsOf) is written as its
// token; each folder mkdtemp made as `<tempdir-n>`, in the order the run made it (its name ends in six characters libuv draws, not the
// oracle's seeded generator, after the process id); and the child's process id as `<pid>` (it is in the host line, in a lock file's
// stamp and in the name of the file that stamp is first written to, `.owner.json.<pid>.<random>.tmp`), and the Linux stamp's start token.
// The one event dropped is the
// recorder's out-of-band `spawned` note (the process id of a child the parent waits for), which its own lines drop as well; the
// only reordering is the recorder's own (canonicalOrder): a run of async fs calls that overlapped is listed in one causal order, since
// which of them the thread pool completes first is not the run's own.
//
// Nothing is filtered out of a route whose publishes are all answered as the base's were: every part is compared as recorded. On a route
// whose governed publish is answered with a failure (`faulted`), the one observation allowed to differ is the load of the module that
// classifies that answer (engine/transport/governed-answer.js, LAZY): exactly one such load, made after an answer that was not a 2xx,
// is taken out of that route's load order before it is compared (`lazyLoadOf`). A second load, a load before any failed answer, or the
// same load on any other route stays in, and is a difference. Every other part of a faulted route is compared as recorded.
//
// The pcf plugin's own commands (`pcf-push.js` and `pcf-upgrade.js`) are traced the same way, each as a fresh process started as a maker
// starts it, from before its first module loads, over doubles of pac, the Azure CLI token and the service (helpers/pcf-trace-preload.js).
//
//   node evals/model-apps/suite/scripts/tests/helpers/publish-route-trace.js <file>           writes each route's part digests (the fixture)
//   node evals/model-apps/suite/scripts/tests/helpers/publish-route-trace.js <file> --full    writes each route's parts themselves
// The fixture (fixtures/publish-route-trace.base.json) was written by this file run in a checkout of the build before this change, with
// this file, its two preloads, the receipt comparator (pcf-receipt-span.js), its scenario module, its SDK caller's entry and the recorder
// copied in. It is keyed by the system it was
// recorded on: the recorded paths keep the system's own separators and the processes its own executables, so a trace is compared only
// with a base recorded on the same system.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const recorder = require('./route-oracle-recorder.js');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const PRELOAD = path.join(__dirname, 'publish-trace-preload.js');
const PCF_PRELOAD = path.join(__dirname, 'pcf-trace-preload.js');
const REPLAY_SEED = 20250101;
const LAZY = 'engine/transport/governed-answer.js';
const BUILD_ENTRY = 'scripts/build-model-app.js';
const MKDTEMP = new Set(['mkdtempSync', 'mkdtemp', 'promises.mkdtemp']);
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const START_TOKEN = new RegExp(`^${UUID.source}:\\d+$`, 'i');
const OWNER_START = new RegExp(`("start":")${UUID.source}:\\d+(?="[,}])`, 'i');

function normalizeOwnerStart(event) {
  if (event.ev !== 'mark' || event.op !== 'writeFileSync' ||
      !/(?:^|[/\\])\.owner\.json\.<pid>\.[a-z0-9]+\.tmp$/.test(event.path || '')) return event;
  const raw = event.data && event.data.text;
  if (typeof raw !== 'string' || !OWNER_START.test(raw)) return event;
  let owner;
  try { owner = JSON.parse(raw); } catch { return event; }
  // `/proc` supplies `<boot UUID>:<ticks>` for the child. Keep malformed or missing starts visible.
  if (owner?.v !== 1 || owner.pid !== '<pid>' || owner.platform !== 'linux' ||
      typeof owner.start !== 'string' || !START_TOKEN.test(owner.start)) return event;
  return { ...event, data: { ...event.data, text: raw.replace(OWNER_START, '$1<start>') } };
}

// Each route: the scenario module it runs (a route oracle operation, or this trace's own) and the scenario in it. `excluded` routes are
// the ones this change leaves alone; `faulted` routes send a governed publish that is answered with a failure the base also sent again.
// `release`: the scenario an older release runs instead, where the same fault sits at another position in that release's sends.
const ROUTES = Object.freeze([
  { name: 'build', module: 'route-oracle/build', scenario: 'cold-representative' },
  { name: 'rebuild', module: 'route-oracle/build', scenario: 'full-reapply-unchanged' },
  { name: 'build, publish throttled', module: 'route-oracle/build', scenario: 'publish-throttled', faulted: true, release: { module: 'publish-route-trace', scenario: 'publish-throttled-release' } },
  { name: 'build, reads throttled', module: 'route-oracle/build', scenario: 'configuration-reads-retried', excluded: true },
  { name: 'build, create throttled', module: 'route-oracle/build', scenario: 'custom-api-throttled', excluded: true },
  { name: 'teardown', module: 'route-oracle/teardown', scenario: 'no-debt' },
  { name: 'app create --publish', module: 'publish-route-trace', scenario: 'app-create-publish' },
  { name: 'plan', module: 'route-oracle/plan', scenario: 'plan-cold', excluded: true },
  { name: 'teardown plan', module: 'publish-route-trace', scenario: 'teardown-plan', excluded: true },
  { name: 'dataverse.request PublishXml', module: 'publish-route-trace', scenario: 'dataverse-request-publish', excluded: true },
  { name: 'dataverse.request PublishXml answered 503', module: 'publish-route-trace', scenario: 'dataverse-request-publish-unavailable', excluded: true },
  { name: 'entities.provision --apply', module: 'publish-route-trace', scenario: 'provision-apply', excluded: true },
  { name: 'direct publishArtifact', module: 'publish-route-trace', scenario: 'direct-publish', excluded: true },
  { name: 'direct publishArtifact answered 503', module: 'publish-route-trace', scenario: 'direct-publish-unavailable', excluded: true },
  { name: 'direct publishArtifacts', module: 'publish-route-trace', scenario: 'direct-publish-plural', excluded: true },
  { name: 'direct publishArtifacts answered 503', module: 'publish-route-trace', scenario: 'direct-publish-plural-unavailable', excluded: true },
]);
const PARTS = Object.freeze(['stream', 'exit', 'modules', 'exports', 'client', 'waits', 'counts']);

// The pcf commands, each over a control project the trace writes (the shape pcf's own end-to-end children use) and doubles of pac and
// the service. A push whose pac run ends in the publish step's deadlock sends that one publish again itself (lib/pcf-publish-retry.js).
const PCF_ORG = 'https://contoso.crm.dynamics.com';
const PCF_TOKEN = 'synthetic.not-a-real-credential.signature';
const PCF_PUSH = ['scripts/pcf-push.js', '--project', '<work>/project', '--env', PCF_ORG, '--publisher-prefix', 'new'];
// pac's output when its publish step is chosen as a deadlock victim (lib/pcf-publish-retry.js quotes the same lines).
const PCF_DEADLOCK_PAC = Object.freeze({ status: 1, stdout: 'Importing the temporary solution wrapper into the current org: done.\nPublishing All Customizations...\nError:  Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205\n', stderr: '' });
const JSON_TYPE = Object.freeze({ 'content-type': 'application/json' });
const PCF_READS = Object.freeze([
  { method: 'GET', url: "EntityDefinitions\\(LogicalName='customcontrol'\\)", answers: [{ status: 200, headers: JSON_TYPE, body: { LogicalName: 'customcontrol', EntitySetName: 'customcontrols', PrimaryIdAttribute: 'customcontrolid' } }] },
  { method: 'GET', url: '/customcontrols(\\?|$)', answers: [{ status: 200, headers: JSON_TYPE, body: { value: [{ customcontrolid: '00000000-0000-4000-8000-0000000000aa', name: 'new_Contoso.Controls.StarRating', version: '1.2.3', componentstate: 0, ismanaged: false }] } }] },
]);
const PCF_VICTIM = Object.freeze({ status: 500, headers: JSON_TYPE, body: { error: { code: '0x80044150', message: 'Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } } });
const PCF_UNAVAILABLE = Object.freeze({ status: 503, headers: JSON_TYPE, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } });
const publishAll = (...answers) => ({ method: 'POST', url: '/PublishAllXml$', answers });
const PCF_ROUTES = Object.freeze([
  { name: 'pcf-push published', argv: PCF_PUSH, scenario: { pac: { status: 0, stdout: 'Publishing All Customizations...\nUpdating the control in the current org: done.\n', stderr: '' }, service: PCF_READS } },
  { name: 'pcf-push publish deadlock, sent again', argv: PCF_PUSH, scenario: { pac: PCF_DEADLOCK_PAC, service: [publishAll(PCF_VICTIM, { status: 204 }), ...PCF_READS] } },
  { name: 'pcf-push publish deadlock, answered 503', argv: PCF_PUSH, scenario: { pac: PCF_DEADLOCK_PAC, service: [publishAll(PCF_UNAVAILABLE), ...PCF_READS] } },
  { name: 'pcf-upgrade --apply', argv: ['scripts/pcf-upgrade.js', '--project', '<work>/project', '--apply', '--allow-dirty', '--no-install'], scenario: { pac: { status: 0, stdout: '', stderr: '' }, service: [] } },
]);
const PCF_PARTS = Object.freeze(['stream', 'exit', 'out', 'modules', 'exports', 'client', 'counts', 'tree', 'unverified']);

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const moduleFile = (route) => path.join(FIXTURES, ...route.module.split('/'), 'scenarios.js');

// Every way an absolute root appears in the events file: as written, with forward slashes, and escaped once and twice more by JSON (a
// path inside a JSON string inside the event's own JSON string).
function substitute(text, pairs) {
  let out = text;
  for (const [value, token] of pairs) {
    const forms = new Set();
    for (const plain of [value, value.split(path.sep).join('/')]) {
      let form = plain;
      for (let level = 0; level < 4; level += 1) { forms.add(form); form = JSON.stringify(form).slice(1, -1); }
    }
    for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.split(form).join(token);
  }
  return out;
}

// `pluginDir` runs the route over another checkout's model-apps plugin (an older release, or the build before this change), with this
// suite copied into that checkout (its recorder, preloads and drivers then observe that checkout, helpers/plugin-layout.js): the inputs
// are seeded here, by this checkout, so every checkout of today's layout is given the same files. An older release cannot read what
// today's build leaves (its workspace format is older), so a release seeds its own inputs, its set-up's prior build being its own, and
// a teardown runs as that release's command line (it has no engine route to drive); its trace then says which inputs it was given.
const RELEASE_ENTRIES = Object.freeze({ 'scripts/tests/helpers/teardown-engine-entry.js': 'scripts/teardown-model-app.js' });
async function traceRoute(route, workDir, { preload = true, pluginDir = recorder.PLUGIN_DIR } = {}) {
  const release = !require('./plugin-layout.js').layoutOf(pluginDir).modern;
  const at = release && route.release ? route.release : route;
  const scenarioModule = moduleFile(at);
  const mod = require(scenarioModule);
  const scenario = mod.scenarios[at.scenario];
  const inCheckout = (file) => (pluginDir === recorder.PLUGIN_DIR ? file : path.join(pluginDir, path.relative(recorder.PLUGIN_DIR, file)));
  const files = await recorder.seedInputs({ scenarioModule: release ? inCheckout(scenarioModule) : scenarioModule, scenario: at.scenario, workDir: path.join(workDir, 'seed'), seed: REPLAY_SEED, ...(release ? { pluginDir } : {}) });
  const entry = release && RELEASE_ENTRIES[scenario.entry || mod.entry] ? RELEASE_ENTRIES[scenario.entry || mod.entry] : scenario.entry || mod.entry;
  const header = {
    schema: recorder.SCHEMA,
    recorderVersion: recorder.RECORDER_VERSION,
    operation: path.basename(at.module),
    scenario: at.scenario,
    source: { entry, level: 'command-line', route: 'product' },
    scope: recorder.SCOPE,
    replaySeed: REPLAY_SEED,
    inputs: { environment: recorder.ENVIRONMENT, argv: scenario.argv, cwd: scenario.cwd, credentials: { token: recorder.FAKE_TOKEN }, ...(scenario.answerTurn || mod.answerTurn ? { answerTurn: scenario.answerTurn || mod.answerTurn } : {}), files },
  };
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(workDir, 'run'), scenarioModule: inCheckout(scenarioModule), pluginDir, firstPreloads: preload ? [inCheckout(PRELOAD)] : [], buildRoute: entry === BUILD_ENTRY ? null : undefined });
  const host = run.events.find((e) => e.ev === 'host') || {};
  const temps = run.events.filter((e) => e.ev === 'mark' && MKDTEMP.has(e.op) && !e.failed && typeof e.path === 'string').map((e, i) => [e.path, `<tempdir-${i + 1}>`]);
  const pairs = [...temps, ...recorder.rootsOf(run.dirs, run.pluginDir, host.privateTemp || null), [path.dirname(run.dirs.events), '<events>']];
  const raw = substitute(fs.readFileSync(run.dirs.events, 'utf8'), pairs);
  const pid = String(host.pid);
  // The pid as a whole name segment (`.owner.json.4242.`), never inside an id: `…-0000-4000-8000-…` holds a segment a pid of 4000 would match.
  const segment = new RegExp(`(^|[./-])${pid}(?=$|[./-])`, 'g');
  const pids = (line) => line.split(UUID).map((part, i) => (i % 2 ? part : part.replace(segment, '$1<pid>'))).join('');
  // The whole number only: another process's pid can begin with this one's digits (4123 and 41234), and half of it replaced is no JSON.
  const [own, quoted] = [new RegExp(`"pid":${pid}(?!\\d)`, 'g'), new RegExp(`\\\\"pid\\\\":${pid}(?!\\d)`, 'g')];
  const lines = raw.split('\n').filter(Boolean).map((line) => JSON.parse(pids(line.replace(own, '"pid":"<pid>"').replace(quoted, '\\"pid\\":\\"<pid>\\"'))));
  const stream = recorder.canonicalOrder(lines.filter((line) => line.ev !== 'spawned')).map((line) => JSON.stringify(normalizeOwnerStart(line)));
  const sidecar = path.join(path.dirname(run.dirs.events), 'publish-trace.json');
  const observed = preload && fs.existsSync(sidecar) ? JSON.parse(substitute(fs.readFileSync(sidecar, 'utf8'), pairs)) : { modules: null, exports: null, client: null, waits: null, counts: null };
  return { stream, exit: { status: run.exit.status, signal: run.exit.signal || null }, modules: observed.modules, exports: observed.exports, client: observed.client, waits: observed.waits, counts: observed.counts, ...(release ? { inputs: sha(JSON.stringify(files)) } : {}) };
}

// The control project a pcf command is run over: its package, its project file, its manifest and its code.
function writePcfProject(project) {
  fs.mkdirSync(path.join(project, 'StarRating'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), `${JSON.stringify({ name: 'star-rating', version: '1.0.0', scripts: { build: 'pcf-scripts build' }, devDependencies: { 'pcf-scripts': '^1.30.0', 'pcf-start': '^1.30.0', typescript: '^4.9.5' } }, null, 2)}\n`);
  fs.writeFileSync(path.join(project, 'StarRating.pcfproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Name>StarRating</Name><PcfBuildMode>production</PcfBuildMode></PropertyGroup></Project>');
  fs.writeFileSync(path.join(project, 'StarRating', 'ControlManifest.Input.xml'), '<manifest><control namespace="Contoso.Controls" constructor="StarRating" version="1.2.3" display-name-key="StarRating" description-key="StarRating description" control-type="standard"><property name="value" display-name-key="Value" of-type="Whole.None" usage="bound" required="false" /><resources><code path="index.ts" order="1" /></resources></control></manifest>');
  fs.writeFileSync(path.join(project, 'StarRating', 'index.ts'), 'export class StarRating {}\n');
}

// Each absolute root of a pcf run in a text (as written, with forward slashes, and JSON-escaped once) as its token.
function pcfTokens(text, roots) {
  let out = String(text);
  for (const [root, token] of [...roots].sort((a, b) => b[0].length - a[0].length)) {
    for (const form of [root, root.split(path.sep).join('/'), JSON.stringify(root).slice(1, -1)]) out = out.split(form).join(token);
  }
  return out;
}

// One pcf command, as a fresh process of the pcf plugin of the checkout this file is in (or `pcfDir`, another checkout's), from before its
// first module loads. Its exit is the process's real exit status; its stdout and stderr are the raw bytes the process wrote, with only the
// absolute roots tokenized.
function tracePcfCommand(route, workDir, { pcfDir = null } = {}) {
  const pcf = pcfDir || path.resolve(recorder.PLUGIN_DIR, '..', 'pcf');
  const work = path.join(workDir, 'work');
  const home = path.join(workDir, 'home');
  fs.mkdirSync(home, { recursive: true });
  writePcfProject(path.join(work, 'project'));
  const configFile = path.join(workDir, 'config.json');
  const out = path.join(workDir, 'trace.json');
  fs.writeFileSync(configFile, JSON.stringify({ pluginDir: pcf, workDir: work, homeDir: home, receipt: path.join(work, 'project', 'pcf-receipt.json'), out, token: PCF_TOKEN, scenario: route.scenario }));
  const [entry, ...args] = route.argv.map((arg) => arg.split('<work>').join(work));
  // Not the test runner's marks: pcf's telemetry stays silent under NODE_TEST_CONTEXT, so a command traced inside `node --test` would take
  // another path than the same command run by a maker (or by this file on its own, which writes the base).
  const ambient = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NODE_TEST_CONTEXT|NODE_OPTIONS|NODE_V8_COVERAGE)$/i.test(name)));
  const env = { ...ambient, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'), LOCALAPPDATA: path.join(home, 'LocalAppData'), PCF_ROUTE_TRACE_CONFIG: configFile, POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  const run = spawnSync(process.execPath, ['--require', PCF_PRELOAD, path.join(pcf, ...entry.split('/')), ...args], { cwd: work, env, encoding: 'utf8', timeout: 120000 });
  if (run.error) throw run.error;
  const roots = [[work, '<work>'], [home, '<home>'], [pcf, '<plugin>'], [os.tmpdir(), '<tmp>'], [process.execPath, '<node>']];
  const observed = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
  return {
    stream: observed.stream || null,
    exit: { status: run.status, signal: run.signal || null },
    out: { stdout: pcfTokens(run.stdout, roots), stderr: pcfTokens(run.stderr, roots) },
    modules: observed.modules || null,
    exports: observed.exports || null,
    client: observed.client || null,
    counts: observed.counts || null,
    tree: observed.tree || null,
    unverified: observed.unverified || null,
  };
}

// On a faulted route, the one load of the module that classifies a failed answer: its index in the load order when there is exactly one
// and it was made after an answer that was not a 2xx, else -1 (and the load, if any, stays in the comparison).
function lazyLoadOf(modules) {
  if (!Array.isArray(modules)) return -1;
  const at = modules.reduce((found, entry, i) => (Array.isArray(entry) && entry[0] === LAZY ? [...found, i] : found), []);
  if (at.length !== 1) return -1;
  const [, answersBefore, lastStatus] = modules[at[0]];
  const failed = lastStatus === 'failed' || (typeof lastStatus === 'number' && !(lastStatus >= 200 && lastStatus < 300));
  return answersBefore > 0 && failed ? at[0] : -1;
}

// A route's parts as compared: as recorded, but for the one lazy load a faulted route may make.
function comparedParts(name, parts) {
  const route = ROUTES.find((r) => r.name === name);
  if (!route || !route.faulted || !parts || !Array.isArray(parts.modules)) return parts;
  const at = lazyLoadOf(parts.modules);
  return at < 0 ? parts : { ...parts, modules: parts.modules.filter((_, i) => i !== at) };
}

// The parts of a trace as their digests: what the fixture holds and a check compares.
function digestOf(trace) {
  const out = {};
  for (const [name, recorded] of Object.entries(trace)) {
    const parts = comparedParts(name, recorded);
    out[name] = {};
    for (const [part, value] of Object.entries(parts)) out[name][part] = { sha256: sha(JSON.stringify(value)), size: Array.isArray(value) ? value.length : Object.keys(value || {}).length };
  }
  return out;
}

// The `route part` names whose digest is not the one `fixture` holds: empty when the traces are the same.
function differences(fixture, trace) {
  const got = digestOf(trace);
  const out = [];
  for (const name of new Set([...Object.keys(fixture), ...Object.keys(got)])) {
    for (const part of new Set([...Object.keys(fixture[name] || {}), ...Object.keys(got[name] || {})])) {
      const want = fixture[name] && fixture[name][part];
      const have = got[name] && got[name][part];
      if (!want || !have || want.sha256 !== have.sha256) out.push(`${name} ${part}`);
    }
  }
  return out;
}

async function traceRoutes({ routes = ROUTES, workDir = null, pluginDir = recorder.PLUGIN_DIR } = {}) {
  const dir = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'publish-route-trace-'));
  const trace = {};
  try {
    for (const [i, route] of routes.entries()) trace[route.name] = await traceRoute(route, path.join(dir, String(i)), { pluginDir });
    if (routes === ROUTES) for (const [i, route] of PCF_ROUTES.entries()) trace[route.name] = tracePcfCommand(route, path.join(dir, `pcf-${i}`), { pcfDir: path.resolve(pluginDir, '..', 'pcf') });
  } finally {
    if (!workDir) fs.rmSync(dir, { recursive: true, force: true });
  }
  return trace;
}

module.exports = { ROUTES, PARTS, PCF_ROUTES, PCF_PARTS, LAZY, traceRoute, traceRoutes, tracePcfCommand, lazyLoadOf, digestOf, differences, normalizeOwnerStart };

if (require.main === module) {
  const [file, flag] = process.argv.slice(2);
  traceRoutes().then((trace) => {
    fs.writeFileSync(file, `${JSON.stringify(flag === '--full' ? trace : { [process.platform]: digestOf(trace) }, null, 1)}\n`);
    process.exit(0);
  }, (e) => { process.stderr.write(`${e && e.stack}\n`); process.exit(1); });
}
