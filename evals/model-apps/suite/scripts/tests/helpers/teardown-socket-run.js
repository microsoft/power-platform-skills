'use strict';
// Runs one teardown scenario (helpers/teardown-rollback-scenarios.js) on the engine apply route, in its own process
// (helpers/teardown-socket-child.js) over an in-memory socket answered by the scenario, and reads back what the run did, in ONE
// normalised form (teardown-resume.test.js compares a resumed run with an uninterrupted one).
//
// What a run is read as (runOn), once it is shown to have RUN (runOn rejects otherwise):
//   requests  every request on the socket in the order it arrived (taken as its header block was parsed): method, URL, every
//             header line as written — Node's own Host, Connection and Content-Length included — and the body, losslessly (as
//             UTF-8 text when its bytes read back to the same bytes, otherwise base64);
//   calls     above the socket, every call of the HTTP client the SDK was handed (`offer`: method name, URL, headers, body) and
//             how it settled (`settle`: the value's digest and status, or the error's name, code, status and message), a
//             `no-send` line before the settle of a
//             call no request on the socket was made for, and the waits its clock skipped (`wait`), in the
//             order they happened;
//   stdout, stderr (losslessly, as the bodies), status, signal;
//   workspace, temp, home  each folder the run could write, file by file, its bytes (as UTF-8 text, or base64 when they are not);
//   refused   any request no rule answered, a sender the engine route must not reach called, or a socket asked of the network:
//             none is allowed.
// ONE normalisation, the same for every run, in NAMED fields only, and nothing else is changed:
//   - in stdout, stderr and the files (names and contents) of workspace, temp and home: the run's own folder (each run has its
//     own) is `<run>`, and the name of a temp workspace (host/temp-workspace.js, `teardown-17468-AbC123`) is `<pid>-<random>`
//     (its six characters chosen by the platform, not by the process's seeded streams); and a workspace a scenario's killed process
//     left (its pid written to the transcript as `leftover`), named in a sweep's warning as `teardown-<pid>-<random> (pid <pid>)`,
//     is `<leftover>-<random>` and `(pid <leftover>)`: each run's child makes its own, so its pid is each run's own;
//   - in the files of workspace and temp: a `"pid":` field (a killed run's lease lock, host/app-operation-lease.js, e.g.
//     `{"v":1,"pid":17468,"at":1735689600000,"host":"oracle-host","platform":"win32","rnd":"…"}`, its tombstone's `teardowns`
//     entry, a temp workspace's owner file) is `"pid":<pid>`, and the Linux-only `"ns"` and `"start"` fields of such a stamp are
//     dropped;
//   - the run's folder is also known by its real path (macOS: /private/var/… for /var/…).
//   Not in requests or calls: a run's folder or process id there is a difference (the digits of a process id can occur anywhere
//   in a digest's hex, and one run's pid replaced in one run's digest would be a difference neither run made).
// Generated ids are NOT normalised: the child's crypto.randomUUID is a counter (`dec0de00-0000-4000-8000-<n>`), so two runs
// mint the same ids in the same order or differ — two minted ids swapped between two places is a difference.
// Nothing Node adds is normalised, and times are not either: the child's clock starts at a fixed time and moves only with the
// run's timers.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { installFakePac } = require('./fake-pac.js');
const { FAKE_TOKEN } = require('./route-oracle-recorder.js');

const PLUGIN_DIR = path.resolve(PLUGIN_ROOT);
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
  // A Linux owner stamp (host/process-owner.js ownerStamp) also carries the process's pid namespace and its boot id and start ticks
  // after `platform` — `"platform":"linux","ns":"pid:[4026531836]","start":"<boot id>:25548"` — which are each run's own child's,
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

// The whole process tree of a run, ended: on Windows az is a batch shim under cmd.exe and a request may have one in flight, so
// ending the child alone would leave them running.
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

/**
 * One scenario on the engine route, in its own process and folder made from `start`. It REJECTS a run that did not run: a child
 * that could not be started, one the run limit ended, one that never reached its entry (the child's `entered` line) or never
 * called the route's own sender (`route`: openTeardownApply) — so two runs that both ended early never compare equal.
 * @param {string} scenarios the scenario module's file
 * @param {string} name
 * @param {string} start the scenario's starting folder (made once, copied to each run's)
 * @param {{ root: string, reuse?: string, execArgv?: string[] }} options `reuse`: restart in a run whose child exited;
 *   `execArgv`: Node's own arguments for the child, in place of the scenario's
 */
async function runOn(scenarios, name, start, options) {
  const scenario = require(scenarios).scenarios[name];
  const run = options.reuse || fs.mkdtempSync(path.join(options.root, `${name}-engine-`));
  if (!options.reuse) fs.cpSync(start, run, { recursive: true });
  for (const dir of ['temp', 'home', 'az']) fs.mkdirSync(path.join(run, dir), { recursive: true });
  const az = installFakePac(path.join(run, 'az'), { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 0, stdout: `${FAKE_TOKEN}\n` }] });
  const transcript = path.join(run, 'transcript.jsonl');
  fs.writeFileSync(transcript, '');
  const configFile = path.join(run, 'child.json');
  fs.writeFileSync(configFile, JSON.stringify({
    pluginDir: PLUGIN_DIR, scenarios, name, transcript, seed: seedOf(name),
  }));
  const temp = path.join(run, 'temp');
  const env = {
    ...process.env,
    PATH: `${path.join(run, 'az')}${path.delimiter}${process.env.PATH || ''}`,
    FAKE_PAC_CONFIG: az.configPath,
    TEMP: temp, TMP: temp, TMPDIR: temp,
    HOME: path.join(run, 'home'), USERPROFILE: path.join(run, 'home'),
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
  };
  const failure = (what, detail = '') => new Error(`${name} on the engine route: ${what}${detail ? `\n${detail}` : ''}`);
  // Its own process group off Windows, so the run limit can end the whole tree (killTree).
  // A scenario's `execArgv` (a smaller heap, --max-old-space-size) goes to Node ahead of the child's script; the caller's
  // (`options.execArgv`) replaces it, so one scenario can run under two heaps with the same name and so the same seed.
  const child = spawn(process.execPath, [...(options.execArgv || scenario.execArgv || []), CHILD, configFile, '--', ...scenario.argv], {
    cwd: path.join(run, 'app'), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (b) => stdout.push(b));
  child.stderr.on('data', (b) => stderr.push(b));
  // A scenario may name a longer limit of its own (`runLimitMs`) when its run is slow by design (teardown-row-heavy-scenarios.js says why).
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
  if (entered.length !== 1) throw failure(`it did not reach its entry once (${entered.length} entry witnesses; status ${status})`, tail());
  // A preview (no --apply) has no apply route to witness: its scenario says so (`preview: true`), and then the route is never called.
  if (scenario.preview === true) {
    if (events.some((e) => e.ev === 'route')) throw failure(`a preview called the apply route's sender (status ${status})`, tail());
  } else if (!events.some((e) => e.ev === 'route' && e.name === 'openTeardownApply')) throw failure(`it never called its route's own sender, openTeardownApply (status ${status})`, tail());
  const seen = {
    // In the order the requests arrived (`n`, taken as each header block was parsed), not the order their bodies ended.
    requests: events.filter((e) => e.ev === 'request').sort((a, b) => a.n - b.n)
      .map(({ ev, n, rawHeaders, ...req }) => ({ ...req, rawHeaders: rawHeaders.map(([k, v]) => `${k}: ${v}`) })),
    calls: events.filter((e) => ['offer', 'no-send', 'settle', 'wait'].includes(e.ev)),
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
  // The run's own transcript as written, before the normalisation, for the checks that read the socket's answers: not
  // enumerable, so a comparison of two observations never reads it.
  return Object.defineProperties(normalised(run, child.pid, seen, events.filter((e) => e.ev === 'leftover').map((e) => e.pid)), {
    transcript: { value: events },
    runDir: { value: run },
    pid: { value: child.pid },
  });
}
module.exports = { ENVIRONMENT, runOn };
