'use strict';
// A RAW differential of one memory-budget command (by default the 200-page warm rebuild, `again` over `pages`) between two commits:
// what the second run sends and leaves is compared byte for byte, with NOTHING normalised - no GUID, timestamp or digest is renamed.
// It is the proof that a change meant to alter only time (the SDK host digest: engine/transport/sdk-host-digest.js) alters nothing a
// maker or the service can see. cli-differential.js compares every command line over normalised text; this compares one command raw.
//
//   node scripts/tests/helpers/rebuild-raw-differential.js --base <commit> --head <commit> [--command again] [--input pages]
//        [--requests <n> --writes <n>] [--repeat] [--out <file>]
//   node scripts/tests/helpers/rebuild-raw-differential.js --self-check
//
// What is made the same on both sides, so that any byte that differs is the commits' doing:
//   - the inputs: memory-budget generates them from the input's name; the run folder is the same path on both sides (mkdtemp below);
//   - the command line's ids, random draws and clock: cli-differential-preload.js with CLI_DIFFERENTIAL_FIXED_IDS (ids derived from the
//     seed), its seeded Math.random and derived random bytes, and its virtual clock, in the set-up apply and in the measured run;
//   - the fake service's ids: its randomUUID is a counter restarted for each run (the fakes take the function when they load, so it is
//     replaced before memory-budget.js is loaded);
//   - the answer order of the measured run: cli-differential.js answerSequencer answers one request at a time, in dispatch order.
// What is compared: the exit status; stdout and stderr as written (the bytes, not memory-budget's `<run>` text); every request the
// measured run dispatched, in order, with its raw header block and body (the preload's tape) and its status; every request the fake
// received in the measured run (method, URL, headers and body bytes, in arrival order); and every file the set-up and the measured run
// left under the run folder (kind, mode and bytes), which holds each stored workspace baseline and its digests. The workspace
// baselines and their recorded digests are counted in the summary. `--repeat` runs the head a second time and compares it with itself
// first, so a difference between the commits cannot be the instrument's own noise.
//
// "No differences" alone proves nothing: two runs that failed the same way compare equal. So the verdict (`verdict` below) also
// requires each run to have exited 0, not timed out, made the command's expected requests and writes (the warm rebuild: 1,530 and 6;
// another command must name its own with --requests / --writes) and left at least one workspace baseline and one recorded digest, with
// no sequencing problem. Each invocation works under its own fresh folder of the system's temporary folder, checked to be outside every
// git work tree, so no run can read what an earlier invocation or a checkout left. `--self-check` exercises the verdict and that folder
// on made-up records (a forced failed pair must be reported as failed) and runs no command.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Loaded first: it wraps randomUUID for its own recorder; the counter below replaces that, before any fake is loaded.
const differential = require('./cli-differential.js');

let drawn = 0;
crypto.randomUUID = function randomUUID() {
  drawn += 1;
  const h = crypto.createHash('sha256').update(`rebuild-raw-differential:fake:${drawn}`).digest();
  h[6] = (h[6] & 0x0f) | 0x40;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
};

// memory-budget names its run folder with mkdtemp under `root`; here that one folder is the same path on both sides, so a path the
// command line prints or stores is the same text. Only a prefix under the invocation's root is fixed; every other mkdtemp is left as
// it is. The root is made once per invocation (makeRoot), so both sides of one comparison share it and no two invocations do.
const realMkdtempSync = fs.mkdtempSync;
const { spawnSync } = require('node:child_process');
let ROOT = null;

// Inside a git work tree a run could pick up that checkout's files or configuration; `git rev-parse --is-inside-work-tree` answers
// "true" (exit 0) anywhere inside one - a linked worktree included - and fails outside every one.
function insideGitWorkTree(dir) {
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  return r.status === 0 && r.stdout.trim() === 'true';
}

function makeRoot(under = os.tmpdir()) {
  const root = realMkdtempSync(path.join(under, 'model-apps-rebuild-raw-differential-'));
  if (insideGitWorkTree(root)) {
    fs.rmSync(root, { recursive: true, force: true });
    throw new Error(`rebuild-raw-differential: the temporary root ${root} is inside a git work tree; set TMPDIR/TEMP to a folder outside every checkout`);
  }
  return root;
}

fs.mkdtempSync = function mkdtempSync(prefix, ...rest) {
  if (ROOT !== null && typeof prefix === 'string' && prefix.startsWith(path.join(ROOT, 'mem-'))) {
    const fixed = `${prefix}fixed`;
    fs.rmSync(fixed, { recursive: true, force: true });
    fs.mkdirSync(fixed);
    return fixed;
  }
  return realMkdtempSync.call(this, prefix, ...rest);
};

const TAPE_PRELOAD = path.join(__dirname, 'cli-differential-preload.js');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJsonLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const RECORDER = '.recorder';

async function recordRaw(plugin, { command, input }) {
  const harness = require('./memory-budget.js');
  drawn = 0;
  const seed = `rebuild-raw-differential:${command}:${input}`;
  const sequencer = differential.answerSequencer({ id: seed });
  const arrivals = [];
  const fixed = { CLI_DIFFERENTIAL_FIXED_IDS: '1' };
  const tapeOf = (run, name) => path.join(run, RECORDER, name);
  if (ROOT === null) throw new Error('rebuild-raw-differential: recordRaw needs the invocation root (main makes it)');
  const result = await harness.measure({
    command,
    input,
    plugin,
    root: ROOT,
    traceGc: false,
    nodeFlags: ['--require', TAPE_PRELOAD],
    setupNodeFlags: ['--require', TAPE_PRELOAD],
    setupEnv: (run) => {
      fs.mkdirSync(path.join(run, RECORDER), { recursive: true });
      return { CLI_DIFFERENTIAL_TAPE: tapeOf(run, 'setup-tape.jsonl'), CLI_DIFFERENTIAL_SEED: `${seed}:setup`, ...fixed };
    },
    env: (run) => ({ CLI_DIFFERENTIAL_TAPE: tapeOf(run, 'tape.jsonl'), CLI_DIFFERENTIAL_CLOCK_FROM: tapeOf(run, 'setup-tape.jsonl'), CLI_DIFFERENTIAL_SEED: seed, ...fixed }),
    prepare: (run) => sequencer.start(tapeOf(run, 'tape.jsonl')),
    observe: (arrival) => { arrivals.push(arrival); sequencer.observe(arrival); },
    answer: async (request) => {
      const arrival = [...arrivals].reverse().find((a) => a.headers === request.headers);
      const then = await sequencer.hold(arrival);
      then(0);
      return undefined;
    },
    inspect: ({ run }) => {
      const sent = differential.requestsOfTape(readJsonLines(tapeOf(run, 'tape.jsonl'))).requests.map((r) => ({
        n: r.n, method: r.method, scheme: r.scheme, host: r.host, path: r.path, open: r.open, header: r.header, body: r.body ? sha(r.body) : null, bodyBytes: r.body ? r.body.length : 0, status: r.status, how: r.how, timeouts: r.timeouts, waits: r.waits,
      }));
      const files = {};
      for (const [rel, e] of differential.snapshot(run, (r) => r === RECORDER || r.startsWith(`${RECORDER}/`) || r === 'peak.txt' || r === 'peak-rss.txt')) {
        files[rel] = e.kind === 'file' ? `file ${e.mode} ${e.raw}` : e.kind === 'symlink' ? `symlink ${e.target}` : `${e.kind} ${e.mode}`;
      }
      const baselines = Object.keys(files).filter((rel) => /\/\.metadata\/.+\.baseline\.json$/.test(`/${rel}`));
      const digests = [];
      for (const rel of Object.keys(files).filter((r) => /\/\.metadata\/.+\.meta\.json$/.test(`/${r}`))) {
        const text = fs.readFileSync(path.join(run, ...rel.split('/')), 'utf8');
        for (const m of text.matchAll(/"baseline(?:Raw|Canonical)Digest": "(sha256:[0-9a-f]{64})"/g)) digests.push(`${rel} ${m[1]}`);
      }
      return { sent, files, baselines, digests, problems: sequencer.problems.slice() };
    },
  });
  const received = arrivals.map((a) => ({ method: a.method, url: a.url, host: a.host, headers: a.headers, body: sha(a.body), bodyBytes: a.body.length, complete: a.complete, answered: a.answered }));
  return {
    status: result.status,
    timedOut: Boolean(result.timedOut),
    stdout: result.stdoutBytes.toString('base64'),
    stderr: result.stderrBytes.toString('base64'),
    requests: result.requests,
    writes: result.writes,
    received,
    ...result.inspected,
  };
}

// Every part that differs, with the first index or key at which it does.
function differences(a, b) {
  const out = [];
  for (const key of ['status', 'timedOut', 'stdout', 'stderr', 'requests', 'writes']) if (a[key] !== b[key]) out.push({ part: key, before: String(a[key]).slice(0, 200), after: String(b[key]).slice(0, 200) });
  for (const key of ['sent', 'received']) {
    const n = Math.max(a[key].length, b[key].length);
    for (let i = 0; i < n; i += 1) {
      if (JSON.stringify(a[key][i]) !== JSON.stringify(b[key][i])) { out.push({ part: key, at: i, before: a[key][i] || null, after: b[key][i] || null }); break; }
    }
  }
  for (const rel of [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort()) {
    if (a.files[rel] !== b.files[rel]) out.push({ part: 'files', subject: rel, before: a.files[rel] || null, after: b.files[rel] || null });
  }
  for (const key of ['digests', 'problems']) if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push({ part: key });
  return out;
}

function summary(r) {
  return {
    status: r.status,
    stdout: { bytes: Buffer.from(r.stdout, 'base64').length, sha256: sha(Buffer.from(r.stdout, 'base64')) },
    stderr: { bytes: Buffer.from(r.stderr, 'base64').length, sha256: sha(Buffer.from(r.stderr, 'base64')) },
    requests: r.requests,
    writes: r.writes,
    sent: { count: r.sent.length, sha256: sha(JSON.stringify(r.sent)) },
    received: { count: r.received.length, sha256: sha(JSON.stringify(r.received)) },
    files: { count: Object.keys(r.files).length, sha256: sha(JSON.stringify(r.files)) },
    baselines: r.baselines.length,
    digests: { count: r.digests.length, sha256: sha(JSON.stringify(r.digests)) },
    problems: r.problems,
  };
}

// The requests and writes a command is expected to make, by `<command>:<input>`: the warm 200-page rebuild's are the figures the
// unit's proof states (1,530 requests, 6 of them writes). Any other command passes its own with --requests / --writes.
const EXPECTED = { 'again:pages': { requests: 1530, writes: 6 } };

// Whether one run is evidence at all: a run that failed, timed out, or did not do the expected work proves nothing by matching
// another. Answers the reasons it is not (empty when it is).
function runFailures(label, r, expected) {
  const out = [];
  if (r.status !== 0) out.push(`${label}: exited ${r.status}, not 0`);
  if (r.timedOut) out.push(`${label}: timed out`);
  if (r.requests !== expected.requests) out.push(`${label}: ${r.requests} requests, expected ${expected.requests}`);
  if (r.writes !== expected.writes) out.push(`${label}: ${r.writes} writes, expected ${expected.writes}`);
  if (!(r.baselines && r.baselines.length > 0)) out.push(`${label}: no workspace baseline stored`);
  if (!(r.digests && r.digests.length > 0)) out.push(`${label}: no baseline digest recorded`);
  if (r.problems && r.problems.length) out.push(`${label}: ${r.problems.length} sequencing problem(s)`);
  return out;
}

// The one verdict: both runs (and the repeat, when run) are evidence, and nothing differs. `ok` is false whenever `failures` is not empty.
function verdict({ base, head, repeat = null, expected }) {
  const failures = [...runFailures('base', base, expected), ...runFailures('head', head, expected)];
  if (repeat) {
    failures.push(...runFailures('head (repeat)', repeat, expected));
    const noise = differences(head, repeat);
    if (noise.length) failures.push(`head differs from its own repeat in ${noise.length} part(s)`);
  }
  const diff = differences(base, head);
  if (diff.length) failures.push(`base and head differ in ${diff.length} part(s)`);
  return { ok: failures.length === 0, failures, differences: diff };
}

// A cheap check of the guards above, on made-up records - no command is run, nothing is extracted.
function selfCheck() {
  const assert = require('node:assert/strict');
  const expected = EXPECTED['again:pages'];
  const good = () => ({
    status: 0, timedOut: false, stdout: 'b3V0', stderr: '', requests: 1530, writes: 6, sent: [{ n: 1 }], received: [{ url: 'x' }],
    files: { 'a/.metadata/x.baseline.json': 'file 644 aa' }, baselines: ['a/.metadata/x.baseline.json'], digests: ['a/.metadata/x.meta.json sha256:00'], problems: [],
  });
  assert.equal(verdict({ base: good(), head: good(), expected }).ok, true, 'two good, equal runs pass');
  const forced = {
    'both exited 1': { status: 1 },
    'both timed out': { timedOut: true },
    'both killed by a signal': { status: 'SIGTERM' },
    'both made too few requests': { requests: 12 },
    'both made other writes': { writes: 0 },
    'both stored no baseline': { baselines: [], files: {} },
    'both recorded no digest': { digests: [] },
  };
  for (const [label, change] of Object.entries(forced)) {
    const [a, b] = [{ ...good(), ...change }, { ...good(), ...change }];
    assert.deepEqual(differences(a, b), [], `${label}: the pair has no differences`);
    const v = verdict({ base: a, head: b, expected });
    assert.equal(v.ok, false, `${label}: an identically failed pair is reported as failed`);
    assert.ok(v.failures.length >= 2, `${label}: each side is named`);
  }
  assert.equal(verdict({ base: good(), head: { ...good(), stdout: 'eA==' }, expected }).ok, false, 'a difference fails');
  assert.equal(verdict({ base: good(), head: good(), repeat: { ...good(), status: 1 }, expected }).ok, false, 'a failed repeat fails');
  const [r1, r2] = [makeRoot(), makeRoot()];
  try {
    assert.notEqual(r1, r2, 'each invocation has its own root');
    assert.equal(insideGitWorkTree(r1), false, 'the root is outside every git work tree');
  } finally {
    fs.rmSync(r1, { recursive: true, force: true });
    fs.rmSync(r2, { recursive: true, force: true });
  }
  assert.equal(insideGitWorkTree(__dirname), true, 'the work-tree check sees this checkout');
  assert.throws(() => makeRoot(__dirname), /inside a git work tree/, 'a root inside a checkout is refused');
  return { ok: true, forcedFailedPairs: Object.keys(forced).length };
}

async function main(argv) {
  if (argv.includes('--self-check')) {
    process.stdout.write(`${JSON.stringify(selfCheck())}\n`);
    return 0;
  }
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
  const base = opt('--base');
  const head = opt('--head', 'HEAD');
  const usage = 'usage: rebuild-raw-differential.js --base <commit> [--head <commit>] [--command again] [--input pages] [--requests <n> --writes <n>] [--repeat] [--out <file>] | --self-check';
  if (!base) throw new Error(usage);
  const command = opt('--command', 'again');
  const input = opt('--input', 'pages');
  const named = opt('--requests') !== undefined || opt('--writes') !== undefined;
  const expected = named ? { requests: Number(opt('--requests')), writes: Number(opt('--writes')) } : EXPECTED[`${command}:${input}`];
  if (!expected || !Number.isInteger(expected.requests) || !Number.isInteger(expected.writes)) throw new Error(`no expected requests and writes for ${command}:${input}; ${usage}`);
  ROOT = makeRoot();
  const report = { command, input, base: null, head: null, node: process.version, expected, root: ROOT };
  let baseRun;
  let headRun;
  let again = null;
  try {
    // The two commits' plugin trees are extracted under this invocation's root too, not into a cache shared between invocations, so
    // a run that wrote into its own plugin folder cannot leave anything for a later invocation to run.
    const trees = path.join(ROOT, 'trees');
    const [b, h] = [differential.extractTree(base, trees), differential.extractTree(head, trees)];
    [report.base, report.head] = [b.commit, h.commit];
    headRun = await recordRaw(h.plugin, { command, input });
    if (argv.includes('--repeat')) {
      again = await recordRaw(h.plugin, { command, input });
      report.repeat = differences(headRun, again);
    }
    baseRun = await recordRaw(b.plugin, { command, input });
  } finally {
    fs.rmSync(ROOT, { recursive: true, force: true });
    ROOT = null;
  }
  report.base_ = summary(baseRun);
  report.head_ = summary(headRun);
  const v = verdict({ base: baseRun, head: headRun, repeat: again, expected });
  report.differences = v.differences;
  report.failures = v.failures;
  report.ok = v.ok;
  const text = JSON.stringify(report, null, 2);
  const out = opt('--out');
  if (out) fs.writeFileSync(out, `${text}\n`);
  process.stdout.write(`${text}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error && error.stack ? error.stack : error); process.exitCode = 2; });
}

module.exports = { recordRaw, differences, summary, verdict, selfCheck, makeRoot };
