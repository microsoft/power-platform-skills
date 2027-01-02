'use strict'; // @test area=cli layer=entry kind=guard
// The plan's input as the command line hands it to the engine, observed in the real command lines: build-model-app.js's dry run and the
// dispatcher's app.plan (modelapps.js), each started as a maker starts it, in a fresh Node process.
//
// The Node host (scripts/host/engine-node-core.js) encodes each request into fresh objects of its own and hands that encoding to the engine
// to freeze in place rather than copy again (engine/snapshot.js `adopt`), so a large spec is held once. That is safe only while three things
// hold, and they are checked here on the encoding the host actually made, not on a hand-built input:
//   - the adopted encoding is frozen all the way down: a strict-mode write to a nested member throws TypeError;
//   - it is handed over once: the host's set of owned inputs has given it up by the time the plan runs, and nothing else is adopted;
//   - nothing anyone else holds is frozen: the command line's own request stays writable, and the plan's delegate (the files port's
//     source check, which is handed the spec the plan works on) gets a mutable copy of its own, neither the encoding nor the caller's.
// And the observation must change nothing: each route's stdout, stderr, exit status and file effects are byte for byte those of the same
// command line run without it, its plan labels are the build-plan goldens (golden/plan.*.txt), and the dispatcher's payload is the direct
// command's result.
//
// How it is observed: this file is also its own probe. Preloaded into the command line's process (`--require <this file>` with
// DISPATCHER_FREEZE_PROBE naming a record file), it defines no test; it wraps, before the entry script loads, the three places the
// hand-over passes (the owned-input set's `add`, the host's engine factories' `run`, and the source check's export), and writes what it
// saw to the record file when the process exits. It writes nothing to stdout or stderr and no file in the run's folder.
//
// Two further groups measure memory and time and are meaningful only on a quiet machine, so they run only with DISPATCHER_FREEZE_QUIET=1
// (a loaded machine moves every figure; nothing here is tuned to one):
//   - the same command through the dispatcher and directly, on the same generated input and set-up (helpers/memory-budget.js): app.verify
//     against verify-model-app.js, and app.plan against the direct dry run. Reported as signed deltas (dispatcher minus direct) of peak
//     heap, peak resident set and wall time, in MiB and MB. No ceiling is set for the dispatcher: these are a report, and the only thing
//     asserted is that each arm ran the script and operation it names. The input is the harness's generated `r220`, not a recorded
//     historical input;
//   - the direct dry plan's approved targets: r220 within 1.3 s and 115 MiB, completing under an 80 MiB old-space limit; wide within
//     1.0 s and 65 MiB, completing under 48 MiB; small within 26 MiB, completing under 24 MiB. Each part is its own subtest, so every
//     one reports whatever another does: every unrestricted sample within the peak ceiling, every one within the wall ceiling, the run
//     at the old-space limit exiting 0, printing what the unrestricted run printed, and making as many requests.
//     The same inputs are measured on the release this one replaces too (helpers/downgrade-release.js, or the plugins/model-apps folder
//     DISPATCHER_FREEZE_RELEASE names), in the same session, alternating with this checkout. Every run must print what the release
//     prints and send the requests it sends, and each input must be no worse than the release: this checkout's second lowest
//     unrestricted peak at most the release's and the input's margin (PLAN_GATE says how each was measured, steadyPeak why the second).
//     Each Node version prints one table of all of it (plan gate on Node vX), to be read as it is.
// DISPATCHER_FREEZE_PARENT (optional) names another checkout's plugins/model-apps folder (an earlier commit's): each route is then also
// run on it, without the probe, and must print, exit and leave files exactly as this checkout does.

const PROBE_RECORD = process.env.DISPATCHER_FREEZE_PROBE;
if (PROBE_RECORD && require.main !== module) installProbe(PROBE_RECORD);
else defineTests();

function installProbe(recordFile) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const at = (rel) => path.join(PLUGIN_ROOT, ...rel.split('/'));
  const { LocalInputs } = require(at('engine/support/local-inputs.js'));
  const core = require(at('scripts/host/engine-node-core.js'));
  const contentHash = require(at('scripts/host/content-hash.js'));
  const record = { script: path.basename(process.argv[1] || ''), ops: [], adopted: 0, delegate: [] };
  const callers = [];
  let owner = null;
  let adopted = null;

  // The host hands an encoding over by adding it to its LocalInputs set (engine-node-core.js `ownedInputs.add(input)`); LocalInputs has
  // no `add` of its own, so one defined on its prototype sees every hand-over and then does exactly what WeakSet's does.
  Object.defineProperty(LocalInputs.prototype, 'add', {
    value: function add(value) {
      record.adopted += 1;
      owner = this;
      adopted = value;
      return WeakSet.prototype.add.call(this, value);
    },
    writable: true,
    configurable: true,
  });

  // The request each command line hands its engine, as it handed it: build-model-app.js takes its engine from
  // createStockBuildCliPlanEngineInternal (destructured as it loads, after this), the dispatcher from createNodeEngine (read off the module
  // at each call by host/engine-node-host.js).
  for (const name of ['createNodeEngine', 'createStockBuildCliPlanEngineInternal']) {
    const make = core[name];
    core[name] = function engineFactory(...args) {
      const engine = make.apply(this, args);
      return Object.freeze({
        describe: engine.describe,
        run: (request, hooks) => {
          callers.push(request);
          record.ops.push(request && typeof request.op === 'string' ? request.op : null);
          return engine.run(request, hooks);
        },
      });
    };
  }

  // Writes a value back where it is: nothing changes, but a frozen object refuses the write, in strict mode with a TypeError.
  const writeBack = (spec) => {
    const entity = spec && typeof spec === 'object' && Array.isArray(spec.entities) ? spec.entities[0] : undefined;
    if (!entity || typeof entity !== 'object') return 'nothing to write';
    try {
      const value = entity.schemaName;
      entity.schemaName = value;
      return 'written';
    } catch (error) {
      return error instanceof TypeError ? 'TypeError' : `threw ${error && error.name}`;
    }
  };

  // The plan hands the spec it works on to the files port's source check (engine/build/plan-run.js `files.appSourceFileErrors`), which
  // both routes reach through this module's export: build-model-app.js's lazy binding reads it at its first call, the Node host's stock
  // files port at each call.
  const check = contentHash.appSourceFileErrors;
  contentHash.appSourceFileErrors = function appSourceFileErrors(spec, ...rest) {
    const caller = callers[callers.length - 1];
    const callerInput = caller && caller.input;
    record.delegate.push({
      adoptedWrite: adopted ? writeBack(adopted.spec) : 'nothing adopted',
      stillOwned: owner ? WeakSet.prototype.has.call(owner, adopted) : null,
      adoptedIsCallerInput: Boolean(adopted) && (adopted === callerInput || (callerInput && adopted.spec === callerInput.spec)),
      callerWrite: callerInput ? writeBack(callerInput.spec) : 'no caller input',
      delegateIsAdopted: Boolean(adopted) && spec === adopted.spec,
      delegateIsCaller: Boolean(callerInput) && spec === callerInput.spec,
      delegateFrozen: Object.isFrozen(spec),
      delegateWrite: writeBack(spec),
      delegateEqualsAdopted: Boolean(adopted) && require('node:util').isDeepStrictEqual(spec, adopted.spec),
    });
    return check.call(this, spec, ...rest);
  };

  process.on('exit', () => fs.writeFileSync(recordFile, JSON.stringify(record)));
}

function defineTests() {
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const { GOLDEN_DIR } = require('../helpers/golden.js');
  // Loaded first: its folders are removed after this file's last test (helpers/temp-dirs.js), helpers/memory-budget.js's included.
  const { makeTempDir, childConfigDir } = require('../helpers/temp-dirs.js');
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawn } = require('node:child_process');
  const { isDeepStrictEqual } = require('node:util');

  const ENV_URL = 'https://contoso.crm.dynamics.com';
  const QUIET = process.env.DISPATCHER_FREEZE_QUIET === '1';
  const PARENT = process.env.DISPATCHER_FREEZE_PARENT ? path.resolve(process.env.DISPATCHER_FREEZE_PARENT) : null;
  const { RELEASES, releaseRoot, placedLikeRelease } = require('../helpers/downgrade-release.js');
  const RELEASE = process.env.DISPATCHER_FREEZE_RELEASE ? path.resolve(process.env.DISPATCHER_FREEZE_RELEASE) : QUIET ? releaseRoot(RELEASES[0]) : null;
  const OPT_OUTS = { POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' };
  // The seconds, and the sampled peak against a fixed ceiling a few percent above it, are judged on a developer's quiet machine alone:
  // both move with the machine. The CI job that runs these limits (test-model-apps-limits) sets LIMITS_ON_HOSTED_RUNNER=1 and judges the
  // rest: that a run completes under its heap limit, with the same output and requests, and holds no more than the release beside it. The
  // reports, which bind nothing, stay for a quiet machine too.
  const QUIET_MACHINE = process.env.LIMITS_ON_HOSTED_RUNNER !== '1';
  const MIB = 1024 * 1024;

  // The two samples the build-plan goldens are made from (golden.test.js: planFor with sampleData and publish), planned the same way on
  // the command line: the direct dry run by its flags, the dispatcher by its --input file (its app.plan takes no such flags).
  const SAMPLES = ['project-tracker', 'support-desk'];
  const PLAN_OPTIONS = { options: { sampleData: true, publish: true } };
  const ROUTES = {
    direct: { script: 'build-model-app.js', args: ['--env', ENV_URL, '--spec', '@app-spec.json', '--no-live-plan', '--sample-data', '--publish'] },
    dispatcher: { script: 'modelapps.js', args: ['app.plan', '--env', ENV_URL, '--spec', '@app-spec.json', '--input', '@plan-input.json', '--no-live-plan'] },
  };

  // Every file under `dir`, as `relative/path: sha256` (folders as `relative/`), sorted: what a run left behind, its temp folder included.
  function filesOf(dir) {
    const out = [];
    const walk = (at) => {
      for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
        const full = path.join(at, entry.name);
        const rel = path.relative(dir, full).split(path.sep).join('/');
        if (entry.isDirectory()) { out.push(`${rel}/`); walk(full); } else out.push(`${rel}: ${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`);
      }
    };
    walk(dir);
    return out.sort();
  }

  // One command line in `run` (its own temp folder inside it), as a maker starts it; `probe` preloads this file and names its record file
  // (outside `run`, so it is no file effect of the run). Answers the raw bytes and what the run left.
  function runRoute({ plugin = PLUGIN_ROOT, route, run, probe = null }) {
    const tmp = path.join(run, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    // Not this runner's child: without NODE_TEST_CONTEXT it runs as a maker's would, and its telemetry log goes to this file's folder.
    const env = { ...process.env, ...OPT_OUTS, POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), TEMP: tmp, TMP: tmp, TMPDIR: tmp };
    for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'DISPATCHER_FREEZE_PROBE']) delete env[name];
    if (probe) env.DISPATCHER_FREEZE_PROBE = probe;
    const { script, args } = ROUTES[route];
    const argv = [...(probe ? ['--require', __filename] : []), path.join(plugin, 'scripts', script), ...args];
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, argv, { cwd: run, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const out = [];
      const err = [];
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => err.push(c));
      child.on('error', reject);
      child.on('close', (code, signal) => resolve({
        status: code === null ? signal : code,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
        files: filesOf(run),
        record: probe && fs.existsSync(probe) ? JSON.parse(fs.readFileSync(probe, 'utf8')) : null,
      }));
    });
  }

  // A fresh folder holding the sample as app-spec.json and the dispatcher's plan options; `spec` replaces the sample's content.
  function prepare(root, name, sample, spec = null) {
    const run = path.join(root, name);
    fs.mkdirSync(run, { recursive: true });
    const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', `app-spec.${sample}.json`), 'utf8');
    fs.writeFileSync(path.join(run, 'app-spec.json'), spec ? JSON.stringify(spec(JSON.parse(text))) : text);
    fs.writeFileSync(path.join(run, 'plan-input.json'), JSON.stringify(PLAN_OPTIONS));
    return run;
  }

  // Each route of each scenario: run once as it is and once with the probe, in two folders made alike. Run once for the whole file (the
  // cases below read the same runs), the scenarios side by side.
  let routeRuns = null;
  function allRouteRuns() {
    if (routeRuns) return routeRuns;
    const root = makeTempDir('dispatcher-freeze-');
    const scenarios = [
      ...SAMPLES.map((sample) => ({ name: sample, sample })),
      // An App Spec the validation refuses: both routes exit 1, and the probe must not change how.
      { name: 'refused', sample: 'project-tracker', spec: (spec) => ({ ...spec, entities: [] }) },
    ];
    routeRuns = Promise.all(scenarios.map(async (scenario) => {
      const runs = {};
      for (const route of Object.keys(ROUTES)) {
        const plain = await runRoute({ route, run: prepare(root, `${scenario.name}-${route}-plain`, scenario.sample, scenario.spec) });
        const probed = await runRoute({ route, run: prepare(root, `${scenario.name}-${route}-probed`, scenario.sample, scenario.spec), probe: path.join(root, `${scenario.name}-${route}.record.json`) });
        const parent = PARENT ? await runRoute({ plugin: PARENT, route, run: prepare(root, `${scenario.name}-${route}-parent`, scenario.sample, scenario.spec) }) : null;
        runs[route] = { plain, probed, parent };
      }
      return { ...scenario, runs };
    })).then((all) => ({ root, scenarios: Object.fromEntries(all.map((s) => [s.name, s])) }));
    return routeRuns;
  }
  // The plan a dry run printed, as the goldens write it: one `phase<TAB>label` line per item.
  const planLines = (payload) => `${payload.planItems.map((item) => `${item.phase}\t${item.label}`).join('\n')}\n`;
  const golden = (sample) => fs.readFileSync(path.join(GOLDEN_DIR, `plan.${sample}.txt`), 'utf8').replace(/\r\n/g, '\n');

  test('the encoding the host adopts is frozen and handed over once; the caller\'s input stays writable and the delegate gets a copy of its own', async () => {
    const { scenarios } = await allRouteRuns();
    for (const sample of SAMPLES) {
      for (const [route, { script }] of Object.entries(ROUTES)) {
        const { probed } = scenarios[sample].runs[route];
        const at = `${sample} through ${script}`;
        assert.equal(probed.status, 0, `${at}: ${probed.stderr}`);
        const { record } = probed;
        assert.ok(record, `${at}: the probe wrote no record`);
        assert.equal(record.script, script, at);
        assert.deepEqual(record.ops, ['app.plan'], at);
        assert.equal(record.adopted, 1, `${at}: one encoding handed over`);
        assert.equal(record.delegate.length, 1, `${at}: the plan reached its source check once`);
        const [seen] = record.delegate;
        assert.equal(seen.adoptedWrite, 'TypeError', `${at}: a strict write to a nested member of the adopted encoding throws`);
        assert.equal(seen.stillOwned, false, `${at}: the host's set gave the encoding up as it was admitted`);
        assert.equal(seen.adoptedIsCallerInput, false, `${at}: the encoding is the host's own, not the caller's`);
        assert.equal(seen.callerWrite, 'written', `${at}: the caller's own input stays writable`);
        assert.equal(seen.delegateIsAdopted, false, `${at}: the delegate is not lent the adopted encoding`);
        assert.equal(seen.delegateIsCaller, false, `${at}: the delegate is not lent the caller's spec`);
        assert.equal(seen.delegateFrozen, false, `${at}: the delegate's copy is its own to change`);
        assert.equal(seen.delegateWrite, 'written', at);
        assert.equal(seen.delegateEqualsAdopted, true, `${at}: the delegate's copy holds what was admitted`);
      }
    }
  });

  test('each route prints, exits and leaves files exactly as it does unobserved; its plan is the golden; the dispatcher answers the direct result', async () => {
    const { scenarios } = await allRouteRuns();
    for (const scenario of Object.values(scenarios)) {
      for (const [route, { script }] of Object.entries(ROUTES)) {
        const { plain, probed, parent } = scenario.runs[route];
        const at = `${scenario.name} through ${script}`;
        const compared = [['observed', probed], ...(parent ? [['parent', parent]] : [])];
        for (const [label, other] of compared) {
          assert.equal(other.status, plain.status, `${at} (${label}): exit status`);
          assert.ok(other.stdout.equals(plain.stdout), `${at} (${label}): stdout bytes differ\n${other.stdout}\n---\n${plain.stdout}`);
          assert.ok(other.stderr.equals(plain.stderr), `${at} (${label}): stderr bytes differ\n${other.stderr}\n---\n${plain.stderr}`);
          assert.deepEqual(other.files, plain.files, `${at} (${label}): files left`);
        }
      }
      const { direct, dispatcher } = scenario.runs;
      if (scenario.name === 'refused') {
        assert.equal(direct.plain.status, 1, direct.plain.stderr.toString());
        assert.equal(dispatcher.plain.status, 1, dispatcher.plain.stderr.toString());
        const envelope = JSON.parse(dispatcher.plain.stdout.toString('utf8'));
        assert.equal(envelope.op, 'app.plan');
        assert.equal(envelope.result.ok, false, 'the plan itself failed its validation');
        continue;
      }
      assert.equal(direct.plain.status, 0, direct.plain.stderr.toString());
      assert.equal(dispatcher.plain.status, 0, dispatcher.plain.stderr.toString());
      const result = JSON.parse(direct.plain.stdout.toString('utf8'));
      const lines = dispatcher.plain.stdout.toString('utf8').split('\n').filter(Boolean);
      assert.equal(lines.length, 1, 'the dispatcher prints one envelope');
      const envelope = JSON.parse(lines[0]);
      // The build-plan goldens, byte for byte (line endings aside), on both routes.
      assert.equal(planLines(result), golden(scenario.sample), `${scenario.name}: the direct dry run's plan is the golden`);
      assert.equal(planLines(envelope.result.payload), golden(scenario.sample), `${scenario.name}: the dispatcher's plan is the golden`);
      // The dispatcher's answer, compared with the direct command's own: the envelope names the operation, its payload is the printed result.
      assert.deepEqual([envelope.ok, envelope.op, envelope.result.ok], [true, 'app.plan', true]);
      assert.deepEqual(envelope.result.payload, result, `${scenario.name}: the dispatcher's payload is the direct result`);
      assert.ok(dispatcher.plain.stderr.equals(direct.plain.stderr), `${scenario.name}: the plan printed on stderr is printed the same way`);
      assert.deepEqual(dispatcher.plain.files, direct.plain.files, `${scenario.name}: the same files left`);
    }
  });

  // ---------------------------------------------------------------------------------------------------------------------------------
  // Quiet-machine measurements (DISPATCHER_FREEZE_QUIET=1), through helpers/memory-budget.js: the repository's fake Dataverse, a fresh
  // child per run, its peak heap (12 ms samples and --trace-gc), peak resident set and wall time.
  const quiet = QUIET ? {} : { skip: 'measures memory and time: run on a quiet machine with DISPATCHER_FREEZE_QUIET=1' };
  const report = QUIET && !QUIET_MACHINE ? { skip: 'a report that binds nothing: run it on a quiet machine' } : quiet;
  const PAIRS = 3;
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const signed = (n, digits = 1) => `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`;

  // The dispatcher's arm of each pair: the operation's command line through modelapps.js, with the direct command's own arguments.
  function dispatched(command, op) {
    return { name: `dispatch-${op}`, script: 'modelapps.js', args: (run, ...rest) => [op, ...command.args(run, ...rest)], ...(command.setup ? { setup: command.setup } : {}) };
  }

  // What a measured run printed, its run folder named <run>: each line as its JSON value, or as `{ unparsed }` when it is not JSON. Read from
  // the bytes as written: with --trace-gc, V8's trace lines share stdout, and one cut in two around the program's own write can start the
  // program's line, e.g.
  //   [4242:0x1d4e0b9f000]      310 ms: Mark-Compact (reduce) 18.2 (21.0) -> 17.9 (19.0) MB, pooled: 0 MB, 9.1 / 0.0 ms  (+ 4.4 ms in 2 steps since start of marking, biggest step 3.1 ms, walltime since start of marking 14 ms) (average mu = 0.48, current mu = 0.35) fin{"ok":true,...}
  //   al marking via stack guard; GC in old space requested
  // so the harness's `stdout` (trace lines taken out) can lose it. Only a whole trace line is taken out: one that stands alone, or one whose two
  // halves - what stands before the program's `{` and the line after the program's own - read together as one. Everything else is the program's.
  // V8 writes each in GCTracer::Print (src/heap/gc-tracer.cc): the collector, its sizes and times, "<why it ran>; <why this collector, or nothing>".
  // The two lists below are all the texts for either in the V8 that Node 20.20.2, 22.24.0, 24.24.0 and 26.15.1 carry
  // (https://github.com/nodejs/node/tree/v26.15.1/deps/v8, and the same folder at the other tags): the first is ToString(GarbageCollectionReason) in
  // src/common/globals.h (Node 20: Heap::GarbageCollectionReasonToString in src/heap/heap.cc), the second Heap::SelectGarbageCollector in
  // src/heap/heap.cc. A new major version of Node can bring more. A reason not listed is no trace line, so an unknown one fails the comparison rather
  // than hide what the program printed.
  const WHY = [
    'allocation failure', 'allocation limit', 'background allocation failure', 'context disposal', 'counters extension', 'CppHeap allocation failure', 'debugger', 'deserialize',
    'external finalize', 'external memory pressure', 'finalize concurrent MinorMS', 'finalize incremental marking via stack guard', 'finalize incremental marking via task',
    'finalize MinorMC', 'finalize MinorMS for major GC', 'frozen', 'full hash-table', 'global allocation limit', 'heap profiler', 'idle context disposal', 'last resort',
    'low memory notification', 'make heap iterable', 'measure memory', 'memory pressure', 'memory reducer', 'runtime', 'sampling profiler', 'snapshot creator', 'task', 'testing', 'unknown',
  ];
  const WHY_THIS_COLLECTOR = [
    'Concurrent MinorMS needs finalization', 'finalize MinorMC', 'GC in old space forced by flags', 'GC in old space requested', 'Incremental marking forced finalization',
    'Incremental marking needs finalization', 'MinorMS finalization for starting major GC', 'scavenge might not succeed',
  ];
  const TRACE = new RegExp([
    /^\[\d+:(?:0x)?[0-9a-fA-F]+\]\s+\d+ ms: (?:Incremental |Minor )?(?:Scavenge|Mark-Compact|Mark-Sweep)(?: \([a-z ]+\))* [\d.]+ \([\d.]+\) -> [\d.]+ \([\d.]+\) MB, (?:pooled: [\d.]+ MB, )?/,
    /[\d.]+ \/ [\d.]+ ms(?:\s+\(\+ [\d.]+ ms in \d+ steps since start of marking, biggest step [\d.]+ ms, walltime since start of marking [\d.]+ ms\))?(?:\s+\(average mu = [\d.]+, current mu = [\d.]+\))? /,
    new RegExp(`(?:${WHY.join('|')});?\\s*(?:${WHY_THIS_COLLECTOR.join('|')})?\\s*$`),
  ].map((part) => part.source).join(''));
  const isTrace = (line) => TRACE.test(line);
  function printed(result) {
    const text = result.stdoutBytes.toString('utf8');
    const named = text.split(JSON.stringify(result.run).slice(1, -1)).join('<run>').split(result.run).join('<run>');
    const lines = named.split(/\r?\n/);
    const values = [];
    for (let i = 0; i < lines.length; i += 1) {
      let line = lines[i];
      if (line === '' || isTrace(line)) continue;
      const at = line.indexOf('{');
      // The rest of a cut line is looked for first: V8 can be cut just before its closing `; `, and what comes before that reads as a whole line too.
      if (at > 0 && lines[i + 1] && isTrace(line.slice(0, at) + lines[i + 1])) { line = line.slice(at); i += 1; }
      else if (at > 0 && isTrace(line.slice(0, at))) line = line.slice(at);
      try { values.push(JSON.parse(line)); } catch { values.push({ unparsed: line }); }
    }
    return values;
  }

  // What a measured run did, all but its memory and time: its exit, what it printed on both streams and the requests it sent (`asked`, sorted:
  // requests sent at once arrive in no fixed order).
  const doneBy = (result, asked) => ({ status: result.status, printed: printed(result), stderr: result.stderr, requests: result.requests, asked: [...asked].sort() });
  // Every run of this checkout and of the release control did the same.
  function assertSameAsRelease(input, runs, releases) {
    for (const [which, all] of [['this checkout', runs], ['the release', releases]]) {
      all.forEach((run, i) => assert.deepEqual(run, releases[0], `${input}: run ${i + 1} of ${which} did not do what the release does`));
    }
  }
  test('the release control fails on any difference but memory and time: another plan, message, request or exit', () => {
    const line = (plan) => Buffer.from(`${JSON.stringify({ ok: true, planItems: [plan] })}\n`);
    const run = (over = {}, asked = ['GET /api/data/v9.2/WhoAmI']) => doneBy({ status: 0, run: 'C:\\run-1', stdoutBytes: line('create table'), stderr: 'Plan', requests: asked.length, peakMiB: 20, seconds: 1, ...over }, asked);
    assertSameAsRelease('small', [run({ peakMiB: 99, seconds: 9 }), run()], [run(), run({ peakMiB: 1 })]);
    for (const [what, other] of [
      ['plan', run({ stdoutBytes: line('create another table') })], ['message', run({ stderr: 'Another plan' })], ['exit', run({ status: 1 })],
      ['request', run({}, ['GET /api/data/v9.2/organizations'])], ['number of requests', run({}, [])],
    ]) {
      assert.throws(() => assertSameAsRelease('small', [run(), other], [run()]), /run 2 of this checkout did not do what the release does/, what);
      assert.throws(() => assertSameAsRelease('small', [run()], [run(), other]), /run 2 of the release did not do what the release does/, what);
    }
  });

  test('the release control reads past V8\u2019s own trace lines, whole or cut in two, and past nothing else on stdout', () => {
    const json = JSON.stringify({ ok: true, planItems: ['create table'] });
    const scavenge = '[4242:0x1d4e0b9f000]       33 ms: Scavenge (during sweeping) 4.1 (5.0) -> 3.9 (6.0) MB, pooled: 0.0 MB, 0.52 / 0.00 ms (average mu = 1.000, current mu = 1.000) allocation failure; ';
    // As Node 20 and 22 write one on Windows: the address in capitals with no 0x, and two spaces before the averages.
    const older = '[4242:0000021C6F0A1000]       52 ms: Scavenge (interleaved) 4.1 (5.0) -> 3.9 (6.0) MB, 0.52 / 0.00 ms  (average mu = 1.000, current mu = 1.000) task; ';
    const [head, tail] = ['[4242:0x1d4e0b9f000]      310 ms: Mark-Compact (reduce) 18.2 (21.0) -> 17.9 (19.0) MB, pooled: 0 MB, 9.1 / 0.0 ms  (+ 4.4 ms in 2 steps since start of marking, biggest step 3.1 ms, walltime since start of marking 14 ms) (average mu = 0.48, current mu = 0.35) fin', 'alize incremental marking via stack guard; GC in old space requested'];
    // One that Node 26 wrote in CI on Windows, and one of the minor mark-sweep, which only a flag turns on.
    const forced = '[2816:000001E8E9EBA000]      224 ms: Incremental Mark-Compact 52.1 (61.4) -> 31.1 (55.9) MB, pooled: 11.5 MB, 18.65 / 0.00 ms (+ 14.8 ms in 438 steps since start of marking, biggest step 0.2 ms, walltime since start of marking 63 ms) (average mu = 0.850, current mu = 0.850) allocation failure; Incremental marking forced finalization';
    const minor = scavenge.replace('Scavenge (during sweeping)', 'Minor Mark-Sweep').replace('allocation failure; ', 'finalize MinorMS for major GC; MinorMS finalization for starting major GC');
    const of = (...lines) => printed({ run: 'C:\\run-1', stdoutBytes: Buffer.from(`${lines.join('\n')}\n`) });
    const alone = of(json);
    assert.deepEqual(alone, [JSON.parse(json)]);
    for (const [what, lines] of [['a trace line before and after', [scavenge, json, head + tail]], ['the older form', [older, json, older.replace('0.52', '0.61')]], ['one cut around the program\u2019s line', [head + json, tail]], ['one cut before its closing words', [scavenge.slice(0, -2) + json, scavenge.slice(-2)]], ['one cut before its last space', [scavenge.slice(0, -1) + json, scavenge.slice(-1)]], ['one with no line end of its own', [scavenge + json]], ['a marking that was forced to its end', [forced, json, forced]], ['a minor mark-sweep', [minor, json]]]) assert.deepEqual(of(...lines), alone, what);
    for (let at = 1; at < forced.length; at += 1) assert.deepEqual(of(forced.slice(0, at) + json, forced.slice(at)), alone, `cut after ${forced.slice(0, at)}`);
    for (const [what, lines] of [
      ['text before the JSON', [`debug: ${json}`]], ['a line before it', ['debug', json]], ['a line after it', [json, 'debug']], ['text in a cut trace line', [`${head}debug: ${json}`, tail]],
      ['text after a trace line', [`${scavenge}debug`, json]], ['the second half of a trace line alone', [json, tail]],
      ['a reason V8 does not have', [scavenge.replace('allocation failure', 'allocation success'), json]], ['a choice of collector V8 does not have', [forced.replace('forced finalization', 'forced a pause'), json]],
    ]) assert.notDeepEqual(of(...lines), alone, what);
  });

  // The arm's identity, read off what it printed: the dispatcher prints one envelope naming the operation; the direct command prints its
  // own result, which is no envelope.
  function identity(result) {
    const values = printed(result);
    const [first = {}] = values;
    return { envelope: values.length === 1 && typeof first.op === 'string' && 'result' in first, op: first.op, ok: first.ok };
  }

  for (const [direct, op, input] of [['verify', 'app.verify', 'r220'], ['dry', 'app.plan', 'r220']]) {
    test(`quiet: ${op} through the dispatcher against ${direct === 'dry' ? 'the direct dry run' : 'verify-model-app.js'}, paired on ${input} (a generated input, not the historical one)`, report, async (t) => {
      const { measure, COMMANDS } = require('../helpers/memory-budget.js');
      const arms = { direct: COMMANDS[direct], dispatcher: dispatched(COMMANDS[direct], op) };
      const deltas = { heap: [], rss: [], wall: [] };
      for (let pair = 0; pair < PAIRS; pair += 1) {
        // Alternated, so a drift of the machine's load does not fall on one arm.
        const order = pair % 2 === 0 ? ['direct', 'dispatcher'] : ['dispatcher', 'direct'];
        const runs = {};
        for (const arm of order) runs[arm] = await measure({ command: arms[arm], input });
        for (const arm of order) assert.equal(runs[arm].status, 0, `${arm}: ${runs[arm].stderr.slice(-2000)}`);
        assert.deepEqual(identity(runs.dispatcher), { envelope: true, op, ok: true }, 'the dispatcher arm ran the operation through modelapps.js');
        assert.equal(identity(runs.direct).envelope, false, 'the direct arm ran the command itself');
        deltas.heap.push(runs.dispatcher.peakMiB - runs.direct.peakMiB);
        deltas.rss.push(runs.dispatcher.rssMiB - runs.direct.rssMiB);
        deltas.wall.push(runs.dispatcher.seconds - runs.direct.seconds);
        t.diagnostic(`pair ${pair + 1} (${order.join(' then ')}): direct ${runs.direct.peakMiB} MiB heap, ${runs.direct.rssMiB} MiB RSS, ${runs.direct.seconds} s; dispatcher ${runs.dispatcher.peakMiB} MiB heap, ${runs.dispatcher.rssMiB} MiB RSS, ${runs.dispatcher.seconds} s`);
      }
      const mb = (mib) => (mib * MIB) / 1e6;
      t.diagnostic(`median dispatcher - direct over ${PAIRS} pairs: peak heap ${signed(median(deltas.heap))} MiB (${signed(mb(median(deltas.heap)))} MB), RSS ${signed(median(deltas.rss))} MiB (${signed(mb(median(deltas.rss)))} MB), wall ${signed(median(deltas.wall))} s`);
    });
  }

  // The direct dry plan's approved targets, per input. Every part below is a subtest of its own, so a missed peak still shows whether
  // the run at the limit completed with the same output and requests, and the other way round.
  //
  // `marginMiB`: how far above the release's peak (steadyPeak) this checkout's may be. A peak is sampled between collections, so one build's own
  // runs differ: over 30 runs of one tree on Node 26, wide by 13.3 MiB and small by 0.1; r220, collected on one thread, by 0.2, and two trees that
  // hold the same by 1.4. Without a margin the comparison fails by chance as soon as the release is as light as this checkout; each margin is above
  // that spread and below what a release has moved an input by (from 2.30.0 to 2.31.0: 28, 16 to 23 and 14 MiB).
  //
  // `nodeFlags`: r220 peaks at about 86 or about 97 MiB, by whether V8's marking, which runs on a thread of its own, is done before the top. That is
  // a matter of time and not of memory: the same tree shows both, a build that only starts sooner can show the high one every time, and one that
  // holds more could hide under it. With the collector on the main thread it is collected at the same points in every run.
  const PLAN_GATE = [
    { input: 'r220', seconds: 1.3, peakMiB: 115, limitMiB: 80, marginMiB: 4, nodeFlags: ['--single-threaded-gc'] },
    { input: 'wide', seconds: 1.0, peakMiB: 65, limitMiB: 48, marginMiB: 15 },
    { input: 'small', seconds: null, peakMiB: 26, limitMiB: 24, marginMiB: 2 },
  ];
  // What is compared is the second lowest of the samples: one run that is out of line, high or low, on either side, decides nothing.
  //   - Not the median. Before r220 was collected on one thread, a run of it peaked at about 86 or about 97 MiB, by when V8 last collected before the top; on hosted Windows runners 4 of
  //     60 runs of the release were high and 9 to 13 of 60 of three later commits, while the memory in use (`retainedMiB`) was the same within 0.5 MiB.
  //   - Not the lowest. A run can also come out far too low: on a hosted runner one of the release took 2.4 s where the others took 0.6, and peaked at
  //     67.4 MiB where they peaked at 85.3 to 85.5. That one run made this checkout look 19 MiB heavier.
  // Six high runs of seven, which would lift the second lowest, are as rare as five of five were: less than one in a thousand at 13 of 60. Growth of
  // the build lifts its low runs too, so the second lowest still shows it.
  // r220's margin leaves room for the release's rare run at 79 MiB (4 of 60). What a run keeps in use hardly moves (22 to 25 MiB on r220), so it is
  // held closer: LIVE_MARGIN_MIB, over the median of what a full collection left.
  const SAMPLES_PER_INPUT = 7;
  const steadyPeak = (peaks) => [...peaks].sort((a, b) => a - b)[1];
  const peakVerdict = (candidate, release, marginMiB) => {
    const peaks = { candidate: steadyPeak(candidate), release: steadyPeak(release) };
    return { ...peaks, within: peaks.candidate <= peaks.release + marginMiB };
  };
  const LIVE_MARGIN_MIB = 3;
  const gateRows = [];

  test('the peak comparison: no single run decides it, high or low, on either side, and a growth of 10 MiB still fails it', () => {
    const [{ marginMiB }] = PLAN_GATE;
    // r220 on a hosted runner, as it was measured: nothing had grown, and the release's last run was the slow one.
    const candidate = [86.4, 86.4, 98.9, 97.1, 87.8];
    const release = [85.3, 85.4, 85.3, 85.5, 67.4];
    assert.deepEqual(peakVerdict(candidate, release, marginMiB), { candidate: 86.4, release: 85.3, within: true });
    const grown = candidate.map((peak) => peak + 10);
    assert.equal(peakVerdict(grown, release, marginMiB).within, false, 'a growth of 10 MiB, with the slow run on the release\u2019s side');
    const usual = release.slice(0, 4);
    for (const out of [40, 67.4, 79, 97, 150]) {
      assert.equal(peakVerdict(candidate, [...usual, out], marginMiB).within, true, `no growth, one run of the release at ${out}`);
      assert.equal(peakVerdict([...candidate.slice(0, 4), out], usual, marginMiB).within, true, `no growth, one run of this checkout at ${out}`);
      assert.equal(peakVerdict(grown, [...usual, out], marginMiB).within, false, `10 MiB more, one run of the release at ${out}`);
      assert.equal(peakVerdict([...grown, out], usual, marginMiB).within, false, `10 MiB more, one run of this checkout at ${out}`);
    }
  });

  const sampleText = (runs) => runs.map((s) => `${s.peakMiB}/${s.rssMiB}/${s.seconds}`).join('; ');
  for (const gate of PLAN_GATE) {
    test(`quiet: the direct dry plan of ${gate.input} is within ${gate.seconds === null ? '' : `${gate.seconds} s, `}${gate.peakMiB} MiB and completes under ${gate.limitMiB} MiB`, quiet, async (t) => {
      assert.ok(RELEASE, `model-apps ${RELEASES[0].version} is not here to compare with: fetch its commit (${RELEASES[0].commit}) or name its plugins/model-apps folder in DISPATCHER_FREEZE_RELEASE`);
      const { measure } = require('../helpers/memory-budget.js');
      const dry = async (options) => {
        const asked = [];
        const result = await measure({ command: 'dry', input: gate.input, observe: (seen) => asked.push(`${seen.method} https://${seen.host}${seen.url} ${seen.body}`), ...options });
        return { ...result, did: doneBy(result, asked) };
      };
      // Both trees from the same kind of place, which a sampled peak depends on.
      const plugin = placedLikeRelease(PLUGIN_ROOT);
      // Alternated with the release: release first on even samples, after on odd ones, so a drift of the machine falls on both trees
      // alike.
      const samples = [];
      const release = [];
      for (let i = 0; i < SAMPLES_PER_INPUT; i += 1) {
        if (i % 2 === 0) release.push(await dry({ plugin: RELEASE, nodeFlags: gate.nodeFlags || [] }));
        samples.push(await dry({ plugin, nodeFlags: gate.nodeFlags || [] }));
        if (i % 2 === 1) release.push(await dry({ plugin: RELEASE, nodeFlags: gate.nodeFlags || [] }));
      }
      const limited = await dry({ budget: String(gate.limitMiB) });
      const outputEqual = isDeepStrictEqual(printed(limited), printed(samples[0]));
      const requestsEqual = limited.requests === samples[0].requests;
      const peaks = peakVerdict(samples.map((s) => s.peakMiB), release.map((s) => s.peakMiB), gate.marginMiB);
      // Reported here and asserted below: whether both did the same work, so the comparison is like for like.
      const releaseSame = isDeepStrictEqual(release[0].did, samples[0].did);
      t.diagnostic(`${gate.input} candidate (peak MiB/RSS MiB/wall s): ${sampleText(samples)}; second lowest peak ${peaks.candidate} MiB`);
      t.diagnostic(`${gate.input} release (peak MiB/RSS MiB/wall s): ${sampleText(release)}; second lowest peak ${peaks.release} MiB; same output and requests: ${releaseSame ? 'yes' : 'no'}`);
      t.diagnostic(`${gate.input} at ${gate.limitMiB} MiB: exit ${limited.status}, ${limited.peakMiB} MiB, ${limited.seconds} s, output ${outputEqual ? 'equal' : 'DIFFERENT'}, requests ${limited.requests} against ${samples[0].requests}`);
      gateRows.push({ gate, samples, release, releaseSame, limited, outputEqual, requestsEqual, peaks });

      await t.test('every unrestricted run exits 0', () => {
        for (const s of [...samples, ...release]) assert.equal(s.status, 0, s.stderr.slice(-2000));
      });
      if (QUIET_MACHINE) {
        await t.test(`unrestricted peak within ${gate.peakMiB} MiB`, () => {
          for (const s of samples) assert.ok(s.peakMiB <= gate.peakMiB, `${gate.input}: peak heap ${s.peakMiB} MiB over ${gate.peakMiB} MiB`);
        });
      }
      if (gate.seconds !== null && QUIET_MACHINE) {
        await t.test(`unrestricted wall within ${gate.seconds} s`, () => {
          for (const s of samples) assert.ok(s.seconds <= gate.seconds, `${gate.input}: ${s.seconds} s over ${gate.seconds} s`);
        });
      }
      await t.test(`completes at the ${gate.limitMiB} MiB old-space limit`, () => {
        assert.equal(limited.status, 0, `${gate.input}: did not complete under ${gate.limitMiB} MiB: ${limited.stderr.slice(-1000)}`);
      });
      await t.test('prints at the limit what it prints unrestricted', () => {
        assert.deepEqual(printed(limited), printed(samples[0]), `${gate.input}: the limited run printed what the unrestricted one did`);
      });
      await t.test('makes as many requests at the limit as unrestricted', () => {
        assert.equal(limited.requests, samples[0].requests, `${gate.input}: requests at the limit`);
      });
      await t.test('prints what the release prints and sends the requests it sends, in every run', () => {
        assertSameAsRelease(gate.input, samples.map((s) => s.did), release.map((s) => s.did));
      });
      await t.test(`second lowest unrestricted peak within ${gate.marginMiB} MiB of the release's`, () => {
        assert.ok(peaks.within, `${gate.input}: second lowest peak ${peaks.candidate} MiB, over the release's ${peaks.release} MiB by more than ${gate.marginMiB}`);
      });
      await t.test(`median memory in use within ${LIVE_MARGIN_MIB} MiB of the release's`, () => {
        const live = { candidate: median(samples.map((s) => s.retainedMiB)), release: median(release.map((s) => s.retainedMiB)) };
        t.diagnostic(`${gate.input} in use after a full collection, median: ${live.candidate} MiB, release ${live.release} MiB`);
        assert.ok(live.release > 0 && live.candidate <= live.release + LIVE_MARGIN_MIB, `${gate.input}: ${live.candidate} MiB in use, over the release's ${live.release} MiB by more than ${LIVE_MARGIN_MIB}`);
      });
    });
  }

  // One table per Node version, of everything the plan gate measured: the raw log alone can be handed on.
  test('quiet: plan gate table', report, (t) => {
    const lines = [
      `plan gate on Node ${process.version}; samples are peak MiB/RSS MiB/wall s`,
      'input | candidate samples | release samples (same output and requests) | ceiling | at limit: exit / output equal / requests equal',
      ...gateRows.map(({ gate, samples, release, releaseSame, limited, outputEqual, requestsEqual, peaks }) => [
        gate.input,
        `${sampleText(samples)} (second lowest peak ${peaks.candidate})`,
        `${sampleText(release)} (second lowest peak ${peaks.release}; ${releaseSame ? 'same' : 'DIFFERENT'})`,
        `${gate.peakMiB} MiB${gate.seconds === null ? '' : `, ${gate.seconds} s`}, limit ${gate.limitMiB} MiB`,
        `${limited.status} / ${outputEqual ? 'yes' : 'no'} / ${requestsEqual ? 'yes' : 'no'}`,
      ].join(' | ')),
    ];
    for (const line of lines) t.diagnostic(line);
  });
}
