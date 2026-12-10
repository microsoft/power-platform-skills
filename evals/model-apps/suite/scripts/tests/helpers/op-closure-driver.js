'use strict';
// Run as a script (op-closure.test.js, op-closure-baseline.js): drives every operation that still delegates to a Node script through
// its real entry functions, under the op-closure.js measurement, over one fake environment (fake-lifecycle-org.js), and prints one line
// of JSON: what each operation executed. In order:
//   app.plan           a dry run of the kitchen-sink app (lifecycle-harness.js build with apply: false) before anything exists, and the
//                      engine's app.plan (host/engine-node-core.js, over the build's files port: host/build-plan-ports.js) once it does;
//   app.build          the lifecycle trail's build, rebuild and edit, and one apply through runBuildCommand (the command's body: the
//                      identity check, the language reads, its own SDK, socket and journal);
//   data.plan/data.add the sample-data phase alone (`--only sample-data`) as a dry run, and `--stage data` as an apply (an apply refuses the phase alone),
//                      on the built app;
//   app.verify         the harness's verification (readerFor + verifySpec) and the engine's app.verify (native);
//   app.teardown.plan  the engine's registered app.teardown.plan, dispatched natively (nativeTeardownPlan below);
//   app.teardown       the teardown as an apply;
//   app.teardown.engine the same apply on the engine route (engineTeardown below), last.
// The builds also verify inline, and run their sample-data phase: that verification counts as app.verify and the phase as data.add's
// (op-closure.js: the innermost operation owns a call), not as the build.
//
// Every request goes to the fake: the Azure CLI token read and the socket (host/node-transport.js) are replaced BEFORE the scripts load,
// as fake-power-platform-preload.js replaces them, because the scripts take both by destructuring as they load.
//
// With OP_CLOSURE_COVERAGE=1 it also takes V8 precise coverage around each step, and reports per operation the lines of each
// first-party module it executed (and, for scripts/host/sdk-build.js, its top-level functions): analysis only, never in a test.
const { installOps } = require('./op-closure.js');

const hook = installOps();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// A temp folder of the drive's own. The scratch folders (host/temp-workspace.js) share one parent in the temp folder, which another process
// removes when it ends with nothing left in it, and whose dead workspaces any run sweeps: on a shared temp folder whether an operation makes
// that parent again (on Windows: host/windows-folder-acl.js) or sweeps another run's leftovers would depend on what else is running, and the
// list would change with it. os.tmpdir() reads the variables at each call, so setting them here moves every scratch folder of the drive.
const privateTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'op-closure-tmp-'));
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = privateTemp;
// Made once outside every operation, so the parent and its privacy verdict exist before the first step: no operation is charged with them.
require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js').makeTempWorkspace('op-closure-warm-');
// After temp-workspace.js's own end-of-process cleanup, which the call above registered.
process.once('exit', () => { try { fs.rmSync(privateTemp, { recursive: true, force: true }); } catch { /* the next run makes its own */ } });

const TOKEN = 'lifecycle-matrix-token-0123456789';
const processRunner = require('../../../../../../plugins/model-apps/scripts/host/process-runner.js');
const realRunSync = processRunner.runSync;
// dataverse-auth.js reads the Azure CLI token through its own binding of getAuthToken, so the identity check of an apply cannot be given a
// token through the export: the one place to answer it is the CLI call itself. Nothing else this driver runs starts `az`.
processRunner.runSync = (command, args, options) => (command === 'az' && args[0] === 'account' && args[1] === 'get-access-token' ? `${TOKEN}\n` : realRunSync(command, args, options));
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
auth.getAuthToken = () => TOKEN;
auth.getAuthTokenAsync = async () => TOKEN;
let current = null;
require('../../../../../../plugins/model-apps/scripts/host/node-transport.js').nodeTransport = () => ({ request: (opts) => current.request(opts) });

// The one apply this driver runs through the command (runBuildCommand, below) runs on the engine host, which sends on the process's
// socket (host/node-transport.js processSocket reads Node's global agent at the call), not through the entry's transport replaced
// above. For that one step the global agent is an in-memory https agent the organisation answers (in-memory-https.js), as for the
// teardown's engine route below, so the apply's sends reach the fake and nothing leaves the machine.
async function onEngineSocket(org, run) {
  const nodeHttps = require('node:https');
  const saved = { agent: nodeHttps.globalAgent, powerApps: auth.getPowerAppsTokenAsync };
  const socket = inMemoryHttps((req) => org.request({ url: req.url, method: req.method, headers: req.headers, body: req.body }));
  nodeHttps.globalAgent = socket.agent;
  auth.getPowerAppsTokenAsync = async () => TOKEN;
  try { return await run(); } finally {
    nodeHttps.globalAgent = saved.agent;
    auth.getPowerAppsTokenAsync = saved.powerApps;
    socket.close();
  }
}
const { makeTempDir } = require('./temp-dirs.js');
const { inMemoryHttps } = require('./in-memory-https.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness, seedForeignWork, kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS } = require('./lifecycle-harness.js');
const { lifecycleSteps, editedSpec } = require('./lifecycle-trail-format.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { buildModelApp, runBuildCommand } = require('./build-host-for-test.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
// The App Spec binding and the version module it loads (plugin-version.js), loaded here outside every operation as verify-spec.js
// loaded them before its pass moved into the engine (which takes the pure contract directly): which operation first loads a module is
// load order, not work, and charging app.plan with it would make its list depend on what else the driver required.
require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { commandVerifyEnvironment } = require('../../../../../../plugins/model-apps/scripts/host/verify-node.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');

const coverage = process.env.OP_CLOSURE_COVERAGE === '1' ? require('./op-closure-coverage.js').start(hook) : null;
// An operation's entry run inside another's (a build's inline verification, its sample-data phase) is the inner operation's: its window
// of coverage is too, closed as the inner run starts and ends. Work of the outer run interleaved with an awaited inner one lands in it.
if (coverage) hook.onSwitch((from) => coverage.take(from));
const steps = [];

// What each entry (and scope) did between two snapshots of hook.stats(): entered, completed and failed runs, keyed `op|file#name`.
const delta = (before, after) => Object.fromEntries(Object.entries(after).map(([key, now]) => {
  const was = before[key] || { entered: 0, completed: 0, failed: 0 };
  return [key, { entered: now.entered - was.entered, completed: now.completed - was.completed, failed: now.failed - was.failed }];
}).filter(([, d]) => d.entered || d.completed || d.failed));

// One step of the drive: `op` names the operation the coverage window is counted for; a step that does not succeed fails the drive, so a
// list never shrinks because a step stopped reaching the code. Each step also records the entry runs it made: op-closure-baseline.js
// checks every step an operation requires reached its entries, as that operation, and completed them.
async function step(op, label, run, ok) {
  if (coverage) coverage.take();
  const before = hook.stats();
  const value = await run();
  if (coverage) coverage.take(op);
  const problem = ok(value);
  if (problem) throw new Error(`op-closure-driver: ${label} failed: ${problem}`);
  steps.push({ op, label, entries: delta(before, hook.stats()) });
  return value;
}
const built = (r) => (r.result && r.result.ok ? null : JSON.stringify((r.result && (r.result.errors || r.result.steps)) || r.result).slice(0, 2000));
const answered = (r) => (r && r.ok ? null : JSON.stringify(r && (r.payload || r.error || r)).slice(0, 2000));

// The data operations as the command line runs them today: a dry run of the sample-data phase alone (`--only sample-data`), and an apply
// of `--stage data` (an apply refuses the phase alone). lifecycle-harness.js build() always runs every phase.
async function dataStage(org, harness, root, spec, apply) {
  const client = createAzHttpClient(org.origin, { getToken: () => TOKEN, request: org.request, sleep: async () => {} });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(fs.mkdtempSync(path.join(root, 'sdk-'))), instanceUrl: org.origin, httpClient: client, solutionUniqueName: spec.solution.uniqueName, languageCode: 1033 });
  const provisionSdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(apply ? harness.workspaceDir : fs.mkdtempSync(path.join(root, 'preview-'))), instanceUrl: org.origin, httpClient: client, languageCode: 1033, createRecovery: 'adoptExact' });
  await provisionSdk.initWorkspace();
  const genpage = makeGenpageSdk(org.origin, { httpClient: client });
  try {
    const result = await buildModelApp(spec, {
      apply, publish: false, sampleData: true, verify: false, phases: apply ? ['solution', 'data-model', 'sample-data'] : ['sample-data'], profile: apply ? 'deploy' : 'plan', nonInteractive: false,
      appDir: harness.appDir, env: org.origin, workspaceDir: harness.workspaceDir, preResolvedLanguageCode: apply ? 1033 : undefined,
    }, { sdk, provisionSdk, genpage, sleep: async () => {}, warn: () => {}, log: () => {}, provisionedLanguages: async () => org.pageServer.languages.provisioned });
    return { result };
  } finally {
    await genpage.dispose();
  }
}

// app.teardown.plan as a host dispatches it NATIVELY (engine/native-views.js): the registered operation run by createEngine over an
// invocation of ports — the Node host's own clock, entropy, cancel and url adapters and its read-only records reader over the app's
// workspace (scripts/host/node/), an http port the fake answers, and the vendored SDK core. Everything is made here, BEFORE the scope,
// as a host makes its ports before it calls the engine, and handed (below): the scope counts what the operation runs, not the host's
// composition or the work done behind its ports.
function nativeTeardownPlan(org, harness, spec) {
  require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs'); // installs the headless `window` the core needs when it loads
  const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.v2.core.cjs');
  const { createEngine } = require('../../../../../../plugins/model-apps/engine/index.js');
  const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
  const { createNodeEntropy } = require('../../../../../../plugins/model-apps/scripts/host/node/entropy.js');
  const { cancelFromAbortSignal } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
  const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
  const { createNodeRecordReader } = require('../../../../../../plugins/model-apps/scripts/host/node/records-reader.js');
  const clock = createNodeClock();
  const url = createNodeUrl();
  const identity = 'op-closure-profile';
  // The fake's transport answers `{ statusCode, headers, body }` (fake-lifecycle-org.js request); the port answers the engine's
  // outcome shape (engine/ports/http.js): a reply with every header name lower-cased and its values in a list, the body as bytes.
  const http = Object.freeze({
    credentials: 'engine',
    audiences: Object.freeze(['dataverse']),
    tokens: Object.freeze({ identity: () => identity, read: () => ({ token: TOKEN, expiresOn: clock.now() + 3_600_000, identity }) }),
    async send(call) {
      try {
        const headers = Object.fromEntries(Object.entries(call.headers || {}).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : value]));
        const answer = await org.request({ url: call.url, method: call.method, headers, body: call.body ? Buffer.from(call.body) : undefined });
        const raw = answer.body;
        const body = Buffer.isBuffer(raw) ? raw : Buffer.from(typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : JSON.stringify(raw), 'utf8');
        const replyHeaders = Object.fromEntries(Object.entries(answer.headers || {}).map(([name, value]) => [name.toLowerCase(), [String(value)]]));
        return { kind: 'reply', status: answer.statusCode, headers: replyHeaders, body: new Uint8Array(body) };
      } catch {
        // `send` never rejects: a fake that threw is a connection that answered nothing.
        return { kind: 'no-answer', cause: 'reset', phase: 'before-headers' };
      }
    },
  });
  // Handed, as a host's ports are: what the engine calls through them (the records reads, the SDK core's work) is recorded as the host's
  // half of the seam (op-closure.js `hand`), and the module list is what the operation itself runs. A copy of the core is handed, so the
  // vendored module's own exports are left as the later steps find them.
  const ports = hook.hand({
    clock, entropy: createNodeEntropy(), cancel: cancelFromAbortSignal(new AbortController().signal), url, http,
    records: createNodeRecordReader({ root: harness.workspaceDir, clock }).port,
    sdk: { core: hook.hand(core, 'sdk.core'), attestation: { sha256: '0'.repeat(64), byteLength: 1 } },
  }, 'ports');
  const invocation = {
    ports, target: org.origin, deadlineMs: clock.now() + 600_000, maxResponseBytes: 8 * 1024 * 1024,
    app: { uniqueName: appUniqueName(spec) },
  };
  const engine = createEngine({}, { profile: 'local', services: { url, facts: { pluginVersion: require('../../../../../../plugins/model-apps/.plugin/plugin.json').version } } });
  return { run: () => engine.run({ op: 'app.teardown.plan', input: { spec } }, { invocation }) };
}

// The teardown's apply on the engine route, as the command line runs it: main() from its parsed arguments to its emitted result,
// over an environment of its own where the app is built afresh (the first one's app is gone by now). The build is app.build's run,
// made before the step. The socket is an https.Agent whose connections the fake answers in memory (in-memory-https.js), made Node's
// global agent for the run, so main() hands it to the route as it hands the process's (host/node-transport.js processSocket). The entry ends in emitResult, which writes the result to
// stdout and exits: the exit is recorded instead, and the output kept off this process's stdout, whose one JSON line is the measurement.
// The first exit is the run's: in a real process nothing after it runs, so what the entry writes after it here is dropped.
async function engineTeardown(spec) {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('op-closure-engine-'));
  await seedForeignWork(org);
  const build = await harness.build(spec);
  if (built(build)) throw new Error(`op-closure-driver: the engine route's build failed: ${built(build)}`);
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const socket = inMemoryHttps((req) => org.request({ url: req.url, method: req.method, headers: req.headers, body: req.body }));
  const { main } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
  const nodeHttps = require('node:https');
  const saved = { argv: process.argv, exit: process.exit, out: process.stdout.write, err: process.stderr.write, agent: nodeHttps.globalAgent };
  const out = [];
  const err = [];
  const exits = [];
  process.argv = [process.execPath, 'teardown-model-app.js', '--env', org.origin, '--spec', `@${specPath}`, '--apply', '--allow-destructive', '--workspace', harness.workspaceDir];
  process.exit = (code) => { exits.push(code === undefined ? 0 : code); };
  process.stdout.write = (chunk) => { if (!exits.length) out.push(String(chunk)); return true; };
  process.stderr.write = (chunk) => { if (!exits.length) err.push(String(chunk)); return true; };
  try {
    nodeHttps.globalAgent = socket.agent;
    await main();
  } finally {
    nodeHttps.globalAgent = saved.agent;
    Object.assign(process, { argv: saved.argv, exit: saved.exit });
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
    socket.close();
  }
  const line = out.join('').split('\n').find((l) => l.startsWith('{'));
  const result = line ? JSON.parse(line) : null;
  return exits[0] === 0 && result && result.ok ? { ok: true } : { ok: false, payload: { exits, result, stderr: err.join('').slice(-2000) } };
}

// The options main() builds for a run of the command line without --non-interactive, with nothing approved (a non-interactive apply
// refuses to rebuild an existing app without --allow-destructive) — but for the grant keys: the apply rebuilds tables an earlier build
// made, so each grant needs the maker's exact approval (KITCHEN_SINK_GRANT_KEYS).
const commandOptions = (org, harness, apply) => ({
  apply, sampleData: true, publish: apply, livePlan: true, verify: apply, phases: PHASES, profile: apply ? 'deploy' : 'plan',
  allowDestructive: false, authorizedDestructive: apply ? new Set() : [], nonInteractive: false, appDir: harness.appDir, env: org.origin, workspaceDir: harness.workspaceDir,
  ...(apply ? { authorizedRoleGrants: new Set(KITCHEN_SINK_GRANT_KEYS) } : {}),
});

(async () => {
  const org = createLifecycleOrg();
  current = org;
  const root = makeTempDir('op-closure-');
  const harness = createLifecycleHarness(org, root);
  await seedForeignWork(org);
  const spec = kitchenSinkSpec();
  const edited = editedSpec();

  await step('app.plan', 'dry run before the first build', () => harness.build(spec, { apply: false }), built);
  for (const s of lifecycleSteps(harness)) {
    if (s.phase === 'download') break;
    if (s.before) s.before();
    await step('app.build', `lifecycle ${s.phase}`, s.run, built);
  }
  await step('data.plan', '--only sample-data, dry run', () => dataStage(org, harness, root, edited, false), built);
  await step('data.add', '--stage data, apply', () => dataStage(org, harness, root, edited, true), built);
  await step('app.plan', 'engine app.plan (the build\'s files port)', async () => {
    // The dispatcher's files port (host/engine-node-host.js defaultFiles), without the dispatcher's az token source.
    const { planPortsOver, hostCaptures } = require('../../../../../../plugins/model-apps/scripts/host/build-plan-ports.js');
    const files = planPortsOver(hostCaptures, (text) => process.stderr.write(text));
    const engine = createNodeEngine({ env: process.env, files });
    const envelope = await hook.scope('app.plan', () => engine.run({ op: 'app.plan', input: { spec: edited, env: org.origin, workspaceDir: harness.workspaceDir, options: commandOptions(org, harness, false) } }));
    return envelope.ok ? envelope.result : envelope;
  }, answered);
  await step('app.build', 'runBuildCommand apply', async () => {
    return onEngineSocket(org, () => runBuildCommand({ env: org.origin, spec: edited, workspaceDir: harness.workspaceDir, opts: commandOptions(org, harness, true) }));
  }, answered);
  await step('app.verify', 'lifecycle verify', () => harness.verify(edited), (r) => (r && r.ok ? null : JSON.stringify(r && r.checks && r.checks.filter((c) => !c.present)).slice(0, 2000)));
  await step('app.verify', 'engine app.verify (native)', async () => {
    const specPath = path.join(harness.appDir, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(edited));
    // The engine's own run (engine/verify/verify-run.js) over the command line's environment port, as the dispatcher's engine binds it.
    const engine = createNodeEngine({ env: process.env, environment: commandVerifyEnvironment() });
    const envelope = await hook.scope('app.verify', () => engine.run({ op: 'app.verify', input: { spec: edited, env: org.origin, specPath, workspaceDir: harness.workspaceDir } }));
    return envelope.ok ? { ok: envelope.result.report.ok, payload: envelope.result.report } : envelope;
  }, answered);
  const nativePlan = nativeTeardownPlan(org, harness, edited);
  await step('app.teardown.plan', 'engine app.teardown.plan (native)', async () => {
    const envelope = await hook.scope('app.teardown.plan', nativePlan.run);
    return envelope.ok && envelope.result.ok ? { result: envelope.result } : { result: { ok: false, envelope } };
  }, built);
  await step('app.teardown', 'teardown apply', () => harness.teardown(edited), built);
  // Last, so every step above measures what it always did: a module first loaded counts for the operation that loaded it.
  await step('app.teardown.engine', 'teardown apply (engine route)', () => engineTeardown(edited), answered);

  const seen = hook.collected();
  fs.writeSync(1, `${JSON.stringify({ ...seen, steps, ...(coverage ? { coverage: coverage.report() } : {}) })}\n`);
})().catch((error) => {
  fs.writeSync(2, `${(error && error.stack) || error}\n`);
  process.exitCode = 1;
});
