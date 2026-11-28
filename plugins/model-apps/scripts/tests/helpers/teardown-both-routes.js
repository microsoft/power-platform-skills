'use strict';
// Runs one route-oracle teardown scenario on BOTH apply routes, each in its own process (helpers/teardown-socket-child.js) over the
// same in-memory socket, answered by the same scenario, and reads back what each run did, in ONE normalised form
// (teardown-scenarios-both-routes.test.js compares the two).
//
// What a run is read as (runOn), once it is shown to have RUN (runOn rejects otherwise):
//   requests  every request on the socket in the order it arrived (taken as its header block was parsed): method, URL, every
//             header line as written — Node's own Host, Connection and Content-Length included — and the body, losslessly (as
//             UTF-8 text when its bytes read back to the same bytes, otherwise base64);
//   calls     above the socket, every call of the HTTP client the SDK was handed (`offer`: method name, URL, headers, body) and
//             how it settled (`settle`: the value's digest and status — as it arrived, and `asRecorded`, as the recorder's port
//             would have returned it — or the error's name, code, status and message), a `no-send` line before the settle of a
//             call no request on the socket was made for, a scenario's probes and the waits its clock skipped (`wait`), in the
//             order they happened;
//   stdout, stderr (losslessly, as the bodies), status, signal;
//   workspace, temp, home  each folder the run could write, file by file, its bytes (as UTF-8 text, or base64 when they are not);
//   refused   any request no rule answered, a sender of the other route called, or a socket asked of the network: none is allowed.
// ONE normalisation, the same for both routes, in NAMED fields only, and nothing else is changed:
//   - in stdout, stderr and the files (names and contents) of workspace, temp and home: the run's own folder (each run has its
//     own) is `<run>`, and the name of a temp workspace (lib/temp-workspace.js, `teardown-17468-AbC123`) is `<pid>-<random>`
//     (its six characters chosen by the platform, not by the process's seeded streams); and a workspace a scenario's killed process
//     left (its pid written to the transcript as `leftover`), named in a sweep's warning as `teardown-<pid>-<random> (pid <pid>)`,
//     is `<leftover>-<random>` and `(pid <leftover>)`: each route's child makes its own, so its pid is each route's own;
//   - in the files of workspace and temp: a `"pid":` field (a killed run's lease lock, lib/app-operation-lease.js, e.g.
//     `{"v":1,"pid":17468,"at":1735689600000,"host":"oracle-host","platform":"win32","rnd":"…"}`, its tombstone's `teardowns`
//     entry, a temp workspace's owner file) is `"pid":<pid>`, and the Linux-only `"ns"` and `"start"` fields of such a stamp are
//     dropped;
//   - the run's folder is also known by its real path (macOS: /private/var/… for /var/…).
//   Not in requests or calls: a run's folder or process id there is a difference (the digits of a process id can occur anywhere
//   in a digest's hex, and one route's pid replaced in one route's digest would be a difference neither route made).
// Generated ids are NOT normalised: the child's crypto.randomUUID is a counter (`dec0de00-0000-4000-8000-<n>`), so both routes
// mint the same ids in the same order or differ — two minted ids swapped between two places is a difference.
// Nothing Node adds is normalised: both routes send through a Node ClientRequest on the same agent, so Host, Connection and
// Content-Length must agree as they are. Times are not normalised either: the child's clock starts at a fixed time and moves only
// with the run's timers.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { installFakePac } = require('./fake-pac.js');
const { FAKE_TOKEN } = require('./route-oracle-recorder.js');

const PLUGIN_DIR = path.resolve(__dirname, '..', '..', '..');
const CHILD = path.join(__dirname, 'teardown-socket-child.js');
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const RUN_LIMIT_MS = 90000;

function tree(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) { out[`${name}/`] = tree(file); continue; }
    const bytes = fs.readFileSync(file);
    const text = bytes.toString('utf8');
    const read = Buffer.from(text, 'utf8').equals(bytes) ? text : { base64: bytes.toString('base64') };
    out[name] = read;
  }
  return out;
}

const bytesOf = (buffer) => {
  const text = buffer.toString('utf8');
  return Buffer.from(text, 'utf8').equals(buffer) ? text : { base64: buffer.toString('base64') };
};

/** The observation with the run's folder and its process id written as described above, in the fields named there only. */
function normalised(run, pid, seen, leftovers = []) {
  // The run's folder as a route may print it: as given, and by its real path, which a route that resolves its workspace prints
  // (macOS: the temp folder /var/… is /private/var/…). The real path comes first: it holds the given one.
  let real = run;
  try { real = fs.realpathSync.native(run); } catch { /* gone already: only the given path */ }
  const formsOf = (dir) => [dir, JSON.stringify(dir).slice(1, -1), dir.split(path.sep).join('/')];
  const forms = [...(real === run ? [] : formsOf(real)), ...formsOf(run)];
  const tempName = new RegExp(`(?<=[A-Za-z]-)${pid}-[A-Za-z0-9]{6}(?![A-Za-z0-9])`, 'g');
  // What a run writes about where it ran: its folder, and the name of a temp workspace. Only in what it printed and the files
  // it wrote.
  const left = leftovers.map((p) => [new RegExp(`(?<=[A-Za-z]-)${p}-[A-Za-z0-9]{6}(?![A-Za-z0-9])`, 'g'), new RegExp(`\\(pid ${p}\\)`, 'g')]);
  const local = (text) => left.reduce((t, [name, said]) => t.replace(name, '<leftover>-<random>').replace(said, '(pid <leftover>)'),
    forms.reduce((t, form) => t.split(form).join('<run>'), text).replace(tempName, '<pid>-<random>'));
  const field = new RegExp(`("pid":\\s*)${pid}(?![0-9])`, 'g');
  // A Linux owner stamp (lib/process-owner.js ownerStamp) also carries the process's pid namespace and its boot id and start ticks
  // after `platform` — `"platform":"linux","ns":"pid:[4026531836]","start":"<boot id>:25548"` — which are each route's own child's,
  // as its pid is. They are dropped, with their comma, so a stamp reads as it does on every other system.
  const owner = (text) => text.replace(field, '$1<pid>')
    .replace(/,\s*"ns":\s*"pid:\[\d+\]"/g, '')
    .replace(/,\s*"start":\s*"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:\d+"/gi, '');
  const strings = (v, fn) => {
    if (typeof v === 'string') return fn(v);
    if (v && typeof v === 'object' && Object.keys(v).length === 1 && typeof v.base64 === 'string') return v;
    if (Array.isArray(v)) return v.map((x) => strings(x, fn));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [fn(k), strings(x, fn)]));
    return v;
  };
  return {
    ...seen,
    stdout: strings(seen.stdout, local),
    stderr: strings(seen.stderr, local),
    temp: strings(seen.temp, (text) => owner(local(text))),
    home: strings(seen.home, local),
    // The lease's lock and the tombstone's `teardowns` entry (workspace), and a temp workspace's owner file (temp), carry the
    // process id as a `"pid":` field.
    workspace: strings(seen.workspace, (text) => owner(local(text))),
  };
}

const seedOf = (name) => crypto.createHash('sha256').update(name).digest().readUInt32LE(0);

function wireOp(op) {
  const space = op.indexOf(' ');
  return `${op.slice(0, space)} ${new URL(op.slice(space + 1)).href}`;
}

// The whole process tree of a run, ended: on Windows az is a batch shim under cmd.exe and a request may have one in flight, so
// ending the child alone would leave them running.
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

/**
 * One scenario on one route, in its own process and folder made from `start`. It REJECTS a run that did not run: a child that
 * could not be started, one the run limit ended, one that never reached its entry (the child's `entered` line) or never called
 * its route's own sender (`route`: nodeTransport on the retained older route, openTeardownApply on the engine's) — so two runs that
 * both ended early never compare equal.
 * @param {'older'|'engine'} route
 * @param {string} scenarios the scenario module's file
 * @param {string} name
 * @param {string} start the scenario's starting folder (made once, copied to each route's)
 * @param {{ plant?: object, root: string, reuse?: string }} options `plant`: the child's PLANTS; `reuse`: restart in a run whose child exited
 */
async function runOn(route, scenarios, name, start, options) {
  const scenario = require(scenarios).scenarios[name];
  const run = options.reuse || fs.mkdtempSync(path.join(options.root, `${name}-${route}-`));
  if (!options.reuse) fs.cpSync(start, run, { recursive: true });
  for (const dir of ['temp', 'home', 'az']) fs.mkdirSync(path.join(run, dir), { recursive: true });
  const az = installFakePac(path.join(run, 'az'), { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${FAKE_TOKEN}\n` }] });
  const transcript = path.join(run, 'transcript.jsonl');
  fs.writeFileSync(transcript, '');
  const configFile = path.join(run, 'child.json');
  fs.writeFileSync(configFile, JSON.stringify({
    pluginDir: PLUGIN_DIR, route, scenarios, name, transcript, seed: scenario.seed ?? seedOf(name),
    cancelAt: scenario.cancel ? { ...scenario.cancel, op: wireOp(scenario.cancel.op) } : null,
    plant: options.plant || null,
  }));
  const temp = path.join(run, 'temp');
  const env = {
    ...process.env,
    PATH: `${path.join(run, 'az')}${path.delimiter}${scenario.noHistory ? path.dirname(process.execPath) : process.env.PATH || ''}`,
    FAKE_PAC_CONFIG: az.configPath,
    TEMP: temp, TMP: temp, TMPDIR: temp,
    HOME: path.join(run, 'home'), USERPROFILE: path.join(run, 'home'),
    ...(scenario.noHistory ? { GIT_CEILING_DIRECTORIES: options.root } : {}),
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
  };
  const failure = (what, detail = '') => new Error(`${name} on the ${route === 'older' ? 'retained older' : 'engine'} route: ${what}${detail ? `\n${detail}` : ''}`);
  // Its own process group off Windows, so the run limit can end the whole tree (killTree).
  const child = spawn(process.execPath, [CHILD, configFile, '--', ...scenario.argv], {
    cwd: path.join(run, 'app'), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (b) => stdout.push(b));
  child.stderr.on('data', (b) => stderr.push(b));
  const limit = scenario.runLimitMs || RUN_LIMIT_MS;
  let killed = false;
  const timer = setTimeout(() => { killed = true; killTree(child); }, limit);
  let ended;
  try {
    ended = await new Promise((resolve, reject) => {
      child.once('error', (error) => reject(failure(`the child process could not be run: ${error.message}`)));
      child.once('close', (code, sig) => resolve([code, sig]));
    });
  } finally {
    clearTimeout(timer);
  }
  const [status, signal] = ended;
  const tail = () => Buffer.concat(stderr).toString('utf8').slice(-2000);
  if (killed) throw failure(`ended by the run limit (${limit} ms), not by itself`, tail());
  const events = fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const entered = events.filter((e) => e.ev === 'entered');
  if (entered.length !== 1 || entered[0].route !== route) throw failure(`it did not reach its entry once (${entered.length} entry witnesses; status ${status})`, tail());
  const own = route === 'engine' ? 'openTeardownApply' : 'nodeTransport';
  if (!events.some((e) => e.ev === 'route' && e.name === own)) throw failure(`it never called its route's own sender, ${own} (status ${status})`, tail());
  const seen = {
    // In the order the requests arrived (`n`, taken as each header block was parsed), not the order their bodies ended.
    requests: events.filter((e) => e.ev === 'request').sort((a, b) => a.n - b.n)
      .map(({ ev, n, rawHeaders, ...req }) => ({ ...req, rawHeaders: rawHeaders.map(([k, v]) => `${k}: ${v}`) })),
    calls: events.filter((e) => ['offer', 'no-send', 'settle', 'probe', 'wait'].includes(e.ev)),
    stdout: bytesOf(Buffer.concat(stdout)),
    stderr: bytesOf(Buffer.concat(stderr)),
    status,
    signal,
    workspace: tree(path.join(run, 'app', '.maker-workspace')),
    temp: tree(temp),
    home: tree(path.join(run, 'home')),
    cancel: events.filter((e) => e.ev === 'cancel'),
    refused: events.filter((e) => ['denied', 'unexpected', 'network-refused'].includes(e.ev)),
  };
  // The run's own transcript as written, before the normalisation, for the link to the recordings (whose ids are the seeded
  // streams' own) and the scenario's facts: not enumerable, so a comparison of two observations never reads it.
  return Object.defineProperties(normalised(run, child.pid, seen, events.filter((e) => e.ev === 'leftover').map((e) => e.pid)), {
    transcript: { value: events },
    runDir: { value: run },
    pid: { value: child.pid },
  });
}
/**
 * A scenario on both routes. Its starting state is made ONCE and copied to each route's folder: a seeded managed binding store
 * carries random tokens and the time it was written, so two set-ups would differ before either route ran.
 * @param {{ root: string, older?: object, engine?: object }} options `older`/`engine`: that route's plant
 * @returns {Promise<{ older: object, engine: object, start: string }>} `start`: the starting folder, for another run from the same state
 */
async function bothRoutes(scenarios, name, options) {
  const start = fs.mkdtempSync(path.join(options.root, `${name}-start-`));
  require(scenarios).scenarios[name].setup({ runDir: start, environment: ENVIRONMENT });
  const [older, engine] = await Promise.all([
    runOn('older', scenarios, name, start, { root: options.root, plant: options.older }),
    runOn('engine', scenarios, name, start, { root: options.root, plant: options.engine }),
  ]);
  return { older, engine, start };
}

/**
 * The facts a scenario's author expects of a run, read on the socket and in the run's own transcript — what makes two equal
 * observations two runs that did the scenario, not two that ended early alike. Each broken fact is one message; none is
 * written for a run that keeps them all. The kinds are the route oracle's (record-route-oracle.js brokenFacts), read on the
 * physical requests instead of the recorder's `send` lines, plus three it has no need of:
 *   { kind: 'end', status }        the run ended by itself with that status; and, unless `pending` is given, it COMPLETED: stdout
 *                                  is one result `{ ok, dryRun: false, … }` whose `ok` is the status (0 when ok, 1 when not);
 *   { kind: 'end', status, pending: op }  it ended with that status and NOTHING on stdout, its last call an offer of `op` that
 *                                  never settled (the older route when a socket is handed over and never answered again);
 *   { kind: 'end', cancelled }     the platform ended it at its cancel: the child wrote the cancel, no listener handled it, and it
 *                                  ended as the platform ends a process at SIGINT (status 1 on Windows, the signal elsewhere);
 *   { kind: 'sends', op, count, bodyIncludes? }  `op` ("METHOD url", the url as the recorder writes it) arrived `count` times;
 *   { kind: 'retried', op }        `op` arrived at least twice;
 *   { kind: 'reauthenticated', op }  `op` arrived at least twice, and the token was asked for again between its first two;
 *   { kind: 'waited', ms }         the run's clock skipped one wait of `ms`;
 *   { kind: 'stdout-json', match } the result on stdout holds `match`;
 *   { kind: 'stderr', line }       one line of stderr, as normalised above, is `line`.
 * A run with no `end` fact must still have completed (the first form, with any status).
 */
function brokenFacts(run, facts) {
  const events = run.transcript;
  const broken = [];
  const contains = (actual, expected) => {
    if (expected === null || typeof expected !== 'object') return actual === expected;
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => contains(actual[i], v));
    return actual !== null && typeof actual === 'object' && Object.keys(expected).every((k) => contains(actual[k], expected[k]));
  };
  // A recorded op's URL is the one the SDK was given (`$filter=name%20eq%20'x'`); on the wire it is the one Node wrote, with the
  // characters WHATWG URL serialisation escapes in a query escaped (`'` → `%27`).
  const opOf = (op) => { const at = op.indexOf(' '); return `${op.slice(0, at)} ${new URL(op.slice(at + 1)).href}`; };
  const arrivals = (op) => events.map((e, i) => [e, i]).filter(([e]) => e.ev === 'request' && `${e.method} ${e.url}` === opOf(op));
  const textOf = (body) => (body === undefined ? '' : typeof body === 'string' ? body : Buffer.from(body.base64, 'base64').toString('utf8'));
  const stdout = typeof run.stdout === 'string' ? run.stdout : null;
  let result;
  try { result = JSON.parse(stdout); } catch { result = undefined; }
  const ends = facts.filter((f) => f.kind === 'end');
  if (!ends.some((f) => f.cancelled || f.pending)) {
    const want = ends.length ? ends[0].status : run.status;
    if (!(result && typeof result === 'object' && typeof result.ok === 'boolean' && result.dryRun === false && run.status === (result.ok ? 0 : 1) && run.status === want)) {
      broken.push(`expected a completed run (one result on stdout, dryRun false, ok as the status ${want}), it ended ${run.status}/${run.signal} with stdout ${JSON.stringify(run.stdout).slice(0, 200)}`);
    }
  }
  for (const fact of facts) {
    if (fact.kind === 'end' && fact.cancelled) {
      const ended = process.platform === 'win32' ? run.status === 1 && run.signal === null : run.signal === fact.cancelled;
      if (!contains(run.cancel, [{ ev: 'cancel', signal: fact.cancelled, handled: false }]) || !ended) broken.push(`expected the platform to end the run at its ${fact.cancelled}, it ended ${run.status}/${run.signal} with ${JSON.stringify(run.cancel)}`);
    } else if (fact.kind === 'end') {
      if (run.status !== fact.status || run.signal !== null) broken.push(`expected the run to end by itself with status ${fact.status}, it ended ${run.status}/${run.signal}`);
      if (fact.pending) {
        const calls = events.filter((e) => ['offer', 'settle', 'no-send'].includes(e.ev));
        const last = calls.at(-1);
        if (stdout !== '' || !last || last.ev !== 'offer' || opOf(`${last.call.toUpperCase()} ${last.url}`) !== opOf(fact.pending)) broken.push(`expected the run to end with nothing on stdout, its last call an unsettled ${fact.pending}; its last call was ${JSON.stringify(last)}`);
      }
    } else if (fact.kind === 'sends') {
      const seen = arrivals(fact.op).map(([e]) => e);
      if (seen.length !== fact.count) broken.push(`expected ${fact.count} request(s) ${fact.op}, saw ${seen.length}`);
      for (const piece of fact.bodyIncludes || []) {
        if (!seen.some((e) => textOf(e.body).includes(piece))) broken.push(`expected a request ${fact.op} whose body includes ${piece}`);
      }
    } else if (fact.kind === 'retried') {
      if (arrivals(fact.op).length < 2) broken.push(`expected ${fact.op} sent again`);
    } else if (fact.kind === 'reauthenticated') {
      const [first, second] = arrivals(fact.op).map(([, i]) => i);
      if (second === undefined || !events.slice(first, second).some((e) => e.ev === 'token')) broken.push(`expected the token asked for again between the first two requests ${fact.op}`);
    } else if (fact.kind === 'waited') {
      if (!events.some((e) => e.ev === 'wait' && e.ms === fact.ms)) broken.push(`expected the run's clock to skip a wait of ${fact.ms} ms`);
    } else if (fact.kind === 'stdout-json') {
      if (!contains(result, fact.match)) broken.push(`expected the result on stdout to match ${JSON.stringify(fact.match)}`);
    } else if (fact.kind === 'stderr') {
      if (typeof run.stderr !== 'string' || run.stderr.split(/\r?\n/).filter((l) => l === fact.line).length !== 1) broken.push(`expected one line of stderr ${JSON.stringify(fact.line)}`);
    } else broken.push(`unknown fact ${JSON.stringify(fact)}`);
  }
  return broken;
}

/** Where two observations differ, as `path: older → engine` lines (empty when they are the same). */
function differences(a, b, at = '') {
  if (Object.is(a, b)) return [];
  const isObject = (v) => v !== null && typeof v === 'object';
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) return [`${at || '.'}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`];
  const keys = Array.isArray(a) ? [...Array(Math.max(a.length, b.length)).keys()] : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.flatMap((k) => differences(a[k], b[k], `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`));
}

module.exports = { ENVIRONMENT, runOn, bothRoutes, brokenFacts, differences, normalised, wireOp, tmpRoot: (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix)) };
