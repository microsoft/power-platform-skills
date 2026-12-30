#!/usr/bin/env node
'use strict';
// The apply pins: what the build's apply half does today, recorded from the code as it stands so that its move into the engine is
// checked against it rather than against itself. Each section writes one committed fixture under fixtures/apply-pins/:
//
//   sweep.json       a fault at each write of a small cold apply, and the rerun after it (fixtures/apply-pins/scenarios.js), plus a
//                    build lease another process holds: each run's exit, its writes and a digest of
//                    its route-oracle text with the stack-frame keys left out (a frame's file or line is not part of the contract)
//   dispatcher.json  scripts/modelapps.js app.build's answers (stdout, stderr, exit code) for no input and for malformed specs
//   base64.json      the two byte conversions of the apply's hosts, as Node's Buffer gives them, for the inputs a port can hand
//   rules.json       the build entry's rules (helpers/apply-rule-probe.js): the `--authorize` grammar over the key lists in
//                    rule-cases.json, the outcome classifier, the preflight's collision and op-diff reads, and each export's shape
//   authorize.json   the `--authorize` refusals as scripts/build-model-app.js prints them, with their exit codes
//
//   node scripts/tests/record-apply-pins.js [--check] [--only <section>[,<section>]] [--jobs <n>]
//
// Record from the code being pinned; --check runs everything again and compares. The sweep takes a few minutes.

const { PLUGIN_ROOT, REPO_ROOT } = require('./helpers/plugin-root.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const recorder = require('./helpers/route-oracle-recorder.js');
const { runFolderNormaliser } = require('./helpers/run-folder.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const OUT = path.join(__dirname, 'fixtures', 'apply-pins');
const SCENARIOS = path.join(OUT, 'scenarios.js');
const REPLAY_SEED = 20250101;
const FRAME_KEYS = ['by', 'from', 'createdBy', 'at', 'reach'];

function parseArgs(argv) {
  const opts = { check: false, only: null, jobs: 3 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--only') opts.only = argv[++i].split(',');
    else if (argv[i] === '--jobs') opts.jobs = Number(argv[++i]);
    else if (argv[i] === '--scenario') opts.scenarios = argv[++i].split(',');
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return opts;
}

const sha = (text) => recorder.sha256(text);
// Every captured stream is read with its run's folder as a token, whichever way the run reached it (a temp folder under a short name or
// a link): the pins hold no machine's path.
const streams = (r, dir) => { const toRun = runFolderNormaliser(dir); return { stdout: toRun(r.stdout.replace(/\r\n/g, '\n')), stderr: toRun(r.stderr.replace(/\r\n/g, '\n')) }; };

// One run of a sweep scenario, summarised. The header line (it names the commit) and the frame keys are left out of the digest.
// `preloads` are extra files the run's child requires (the recorder's runEntry).
async function sweepOne(name, work, preloads = []) {
  const mod = require(SCENARIOS);
  const scenario = mod.scenarios[name];
  const files = await recorder.seedInputs({ scenarioModule: SCENARIOS, scenario: name, workDir: path.join(work, 'seed'), seed: REPLAY_SEED });
  const header = {
    schema: recorder.SCHEMA,
    recorderVersion: recorder.RECORDER_VERSION,
    operation: 'build',
    scenario: name,
    summary: scenario.summary,
    source: { sha: 'pinned', entry: mod.entry, level: 'command-line', route: 'product' },
    scope: recorder.SCOPE,
    replaySeed: REPLAY_SEED,
    inputs: { environment: recorder.ENVIRONMENT, argv: scenario.argv, cwd: scenario.cwd, credentials: { token: recorder.FAKE_TOKEN }, answerTurn: mod.answerTurn, files },
    facts: [],
  };
  const run = await recorder.runEntry({ header, mode: 'record', workDir: path.join(work, 'run'), scenarioModule: SCENARIOS, preloads, buildRoute: null });
  const text = runFolderNormaliser(work)(recorder.oracleLines(header, run));
  // The SDK's atomic writes of its manifest go through temp files named with 16 random bytes the recorder's seed does not reach
  // (.manifest.json.<ms>.<32 hex>.tmp), and how many of them a run makes depends on timing; the manifest's settled writes stay.
  const lines = text.split('\n').slice(1).filter(Boolean).filter((l) => !/\.[0-9a-f]{32}\.tmp/.test(l)).filter((l) => !l.includes('/engine-app-build.json"')).map((l) => {
    const value = JSON.parse(l);
    for (const key of FRAME_KEYS) delete value[key];
    return value;
  });
  const end = lines.find((l) => l.ev === 'end') || null;
  const writes = lines.filter((l) => l.ev === 'send' && l.method && l.method !== 'GET').map((l) => `${l.op}${l.attempt > 1 ? ` #${l.attempt}` : ''}`);
  const unexpected = run.events.filter((e) => e.ev === 'unexpected').map((e) => e.op);
  const said = (ev) => lines.filter((l) => l.ev === ev).map((l) => l.text).join('').split('\n').filter((l) => /✗|error|refus|halt|held|lock/i.test(l)).slice(0, 3).map((l) => l.slice(0, 240));
  return { end, writes, ...(unexpected.length ? { unexpected } : {}), stderr: said('stderr'), digest: sha(lines.map((l) => JSON.stringify(l)).join('\n')) };
}

async function sweep(opts) {
  const names = opts.scenarios || Object.keys(require(SCENARIOS).scenarios);
  const out = {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-'));
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const i = next++;
      const name = names[i];
      try {
        out[name] = await sweepOne(name, path.join(root, String(i)));
      } catch (err) {
        out[name] = { error: String(err && err.message ? err.message : err).split('\n')[0] };
      }
      process.stderr.write(`${name}: ${out[name].error ? `ERROR ${out[name].error}` : `exit ${out[name].end && out[name].end.exitCode}`}\n`);
    }
  };
  await Promise.all(Array.from({ length: opts.jobs }, worker));
  fs.rmSync(root, { recursive: true, force: true });
  return Object.fromEntries(names.map((n) => [n, out[n]]));
}

// The dispatcher: the build is a policy-only operation it refuses, whatever it is handed.
function dispatcher() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-dispatch-'));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
  fs.writeFileSync(path.join(dir, 'string.json'), '"not an object"');
  fs.writeFileSync(path.join(dir, 'no-app.json'), '{"schemaVersion":2}');
  fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify([['app.build', '--spec', '@no-app.json', '--apply'], ['app.build']]));
  const cases = {
    'no-input': ['app.build'],
    'missing-file': ['app.build', '--spec', '@missing.json', '--apply'],
    'bad-json': ['app.build', '--spec', '@bad.json', '--apply'],
    'spec-not-object': ['app.build', '--spec', '@string.json'],
    'spec-missing-app': ['app.build', '--spec', '@no-app.json', '--apply', '--non-interactive'],
    'unknown-flag': ['app.build', '--nonsense'],
    batch: ['--batch', '@batch.json'],
  };
  const out = {};
  for (const [name, args] of Object.entries(cases)) {
    const r = spawnSync(process.execPath, [path.join(PLUGIN, 'scripts', 'modelapps.js'), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    out[name] = { args, status: r.status, signal: r.signal, ...streams(r, dir) };
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

// The hosts' two conversions: build-root-leases.js `Buffer.from(file, 'base64')` (a file's base64 text to bytes) and
// engine-build-deps.js `Buffer.from(value).toString('base64')` (a translation export to base64 text). Each input is named by a
// description so the fixture is readable; a conversion that throws records the error's name.
function base64() {
  const decodeInputs = {
    empty: '', plain: 'SGVsbG8=', 'no-padding': 'SGVsbG8', 'url-alphabet': '-_-_', 'mixed-alphabets': '+/-_', whitespace: 'SG Vs\nbG8=',
    'stops-at-first-pad': 'SGk=SGk=', 'junk-characters': 'S*G!V@s#b$G%8', 'wide-code-unit': 'S\u0147Vs', 'lone-surrogate': 'SG\ud800Vs', 'one-char': 'S',
  };
  // The pinned decoder reads each UTF-16 code unit by its low byte ('\u0147' reads as 'G'), which Buffer.from does not do on every
  // Node version. Compare only those low bytes and record the original input.
  const lowBytes = (text) => text.replace(/[\u0100-\uffff]/g, (c) => String.fromCharCode(c.charCodeAt(0) & 0xff));
  const hex = (bytes) => Buffer.from(bytes).toString('hex');
  const decode = {};
  for (const [name, text] of Object.entries(decodeInputs)) decode[name] = { input: text, hex: hex(Buffer.from(lowBytes(text), 'base64')) };
  const encodeInputs = {
    'buffer': () => Buffer.from([0, 1, 2, 250, 255]),
    'uint8array': () => new Uint8Array([104, 105]),
    'arraybuffer': () => new Uint8Array([1, 2, 3]).buffer,
    'string-utf8': () => 'héllo',
    'string-lone-surrogate': () => 'a\ud800b',
    'array-mod-256': () => [1, 256, 257, -1],
    'number': () => 42,
    'null': () => null,
    'undefined': () => undefined,
    'object': () => ({ a: 1 }),
  };
  const encode = {};
  for (const [name, make] of Object.entries(encodeInputs)) {
    try { encode[name] = { base64: Buffer.from(make()).toString('base64') }; } catch (err) { encode[name] = { throws: err.name }; }
  }
  return { decode, encode };
}

// The retained export's options and the caller's deps object (helpers/apply-export-probe.js), one child process per case.
function exportsSection() {
  const out = {};
  for (const which of ['retry-then-pass', 'pass-defaults', 'no-retry']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-export-'));
    const r = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'apply-export-probe.js'), dir, which], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    const { stdout, stderr } = streams(r, dir);
    fs.rmSync(dir, { recursive: true, force: true });
    out[which] = r.status === 0 && stdout.trim() ? JSON.parse(stdout.trim()) : { status: r.status, stderr: stderr.slice(0, 400) };
  }
  return out;
}

// The apply's capture table (helpers/apply-capture-probe.js): committed route-oracle recordings replayed with the probe preloaded.
// The replay must still equal its recording (the probe is passive), and the table it leaves beside the run is the pin.
const CAPTURE_SCENARIOS = Object.freeze(['cold-representative', 'full-reapply-unchanged', 'changed-only-unchanged', 'whole-build-retry', 'refused-write', 'managed-create-retry', 'page-changed']);
async function captures() {
  const recordings = path.resolve(REPO_ROOT, 'evals', 'model-apps', 'engine', 'recordings', 'route-oracle', 'build');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-capture-'));
  const out = {};
  for (const name of CAPTURE_SCENARIOS) {
    const expected = fs.readFileSync(path.join(recordings, `${name}.jsonl`), 'utf8').replace(/\r\n/g, '\n');
    const header = JSON.parse(expected.slice(0, expected.indexOf('\n')));
    const work = path.join(root, name);
    const run = await recorder.runEntry({ header, mode: 'replay', workDir: path.join(work, 'run'), preloads: [path.join(__dirname, 'helpers', 'apply-capture-probe.js')], buildRoute: null });
    // The probe's own sidecar writes are the lines it adds (the recorder marks every write); an interrupted run is not listed, as its
    // process is ended before the probe can write anything.
    const actual = recorder.oracleLines(header, run).split('\n').filter((l) => !l.includes('/apply-captures.json\"') && !l.includes('/apply-handed.json\"')).join('\n');
    const diff = recorder.diffLines(expected, actual);
    const sidecar = (file) => { const at = path.join(fs.realpathSync.native(path.join(work, 'run')), file); return fs.existsSync(at) ? JSON.parse(runFolderNormaliser(work)(fs.readFileSync(at, 'utf8'))) : null; };
    // `handed` is a later column of the same table: the function the entry hands on, by identity and arity, at each call that takes one.
    out[name] = { passive: diff.length === 0, ...(diff.length ? { diff: diff.slice(0, 6) } : {}), table: sidecar('apply-captures.json'), handed: sidecar('apply-handed.json') };
  }
  fs.rmSync(root, { recursive: true, force: true });
  return out;
}

// The build entry's rules (helpers/apply-rule-probe.js): each export's shape and each rule's answers, over the argument lists the
// plugin's own tests hand them (rule-cases.json) and the probe's own cases.
function rules() {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'apply-rule-probe.js'), path.join(OUT, 'rule-cases.json')], { cwd: PLUGIN, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  return r.status === 0 && r.stdout.trim() ? JSON.parse(r.stdout.trim()) : { status: r.status, stderr: r.stderr.slice(0, 400) };
}

// The `--authorize` grammar's refusals on the command line: what scripts/build-model-app.js prints and its exit code, before it
// reads an identity or sends anything.
function authorize() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-pins-authorize-'));
  const spec = {
    schemaVersion: 2, solution: { uniqueName: 'Desk', publisherPrefix: 'new' }, app: { name: 'Desk' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [{ schemaName: 'new_salary', type: 'money', displayName: 'Salary' }] }],
    views: [{ entity: 'new_ticket', name: 'Open', reconcile: 'declared', columns: ['new_name'] }],
  };
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(spec));
  const cases = {
    'no-value': ['--authorize'],
    'unknown-form': ['--authorize', 'nonsense'],
    'undeclared-column': ['--authorize', 'isSecured:new_ticket.new_salary'],
    'undeclared-table': ['--authorize=tableFlags:new_other'],
    'unknown-view': ['--authorize', 'adopt:view:new_ticket/Missing'],
    'configuration-unknown': ['--authorize', 'overwrite:customApi:CONTOSO_CALC'],
    'configuration-field': ['--authorize', 'connectionReference:contoso_sp:connectionId'],
    'retire-invalid': ['--authorize', 'retire:customApi:x'],
    'one-good-one-bad': ['--authorize', 'adopt:view:new_ticket/Open', '--authorize', 'overwrite:chart:new_ticket/Open'],
    'command-state': ['--authorize', 'overwrite:command-state:new_ticket/x'],
  };
  const out = {};
  for (const [name, extra] of Object.entries(cases)) {
    const args = ['--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', ...extra];
    const r = spawnSync(process.execPath, [path.join(PLUGIN, 'scripts', 'build-model-app.js'), ...args], { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    out[name] = { args: extra, status: r.status, signal: r.signal, ...streams(r, dir) };
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

const SECTIONS = { dispatcher, base64, exports: exportsSection, captures, rules, authorize, sweep };

// The declared differences from the unchanged code, each applied to the recorded reference before `--check` compares it (the
// reference itself stays the unchanged code's answer). captures:
//   - an apply no longer computes the path of the baseline a dry run diffs against (host/deployed-baseline.js baselinePath) — the
//     dry run is the engine's plan (engine/build/plan-run.js), which reads it itself;
//   - the command line's own apply takes its entry from host/sdk-build.js commandLineEngineEntry, handed the token the command line
//     minted, where it took createEngineEntry: same row otherwise (import, bare, once). The entry it returns is the one that releases
//     page sources early to use less memory on a large app; a programmatic apply still takes createEngineEntry;
//   - the apply's lease functions (host/app-operation-lease.js) are taken with the writer's ports by the entry's check at the
//     invocation's start, which refuses a port the host left out before anything is read or sent, not at its first run after the
//     configuration create guard: the same calls, on the same receiver, in the same order and number, read early (`import`) where
//     they were read late (`guard`).
// Each is an exact rewrite of named rows; a row it does not name is compared as recorded. The reference's node:crypto rows are the
// one part of it that is not the unchanged code's answer: the apply's digests moved to the host's SHA-256 (first the engine's digest
// work, then the SDK's for the build bases and the page backend), a count of calls no row rewrite can state, so those rows — and
// only those, between the same neighbours, with randomBytes and randomUUID totals unchanged — are recorded as the code makes them now.
const LEASE_TAKEN_AT_CHECK = new Set(['withAppBuildLease', 'applyWorkspaceOf', 'isBuildLeaseActive', 'acquireAppPagesLease'].map((n) => `host/app-operation-lease.js#${n}`));
const declaredRow = ([name, phase, receiver, count]) => {
  if (name === 'host/sdk-build.js#createEngineEntry') return ['host/sdk-build.js#commandLineEngineEntry', phase, receiver, count];
  if (LEASE_TAKEN_AT_CHECK.has(name) && phase === 'guard' && receiver === 'object') return [name, 'import', receiver, count];
  return [name, phase, receiver, count];
};
const DECLARED = Object.freeze({
  captures: (want) => Object.fromEntries(Object.entries(want).map(([key, value]) => [key, value && Array.isArray(value.table)
    ? { ...value, table: value.table.filter((row) => row[0] !== 'host/deployed-baseline.js#baselinePath').map(declaredRow) } : value])),
});

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const names = opts.only || Object.keys(SECTIONS);
  let bad = 0;
  for (const name of names) {
    const file = path.join(OUT, `${name}.json`);
    const value = await SECTIONS[name](opts);
    const text = `${JSON.stringify(value, null, 1)}\n`;
    if (opts.check) {
      const expected = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      const want = (DECLARED[name] || ((recorded) => recorded))(JSON.parse(expected));
      if (opts.scenarios && name === 'sweep') {
        const bad1 = opts.scenarios.filter((k) => JSON.stringify(want[k]) !== JSON.stringify(value[k]));
        for (const key of bad1) console.log(`${name}/${key}: differs\n  - ${JSON.stringify(want[key])}\n  + ${JSON.stringify(value[key])}`);
        if (bad1.length) bad += 1; else console.log(`${name}: ${opts.scenarios.length} identical`);
        continue;
      }
      if (JSON.stringify(want) === JSON.stringify(value)) { console.log(`${name}: identical${DECLARED[name] ? ' (with its declared differences)' : ''}`); continue; }
      bad += 1;
      const keys = new Set([...Object.keys(want), ...Object.keys(value)]);
      for (const key of keys) if (JSON.stringify(want[key]) !== JSON.stringify(value[key])) console.log(`${name}/${key}: differs\n  - ${JSON.stringify(want[key])}\n  + ${JSON.stringify(value[key])}`);
    } else {
      // A partial sweep (--scenario) is merged into the recorded one, in the scenario module's order.
      const merged = opts.scenarios && name === 'sweep' && fs.existsSync(file)
        ? (() => { const was = JSON.parse(fs.readFileSync(file, 'utf8')); const all = { ...was, ...value }; return Object.fromEntries(Object.keys(require(SCENARIOS).scenarios).filter((k) => k in all).map((k) => [k, all[k]])); })()
        : value;
      fs.writeFileSync(file, `${JSON.stringify(merged, null, 1)}\n`);
      console.log(`${name}: recorded`);
    }
  }
  process.exitCode = bad ? 1 : 0;
}

// One sweep run is also what the Node engine host's app.build is pinned against (engine-node-app-build.test.js), with its preload.
if (require.main === module) main().catch((err) => { console.error(err); process.exitCode = 1; });
module.exports = { sweepOne };
