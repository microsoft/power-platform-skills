'use strict';
// The command line pins of the configuration recovery command (scripts/configuration-recovery.js), and of the same command run through
// the dispatcher (`node scripts/modelapps.js configuration.recover ...`), against one golden recorded from the script before it moved
// into the engine (golden/configuration-recovery-pins.json).
//
//   node scripts/tests/helpers/configuration-recovery-pins.js --write    record the goldens (only from the code they are meant to hold)
//   node scripts/tests/helpers/configuration-recovery-pins.js --check    run every case and compare (the recorder's check)
//   ... --write unsent | --check unsent                                   the unsent unit's golden only (unsentState)
//
// Each scenario is a first default build of the protected App Spec (helpers/configuration-foldb-vectors.js appHarness) with one fault
// at the n-th configuration write — the answer lost after the org committed it, 401, 412, 429, 500, or the connection reset after the
// commit — then, each in a process of its own over the org the build left (helpers/configuration-recovery-pin-preload.js):
// `inspect` without and with `--env`; and, over a copy of the app folder per resolution, `prepare` and `resolve` of the first open unit
// as accept-current, defer (its root first removed from the App Spec, as a maker must) and cancel-unsent. Beside them: every argument
// form (each missing, unknown and repeated option, `--help`), `quarantine-unreadable`, a second process holding the app's lease, a lease
// left by a process that is gone, and a redaction check: no value the deployment settings bind (SECRETS) is in any raw output, request
// or file of any run. Beside them, in a golden of their own (golden/configuration-recovery-unsent.json), the runs over a unit prepared
// and never sent, which cancel-unsent resolves.
//
// Each run records: its arguments, its exit status, its stdout and stderr, the requests it sent ([method, path, status, body hash]), the
// file writes it attempted, in order (helpers/fs-effects-preload.js), and the files it left under the app folder (each with a hash).
// Normalised per scenario: its temp folder (as made, and as fs.realpathSync.native answers it, raw and JSON-escaped) to <tmp>,
// separators to '/', CRLF to LF, ids to <g1>, <g2>, ..., hashes to <h1>, ..., times to <time>, a process id to <pid>; a field whose
// JSON is longer than LONG characters is kept as its hash and length.
const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const GOLDEN = path.join(TESTS_ROOT, 'scripts', 'tests', 'golden', 'configuration-recovery-pins.json');
// A unit prepared and never sent, cancelled (unsentState): a golden of its own, so the whole command's stays as it was recorded.
const UNSENT_GOLDEN = path.join(TESTS_ROOT, 'scripts', 'tests', 'golden', 'configuration-recovery-unsent.json');
const SCRIPT = path.join(PLUGIN, 'scripts', 'configuration-recovery.js');
const DISPATCHER = path.join(PLUGIN, 'scripts', 'modelapps.js');
const PRELOAD = path.join(__dirname, 'configuration-recovery-pin-preload.js');
const FS_PRELOAD = path.join(__dirname, 'fs-effects-preload.js');
const KINDS = ['lost', '401', '412', '429', '500', 'reset'];
const POSITIONS = Array.from({ length: 12 }, (_, i) => i + 1);
const RESOLUTIONS = ['accept-current', 'defer', 'cancel-unsent'];
const LONG = 2500;
const CONCURRENCY = Math.max(2, Math.min(6, os.cpus().length - 1));
const ROOT_LISTS = { 'env-definition': 'environmentVariables', 'connection-reference': 'connectionReferences', 'custom-api': 'customApis', 'duplicate-rule': 'duplicateDetectionRules' };

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// One scenario's normaliser: every text of its runs goes through the same id and hash tables, in the order the runs are recorded.
function normaliser(roots) {
  const forms = [...new Set(roots.flatMap((dir) => [dir, fs.realpathSync.native(dir)]))]
    .flatMap((form) => [form, JSON.stringify(form).slice(1, -1)])
    .sort((a, b) => b.length - a.length);
  const ids = new Map();
  const hashes = new Map();
  const table = (map, prefix) => (m) => {
    const k = m.toLowerCase();
    if (!map.has(k)) map.set(k, `<${prefix}${map.size + 1}>`);
    return map.get(k);
  };
  const id = table(ids, 'g');
  const hash = table(hashes, 'h');
  // `json`: the text is JSON, so a separator is an escaped backslash pair and a lone backslash is an escape that stays.
  return (text, { json = false } = {}) => {
    let out = String(text);
    for (const form of forms) out = out.split(form).join('<tmp>');
    // A lock names the machine its owner runs on.
    out = out.split(os.hostname()).join('<host>');
    out = json ? out.replace(/\\\\/g, '/') : out.replace(/\\/g, '/');
    return out
      .replace(/\r\n/g, '\n')
      // A plugin temp folder is named with the POSIX user id on POSIX only (model-apps-<uid>).
      .replace(/(model-apps)-\d+/g, '$1')
      // An atomic write's sibling: <file>.<pid>.<ms>.<random base36>.tmp
      .replace(/\.\d+\.\d+\.[0-9a-z]+\.tmp\b/g, '.<atomic>.tmp')
      .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z\b/g, '<time>')
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, id)
      .replace(/\b[0-9a-f]{16,}\b/g, hash)
      .replace(/(foldb-[a-z]+-)[A-Za-z0-9]{6}/g, '$1*')
      // Each route copies the app into a folder named after it; the dispatcher's is recorded under the script's name.
      .replace(/\b(args|quarantine|lease-held|lease-gone|unsent)-dispatch\b/g, '$1-script')
      .replace(/\b(pid|process) \d+\b/g, '$1 <pid>');
  };
}
const kept = (value) => {
  const text = JSON.stringify(value);
  return text !== undefined && text.length > LONG ? { sha: sha(text), length: text.length } : value;
};

// The files under a folder, in name order, each with a hash of its normalised text.
function filesUnder(dir, norm) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      // A held lock's text is its owner's pid, machine and start time: only that it is there is pinned.
      else if (entry.name.endsWith('.lock')) out.push(`${norm(full)} <lock>`);
      else out.push(`${norm(full)} ${sha(norm(fs.readFileSync(full, 'utf8'), { json: true }))}`);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/** The command line of `argv` on a route: the script itself, or the dispatcher's operation. */
const commandOf = (route, argv) => (route === 'dispatch' ? [DISPATCHER, 'configuration.recover', ...argv] : [SCRIPT, ...argv]);

// One process: the command over the scenario's org, with its writes logged. Answers the raw texts and what it left.
function runOnce({ route, argv, caseDir, orgFile, cwd = PLUGIN }) {
  const stamp = crypto.randomBytes(6).toString('hex');
  const effects = path.join(caseDir, `.effects-${stamp}.log`);
  const requests = path.join(caseDir, `.requests-${stamp}.log`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', PRELOAD, '--require', FS_PRELOAD, ...commandOf(route, argv)], {
      cwd,
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', RECOVERY_PIN_ORG: orgFile, RECOVERY_PIN_REQUESTS: requests, FS_EFFECTS_LOG: effects },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => err.push(b));
    child.on('error', reject);
    child.on('close', (status) => {
      const read = (file) => {
        try {
          return fs.readFileSync(file, 'utf8');
        } finally {
          fs.rmSync(file, { force: true });
        }
      };
      const lines = (file) => (fs.existsSync(file) ? read(file).split('\n').filter(Boolean) : []);
      // fs-effects-preload.js writes its list as one JSON array.
      const effectList = fs.existsSync(effects) ? JSON.parse(read(effects) || '[]') : [];
      resolve({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), requests: lines(requests), effects: effectList });
    });
  });
}

// What one run is pinned by. The script route's stdout is the payload; the dispatcher's is the engine's envelope, whose result (or, for
// a refusal, error.details.payload) is the payload, so `payload` is the parsed object either way. On the dispatcher's route
// `payloadText` is that payload as the script prints it (one JSON line), normalised first so its ids are numbered as the script's are.
function recordOf(raw, norm, appDir, argv, route = 'script') {
  let parsed = null;
  try {
    parsed = JSON.parse(raw.stdout);
  } catch { /* not JSON: kept as text */ }
  const payloadText = route === 'dispatch' ? { payloadText: kept(norm(`${JSON.stringify(payloadOf(parsed, route))}\n`, { json: true })) } : {};
  const record = {
    ...payloadText,
    argv: argv.map((a) => norm(a)),
    status: raw.status,
    stdout: kept(norm(raw.stdout, { json: true })),
    stderr: kept(norm(raw.stderr)),
    requests: kept(raw.requests.map((line) => norm(line, { json: true }))),
    effects: kept(raw.effects.map((line) => norm(line))),
    files: appDir ? kept(filesUnder(appDir, norm)) : [],
    parsed,
  };
  // The run's texts as it wrote them, before any normalising or hashing, for the redaction check (rawTexts): not enumerable, so no
  // golden, copy or comparison of the record holds them.
  Object.defineProperty(record, 'raw', { value: { stdout: raw.stdout, stderr: raw.stderr, requests: raw.requests, effects: raw.effects }, enumerable: false });
  return record;
}

// The payload a run printed, on either route.
function payloadOf(parsed, route) {
  if (!parsed || route !== 'dispatch') return parsed;
  if (parsed.ok) return parsed.result;
  if (parsed.error && parsed.error.details && parsed.error.details.payload !== undefined) return parsed.error.details.payload;
  // A line the dispatcher refuses before the engine (an unknown flag, no command) carries the script's words as its message.
  return parsed.error && parsed.error.code === 'INVALID_INPUT' ? { ok: false, error: parsed.error.message } : { message: parsed.error && parsed.error.message };
}

// A first default build with one fault, left in a case folder: the app folder, the deployment settings and the org. `secrets`, when
// given ({ value, connectionId }), is what the deployment settings bind instead of the default: the environment variable's value and the
// connection reference's connection, so the redaction check can look for values no fixture prints anyway.
async function faultedState(tmpRoot, kind, at, secrets = null) {
  const W = require('./configuration-foldb-vectors.js');
  const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
  const env = { makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm: W.caseNorm([caseDir]) };
  const fault = kind === 'none' ? null : { kind, at };
  const h = await W.appHarness(env, fault);
  const s = W.defaultSpec();
  const value = secrets ? secrets.value : 'https://v1.contoso.com';
  const bound = secrets ? secrets.connectionId : undefined;
  const offered = secrets ? [secrets.connectionId] : ['conn-1', 'conn-2'];
  await W.protectedPass(h, env.norm, s, { configurationBindings: W.bindingsOf(s, value, bound), connections: async () => offered.map((connectionId) => ({ connectionId, connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' })), workspaceDir: h.workspaceDir });
  const settingsFile = path.join(caseDir, 'deployment-settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(require('./configuration-fold-vectors.js').settings(value, bound)));
  const orgFile = path.join(caseDir, 'org.json');
  fs.writeFileSync(orgFile, JSON.stringify({ solutionId: h.org.solutionId, sets: [...h.org.sets].map(([set, rows]) => [set, [...rows]]) }));
  return { caseDir, appDir: h.appDir, settingsFile, orgFile, origin: h.org.origin, spec: s };
}

// A copy of the app folder, so each resolution starts from the state the build left.
function copyApp(state, name) {
  const to = path.join(state.caseDir, name);
  fs.cpSync(state.appDir, to, { recursive: true });
  return to;
}

// The runs of one scenario, in order, on one route.
async function scenarioRuns(state, route) {
  const norm = normaliser([state.caseDir]);
  const runs = [];
  const run = async (argv, appDir) => {
    const raw = await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile });
    const record = recordOf(raw, norm, appDir, argv, route);
    runs.push(record);
    return { record, payload: payloadOf(record.parsed, route), raw };
  };
  await run(['inspect', '--app-dir', state.appDir], state.appDir);
  const inspected = await run(['inspect', '--app-dir', state.appDir, '--env', state.origin], state.appDir);
  const units = inspected.payload && Array.isArray(inspected.payload.units) ? inspected.payload.units : [];
  const unit = units.find((u) => u.state === 'open');
  if (unit) {
    for (const resolution of RESOLUTIONS) {
      const appDir = copyApp(state, `app-${resolution}`);
      if (resolution === 'defer' && unit.root) {
        fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify({ ...state.spec, [ROOT_LISTS[unit.root.kind]]: [] }));
      }
      const base = ['--app-dir', appDir, '--env', state.origin, '--unit', unit.unitId, '--resolution', resolution, '--deployment-settings', state.settingsFile];
      const prepared = await run(['prepare', ...base], appDir);
      const token = prepared.payload && prepared.payload.approvalToken;
      if (typeof token === 'string') await run(['resolve', ...base, '--approval-token', token, ...(resolution === 'accept-current' ? ['--accept-current-private-state'] : [])], appDir);
    }
  }
  return { runs, raws: runs };
}

// Every argument form, over one faulted state (lost at the 2nd write): each runs over its own copy of the app folder.
const ARGUMENT_FORMS = (s, appDir) => {
  const app = ['--app-dir', appDir];
  const unit = ['--unit', '00000000-0000-4000-8000-000000000001'];
  return {
    'no command': [...app],
    'unknown command': ['repair', ...app],
    'two commands': ['inspect', 'prepare', ...app],
    '--help': ['--help'],
    'inspect --help': ['inspect', '--help'],
    'unknown option': ['inspect', ...app, '--enviroment', s.origin],
    'missing --app-dir': ['inspect'],
    '--app-dir and --spec': ['inspect', ...app, '--spec', `@${path.join(appDir, 'app-spec.json')}`],
    '--spec form': ['inspect', '--spec', `@${path.join(appDir, 'app-spec.json')}`],
    '--spec without @': ['inspect', '--spec', path.join(appDir, 'app-spec.json')],
    '--app-dir=value form': ['inspect', `--app-dir=${appDir}`],
    '--app-dir with no value': ['inspect', '--app-dir'],
    '--app-dir blank': ['inspect', '--app-dir', ''],
    '--app-dir repeated (last wins)': ['inspect', '--app-dir', path.join(appDir, 'nowhere'), ...app],
    '--workspace elsewhere': ['inspect', ...app, '--workspace', path.join(appDir, 'other-workspace')],
    'app folder with no spec': ['inspect', '--app-dir', path.join(appDir, 'nowhere')],
    '--env not an origin': ['inspect', ...app, '--env', 'contoso'],
    '--env with a path': ['inspect', ...app, '--env', `${s.origin}/main.aspx`],
    '--env of another environment': ['inspect', ...app, '--env', 'https://fabrikam.crm.dynamics.com'],
    '--language-code not a number': ['inspect', ...app, '--language-code', 'en'],
    '--language-code zero': ['inspect', ...app, '--language-code', '0'],
    '--language-code other': ['inspect', ...app, '--env', s.origin, '--language-code', '1036'],
    'inspect --unit': ['inspect', ...app, ...unit],
    'inspect --resolution': ['inspect', ...app, '--resolution', 'defer'],
    'inspect --approval-token': ['inspect', ...app, '--approval-token', 'x'],
    'inspect --accept-current-private-state': ['inspect', ...app, '--accept-current-private-state'],
    'inspect --acknowledge-unknown-dispatch': ['inspect', ...app, '--acknowledge-unknown-dispatch'],
    'inspect --quarantine-id': ['inspect', ...app, '--quarantine-id', 'q'],
    'inspect --deployment-settings': ['inspect', ...app, '--deployment-settings', s.settingsFile],
    'prepare no resolution': ['prepare', ...app, '--env', s.origin, ...unit],
    'prepare unknown resolution': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'adopt'],
    'prepare no unit': ['prepare', ...app, '--env', s.origin, '--resolution', 'defer'],
    'prepare no env': ['prepare', ...app, ...unit, '--resolution', 'defer'],
    'prepare --acknowledge-unknown-dispatch': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'defer', '--acknowledge-unknown-dispatch'],
    'prepare --quarantine-id': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'defer', '--quarantine-id', 'q'],
    'prepare --approval-token': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'defer', '--approval-token', 'x'],
    'prepare --accept-current-private-state': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'accept-current', '--accept-current-private-state'],
    'prepare unknown unit': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'defer'],
    'prepare quarantine-unreadable': ['prepare', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch'],
    'resolve no token': ['resolve', ...app, '--env', s.origin, ...unit, '--resolution', 'defer'],
    'resolve a wrong token': ['resolve', ...app, '--env', s.origin, ...unit, '--resolution', 'defer', '--approval-token', 'not-the-token'],
    'resolve --accept-current-private-state with defer': ['resolve', ...app, '--env', s.origin, ...unit, '--resolution', 'defer', '--approval-token', 'x', '--accept-current-private-state'],
    'resolve --accept-current-private-state=yes': ['resolve', ...app, '--env', s.origin, ...unit, '--resolution', 'accept-current', '--approval-token', 'x', '--accept-current-private-state=yes'],
    '--deployment-settings missing file': ['prepare', ...app, '--env', s.origin, ...unit, '--resolution', 'accept-current', '--deployment-settings', path.join(appDir, 'none.json')],
    'quarantine without acknowledgment': ['resolve', ...app, '--resolution', 'quarantine-unreadable'],
    'quarantine with --unit': ['resolve', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch', ...unit],
    'quarantine of a valid receipt': ['resolve', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch'],
    'quarantine-unreadable --acknowledge-unknown-dispatch=yes': ['resolve', ...app, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch=yes'],
  };
};

// Each form is normalised on its own, so a subset of them records each the same way.
async function argumentRuns(state, route, only) {
  const out = {};
  const forms = Object.entries(ARGUMENT_FORMS(state, '<APP>')).map(([name, template], n) => [name, template, n]).filter(([name]) => !only || only.includes(name));
  for (const [name, template, n] of forms) {
    const appDir = copyApp(state, `args-${route}-${n}`);
    const argv = template.map((a) => a.split('<APP>').join(appDir));
    const raw = await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile });
    out[name] = recordOf(raw, normaliser([state.caseDir]), appDir, argv, route);
  }
  return out;
}

// An unreadable receipt moved aside, then resolve over it.
async function quarantineRuns(state, route) {
  const norm = normaliser([state.caseDir]);
  const appDir = copyApp(state, `quarantine-${route}`);
  const receipt = fs.readdirSync(path.join(appDir, '.maker-workspace')).find((f) => /configuration-create/.test(f) && f.endsWith('.json'));
  if (receipt) fs.writeFileSync(path.join(appDir, '.maker-workspace', receipt), '{ not json');
  const runs = [];
  for (const argv of [
    ['inspect', '--app-dir', appDir],
    ['resolve', '--app-dir', appDir, '--resolution', 'quarantine-unreadable', '--acknowledge-unknown-dispatch'],
    ['inspect', '--app-dir', appDir],
  ]) runs.push(recordOf(await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile }), norm, appDir, argv, route));
  return { receipt: receipt ? norm(receipt) : null, runs };
}

// The app's lease held by a second process (refused, state-busy), and left by a process that is gone (taken over, with a warning).
async function leaseRuns(state, route) {
  const norm = normaliser([state.caseDir]);
  const out = {};
  for (const mode of ['held', 'gone']) {
    const appDir = copyApp(state, `lease-${mode}-${route}`);
    const workspaceDir = path.join(appDir, '.maker-workspace');
    const holder = spawn(process.execPath, ['-e', `
      const { withAppBuildLease } = require(${JSON.stringify(path.join(PLUGIN, 'scripts', 'host', 'app-operation-lease.js'))});
      withAppBuildLease({ workspaceDir: ${JSON.stringify(workspaceDir)}, appUniqueName: 'contoso_configured', warn: () => {} },
        () => new Promise((resolve) => { process.stdout.write('held\\n'); process.stdin.once('data', resolve); }));
    `], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    await new Promise((resolve, reject) => {
      holder.stdout.once('data', resolve);
      holder.once('exit', (code) => reject(new Error(`the lease holder exited ${code}`)));
    });
    holder.removeAllListeners('exit');
    const gone = new Promise((resolve) => holder.once('exit', resolve));
    if (mode === 'gone') {
      holder.kill('SIGKILL');
      await gone;
    }
    const argv = ['prepare', '--app-dir', appDir, '--env', state.origin, '--unit', state.unitId, '--resolution', 'defer'];
    out[mode] = recordOf(await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile }), norm, appDir, argv, route);
    if (mode === 'held') {
      holder.stdin.end('done\n');
      await gone;
    }
  }
  return out;
}

// Every raw text of a set of runs, for the redaction check: each run's texts as it wrote them (recordOf `raw`), never the normalised
// record a long field of which is kept only as its hash, and the records themselves.
function rawTexts(records) {
  const texts = [];
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Object.prototype.hasOwnProperty.call(value, 'raw')) texts.push(JSON.stringify(value.raw), value.raw.stdout, value.raw.stderr);
    for (const member of Object.values(value)) walk(member);
  };
  walk(records);
  return [...texts, JSON.stringify(records)];
}

// A unit prepared and never sent, the one state in which cancel-unsent resolves: no fault in a build leaves it, since each is at a write
// that was sent. A fresh app folder beside a faulted build's, whose App Spec adds one custom API the org has never seen, with the
// receipt such a build leaves when it stops between recording the unit and sending its first request; read against that build's org.
const UNSENT_API = 'contoso_Unsent';
async function unsentState(tmpRoot, secrets = null) {
  const A = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
  const S = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
  const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');
  const state = await faultedState(tmpRoot, 'lost', 2, secrets);
  const spec = { ...state.spec, customApis: [...state.spec.customApis, { ...state.spec.customApis[0], uniqueName: UNSENT_API }] };
  const appDir = path.join(state.caseDir, 'unsent');
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'app-spec.json'), JSON.stringify(spec));
  const workspaceDir = path.join(appDir, '.maker-workspace');
  const solution = spec.solution.uniqueName;
  const compiled = P.compileConfigurationCreateUnit(spec, { kind: 'custom-api', key: UNSENT_API, bindings: A.readDeploymentBindings({}, spec), solution });
  if (!compiled.ok) throw new Error(`the unsent unit did not compile: ${JSON.stringify(compiled)}`);
  const context = S.createStateContext({ environmentUrl: state.origin, solutionUniqueName: solution, appUniqueName: appUniqueName(spec), authoringLanguageCode: 1033 });
  // The receipt keeps the compiled unit's public facts; the solution is the receipt context's.
  const { solution: _solution, ...unit } = compiled.unit;
  S.prepareCreateUnit(workspaceDir, { kindTable: P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE, context, unit });
  const { unitId } = S.readConfigurationCreateState(workspaceDir, { kindTable: P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE }).units[0];
  return { ...state, appDir, spec, unitId };
}

// The unsent unit inspected, cancel-unsent prepared and resolved, then inspected again, over a copy of its app folder.
async function unsentRuns(state, route) {
  const norm = normaliser([state.caseDir]);
  const appDir = copyApp(state, `unsent-${route}`);
  const runs = [];
  const run = async (argv) => {
    const record = recordOf(await runOnce({ route, argv, caseDir: state.caseDir, orgFile: state.orgFile }), norm, appDir, argv, route);
    runs.push(record);
    return payloadOf(record.parsed, route);
  };
  const base = ['--app-dir', appDir, '--env', state.origin];
  await run(['inspect', ...base]);
  const prepared = await run(['prepare', ...base, '--unit', state.unitId, '--resolution', 'cancel-unsent']);
  const token = prepared && prepared.approvalToken;
  if (typeof token === 'string') await run(['resolve', ...base, '--unit', state.unitId, '--resolution', 'cancel-unsent', '--approval-token', token]);
  await run(['inspect', ...base]);
  return runs;
}

/** Map `fn` over `items` with at most CONCURRENCY at once, answering in order. */
async function pooled(items, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return out;
}


/**
 * The redaction check of a set of runs: no secret is in any raw output, request or file a run left (the deployment settings and the
 * org it is read against hold them, as given). Answers `scan(records, dirs)`, then `leaked()` (the secrets found where none may be) and
 * `planted()` (those the deployment settings or the org do hold, so a check over values that were never bound cannot pass unseen).
 */
function redaction(secrets) {
  const W = require('./configuration-foldb-vectors.js');
  const values = [...W.SECRETS, ...(secrets ? [secrets.value, secrets.connectionId] : [])];
  const leakedIn = new Set();
  const plantedIn = new Set();
  const scan = (records, dirs) => {
    const texts = rawTexts(records);
    const given = [];
    for (const dir of dirs) {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) walk(full);
          else (/deployment-settings\.json$|org\.json$/.test(full) ? given : texts).push(fs.readFileSync(full, 'utf8'));
        }
      };
      walk(dir);
    }
    for (const secret of values) {
      if (texts.some((t) => t.includes(secret))) leakedIn.add(secret);
      if (given.some((t) => t.includes(secret))) plantedIn.add(secret);
    }
  };
  return { scan, leaked: () => [...leakedIn], planted: () => [...plantedIn] };
}

/**
 * Record everything on a route. `scenarios` limits the fault scenarios (e.g. ['lost@2']); `forms` the argument forms; `secrets`
 * ({ value, connectionId }) is what each build's deployment settings bind instead of the default (faultedState).
 * Answers { golden, leaked, planted }: the golden's shape, the secret values found in any raw output, request or file (none expected),
 * and those the deployment settings or the org hold.
 */
async function recordAll({ route = 'script', scenarios = null, forms = null, extras = true, secrets = null } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recovery-pins-'));
  try {
    const V = require('./configuration-fold-vectors.js');
    const restore = V.fastTimers();
    const names = KINDS.flatMap((kind) => POSITIONS.map((at) => `${kind}@${at}`)).filter((name) => !scenarios || scenarios.includes(name));
    // The faulted states are built one after another (each is an in-process build); their runs go in parallel.
    const states = [];
    for (const name of names) {
      const [kind, at] = name.split('@');
      states.push([name, await faultedState(tmpRoot, kind, Number(at), secrets)]);
    }
    const base = extras ? await faultedState(tmpRoot, 'lost', 2, secrets) : null;
    restore();
    const golden = { scenarios: {}, arguments: {}, quarantine: null, lease: null };
    // The golden holds what a run printed, not its parse; the dispatcher's records keep the parsed envelope, for a check of its result.
    const strip = (record) => {
      const { parsed, ...rest } = record;
      return route === 'dispatch' ? record : rest;
    };
    const check = redaction(secrets);
    const results = await pooled(states, async ([, state]) => scenarioRuns(state, route));
    states.forEach(([name, state], i) => {
      golden.scenarios[name] = results[i].runs.map(strip);
      check.scan(results[i].runs, [state.caseDir]);
    });
    if (base) {
      const inspected = JSON.parse((await runOnce({ route: 'script', argv: ['inspect', '--app-dir', base.appDir, '--env', base.origin], caseDir: base.caseDir, orgFile: base.orgFile })).stdout);
      base.unitId = (inspected.units.find((u) => u.state === 'open') || inspected.units[0]).unitId;
      const args = await argumentRuns(base, route, forms);
      for (const [name, record] of Object.entries(args)) golden.arguments[name] = strip(record);
      const quarantine = await quarantineRuns(base, route);
      golden.quarantine = { ...quarantine, runs: quarantine.runs.map(strip) };
      const lease = await leaseRuns(base, route);
      golden.lease = { held: strip(lease.held), gone: strip(lease.gone) };
      // The records as run (stripping copies a record without its raw texts).
      check.scan([args, quarantine.runs, lease], [base.caseDir]);
    }
    return { golden, leaked: check.leaked(), planted: check.planted() };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}

/**
 * Record the unsent unit's runs on a route (unsentRuns): the golden's shape ({ runs }), with the redaction check's answers.
 */
async function recordUnsent({ route = 'script', secrets = null } = {}) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recovery-unsent-'));
  try {
    const V = require('./configuration-fold-vectors.js');
    const restore = V.fastTimers();
    const state = await unsentState(tmpRoot, secrets);
    restore();
    const runs = await unsentRuns(state, route);
    const check = redaction(secrets);
    check.scan(runs, [state.caseDir]);
    const strip = (record) => {
      const { parsed, ...rest } = record;
      return route === 'dispatch' ? record : rest;
    };
    return { golden: { runs: runs.map(strip) }, leaked: check.leaked(), planted: check.planted() };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}

module.exports = { recordAll, recordUnsent, GOLDEN, UNSENT_GOLDEN, KINDS, POSITIONS, payloadOf, faultedState, copyApp, runOnce, normaliser, filesUnder };

// The parts of a golden that differ from what was recorded now, by name (the first twenty).
function differences(recorded, golden) {
  const want = JSON.parse(recorded);
  const diffs = [];
  for (const part of Object.keys(want)) {
    for (const key of Object.keys(want[part] || {})) {
      if (JSON.stringify(want[part][key]) !== JSON.stringify((golden[part] || {})[key])) diffs.push(`${part}.${key}`);
    }
  }
  return diffs.slice(0, 20).join(', ') || '(shape)';
}

if (require.main === module) {
  const mode = process.argv[2];
  const only = process.argv[3];
  if ((mode !== '--write' && mode !== '--check') || (only !== undefined && only !== 'unsent')) {
    process.stderr.write('usage: node scripts/tests/helpers/configuration-recovery-pins.js --write|--check [unsent]\n');
    process.exitCode = 2;
  } else {
    // Each golden in turn: the whole command's (unless only the unsent unit's is asked for), then the unsent unit's.
    const goldens = [
      ...(only === 'unsent' ? [] : [{ file: GOLDEN, record: recordAll, what: (g) => `${Object.keys(g.scenarios).length} scenarios, ${Object.keys(g.arguments).length} argument forms` }]),
      { file: UNSENT_GOLDEN, record: recordUnsent, what: (g) => `${g.runs.length} runs` },
    ];
    (async () => {
      for (const { file, record, what } of goldens) {
        const { golden, leaked } = await record();
        if (leaked.length) throw new Error(`a bound secret reached an output, a request or a file: ${leaked.length} value(s)`);
        const text = `${JSON.stringify(golden, null, 1)}\n`;
        if (mode === '--write') {
          fs.writeFileSync(file, text);
          process.stdout.write(`wrote ${path.relative(PLUGIN, file)} (${what(golden)})\n`);
          continue;
        }
        const recorded = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        if (recorded !== text) throw new Error(`the recovery command differs from ${path.basename(file)} at: ${differences(recorded, golden)}`);
      }
      if (mode === '--check') process.stdout.write('configuration recovery pins: ok\n');
    })().catch((err) => {
      process.stderr.write(`${err && err.stack}\n`);
      process.exitCode = 1;
    });
  }
}

