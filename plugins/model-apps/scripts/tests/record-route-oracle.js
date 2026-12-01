#!/usr/bin/env node
'use strict';
// The route oracle's runner. Each scenario records one JSONL file under evals/model-apps/engine/recordings/route-oracle/<operation>/:
// line (what the run is given and every answer the environment gave it) and the run's ordered stream (helpers/
// route-oracle-recorder.js says what is in it).
//
//   node scripts/tests/record-route-oracle.js            record every scenario from today's code and write its fixture
//   node scripts/tests/record-route-oracle.js --check    replay every fixture and compare; exit 1 with a diff on any change
//
// A replay needs neither git nor the scenario modules: it runs the entry on the header's inputs, answers each request from
// the header's completions, and compares the stream line by line. When checking the committed fixtures in a checkout, the
// header's reach witness must also agree with the scenario. A recording runs the scenario module's environment, refuses a
// run that made a request nothing answered, that breaks one of the scenario's own expected facts, or that is over 200 KB (or
// over the `maxBytes` its scenario module declares: a whole build sends a hundred requests, each line whole).
//
// Options:
//   --only <name>         this scenario only (repeatable)
//   --operation <name>    this operation's scenarios only (repeatable; teardown, build, data, verify)
//   --source-sha <sha>    the source revision written into a recording (default: `git rev-parse HEAD`)
//   --deny <module>       a module, relative to the plugin, that must not load in the run (repeatable)
//   --preload <file>      a file `--require`d into the run after the recorder (repeatable)
//   --out-dir <dir>       where a recording writes (default: evals/model-apps/engine/recordings/route-oracle)
//   --fixtures-dir <dir>  the recordings a check reads (same default)
//   --work-dir <dir>      where runs happen (default: a new temporary folder, removed afterwards)

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const recorder = require('./helpers/route-oracle-recorder.js');
const fold = require('./helpers/fold-switch.js');
const { recordingsDir } = require('./helpers/recordings-dir.js');

const SCENARIOS = path.join(__dirname, 'fixtures', 'route-oracle');
const RECORDINGS = recordingsDir('route-oracle');
const MAX_BYTES = 200 * 1024;
const REPLAY_SEED = 20250101;
const CONCURRENCY = Math.max(1, Math.min(4, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) - 1));

function parseArgs(argv) {
  const opts = { check: false, only: [], operation: [], deny: [], preload: [], sourceSha: null, outDir: null, fixturesDir: RECORDINGS, workDir: null };
  const many = { '--only': 'only', '--operation': 'operation', '--deny': 'deny', '--preload': 'preload' };
  const one = { '--source-sha': 'sourceSha', '--out-dir': 'outDir', '--fixtures-dir': 'fixturesDir', '--work-dir': 'workDir' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (many[arg] || one[arg]) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      if (many[arg]) opts[many[arg]].push(value); else opts[one[arg]] = value;
    } else throw new Error(`unknown argument ${arg}`);
  }
  for (const key of ['outDir', 'fixturesDir', 'workDir']) if (opts[key]) opts[key] = path.resolve(opts[key]);
  opts.preload = opts.preload.map((p) => path.resolve(p));
  return opts;
}

// Git checks a fixture out with CRLF line ends where `core.autocrlf` is on; the oracle's own line end is LF, and no line of it
// carries a raw CR (JSON escapes one), so reading CRLF as LF loses nothing. While the fold is on, a recording is read with the
// recorded moves applied (fold-switch.js foldRecording), so every reader sees today's module paths and the file stays as recorded.
const readFixture = (file) => fold.foldRecording(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));

function sourceSha(opts) {
  if (opts.sourceSha) return opts.sourceSha;
  const { execFileSync } = require('node:child_process');
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: recorder.PLUGIN_DIR, encoding: 'utf8' }).trim();
}

// The operations: each folder with a scenario module (to record) or JSONL recordings (to check).
function operations(root, file, only = []) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    .filter((name) => !only.length || only.includes(name))
    .filter((name) => (file ? fs.existsSync(path.join(root, name, file)) : fs.readdirSync(path.join(root, name)).some((f) => f.endsWith('.jsonl'))));
}

// The facts a scenario's author expects, whatever was recorded: each answers a message when the stream breaks it.
function brokenFacts(facts, text) {
  const lines = text.split('\n').slice(1).filter(Boolean).map((l) => JSON.parse(l));
  const broken = [];
  const contains = (actual, expected) => {
    if (expected === null || typeof expected !== 'object') return actual === expected;
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => contains(actual[i], v));
    return actual !== null && typeof actual === 'object' && Object.keys(expected).every((k) => contains(actual[k], expected[k]));
  };
  for (const fact of facts || []) {
    if (fact.kind === 'end') {
      const end = lines.find((l) => l.ev === 'end') || {};
      const { kind, ...want } = fact;
      if (!contains(end, want)) broken.push(`expected the run to end ${JSON.stringify(want)}, it ended ${JSON.stringify(end)}`);
    } else if (fact.kind === 'sends') {
      const sends = lines.filter((l) => l.ev === 'send' && l.op === fact.op);
      if (sends.length !== fact.count) broken.push(`expected ${fact.count} send(s) of ${fact.op}, saw ${sends.length}`);
      for (const piece of fact.bodyIncludes || []) {
        if (!sends.some((s) => s.body && String(s.body.text !== undefined ? s.body.text : s.body.json).includes(piece))) broken.push(`expected a send of ${fact.op} whose body includes ${piece}`);
      }
    } else if (fact.kind === 'retried') {
      if (!lines.some((l) => l.ev === 'send' && l.op === fact.op && l.attempt >= 2)) broken.push(`expected a retry (an attempt 2) of ${fact.op}`);
    } else if (fact.kind === 'stdout-json') {
      const stdout = lines.filter((l) => l.ev === 'stdout').map((l) => l.text).join('').trim();
      let result;
      try { result = JSON.parse(stdout); } catch { result = undefined; }
      if (!contains(result, fact.match)) broken.push(`expected the result on stdout to match ${JSON.stringify(fact.match)}`);
    } else broken.push(`unknown fact ${JSON.stringify(fact)}`);
  }
  return broken;
}

// The build route a run of the build command line is given (route-oracle-recorder.js buildRoutePreloads). A recording made on the
// product route (`source.route: 'product'`, the recorder's switch in runEntry) was recorded with nothing injected — the product chose
// its own host — and is replayed the same way, so it keeps holding whatever route the product picks; for the build command line that
// switch means the product's own route, never the ambient host's preload, whatever the operation. A recording of another command line
// is given no build route at all (buildRoutePreloads refuses one), so for it the answer stays undefined. A recording of the build
// command line without the switch runs the ambient host by name.
const BUILD_ENTRY = 'scripts/build-model-app.js';
const buildRouteOf = (header) => {
  const source = header.source;
  if (!source) return undefined;
  return source.route === 'product' && source.entry === BUILD_ENTRY ? null : undefined;
};

// Settlement, for every scenario: once the run has printed its result, nothing more is written under the run folder (the
// maker's app folder and its records). A write after it — an exit handler, a timer that outlived the result — is a write the
// maker reads as already done when it may not be.
function unsettled(text) {
  const lines = text.split('\n').slice(1).filter(Boolean).map((l) => JSON.parse(l));
  let last = -1;
  lines.forEach((l, i) => { if (l.ev === 'stdout') last = i; });
  if (last < 0) return [];
  return lines.slice(last + 1).filter((l) => l.ev === 'mark' && String(l.path).startsWith('<run>/'))
    .map((l) => `a durable write under the run folder after the run printed its result: ${l.op} ${l.path}`);
}

// The header's source of a new recording. Only the product route is recorded: a scenario module that does not name it
// (`route: 'product'`) is refused here, before anything runs, because a header without source.route makes buildRouteOf answer
// undefined and the recorder would then run the build command line through the ambient host's preload — a route the product no
// longer has. Replays still read buildRouteOf, so a committed recording is replayed exactly as its header says.
function sourceOf(mod, scenario, sha) {
  if (mod.route !== 'product') throw new Error(`the route oracle records only on the product route; the scenario module for ${mod.entry} must set route: 'product'`);
  return { sha, entry: scenario.entry || mod.entry, level: scenario.level || 'command-line', ...(scenario.note ? { note: scenario.note } : {}), route: 'product' };
}

async function record(operation, name, opts, work) {
  const modulePath = path.join(SCENARIOS, operation, 'scenarios.js');
  const mod = require(modulePath);
  const scenario = mod.scenarios[name];
  const files = await recorder.seedInputs({ scenarioModule: modulePath, scenario: name, workDir: path.join(work, 'seed'), seed: REPLAY_SEED });
  const header = {
    schema: recorder.SCHEMA,
    recorderVersion: recorder.RECORDER_VERSION,
    operation,
    scenario: name,
    summary: scenario.summary,
    source: sourceOf(mod, scenario, opts.sha),
    scope: recorder.SCOPE,
    replaySeed: REPLAY_SEED,
    inputs: {
      environment: recorder.ENVIRONMENT,
      argv: scenario.argv,
      cwd: scenario.cwd,
      credentials: { token: recorder.FAKE_TOKEN },
      ...(scenario.cancel ? { cancel: scenario.cancel } : {}),
      ...(scenario.probes ? { probes: scenario.probes } : {}),
      ...(scenario.reach ? { reach: scenario.reach } : {}),
      ...(scenario.idsFrom ? { idsFrom: scenario.idsFrom } : {}),
      ...(scenario.answerTurn || mod.answerTurn ? { answerTurn: scenario.answerTurn || mod.answerTurn } : {}),
      files,
    },
    facts: scenario.facts || [],
  };
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(work, 'run'), scenarioModule: modulePath, preloads: opts.preload, deny: opts.deny, buildRoute: buildRouteOf(header) });
  const text = recorder.oracleLines(header, run);
  const problems = [];
  if (run.events.some((e) => e.ev === 'unexpected')) problems.push(`requests no rule answered: ${run.events.filter((e) => e.ev === 'unexpected').map((e) => e.op).join('; ')}`);
  // A socket asked for is a request no rule answers too: the scenario's environment does not model where it went.
  if (run.events.some((e) => e.ev === 'network-refused')) problems.push(`sockets asked for outside the port: ${run.events.filter((e) => e.ev === 'network-refused').map((e) => e.what).join('; ')}`);
  problems.push(...brokenFacts(header.facts, text), ...unsettled(text));
  const limit = Number.isInteger(mod.maxBytes) && mod.maxBytes > 0 ? mod.maxBytes : MAX_BYTES;
  if (Buffer.byteLength(text) > limit) problems.push(`the recording is ${Buffer.byteLength(text)} bytes, over ${limit}`);
  if (problems.length) return { name: `${operation}/${name}`, ok: false, lines: problems };
  const outDir = path.join(opts.outDir || RECORDINGS, operation);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${name}.jsonl`), text);
  return { name: `${operation}/${name}`, ok: true, lines: [`recorded (${Buffer.byteLength(text)} bytes)`] };
}

async function check(operation, file, opts, work) {
  const expected = readFixture(file);
  const header = JSON.parse(expected.slice(0, expected.indexOf('\n')));
  const name = `${operation}/${header.scenario}`;
  if (header.schema !== recorder.SCHEMA || header.recorderVersion !== recorder.RECORDER_VERSION) {
    return { name, ok: false, lines: [`fixture schema ${header.schema} v${header.recorderVersion}; this recorder is ${recorder.SCHEMA} v${recorder.RECORDER_VERSION}`] };
  }
  const modulePath = path.join(SCENARIOS, operation, 'scenarios.js');
  if (opts.fixturesDir === RECORDINGS && fs.existsSync(modulePath)) {
    const scenario = require(modulePath).scenarios[header.scenario];
    if (scenario && !isDeepStrictEqual(header.inputs.reach, scenario.reach)) {
      return { name, ok: false, lines: ['reach witness differs from the scenario; record it again'] };
    }
  }
  const run = await recorder.runEntry({ header, mode: 'replay', workDir: path.join(work, 'run'), preloads: opts.preload, deny: opts.deny, buildRoute: buildRouteOf(header) });
  const actual = recorder.oracleLines(header, run);
  // While the fold is on, the recording was read through the recorded moves; a module split in two (no move can say which half
  // a frame names) is still a different path in a frame, which foldProvenance reads as the same.
  const same = (text) => (fold.relaxed() ? recorder.foldProvenance(text) : text);
  const diff = recorder.diffLines(same(expected), same(actual));
  const broken = [...brokenFacts(header.facts, actual), ...unsettled(actual)];
  return { name, ok: !diff.length && !broken.length, lines: diff.length || broken.length ? [...diff, ...broken] : ['identical'] };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const jobs = [];
  if (opts.check) {
    for (const operation of operations(opts.fixturesDir, null, opts.operation)) {
      for (const file of fs.readdirSync(path.join(opts.fixturesDir, operation)).filter((f) => f.endsWith('.jsonl')).sort()) {
        if (opts.only.length && !opts.only.includes(file.slice(0, -'.jsonl'.length))) continue;
        jobs.push((work) => check(operation, path.join(opts.fixturesDir, operation, file), opts, work));
      }
    }
  } else {
    opts.sha = sourceSha(opts);
    for (const operation of operations(SCENARIOS, 'scenarios.js', opts.operation)) {
      for (const name of Object.keys(require(path.join(SCENARIOS, operation, 'scenarios.js')).scenarios)) {
        if (opts.only.length && !opts.only.includes(name)) continue;
        jobs.push((work) => record(operation, name, opts, work));
      }
    }
  }
  if (!jobs.length) throw new Error(opts.only.length ? `no scenario named ${opts.only.join(', ')}` : opts.operation.length ? `no scenarios of ${opts.operation.join(', ')}` : 'no scenarios');
  const ownWork = !opts.workDir;
  const workRoot = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'route-oracle-'));
  fs.mkdirSync(workRoot, { recursive: true });
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const at = next++;
      const work = fs.mkdtempSync(path.join(workRoot, `run-${at}-`));
      try {
        results[at] = await jobs[at](work);
      } catch (error) {
        results[at] = { name: `job ${at}`, ok: false, lines: [String(error && error.stack ? error.stack : error)] };
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  } finally {
    if (ownWork) fs.rmSync(workRoot, { recursive: true, force: true });
  }
  for (const result of results) {
    const lines = result.lines;
    process.stdout.write(`${result.ok ? 'ok  ' : 'FAIL'} ${result.name}${lines.length === 1 && result.ok ? `: ${lines[0]}` : ''}\n`);
    if (!result.ok || lines.length > 1) for (const line of lines) process.stdout.write(`     ${line}\n`);
  }
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(`${opts.check ? 'route oracle check' : 'route oracle record'}: ${results.length - failed} ok, ${failed} failed\n`);
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }, (error) => { process.stderr.write(`${error && error.stack ? error.stack : error}\n`); process.exitCode = 2; });
}

module.exports = { parseArgs, brokenFacts, unsettled, readFixture, buildRouteOf, sourceOf, MAX_BYTES, SCENARIOS };
