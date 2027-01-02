'use strict';
// Probes of what the build command's dry run takes from this machine, and when: which function each Node binding the plan calls is,
// the moment it was taken (at the entry's import, at its first use, during the configuration receipt guard), the receiver it is
// called with, and the order of the calls; and what the retained exports (build-model-app.js runBuildCommand, buildModelApp) still
// offer a JavaScript caller. scripts/tests/build/plan-node-captures.test.js runs each scenario against this checkout and compares the
// answer with the one recorded from the code before the dry run became the engine's (fixtures/plan-node-captures.json).
//
// Each scenario runs in a process of its own, so every module is loaded fresh:
//   node plan-capture-probe.js <pluginRoot> <scenario> <runFolder>                    an in-process scenario (runBuildCommand, ...)
//   node -r plan-capture-probe.js <pluginRoot>/scripts/<entry> ...  with PLAN_PROBE_* a command line scenario (the build entry, the
//                                                                    dispatcher), this file loaded before the entry
// and prints (or, under -r, writes to PLAN_PROBE_OUT as the process exits) one JSON answer.
//
// Every observed function is replaced on its module BEFORE the entry loads, by a strict function that records
// [name, the phase it was installed in, its receiver] and then calls what it stands for. The configuration receipt guard's first call
// installs a second set, tagged `guard`, and replaces the plan host with one that refuses to be made: a binding the dry run took
// before the guard keeps calling the first set.

const fs = require('node:fs');
const path = require('node:path');

const OBSERVED = Object.freeze({
  'host/configuration-create-guard.js': ['assertConfigurationCreatesClear', 'acknowledgeQuarantines'],
  'host/deployed-baseline.js': ['baselinePath', 'confinedReader'],
  'host/content-hash.js': ['annotateContentHashes', 'appSourceFileErrors'],
  'host/sdk-build.js': ['createEngineEntry'],
  'host/node-transport.js': ['nodeTransport'],
  'node:crypto': ['randomUUID'],
  'host/publication-barrier.js': ['createPublicationBarrier'],
  'host/dataverse-auth.js': ['readProvisionedLanguages', 'dataverseRequest'],
});

function makeProbe(root, scenario) {
  const scripts = path.join(root, 'scripts');
  const load = (rel) => (rel.startsWith('node:') ? require(rel) : require(path.join(scripts, rel)));
  const trace = [];
  const facts = {};
  const originals = new Map();
  const receiverOf = (self, mod) => (self === undefined ? 'bare' : self === mod ? 'module' : typeof self);
  // What an observer does in place of its function, by name: a read of the service answers without sending; a scenario may make a
  // function fail.
  const instead = {
    readProvisionedLanguages: (orig) => async function (env, read) { await read(env, 'GET', 'probe'); return new Set([1033]); },
    dataverseRequest: () => async function () { return { ok: true, status: 200, json: { value: [] } }; },
  };
  if (scenario === 'baseline-throws') instead.baselinePath = () => function () { throw new Error('baseline path failed'); };
  let uuidCalls = 0;
  if (scenario === 'uuid-invalid' || scenario === 'uuid-valid') {
    instead.randomUUID = (orig) => function (...a) { uuidCalls += 1; if (uuidCalls === 1) throw new Error('offline entropy unavailable'); return orig.apply(this, a); };
  }
  const set = (mod, name, value) => {
    const d = Object.getOwnPropertyDescriptor(mod, name);
    if (d && !d.writable && !d.set && d.configurable) Object.defineProperty(mod, name, { value, writable: true, configurable: true, enumerable: d.enumerable });
    else mod[name] = value;
  };
  let guarded = false;
  function install(phase) {
    for (const [rel, names] of Object.entries(OBSERVED)) {
      const mod = load(rel);
      for (const name of names) {
        const key = `${rel}#${name}`;
        if (!originals.has(key)) originals.set(key, mod[name]);
        const orig = originals.get(key);
        const body = instead[name] ? instead[name](orig) : orig;
        set(mod, name, { [name]: function (...a) {
          trace.push([name, phase, receiverOf(this, mod)]);
          if (name === 'assertConfigurationCreatesClear' && !guarded) { guarded = true; install('guard'); }
          return body.apply(this, a);
        } }[name]);
      }
    }
    const hostModule = load('host/build-plan-host.js');
    if (!originals.has('planBuildHost')) originals.set('planBuildHost', hostModule.planBuildHost);
    const real = originals.get('planBuildHost');
    const host = {
      async make(made) {
        trace.push(['planBuildHost.make', phase, this === host ? 'host' : receiverOf(this, hostModule)]);
        if (phase === 'guard') throw new Error('host replaced during guard');
        const built = await real.make(made);
        const { cleanup } = built.made;
        return {
          ...built,
          made: { ...built.made, cleanup: () => { trace.push(['cleanup', phase, 'bare']); return cleanup(); } },
          settleOuter: (outcome) => { trace.push(['settleOuter', phase, outcome && outcome.thrown ? 'thrown' : 'ok']); return built.settleOuter(outcome); },
          runBuild: async (spec, o) => {
            trace.push(['runBuild', phase, 'bare']);
            if (typeof o.provisionedLanguages === 'function') await o.provisionedLanguages();
            return built.runBuild(spec, o);
          },
        };
      },
    };
    set(hostModule, 'planBuildHost', host);
  }
  return { trace, facts, install, load, scripts };
}

// ---- the command line scenarios: this file is loaded with -r ahead of the entry -------------------------------------------------
if (require.main !== module && process.env.PLAN_PROBE_ROOT) {
  const probe = makeProbe(process.env.PLAN_PROBE_ROOT, process.env.PLAN_PROBE_SCENARIO);
  probe.install('import');
  process.on('exit', (code) => {
    fs.writeFileSync(process.env.PLAN_PROBE_OUT, JSON.stringify({ trace: probe.trace, exit: code }));
  });
}

// ---- the in-process scenarios ---------------------------------------------------------------------------------------------------
const ENV = 'https://contoso.crm.dynamics.com';

function inputFor(app, workspaceDir, spec, extra = {}) {
  return {
    env: ENV, spec, languageCode: undefined, changedOnly: false, workspaceDir,
    opts: { apply: false, livePlan: false, phases: undefined, profile: 'plan', nonInteractive: true, appDir: app, env: ENV, workspaceDir, ...extra },
  };
}

// A strict stand-in for process.stderr.write that keeps what was written, for the scenarios that read the progress lines.
function captureStderr(answer = true) {
  const lines = [];
  const real = process.stderr.write;
  process.stderr.write = function (chunk) { lines.push(String(chunk)); return answer; };
  return { lines, restore: () => { process.stderr.write = real; } };
}

const transient = () => Object.assign(new Error('Service Unavailable'), { statusCode: 503, phase: 'model' });

async function inProcess(root, scenario, run) {
  const probe = makeProbe(root, scenario);
  const { trace, facts } = probe;
  const app = path.join(run, 'app');
  const workspaceDir = path.join(run, 'workspace');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const spec = JSON.parse(process.env.PLAN_PROBE_SPEC);
  probe.install('import');
  const entry = require(path.join(probe.scripts, 'build-model-app.js'));
  const settle = async (p) => { try { const r = await p; return { ok: r.ok }; } catch (e) { return { rejected: e && e.message }; } };
  if (scenario === 'command-twice' || scenario === 'baseline-throws') {
    // A baseline an earlier apply left, so the diff since it is read and the spec annotated.
    fs.writeFileSync(path.join(workspaceDir, 'last-applied.json'), '{}');
    if (scenario === 'command-twice') probe.install('after-import');
    const err = captureStderr();
    try {
      facts.first = await settle(entry.runBuildCommand(inputFor(app, workspaceDir, spec)));
      if (scenario === 'command-twice') {
        probe.install('second');
        facts.second = await settle(entry.runBuildCommand(inputFor(app, workspaceDir, spec)));
      }
    } finally { err.restore(); }
    return { trace, facts };
  }
  // ---- what the retained exports offer a JavaScript caller -----------------------------------------------------------------------
  const err = captureStderr(false);
  try {
    // runBuildCommand with a retry allowance: the plan host's runner fails once with a transient 503, then plans.
    const hostModule = probe.load('host/build-plan-host.js');
    const stock = hostModule.planBuildHost;
    let attempts = 0;
    const seen = [];
    hostModule.planBuildHost = { async make(made) {
      const built = await stock.make(made);
      return { ...built, runBuild: async (s, o) => {
        attempts += 1;
        seen.push({ creates: typeof o.creates, connections: typeof o.connections, warned: o.warn('probe warning') });
        if (attempts === 1) throw transient();
        return built.runBuild(s, o);
      } };
    } };
    facts.retry = await settle(entry.runBuildCommand(inputFor(app, workspaceDir, spec, { maxRetries: 1, retryDelayMs: 0 })));
    facts.retry.attempts = attempts;
    facts.retry.runnerSaw = seen;
    facts.retry.retryLines = err.lines.filter((l) => l.includes('retrying')).length;
    hostModule.planBuildHost = stock;

    // runBuildCommand's input read once: a spec behind a getter that answers a different, invalid spec on its second read.
    let specReads = 0;
    const invalid = { ...spec, views: [{ entity: 'contoso_missing', name: 'Missing' }] };
    const once = inputFor(app, workspaceDir, undefined);
    Object.defineProperty(once, 'spec', { enumerable: true, get() { specReads += 1; return specReads === 1 ? spec : invalid; } });
    facts.specOnce = await settle(entry.runBuildCommand(once));
    facts.specOnce.reads = specReads;

    // buildModelApp over the caller's own dependency object: inherited and non-enumerable members, an apply-only getter that throws,
    // every read recorded.
    const reads = [];
    let latchThis = null;
    class Deps {
      async runBuild() { return { ok: true, dryRun: true, livePlan: false, planItems: [] }; }
    }
    const target = new Deps();
    Object.defineProperty(target, 'latchBindingGroups', { enumerable: false, value(groups) { latchThis = this; } });
    Object.defineProperty(target, 'verify', { enumerable: true, get() { throw new Error('apply-only verify read'); } });
    target.log = () => true;
    let proxy;
    proxy = new Proxy(target, {
      get(t, name, receiver) { if (typeof name === 'string') reads.push(name); return Reflect.get(t, name, receiver); },
      ownKeys(t) { reads.push('<ownKeys>'); return Reflect.ownKeys(t); },
    });
    facts.deps = await settle(entry.buildModelApp(spec, { apply: false, livePlan: false, appDir: app }, proxy));
    facts.deps.reads = reads;
    facts.deps.latchThisIsDeps = latchThis === proxy;

    // The backoff drawn on a retry: Math.random replaced by a strict function before the call, and again during the first attempt.
    const draws = [];
    const sleeps = [];
    const realRandom = Math.random;
    const strictRandom = (tag, value) => function () { draws.push([tag, this === Math ? 'Math' : typeof this]); return value; };
    Math.random = strictRandom('before', 0.1);
    let attempt = 0;
    try {
      facts.random = await settle(entry.buildModelApp(spec, { apply: false, livePlan: false, appDir: app, maxRetries: 1 }, {
        log: () => true,
        sleep: async (ms) => { sleeps.push(ms); },
        runBuild: async () => {
          attempt += 1;
          if (attempt === 1) { Math.random = strictRandom('during', 0.8); throw transient(); }
          return { ok: true, dryRun: true, livePlan: false, planItems: [] };
        },
      }));
    } finally { Math.random = realRandom; }
    facts.random.draws = draws;
    facts.random.sleeps = sleeps;

    // The clock a retry reads when the caller hands none: a strict Date.now answering 2,000 is installed before the call and replaced
    // by one answering 10,500 during the first attempt, which fails with a typed 429 asking for 9,000 ms, not before 11,000. The old
    // entry took Date.now where it resolved its dependencies and called it bare, so it waits 9,000 ms; the clock read late, as a
    // method of Date, would answer 10,500 and wait only the backoff. Jitter 0.5; the wait is observed, never slept.
    const throttled = () => Object.assign(new Error('Too Many Requests'), { statusCode: 429, phase: 'model', retryAfterMs: 9000, retryNotBefore: 11000 });
    const realNow = Date.now;
    const realSetTimeout = global.setTimeout;
    const clockOf = async (name, call) => {
      const reads = [];
      const waits = [];
      const strictNow = (tag, value) => function () { reads.push([tag, this === undefined ? 'bare' : this === Date ? 'Date' : typeof this]); return value; };
      const from = err.lines.length;
      Math.random = function () { return 0.5; };
      // Only a wait's own timer is observed and run at once: its callback is a promise's resolve function (native code).
      global.setTimeout = function (fn, ms, ...rest) {
        if (typeof fn === 'function' && /\[native code\]/.test(Function.prototype.toString.call(fn))) { waits.push(ms); return realSetTimeout(fn, 0, ...rest); }
        return realSetTimeout(fn, ms, ...rest);
      };
      Date.now = strictNow('before', 2000);
      let attempt = 0;
      const during = () => { attempt += 1; if (attempt === 1) { Date.now = strictNow('during', 10500); throw throttled(); } };
      let answer;
      try { answer = await settle(call(during, waits)); } finally { Date.now = realNow; Math.random = realRandom; global.setTimeout = realSetTimeout; }
      facts[name] = { ...answer, attempts: attempt, reads, waits, retryLines: err.lines.slice(from).filter((l) => l.includes('retrying')).map((l) => l.trim()) };
    };
    await clockOf('clockCommand', (during) => {
      hostModule.planBuildHost = { async make(made) {
        const built = await stock.make(made);
        return { ...built, runBuild: async (s, o) => { during(); return built.runBuild(s, o); } };
      } };
      return entry.runBuildCommand(inputFor(app, workspaceDir, spec, { maxRetries: 1 })).finally(() => { hostModule.planBuildHost = stock; });
    });
    await clockOf('clockLibrary', (during, waits) => entry.buildModelApp(spec, { apply: false, livePlan: false, appDir: app, maxRetries: 1 }, {
      log: (line) => { err.lines.push(String(line)); return true; },
      sleep: async (ms) => { waits.push(ms); },
      runBuild: async () => { during(); return { ok: true, dryRun: true, livePlan: false, planItems: [] }; },
    }));
  } finally { err.restore(); }
  return { facts };
}

// ---- running every scenario against a checkout ---------------------------------------------------------------------------------
const IN_PROCESS = Object.freeze(['command-twice', 'baseline-throws', 'exports']);
const COMMAND_LINE = Object.freeze(['cli-dry', 'uuid-invalid', 'uuid-valid', 'dispatcher-dry']);

function spawnAsync(args, options) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
  });
}

// A run folder's path is not the same text on every machine: macOS reaches the temp folder through a link (/var -> /private/var),
// a Windows runner through a short name (RUNNER~1), and on Linux and macOS the run's temporary workspaces sit in a folder that
// carries the user id (power-platform-skills-model-apps-<uid>). Each spelling becomes <run>, the id is dropped and line ends are LF.
function scrubberFor(run) {
  const spellings = [...new Set([fs.realpathSync.native(run), run])].flatMap((p) => [p, p.replace(/\\/g, '/')]);
  return (text) => spellings.reduce((t, p) => t.split(p).join('<run>'), String(text))
    .replace(/power-platform-skills-model-apps-\d+/g, 'power-platform-skills-model-apps').replace(/\r\n/g, '\n');
}

async function runScenario(root, scenario, spec) {
  const os = require('node:os');
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-probe-'));
  const scrub = scrubberFor(run);
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_NONINTERACTIVE: '', PLAN_PROBE_SPEC: JSON.stringify(spec) };
  try {
    if (IN_PROCESS.includes(scenario)) {
      const r = await spawnAsync([__filename, root, scenario, run], { env });
      const last = r.stdout.trim().split('\n').pop();
      return { status: r.status, answer: JSON.parse(scrub(last)) };
    }
    const app = path.join(run, 'app');
    fs.mkdirSync(app);
    // A view of a table the spec does not declare makes the spec invalid: the plan refuses it before a run id is drawn.
    const s = scenario === 'uuid-invalid' ? { ...spec, views: [...(spec.views || []), { entity: 'contoso_nothere', name: 'Nope' }] } : spec;
    fs.writeFileSync(path.join(app, 'app-spec.json'), JSON.stringify(s));
    const ws = path.join(run, 'ws');
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, 'last-applied.json'), '{}');
    const o = path.join(run, 'probe.json');
    const penv = { ...env, PLAN_PROBE_ROOT: root, PLAN_PROBE_SCENARIO: scenario, PLAN_PROBE_OUT: o };
    let args;
    if (scenario === 'dispatcher-dry') {
      fs.writeFileSync(path.join(app, 'request.json'), JSON.stringify({ env: ENV, workspaceDir: ws, spec: s, options: { appDir: app, livePlan: false, profile: 'plan' } }));
      args = ['-r', __filename, path.join(root, 'scripts', 'modelapps.js'), 'app.plan', '--input', '@request.json'];
    } else {
      // `--spec=@file`: the whole composition, whose bindings this probe replaces. `--spec @file` is the same plan over the command's own
      // offline composition, which takes none of them (offline-plan-composition.test.js holds the two to one output).
      args = ['-r', __filename, path.join(root, 'scripts', 'build-model-app.js'), '--env', ENV, '--spec=@app-spec.json', '--non-interactive', '--no-live-plan', '--workspace', ws];
    }
    const r = await spawnAsync(args, { cwd: app, env: penv });
    return {
      status: r.status,
      answer: fs.existsSync(o) ? JSON.parse(fs.readFileSync(o, 'utf8')) : null,
      stdout: scrub(r.stdout),
      stderr: scrub(r.stderr),
    };
  } finally {
    fs.rmSync(run, { recursive: true, force: true });
  }
}

// Every scenario against the checkout at `root` (its plugins/model-apps folder), side by side, each in processes of its own.
async function runScenarios(root, spec) {
  const names = [...IN_PROCESS, ...COMMAND_LINE];
  const answers = await Promise.all(names.map((name) => runScenario(path.resolve(root), name, spec)));
  return Object.fromEntries(names.map((name, i) => [name, answers[i]]));
}

if (require.main === module && process.argv[2] === '--record') {
  // node plan-capture-probe.js --record <pluginRoot of the reference checkout>: writes fixtures/plan-node-captures.json. The spec is
  // this checkout's route oracle build spec, so the reference and this checkout plan the same app.
  const { specs } = require('../fixtures/route-oracle/build/scenarios.js');
  runScenarios(process.argv[3], specs.appSpec()).then((answers) => {
    fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'plan-node-captures.json'), `${JSON.stringify(answers, null, 1)}\n`);
  }, (error) => { process.stderr.write(`${error && error.stack}\n`); process.exit(1); });
} else if (require.main === module) {
  const [root, scenario, run] = process.argv.slice(2);
  inProcess(path.resolve(root), scenario, run).then(
    (answer) => { process.stdout.write(`${JSON.stringify(answer)}\n`); process.exit(0); },
    (error) => { process.stdout.write(`${JSON.stringify({ crashed: String(error && error.stack) })}\n`); process.exit(1); },
  );
}

module.exports = { OBSERVED, ENV, runScenarios };
