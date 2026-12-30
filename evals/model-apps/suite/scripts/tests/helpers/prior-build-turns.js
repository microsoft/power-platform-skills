'use strict';
// Page uploads under a turn, run as whole processes by ANY checkout of this repository, so a build of the vendored SDK core can be compared field by field with
// the build before it: the exit code, stdout, stderr, every request handed to the service (helpers/whole-process-send-preload.js), every send that left the
// process another way, and the files the run left in its folder. tests/genpage-upload-prior-build-process.test.js runs the scenarios below on this checkout and
// compares them with what an earlier build did, recorded once by this file as a script:
//
//   node helpers/prior-build-turns.js --record <parent checkout> [<another earlier checkout> ...] --work <scratch dir>
//
// It writes fixtures/prior-build-turns.json. Each listed checkout must answer every scenario the same way once normalised (else nothing is written), and
// the fixture keeps that one answer with the commits it came from. A scenario that resumes a turn starts from the folder the earlier build's first run left
// (`from`), so the record a later build resumes is the earlier build's own bytes, not one written by hand.
//
//   node helpers/prior-build-turns.js --record-socket <parent checkout> [<another earlier checkout> ...] --work <scratch dir>
//
// writes fixtures/prior-build-socket-traces.json: for each point a refusal of a turn bound to another request can come at (SOCKET_POINTS), the requests the
// earlier build's run sent, raw and in the order they crossed the socket (runScenario `socket`). The fake of THIS checkout serves the run, patched into the
// earlier checkout's own client and transport (fake-genpage-preload.js FAKE_GENPAGE_PLUGIN_ROOT), so the service each build talks to is the same and only the
// script differs; the runs start from fixtures/prior-build-turns.json, the earlier build's own records. Each point is run three times, and each checkout must
// send the same requests in the same order every time (else nothing is written): the order is the one the process makes, not an accident of one run.
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TESTS = path.resolve(__dirname, '..');
const FIXTURE = path.join(TESTS, 'fixtures', 'prior-build-turns.json');
const SOCKET_FIXTURE = path.join(TESTS, 'fixtures', 'prior-build-socket-traces.json');
// The refusals of a turn bound to another request that the socket traces are recorded for: one found before the bind (a held record), one that wins the
// bind of a pageless create, and one that wins the bind of an update (whose read of the page it updates comes before the bind, beside the app's reads).
const SOCKET_POINTS = ['retry-other-source', 'race-other', 'race-update-other'];
const SEND_PRELOAD = path.join(__dirname, 'whole-process-send-preload.js');
const ENV = 'https://contoso.crm.dynamics.com';
const APP_ID = '22222222-2222-4222-8222-222222222222';
const EXISTING = '55555555-5555-4555-8555-555555555555';
const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
// The first id the send preload mints, so the page a pageless create makes.
const MINTED = '00000000-0000-4000-8000-000000000001';
const SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Turn</div>; }\n";
const OTHER_SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Another turn</div>; }\n";
const EDITED = "import * as React from 'react';\nexport default function Page() { return <div>Edited</div>; }\n";
const RECORD = `app/.maker-workspace/turns/${TURN}.json`;

const existing = { id: EXISTING, name: 'Existing', source: SOURCE, config: { dataSources: ['account'], model: '' }, prompt: 'x' };
const minted = (source) => ({ id: MINTED, name: 'Turned', source, config: { dataSources: ['account'], model: '' }, prompt: 'p', agentMessage: 'm' });
const WORLD = { pages: [existing], app: {} };
const PAUSING = { pages: [existing], app: { publishFailures: 1 } };
// The service after a create that paused on the app's publish: the page is there and placed in the saved navigation, not yet published with the app.
const AFTER_PAUSE = { pages: [existing, minted(SOURCE)], app: { savedOnly: [MINTED] } };
const SOLUTIONS = JSON.stringify([{ uniquename: 'MySolution' }]);
// An update of the page already in the app, from a folder whose base marker says the deployed page is the one it was downloaded as (helpers/fake-genpage-server.js
// serves xisting with SOURCE): an update does not place, so it drops --add-to-sitemap, and the marker lets the deployed page be compared, so a page edited
// since is refused with a copy of it written beside the file (engine/features/pages/page-upload.js) instead of overwritten.
const UPDATE = { source: EDITED, marker: true, drop: ['--add-to-sitemap'], flags: ['--page-id', EXISTING] };

// Each scenario is one run. `from` starts it in the folder another scenario's run left; `plant` makes its exclusive bind find another scenario's turn record.
const SCENARIOS = [
  { name: 'create', world: WORLD },
  { name: 'update', ...UPDATE, world: WORLD },
  { name: 'retry-update', ...UPDATE, from: 'update', world: { pages: [{ ...existing, source: EDITED }], app: {} } },
  { name: 'retry-update-other-source', ...UPDATE, from: 'update', source: OTHER_SOURCE, world: { pages: [{ ...existing, source: EDITED }], app: {} } },
  { name: 'retry-update-deployed-changed', ...UPDATE, from: 'update', world: { pages: [{ ...existing, source: OTHER_SOURCE }], app: {} } },
  { name: 'paused', world: PAUSING },
  { name: 'retry', from: 'paused', world: AFTER_PAUSE, flags: ['--page-id', MINTED] },
  { name: 'retry-other-source', from: 'paused', source: OTHER_SOURCE, world: AFTER_PAUSE, flags: ['--page-id', MINTED] },
  { name: 'retry-page-differs', from: 'paused', world: { pages: [existing, minted(OTHER_SOURCE)], app: { savedOnly: [MINTED] } }, flags: ['--page-id', MINTED] },
  { name: 'race', plant: 'create', world: WORLD },
  { name: 'solution', world: WORLD, flags: ['--solution', 'mysolution'], env: { FAKE_SOLUTIONS: SOLUTIONS } },
  { name: 'solution-missing', world: WORLD, flags: ['--solution', 'nosuch'], env: { FAKE_SOLUTIONS: SOLUTIONS } },
  { name: 'paused-solution', world: PAUSING, flags: ['--solution', 'mysolution'], env: { FAKE_SOLUTIONS: SOLUTIONS } },
  { name: 'retry-solution-case', from: 'paused-solution', world: AFTER_PAUSE, flags: ['--solution', 'MYSOLUTION', '--page-id', MINTED], env: { FAKE_SOLUTIONS: SOLUTIONS } },
  { name: 'retry-solution-other', from: 'paused-solution', source: OTHER_SOURCE, world: AFTER_PAUSE, flags: ['--solution', 'MYSOLUTION', '--page-id', MINTED], env: { FAKE_SOLUTIONS: SOLUTIONS } },
  // The record that wins the bind is the same turn bound to another request (the solution it joins).
  { name: 'race-other', plant: 'paused-solution', world: WORLD },
  // An update whose exclusive bind finds the record another run bound for this update, or for another (its content). An update reads the page it updates
  // before it binds (to compare it with the base marker), so that read is made before the record that won is seen.
  { name: 'race-update', ...UPDATE, plant: 'update', world: WORLD },
  { name: 'race-update-other', ...UPDATE, plant: 'update', source: OTHER_SOURCE, world: WORLD },
];

// A run's folder named in its own output: as is, JSON-escaped once (stdout) and twice (an error message quoted inside the JSON line), each
// with the platform's separator escaped the same way - `\`, `\\` and `\\\\` on Windows, `/` at every level elsewhere.
function placeholders(dir, sep) {
  const escape = (text) => JSON.stringify(text).slice(1, -1);
  return [[escape(escape(dir)), escape(escape(sep))], [escape(dir), escape(sep)], [dir, sep]].filter(([form], i, all) => all.findIndex(([f]) => f === form) === i);
}
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// What differs between two runs of one command that is not the command's doing: the folder it ran in, the platform's separator in a path
// under that folder, the time a base marker was written, and the multipart boundaries of a `$batch` body, which the SDK mints from its own
// random source (not node:crypto), e.g.
//   --batch_7d460ad6-d3ad-4cd5-9689-1ae6abae573e  /  Content-Type: multipart/mixed;boundary=changeset_7aeadc36-05c5-4bfd-8a71-17c4ab2dd48b
// The same refusal reads `versus <dir>\page.tsx)` on stderr and `versus <dir>\\page.tsx)` in the JSON line on Windows, and `<dir>/page.tsx)`
// in both on POSIX, so each separator of a path that continues the folder is written `/`. Only the separator of the folder's own escaping
// level counts: a JSON-escaped newline right after the folder (`<dir>\n`) is one backslash where that level's separator is two, and stays.
// `sep` is the separator the run's platform writes (tests pass the other platform's).
function normalise(text, dir, sep = path.sep) {
  let out = String(text);
  for (const [form, s] of placeholders(dir, sep)) {
    const segment = '[^\\\\/\\s"\'`]+';
    const pattern = new RegExp(`${escapeRegExp(form)}((?:${escapeRegExp(s)}${segment})*)`, 'g');
    out = out.replace(pattern, (_, tail) => `<dir>${tail.split(s).join('/')}`);
  }
  return out
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>')
    .replace(/(batch|changeset)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '$1_<boundary>');
}
function denormalise(text, dir) {
  return String(text).split('<dir>').join(dir);
}
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// Every file the run left in its folder, by path relative to it (forward slashes), normalised. The preload's own logs are not the run's.
function snapshot(dir) {
  const files = {};
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (!/^(send|log|socket)\.json$/.test(entry.name) || at !== dir) files[path.relative(dir, full).split(path.sep).join('/')] = normalise(fs.readFileSync(full, 'utf8'), dir);
    }
  };
  walk(dir);
  return Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]]));
}
function restore(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, denormalise(text, dir));
  }
}

// One scenario by one checkout, in `dir` (made empty here). `prior` is the recorded answers the scenario starts from (`from`, `plant`); `env` is added to the child's.
// `operations: true` adds `operations`: each request as `METHOD path`, and after a `$batch` the operations inside it, each as `  METHOD path` (not recorded in
// the fixture, whose bodies are hashes; a test reads it to see a page create sent inside a change set). `socket: true` runs the fake behind the script's own
// HTTP client and Node transport (helpers/fake-genpage-preload.js FAKE_GENPAGE_SOCKET) and adds `socket`: each request that crossed the socket, `METHOD path`.
function runScenario(root, scenario, dir, { prior = {}, env = {}, operations = false, socket = false } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  if (scenario.from) restore(dir, prior[scenario.from].files);
  else if (scenario.marker) {
    // The marker hashes the page text without its trailing blank lines (engine/state/genpage-base.js normalizePageText).
    const digest = sha256(SOURCE.replace(/\n+$/, ''));
    const marker = { version: 1, pageId: EXISTING, appId: APP_ID, deployedSha256: digest, localSha256: digest, recordedAt: '2026-01-01T00:00:00.000Z', source: 'download' };
    fs.writeFileSync(path.join(dir, '.page.tsx.genpage-base.json'), `${JSON.stringify(marker, null, 2)}\n`);
  }
  fs.writeFileSync(path.join(dir, 'page.tsx'), scenario.source || SOURCE);
  const before = snapshot(dir);
  const extraEnv = { ...(scenario.env || {}), ...env };
  if (scenario.plant) {
    const planted = path.join(dir, 'planted.txt');
    fs.writeFileSync(planted, prior[scenario.plant].files[RECORD]);
    extraEnv.PLANT_RACE_RECORD = planted;
  }
  const send = path.join(dir, 'send.json');
  const log = path.join(dir, 'log.json');
  const socketLog = path.join(dir, 'socket.json');
  // A temporary folder of the run's own: the command sweeps workspaces other, dead runs left in the shared one and says so on stderr,
  // which would make this run's answer depend on what else ran beside it.
  const tmp = `${dir}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const argv = ['--env', ENV, '--app-id', APP_ID, '--code-file', path.join(dir, 'page.tsx'), '--name', 'Turned', '--prompt', 'p', '--agent-message', 'm',
    '--data-sources', 'account', '--add-to-sitemap', '--turn-id', TURN, '--app-dir', path.join(dir, 'app')].filter((a) => !(scenario.drop || []).includes(a)).concat(scenario.flags || []);
  const r = spawnSync(process.execPath, ['--require', SEND_PRELOAD, path.join(root, 'plugins', 'model-apps', 'scripts', 'genpage-upload.js'), ...argv], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 240000,
    env: {
      ...process.env,
      TMP: tmp,
      TEMP: tmp,
      TMPDIR: tmp,
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      FAKE_PRELOAD: path.join(root, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', 'fake-genpage-preload.js'),
      FAKE_GENPAGE: JSON.stringify(scenario.world),
      FAKE_GENPAGE_LOG: log,
      WHOLE_PROCESS_SEND_LOG: send,
      ...(socket ? { FAKE_GENPAGE_SOCKET: '1', FAKE_GENPAGE_SOCKET_LOG: socketLog } : {}),
      ...extraEnv,
    },
  });
  if (r.error) throw r.error;
  const sends = JSON.parse(fs.readFileSync(send, 'utf8'));
  const crossed = socket ? JSON.parse(fs.readFileSync(socketLog, 'utf8')).map((line) => normalise(line, dir)) : null;
  fs.rmSync(socketLog, { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(send, { force: true });
  fs.rmSync(log, { force: true });
  fs.rmSync(path.join(dir, 'planted.txt'), { force: true });
  return {
    status: r.status,
    stdout: normalise(r.stdout, dir),
    stderr: normalise(r.stderr, dir),
    // Each request as `METHOD path sha256(body)`: the body is compared, not kept, so the fixture does not carry page sources and batches.
    sent: sends.sent.map((s) => `${s.method} ${normalise(s.path, dir)}${s.body === null ? '' : ` ${sha256(normalise(s.body, dir))}`}`),
    physical: sends.physical,
    ...(socket ? { socket: crossed } : {}),
    ...(operations ? { operations: sends.sent.flatMap((s) => [`${s.method} ${normalise(s.path, dir)}`, ...(s.parts || []).map((p) => `  ${normalise(p, dir)}`)]) } : {}),
    before,
    files: snapshot(dir),
  };
}

function runAll(root, work, options = {}) {
  const answers = {};
  for (const scenario of SCENARIOS) {
    answers[scenario.name] = runScenario(root, scenario, path.join(work, scenario.name), { prior: answers, env: options.env });
  }
  return answers;
}

// Each SOCKET_POINTS run of the checkout `root`, at the socket, served by this checkout's fake (see the header): `{ <point>: [METHOD path, ...] }`, or a
// list of the points whose three runs did not cross the socket in one order.
function socketTraces(root, work) {
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).scenarios;
  const env = { FAKE_PRELOAD: path.join(__dirname, 'fake-genpage-preload.js'), FAKE_GENPAGE_PLUGIN_ROOT: path.join(root, 'plugins', 'model-apps') };
  const traces = {};
  const unsteady = [];
  for (const name of SOCKET_POINTS) {
    const runs = [0, 1, 2].map((i) => runScenario(root, SCENARIOS.find((s) => s.name === name), path.join(work, `${name}-${i}`), { prior: recorded, env, socket: true }).socket);
    if (runs.some((r) => JSON.stringify(r) !== JSON.stringify(runs[0]))) unsteady.push(name);
    traces[name] = runs[0];
  }
  return { traces, unsteady };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--work');
  if (!['--record', '--record-socket'].includes(args[0]) || at < 2 || !args[at + 1]) {
    process.stderr.write('usage: node prior-build-turns.js --record | --record-socket <checkout> [<checkout> ...] --work <scratch dir>\n');
    process.exit(2);
  }
  const roots = args.slice(1, at).map((r) => path.resolve(r));
  const work = path.resolve(args[at + 1]);
  const builds = [];
  if (args[0] === '--record-socket') {
    let traces;
    for (const [i, root] of roots.entries()) {
      const commit = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      const got = socketTraces(root, path.join(work, String(i)));
      if (got.unsteady.length) {
        process.stderr.write(`checkout ${commit} does not send in one order in: ${got.unsteady.join(', ')}; nothing was written\n`);
        process.exit(1);
      }
      if (traces && JSON.stringify(got.traces) !== JSON.stringify(traces)) {
        process.stderr.write(`checkout ${commit} sends differently from ${builds[0]}; nothing was written\n`);
        process.exit(1);
      }
      traces = traces || got.traces;
      builds.push(commit);
    }
    fs.writeFileSync(SOCKET_FIXTURE, `${JSON.stringify({ builds, traces }, null, 2)}\n`);
    process.stdout.write(`wrote ${path.relative(process.cwd(), SOCKET_FIXTURE)} from ${builds.join(', ')}\n`);
    process.exit(0);
  }
  let first;
  for (const [i, root] of roots.entries()) {
    const commit = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const answers = runAll(root, path.join(work, String(i)));
    if (first && JSON.stringify(answers) !== JSON.stringify(first)) {
      const differing = Object.keys(answers).filter((k) => JSON.stringify(answers[k]) !== JSON.stringify(first[k]));
      process.stderr.write(`checkout ${commit} answers differently from ${builds[0]} in: ${differing.join(', ')}; nothing was written\n`);
      process.exit(1);
    }
    first = first || answers;
    builds.push(commit);
  }
  fs.writeFileSync(FIXTURE, `${JSON.stringify({ builds, scenarios: first }, null, 2)}\n`);
  process.stdout.write(`wrote ${path.relative(process.cwd(), FIXTURE)} from ${builds.join(', ')}\n`);
}

module.exports = { SCENARIOS, RECORD, TURN, MINTED, APP_ID, FIXTURE, SOCKET_FIXTURE, SOCKET_POINTS, runScenario, runAll, normalise };
