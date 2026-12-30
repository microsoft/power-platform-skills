'use strict';
// A memory measuring harness for the plugin's ordinary command lines: one command line, in a FRESH child process with a given
// V8 old-space budget (`--max-old-space-size=<MiB>`, or none for Node's default), against the repository's stateful fake
// Dataverse (helpers/fake-lifecycle-org.js) served over loopback TLS from THIS process — so the fake and its request history
// are outside the measured heap — and a fake `az` alone on PATH. It reports, per run: the exit code, the requests the fake
// received, stdout (trace lines removed), what the run left behind (entries in its private temp folder, `*.lock` files) and
// the highest heap seen (12 ms samples and `--trace-gc` lines, whichever is higher; an abort loses the final sample).
//
// The same harness runs any plugin checkout (`--plugin <dir>`), so a release and a branch are measured on the same inputs, the
// same fake and the same machine. The inputs are generated here (`gen`), byte for byte as the recipes below say.
//
//   node scripts/tests/helpers/memory-budget.js gen <input> <dir>                      write <dir>/app/app-spec.json (and pages)
//   node scripts/tests/helpers/memory-budget.js run <command> <input> <budget> [--plugin <dir>] [--keep]
//   node scripts/tests/helpers/memory-budget.js grid <commands> <inputs> [--plugin <dir>] [--budgets 64,80,128,256]
//     <budget> is MiB of old space, or D for Node's default. `grid` reports, per command and input, the smallest budget on the
//     list that completed (exit 0) and the default-heap peak.
//
// Commands (COMMANDS): dry, live, sampleplan, cold, again, changed (--apply --changed-only after an apply), verify, lint, lintdef, tdplan,
// preview, download. Inputs (INPUTS): r32, r64, r128, r220 (sample rows), wide (300 tables x 100 columns), w16, w31, w48 (one inline
// web resource of that many MiB), pages (200 pages of 200,000-byte sources), pages3 (three small pages), pw31, pw48 (pages3 and an
// SVG web resource of that many MiB of base64; a download of either applies pages3 first, so its earlier spec bears pages), small
// (the base spec alone) and persona (the base spec and one persona, whose role the app is associated with).
//
// A test may also hand measure() an `answer(request, org)`: it is asked first for each request of the MEASURED run (never the set-up
// apply), and answers it ({ statusCode, headers, body }) or leaves it to the fake (undefined) — to page a read the fake answers whole.
// And a prepare(run, { org }): called once the set-up is done, just before the measured run starts — to put files in the run's folder, or
// to change what the fake environment holds.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn } = require('node:child_process');
const { installFakePac, envWithOnlyOnPath } = require('./fake-pac.js');
// test-certificate.js (through temp-dirs.js) registers a node:test hook, and the fake org loads much of the plugin: both are
// required by a measured run only, so `gen` stays a plain script.
const makeTestCertificate = (options) => require('./test-certificate.js').makeTestCertificate(options);
const makeTempDir = (prefix) => require('./temp-dirs.js').makeTempDir(prefix);
const createLifecycleOrg = (options) => require('./fake-lifecycle-org.js').createLifecycleOrg(options);

const PLUGIN_DIR = path.resolve(PLUGIN_ROOT);
const PRELOAD = path.join(__dirname, 'memory-budget-preload.js');
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const APP_NAME = 'contoso_memoryreview';
const TOKEN = `memory-budget-fake-token-${'0123456789abcdef'.repeat(4)}`;
const TOKEN_GENERATION_PREFIX = 'memory-budget-fake-token-g';
const MIB = 1024 * 1024;
const HOLD_FD = 3;
const OUTLIVED_MS = 30000;

// ---------------------------------------------------------------------------------------------------------------------------
// Inputs. Compact UTF-8 JSON, no BOM and no trailing newline; appShell is always the last member, after any bulk member.
function baseSpec() {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoKitchen', displayName: 'Contoso Kitchen', publisherPrefix: 'contoso', description: 'Every App Spec feature in one app.' },
    app: { name: 'Memory Review', description: 'Benchmark application' },
    entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', description: 'A project.', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notes', type: 'Text' }] }],
  };
}
const shell = (subAreas) => ({ areas: [{ label: 'Work', groups: [{ label: 'Projects', subAreas }] }] });
const ROWS = { r32: 32000, r64: 64000, r128: 128000, r220: 220000 };
const INLINE = { w16: 16, w31: 31, w48: 48 };
// A page-bearing earlier spec: three small pages (`pages3`, what the download's set-up applies), and with them an SVG web resource
// whose contentBase64 is that many MiB of valid base64.
const PAGED = { pw31: 31, pw48: 48 };

// The page source every page file starts with (the lifecycle harness's), then a comment that pads it to exactly 200,000 bytes.
const PAGE_SOURCE = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen</div>; }\n";
const PAGE_BYTES = 200000;

/** Writes <dir>/app/app-spec.json (and the page files) for `input`; returns the spec file's path. */
function generate(input, dir) {
  const appDir = path.join(dir, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  const spec = baseSpec();
  let subAreas = [{ entity: 'contoso_project', title: 'Projects' }];
  if (ROWS[input]) {
    const rows = new Array(ROWS[input]);
    for (let i = 0; i < rows.length; i += 1) rows[i] = { contoso_name: `P${i}` };
    spec.sampleData = { contoso_project: rows };
  } else if (input === 'wide') {
    const columns = [];
    for (let j = 0; j < 100; j += 1) columns.push({ schemaName: `contoso_field${j}`, displayName: `Field ${j}`, type: 'Text' });
    spec.entities = [];
    for (let i = 0; i < 300; i += 1) {
      spec.entities.push({ schemaName: `contoso_project${i}`, displayName: `Project ${i}`, pluralName: `Projects ${i}`, description: 'A project.', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns });
    }
    subAreas = [{ entity: 'contoso_project0', title: 'Projects' }];
  } else if (INLINE[input]) {
    const content = `/*${'x'.repeat(INLINE[input] * MIB - 4)}*/`;
    spec.webResources = [{ name: 'contoso_benchmark.js', displayName: 'Benchmark source', type: 'js', content }];
  } else if (input === 'pages3' || PAGED[input]) {
    spec.pages = [];
    for (let i = 0; i < 3; i += 1) {
      spec.pages.push({ key: `page${i}`, name: `Page ${i}`, purpose: `Review projects ${i}`, dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: `Page${i}.tsx` } });
      subAreas.push({ page: `page${i}`, title: `Page ${i}` });
      fs.writeFileSync(path.join(appDir, `Page${i}.tsx`), PAGE_SOURCE);
    }
    if (PAGED[input]) spec.webResources = [{ name: 'contoso_benchmark.svg', displayName: 'Benchmark image', type: 'svg', contentBase64: 'A'.repeat(PAGED[input] * MIB) }];
  } else if (input === 'pages') {
    const pad = PAGE_BYTES - Buffer.byteLength(PAGE_SOURCE) - 4;
    const source = `${PAGE_SOURCE}/*${'x'.repeat(pad)}*/`;
    spec.pages = [];
    for (let i = 0; i < 200; i += 1) {
      spec.pages.push({ key: `page${i}`, name: `Page ${i}`, purpose: `Review projects ${i}`, dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: `Page${i}.tsx` } });
      subAreas.push({ page: `page${i}`, title: `Page ${i}` });
      fs.writeFileSync(path.join(appDir, `Page${i}.tsx`), source);
    }
  } else if (input === 'persona') {
    spec.personas = [{ persona: 'Kitchen Planner', jobs: [{ name: 'Plan projects', surfaces: ['Projects'], privileges: [{ entity: 'contoso_project', access: ['read'], scope: 'businessUnit' }] }] }];
  } else if (input !== 'small') {
    throw new Error(`memory-budget: unknown input ${input} (known: ${Object.keys(INPUTS).join(', ')})`);
  }
  spec.appShell = shell(subAreas);
  const file = path.join(appDir, 'app-spec.json');
  fs.writeFileSync(file, JSON.stringify(spec));
  return file;
}
const INPUTS = Object.fromEntries(['small', ...Object.keys(ROWS), 'wide', ...Object.keys(INLINE), 'pages', 'pages3', ...Object.keys(PAGED), 'persona'].map((k) => [k, true]));

// ---------------------------------------------------------------------------------------------------------------------------
// Commands: the script, its arguments (given the run's folder) and what must happen first, at the default heap, on the same
// fake (`setup`). `out` commands run in the run folder with the input copied to out/app-spec.json.
// A set-up can also be a command line of the command's own — `setup: { script, args(run) }`: it is run first, in the run's folder, and what it printed is handed to the measured command's
// `args(run, handed)` (a plan's id and digest, for the apply that approves it). A recorder's `answer` answers that set-up too: both runs talk to the same service. Such a set-up may have a
// set-up of its own (`setup.setup`, and so on): the chain runs from the first, each handed what the one before it printed, and the measured command is also handed every set-up's output
// in that order (`args(run, handed, printed)`: an interrupted apply's resume approves the plan the first set-up made).
const build = (...extra) => ({ script: 'build-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace'), ...extra] });
const COMMANDS = {
  dry: build('--no-live-plan'),
  live: build(),
  sampleplan: build('--only', 'sample-data', '--sample-data'),
  cold: build('--apply'),
  again: { ...build('--apply'), setup: 'apply-input' },
  changed: { ...build('--apply', '--changed-only'), setup: 'apply-input' },
  // The same apply as `again` over an app deployed from the small spec: the same update, with a small previous deployed spec.
  over: { ...build('--apply'), setup: 'apply-small-here' },
  // A changed-only apply after a changed-only apply of the same spec: the first one certifies its baseline, so the measured run is a
  // genuine no-op (decision "noop", no write). measure() fails the run if it is not, so the row cannot measure a full fallback.
  noop: { ...build('--apply', '--changed-only'), setup: 'apply-certified' },
  verify: { script: 'verify-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace')], setup: 'apply-input' },
  lint: { script: 'lint-app-spec.js', args: (run) => ['--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--profile', 'structural', '--json'] },
  lintdef: { script: 'lint-app-spec.js', args: (run) => ['--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--json'] },
  // The teardown preview (no --apply) of an app the fake has never seen: what it reads of the spec is the whole spec all the same.
  tdplan: { script: 'teardown-model-app.js', args: (run) => ['--env', ENVIRONMENT, '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--workspace', path.join(run, 'workspace')] },
  preview: { script: 'preview-app.js', args: (run) => ['--spec', `@${path.join(run, 'app', 'app-spec.json')}`] },
  download: { script: 'download-model-app.js', args: () => ['--env', ENVIRONMENT, '--app', APP_NAME, '--out', 'out'], setup: 'apply-small' },
};

// ---------------------------------------------------------------------------------------------------------------------------
// The fake service: the lifecycle org behind a loopback TLS server. A request for any other host is answered 404 and counted, or, with
// `hooks.platform` (measure's `platform`), by a stand-in for the Power Platform hosts (helpers/fake-power-platform.js createCloud).
// `hooks.observe(arrival)`, when set, is told of EVERY request that reached the service, before it is answered: one for another host and
// one whose body never arrived whole (the client closed first: `complete: false`) included, as { method, url, host, headers, body (the
// bytes that arrived), complete, foreign }; then `arrival.answered` is set to the status sent. A recorder reconciles these with what the
// client says it sent.
// What the Power Platform stand-in answers an arrival, or null for a host it has not. The fake `az` prints tokens of one form for every
// audience (which audience was asked for is in its log), so a token it printed is taken here for the one the stand-in expects of that host;
// a request without one is passed on as it is, and is refused as the live service refuses it.
async function askPlatform(platform, { method, url, host, headers, body }) {
  if (host !== platform.bapHost && host !== new URL(platform.runtimeOrigin).hostname) return null;
  const printed = new RegExp(`^Bearer (?:${TOKEN}|${TOKEN_GENERATION_PREFIX}\\d+-[0-9a-f]+)$`).test(String(headers.authorization || ''));
  return platform.request({ method, url: `https://${host}${url}`, headers: { Authorization: printed ? `Bearer ${platform.tokens.powerApps}` : headers.authorization }, body: body.length ? body.toString('utf8') : null });
}

async function startService(org, certificate, hooks = {}) {
  const received = { count: 0, writes: 0, foreign: [] };
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    let complete = false;
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    const arrival = (done) => ({ method: req.method, url: req.url, host, headers: req.headers, body: Buffer.concat(chunks), complete: done, foreign: `https://${host}` !== ENVIRONMENT });
    req.on('data', (c) => chunks.push(c));
    // A request whose body was cut off is closed without `end`: the service never answers it, and only an observer sees it.
    req.on('close', () => { if (!complete && hooks.observe) hooks.observe(arrival(false)); });
    req.on('end', async () => {
      complete = true;
      received.count += 1;
      if (req.method !== 'GET' && req.method !== 'HEAD') received.writes += 1;
      const seen = arrival(true);
      if (hooks.observe) hooks.observe(seen);
      if (seen.foreign) {
        received.foreign.push(`${req.method} https://${host}${req.url}`);
        const given = hooks.platform ? await hooks.platform(seen) : null;
        if (given) {
          seen.answered = given.statusCode;
          res.writeHead(given.statusCode, given.headers || {}).end(given.body);
          return;
        }
        seen.answered = 404;
        res.writeHead(404).end();
        return;
      }
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      try {
        const type = String(req.headers['content-type'] || '');
        const request = { url: `${ENVIRONMENT}${req.url}`, method: req.method, headers: req.headers, body: body && /json|text|multipart|http/i.test(type) ? body.toString('utf8') : body };
        const answer = (hooks.answer && await hooks.answer(request, org)) || await org.request(request);
        const out = answer.body === undefined || answer.body === null ? '' : typeof answer.body === 'string' || Buffer.isBuffer(answer.body) ? answer.body : JSON.stringify(answer.body);
        seen.answered = answer.statusCode;
        res.writeHead(answer.statusCode, answer.headers || {}).end(out);
      } catch (error) {
        seen.answered = 500;
        res.writeHead(500).end(String(error && error.message));
      }
    });
  });
  // Keep idle connections open far longer than any run, so only the client (the measured process's agent, which keeps an idle
  // socket about 4-5 s) ever closes one. Node's default keepAliveTimeout (5 s, plus 1 s of keepAliveTimeoutBuffer on recent releases) is
  // barely above the client's: on a loaded runner this process — it hosts every parallel run's fake and serves payloads of tens
  // of MiB — or the child can stall past it, and the server then closes a socket the client has just written a request on. The
  // client sees ECONNRESET with no answer, which a build rightly reports as a write whose outcome is unknown and stops. That is
  // a race of this fake's idle timer, not of what the test measures.
  // See https://nodejs.org/api/http.html#serverkeepalivetimeout
  server.keepAliveTimeout = 10 * 60 * 1000;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, received, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

// `[1234:000001]     5321 ms: Mark-Compact 45.2 (50.1) -> 30.1 (40.0) MB, ...` — the used heap before and after one collection.
const TRACE_LINE = /^\[\d+:(?:0x)?[0-9a-f]+\]\s+\d+ ms: /i;
const TRACE_SIZES = /([\d.]+) \(([\d.]+)\) -> ([\d.]+) \(([\d.]+)\) MB/;

function listTree(dir) {
  const found = [];
  const walk = (at) => {
    let entries;
    try { entries = fs.readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(at, e.name);
      found.push(p);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return found;
}

function spawnRun({ plugin, script, args, budget, run, port, ca, azDir, azConfig, traceGc = true, setup = false, nodeFlags = [], env: extraEnv = {}, setupNodeFlags = [], setupEnv = {}, closeStdin = false, timeoutMs = 600000, signal }) {
  signal?.throwIfAborted();
  const peakFile = path.join(run, 'peak.txt');
  const rssFile = path.join(run, 'peak-rss.txt');
  const tmp = path.join(run, 'tmp');
  const home = path.join(run, 'home');
  for (const d of [tmp, home, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local')]) fs.mkdirSync(d, { recursive: true });
  const base = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT']) if (process.env[key] !== undefined) base[key] = process.env[key];
  const env = envWithOnlyOnPath(base, azDir, {
    TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: path.join(home, '.config'),
    NODE_EXTRA_CA_CERTS: ca, FAKE_PAC_CONFIG: azConfig, MEMORY_BUDGET_PORT: String(port), MEMORY_BUDGET_PEAK: peakFile,
    MEMORY_BUDGET_HOLD: String(HOLD_FD), MEMORY_BUDGET_PEAK_RSS: rssFile, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    // A caller's own variables for the measured run (a recorder's log files); the set-up runs get `setupEnv` instead.
    ...(setup ? setupEnv : extraEnv),
  });
  // MEMORY_BUDGET_NODE_FLAGS: extra Node flags for the measured child, space-separated, to look into a run (e.g. `--expose-gc
  // --require <a probe>` or `--heapsnapshot-near-heap-limit=1`). The setup runs never get them; they get `setupNodeFlags` (a recorder
  // that must know what the set-up made, as the ids it drew).
  const extra = setup ? setupNodeFlags : [...nodeFlags, ...(process.env.MEMORY_BUDGET_NODE_FLAGS ? process.env.MEMORY_BUDGET_NODE_FLAGS.split(' ').filter(Boolean) : [])];
  const flags = [...(traceGc ? ['--trace-gc'] : []), ...(budget === 'D' ? [] : [`--max-old-space-size=${budget}`]), ...extra, '--require', PRELOAD];
  const started = Date.now();
  return new Promise((resolve, reject) => {
    // fd 3 is a pipe the child, and every process it starts, holds open until it exits (memory-budget-preload.js): `close` waits
    // for all of them, not for the child alone, so the run's folder is read and removed only once nothing still writes in it.
    const child = spawn(process.execPath, [...flags, path.resolve(plugin, 'scripts', script), ...args], { cwd: run, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    // Abort only this ChildProcess, not a PID that might have been reused. Keep
    // the lifetime pipe open until close so cancellation cannot race cleanup.
    const cancel = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', cancel, { once: true });
    let childError;
    child.on('error', (error) => { childError = error; });
    const out = [];
    const err = [];
    // When the first byte of output arrived, on either stream: a command's start-up cost as a maker sees it (the first line it prints;
    // progress goes to stderr). With traceGc, V8's trace lines are on stdout too, so a caller timing this turns traceGc off.
    let firstOutputMs = null;
    const firstOutput = () => {
      if (firstOutputMs === null) firstOutputMs = Date.now() - started;
    };
    child.stdout.on('data', (c) => {
      firstOutput();
      out.push(c);
    });
    child.stderr.on('data', (c) => {
      firstOutput();
      err.push(c);
    });
    // Nothing is written to it: read so its end is seen, which is what lets `close` come.
    child.stdio[HOLD_FD].resume();
    // closeStdin: the run reads an empty stdin (end of input at once) rather than a pipe that never ends, so a script that waits for input
    // ends instead of hanging; timeoutMs: how long before the run is killed (	imedOut says it was).
    if (closeStdin) child.stdin.end();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    // A process the run started that is still running OUTLIVED_MS after the run exited is a finding, not a wait: its holds are
    // let go so `close` comes, and measure() fails naming it. The telemetry sender ends well under a second after the run.
    let outlived = false;
    let lingering = null;
    child.on('exit', () => {
      lingering = setTimeout(() => {
        outlived = true;
        for (const stream of child.stdio) if (stream) stream.destroy();
      }, OUTLIVED_MS);
    });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer);
      clearTimeout(lingering);
      signal?.removeEventListener('abort', cancel);
      if (childError) { reject(childError); return; }
      const text = Buffer.concat(out).toString('utf8');
      const lines = text.split(/\r?\n/);
      let tracePeak = 0;
      // The most a full (mark-compact) collection left alive: the live set at that moment, without the garbage a peak includes.
      let retained = 0;
      // Young-generation collections (a scavenge, or V8's minor mark-sweep where it is the default): with the young generation held to
      // a fixed size (nodeFlags), their number grows with the bytes the run allocated — churn that a peak does not show.
      let young = 0;
      const kept = [];
      for (const line of lines) {
        // Without traceGc no line is V8's, so none is taken out, whatever it looks like.
        if (!traceGc || !TRACE_LINE.test(line)) { kept.push(line); continue; }
        if (/Scavenge|Minor/.test(line)) young += 1;
        const m = TRACE_SIZES.exec(line);
        if (m) tracePeak = Math.max(tracePeak, Number(m[1]), Number(m[3]));
        if (m && /Mark-Compact/.test(line)) retained = Math.max(retained, Number(m[3]));
      }
      const sampled = fs.existsSync(peakFile) ? Number(fs.readFileSync(peakFile, 'utf8')) / MIB : 0;
      const rss = fs.existsSync(rssFile) ? Number(fs.readFileSync(rssFile, 'utf8')) / MIB : 0;
      fs.rmSync(peakFile, { force: true });
      fs.rmSync(rssFile, { force: true });
      resolve({
        status: code === null ? exitSignal : code,
        stdout: kept.join('\n'),
        // V8 prints a trace line through a buffer of its own, so one can be cut in two around the program's own write: the program's
        // output is whole in `text`, but its line can start with a trace's first half (and so be left out of `stdout`).
        text,
        stderr: Buffer.concat(err).toString('utf8'),
        // The bytes as the process wrote them, line endings and all: a recorder compares these, never the decoded text.
        stdoutBytes: Buffer.concat(out),
        stderrBytes: Buffer.concat(err),
        peakMiB: Math.round(Math.max(sampled, tracePeak) * 10) / 10,
        rssMiB: Math.round(rss * 10) / 10,
        firstOutputMs,
        timedOut,
        pid: child.pid,
        retainedMiB: retained,
        youngCollections: young,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        outlived,
      });
    });
  });
}

/**
 * One measured run. Returns { status, requests, writes (requests other than GET / HEAD), foreign, stdout, stderr, peakMiB, rssMiB, firstOutputMs,
 * pid (the measured process's), retainedMiB, youngCollections, seconds, leftovers: { temp, locks }, run }. `retainedMiB` and
 * `youngCollections` need `traceGc` (the default). `nodeFlags` are more Node
 * flags for the measured run only (e.g. ['--max-semi-space-size=1', '--min-semi-space-size=1'] to make the young count a measure
 * of the bytes allocated). `env` (an object, or a function of the run's folder) adds variables to the measured run only, and
 * `inspect({ run, result, setupPids })` reads the run's folder before it is removed (its answer is `inspected`). `keep` leaves the run folder
 * (its path is in `run`); otherwise it is removed — once the run and every process it
 * started have exited (spawnRun), and registered with the suite's temporary folders in case this does not get that far.
 * For a recorder: `observe(arrival)` sees every request that reached the fake during the measured run (startService);
 * `setupNodeFlags` / `setupEnv(run)` are the set-up runs' own flags and variables; `tokenGenerations` makes each token fetch answer a
 * new token (TOKEN_GENERATION_PREFIX + its number); `tokenText` is the token itself, `{{generation}}` in it being the number of the fetch;
 * `closeStdin` ends the measured run's stdin at once; `timeoutMs` kills it after
 * that long (`timedOut`). An optional abort `signal` stops setup or measurement and rejects after cleanup.
 * The result also has `stdoutBytes` / `stderrBytes`, the output as written.
 */
function measure(options) {
  return require('./temp-dirs.js').beforeTempCleanup(measureRun(options));
}

async function measureRun({ command, input, budget = 'D', plugin = PLUGIN_DIR, root, keep = false, traceGc = true, nodeFlags = [], answer = null, observe = null, prepare = null, env = {}, inspect = null, setupNodeFlags = [], setupEnv = null, tokenGenerations = false, tokenText = null, closeStdin = false, timeoutMs = 600000, platform = null, signal }) {
  signal?.throwIfAborted();
  // A command is a name of COMMANDS or a command of the same shape ({ script, args(run), setup? }): a recorder runs command lines
  // this list does not hold (a script's help, the dispatcher) through the same fake, folders and preload.
  const spec = typeof command === 'string' ? COMMANDS[command] : command;
  if (!spec) throw new Error(`memory-budget: unknown command ${command} (known: ${Object.keys(COMMANDS).join(', ')})`);
  const label = typeof command === 'string' ? command : String(spec.name || 'command');
  // A run's folder is registered with the suite's temporary folders (helpers/temp-dirs.js) unless it is kept or given a root: a case that
  // aborts before its own removal still leaves nothing in the suite's temporary folder.
  const run = keep || root ? fs.mkdtempSync(path.join(root || os.tmpdir(), `mem-${label}-${input}-`)) : makeTempDir(`mem-${label}-${input}-`);
  const certificate = makeTestCertificate({ dnsNames: ['contoso.crm.dynamics.com', ...(platform ? [platform.bapHost, new URL(platform.runtimeOrigin).hostname] : [])] });
  const org = createLifecycleOrg(platform ? { powerPlatform: true } : {});
  const hooks = { platform: platform && ((arrival) => askPlatform(platform, arrival)) };
  const service = await startService(org, certificate, hooks);
  let failed = true;
  try {
    const azDir = path.join(run, 'az');
    fs.mkdirSync(azDir);
    // tokenGenerations: each token fetch answers a new token, `memory-budget-fake-token-g<n>-…` for the n-th fetch of the scenario (set-up
    // runs included), so a recorder can tell a refreshed token from the one it replaced (helpers/fake-pac-program.js `{{generation}}`).
    const token = tokenText ?? (tokenGenerations ? `${TOKEN_GENERATION_PREFIX}{{generation}}-${'0123456789abcdef'.repeat(4)}` : TOKEN);
    const az = installFakePac(azDir, { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${token}\n` }, { match: ['account', 'show'], status: 0, stdout: '{"user":{"name":"maker@contoso.onmicrosoft.com"}}\n' }] });
    const common = { plugin, run, port: service.port, ca: path.join(certificate.dir, 'cert.pem'), azDir, azConfig: az.configPath, setupNodeFlags, setupEnv: setupEnv ? setupEnv(run) : {}, signal };
    const setupPids = [];
    if (spec.setup === 'apply-small' || spec.setup === 'apply-small-here' || spec.setup === 'apply-input' || spec.setup === 'apply-certified') {
      const setupDir = spec.setup === 'apply-small' ? path.join(run, 'setup') : run;
      generate(spec.setup === 'apply-small' ? (PAGED[input] ? 'pages3' : 'small') : spec.setup === 'apply-small-here' ? 'small' : input, setupDir);
      // A plain apply leaves no changed-only baseline, so a changed-only run after it is ineligible and falls back to a full build;
      // `noop` therefore deploys the fresh app with a changed-only apply, which certifies the baseline the measured run checks.
      const first = spec.setup === 'apply-certified' ? COMMANDS.changed : COMMANDS.cold;
      const setup = await spawnRun({ ...common, script: 'build-model-app.js', args: first.args(setupDir), budget: 'D', setup: true });
      setupPids.push(setup.pid);
      if (setup.outlived) throw new Error(`memory-budget: a process the set-up apply started was still running ${OUTLIVED_MS / 1000} s after it exited`);
      signal?.throwIfAborted();
      if (setup.status !== 0) throw new Error(`memory-budget: the set-up apply failed (${setup.status}): ${setup.stderr.slice(-2000)}`);
    }
    let handed;
    const printed = [];
    if (spec.setup && typeof spec.setup === 'object') {
      generate(input, run);
      hooks.answer = answer;
      const chain = [];
      for (let step = spec.setup; step && typeof step === 'object'; step = step.setup) chain.unshift(step);
      for (const step of chain) {
        // eslint-disable-next-line no-await-in-loop
        const setup = await spawnRun({ ...common, script: step.script, args: step.args(run, handed), budget: 'D', setup: true });
        setupPids.push(setup.pid);
        if (setup.outlived) throw new Error(`memory-budget: a process the set-up command started was still running ${OUTLIVED_MS / 1000} s after it exited`);
        signal?.throwIfAborted();
        // `stops`: a set-up that a case's `answer` stops part way, whose rerun is the measured run.
        if (step.stops ? setup.status === 0 : setup.status !== 0) throw new Error(`memory-budget: the set-up command ${step.stops ? 'did not stop' : 'failed'} (${setup.status}): ${setup.stderr.slice(-2000)}`);
        handed = setup.stdout;
        printed.push(setup.stdout);
      }
    }
    if (spec.setup === 'apply-small') {
      const out = path.join(run, 'out');
      fs.mkdirSync(out);
      generate(input, path.join(run, 'input'));
      fs.copyFileSync(path.join(run, 'input', 'app', 'app-spec.json'), path.join(out, 'app-spec.json'));
    } else if (spec.setup !== 'apply-input' && spec.setup !== 'apply-certified' && handed === undefined) {
      generate(input, run);
    }
    if (prepare) await prepare(run, { org });
    const before = new Set(listTree(path.join(run, 'tmp')));
    const sentBefore = service.received.count;
    const writesBefore = service.received.writes;
    hooks.answer = answer;
    hooks.observe = observe;
    const result = await spawnRun({ ...common, script: spec.script, args: spec.args(run, handed, printed), budget, traceGc, nodeFlags, env: typeof env === 'function' ? env(run) : env, closeStdin, timeoutMs });
    if (result.outlived) throw new Error(`memory-budget: a process the ${label} run started was still running ${OUTLIVED_MS / 1000} s after it exited (exit ${result.status})`);
    signal?.throwIfAborted();
    const writes = service.received.writes - writesBefore;
    if (command === 'noop') {
      // The row is a genuine no-op or it is nothing: a run that finished must report `"changedOnly":{"decision":"noop",...}`, and
      // no run (finished or aborted) may write.
      const decision = (/"changedOnly":\{"decision":"(\w+)"/.exec(result.text) || [])[1];
      if (writes !== 0 || (result.status === 0 && decision !== 'noop')) throw new Error(`memory-budget: the noop run was not a no-op (decision ${decision}, ${writes} writes): ${result.stdout.slice(-600)}`);
    }
    const temp = listTree(path.join(run, 'tmp')).filter((p) => !before.has(p) && path.dirname(p) === path.join(run, 'tmp'));
    const locks = listTree(run).filter((p) => p.endsWith('.lock') && !p.startsWith(path.join(run, 'home')));
    // The run's folder is random, so it is named <run> wherever it is printed: as it is, and inside a JSON string (where a Windows
    // path's backslashes are doubled).
    const named = (text) => text.split(JSON.stringify(run).slice(1, -1)).join('<run>').split(run).join('<run>');
    const shown = { ...result };
    delete shown.text;
    // inspect({ run, result }): read what the run left in its folder (a recorder's logs, the files it wrote) before the folder goes.
    const inspected = inspect ? await inspect({ run, result, setupPids }) : undefined;
    failed = false;
    return {
      ...shown,
      ...(inspect ? { inspected } : {}),
      stdout: named(result.stdout),
      stderr: named(result.stderr),
      requests: service.received.count - sentBefore,
      writes,
      foreign: service.received.foreign,
      leftovers: { temp: temp.map((p) => path.basename(p)), locks: locks.map((p) => path.relative(run, p)) },
      run,
    };
  } finally {
    await service.close();
    fs.rmSync(certificate.dir, { recursive: true, force: true });
    // spawnRun answers once every process of the run has exited, so nothing should still write here; a removal refused all the same
    // is asked again, then fails naming what was left (the suite's own removal of the registered folder still runs at the file's end).
    if (!keep) await removeRun(run, failed);
  }
}

const REMOVE_WAITS_MS = [100, 200, 400, 800, 1600, 3200];
const REMOVE_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
// fs.rm of the whole folder, asked again on a refusal of the moment on every platform (helpers/remove-tree.js waits on Windows only):
// a file made in the folder while rm walks it is ENOTEMPTY on Linux and macOS too. The waits are timers, so the other runs' fake
// services in this process keep answering. `quiet`: the run already failed, and that failure, not this one, is what is reported.
async function removeRun(run, quiet) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(run, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!REMOVE_CODES.has(error.code)) { if (quiet) return; throw error; }
      if (attempt >= REMOVE_WAITS_MS.length) {
        if (quiet) return;
        const left = listTree(run).map((p) => path.relative(run, p));
        throw new Error(`memory-budget: the run's folder could not be removed (${error.code}); left in it: ${left.slice(0, 20).join(', ') || 'nothing'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, REMOVE_WAITS_MS[attempt]));
    }
  }
}

async function grid(commands, inputs, { plugin, budgets }) {
  const rows = [];
  for (const command of commands) {
    for (const input of inputs) {
      const smallest = await (async () => {
        for (const budget of budgets) {
          const r = await measure({ command, input, budget, plugin });
          process.stderr.write(`  ${command} ${input} ${budget}: exit ${r.status}, ${r.requests} requests, peak ${r.peakMiB} MiB, ${r.seconds}s\n`);
          if (r.status === 0) return budget;
        }
        return 'D';
      })();
      const d = await measure({ command, input, budget: 'D', plugin });
      process.stderr.write(`  ${command} ${input} D: exit ${d.status}, ${d.requests} requests, peak ${d.peakMiB} MiB\n`);
      rows.push({ command, input, smallest: d.status === 0 ? smallest : 'none', peakMiB: d.peakMiB, requests: d.requests });
    }
  }
  return rows;
}

async function main(argv) {
  const [verb, ...rest] = argv;
  const flag = (name, fallback) => {
    const i = rest.indexOf(name);
    if (i < 0) return fallback;
    const [value] = rest.splice(i, 2).slice(1);
    return value;
  };
  const plugin = path.resolve(flag('--plugin', PLUGIN_DIR));
  const keep = rest.includes('--keep');
  const positional = rest.filter((a) => a !== '--keep');
  if (verb === 'gen') {
    console.log(generate(positional[0], path.resolve(positional[1])));
  } else if (verb === 'run') {
    const [command, input, budget = 'D'] = positional;
    const r = await measure({ command, input, budget, plugin, keep });
    console.log(JSON.stringify({ ...r, stdout: r.stdout.length > 4000 ? `${r.stdout.slice(0, 4000)}…` : r.stdout, stderr: r.stderr.slice(-3000) }, null, 2));
  } else if (verb === 'grid') {
    const budgets = flag('--budgets', '64,80,128,256').split(',');
    const [commands, inputs] = positional;
    const rows = await grid(commands.split(','), inputs.split(','), { plugin, budgets });
    for (const r of rows) console.log(`${r.command}\t${r.input}\t${r.smallest}\t${r.peakMiB}\t${r.requests}`);
  } else {
    throw new Error('usage: memory-budget.js gen <input> <dir> | run <command> <input> <budget> [--plugin <dir>] [--keep] | grid <commands> <inputs> [--plugin <dir>] [--budgets ...]');
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  });
}

module.exports = { generate, measure, grid, COMMANDS, INPUTS, ENVIRONMENT, TOKEN, TOKEN_GENERATION_PREFIX };
