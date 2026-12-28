'use strict';
// The closed list of what the page-create record may do on this machine, written independently of the product: the record's path from the
// command line alone, the bytes it must hold, and each file-system, environment and process operation it may make, with what it may make it on.
// helpers/strict-page-attribution.js asks this file about each operation it has attributed to the record; anything this file does not name is
// refused, under the label of the rule (helpers/strict-page-rules.js) that refuses it. Nothing here reads the product's code.
//
// Trace facts are the ordered preload's (helpers/create-ordered-trace-preload.js), for example:
//   ["fs","mkdirSync","<ROOT>/config/model-apps","{\"recursive\":true,\"mode\":448}","ok"]
//   ["fs","openSync","<ROOT>/config/model-apps/page-create/<64 hex>.json","wx","600","ok"]
//   ["spawn","spawnSync","C:\\Windows\\System32\\icacls.exe","[\"<ROOT>/config/model-apps/page-create\",\"/inheritance:r\",...]"]
// and the observer's launch facts (helpers/strict-page-boundaries.js): ["launch", call, api, file, [args], [[option, shape]...]].
const crypto = require('node:crypto');
const path = require('node:path');

const DEFAULT_NAME = 'Generative page';
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// The value of one `--flag value` of the command line, or undefined; a bare switch answers true.
function flag(argv, name) {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const next = argv[at + 1];
  return next === undefined || next.startsWith('--') ? true : next;
}

/** What the record of scenario `sc` must be, from its command line and its case folder's code file alone. */
function expectedRecord(sc, codeFileBytes) {
  const argv = sc.argv;
  let env;
  try { env = new URL(String(flag(argv, 'env'))).origin.toLowerCase(); } catch { env = String(flag(argv, 'env')).trim().toLowerCase(); }
  const appId = String(flag(argv, 'app-id')).toLowerCase();
  const given = flag(argv, 'name');
  const name = given === undefined || given === true || !String(given).trim() ? DEFAULT_NAME : String(given);
  const title = name.trim().replace(/\s+/g, ' ').toLowerCase();
  const key = sha256(JSON.stringify({ env, appId, title }));
  const draft = flag(argv, 'draft');
  const options = {
    publish: !(draft === true || draft === 'true'),
    dataSources: typeof flag(argv, 'data-sources') === 'string' ? flag(argv, 'data-sources') : null,
    model: typeof flag(argv, 'model') === 'string' ? flag(argv, 'model') : null,
    bindingsSha256: null,
  };
  return {
    key, file: `<ROOT>/config/model-apps/page-create/${key}.json`,
    text: (pageId) => `${JSON.stringify({ version: 1, env, appId, title, name, pageId, sourceSha256: codeFileBytes ? sha256(codeFileBytes) : null, options }, null, 2)}\n`,
  };
}

const DIRS = { top: '<ROOT>/config/model-apps', folder: '<ROOT>/config/model-apps/page-create' };
const TELEMETRY = /^<ROOT>\/config\/(?:config\.json|telemetry(?:\/|$))/;
const system32 = () => path.join(process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows', 'System32');
const sameFile = (a, b) => String(a).replace(/\//g, '\\').toLowerCase() === String(b).replace(/\//g, '\\').toLowerCase();
const TOOLS = ['whoami', 'icacls', 'cacls'];
const toolOf = (file) => TOOLS.find((t) => sameFile(file, path.join(system32(), `${t}.exe`))) || null;

// ---- the environment ------------------------------------------------------------------------------------------------------------------
// What Node itself reads of the environment while it builds a launch's environment inside child_process.spawnSync, by major version, on
// Windows (lib/child_process.js normalizeSpawnArguments: the keys, sorted, de-duplicated without regard to case, then each value; and the
// coverage variable, read before the copy on 20 and after it on 22). Node 26 builds the environment natively and reads nothing.
//   Node 20: get NODE_V8_COVERAGE, keys, get <K1>, get <K2>, ...
//   Node 22: keys, get <K1>, get <K2>, ..., get NODE_V8_COVERAGE
// `keys` is the process's own key list at entry (strict-page-boot.js `env-keys`, names only). An unknown major has no profile.
function copyProfile(major, keys) {
  const seen = new Set();
  const sorted = [...keys].sort().filter((k) => { const u = k.toUpperCase(); if (seen.has(u)) return false; seen.add(u); return true; });
  const gets = sorted.map((k) => ['get', k]);
  if (major === 20) return [['get', 'NODE_V8_COVERAGE'], ['keys'], ...gets];
  if (major === 22) return [['keys'], ...gets, ['get', 'NODE_V8_COVERAGE']];
  if (major >= 26) return [];
  return null;
}
const SYSTEM_ROOT = /^(?:SYSTEMROOT|SystemRoot|windir|WINDIR)$/;

/**
 * Every environment access of the record in one sequence, in order. `events`: parsed entries with `rec` and `rt` (the nearest runtime frame);
 * a record launch's interval runs from its `beneath` (the call as the preload passes it on) to its `launched`. Answers [rejection].
 */
function envAuthorize(events, { P, side, where, major, keys }) {
  const out = [];
  const R = (id, e, why) => out.push(P.reject(id, { event: JSON.stringify(e.key), side, why, where }));
  const profile = copyProfile(major, keys || []);
  let interval = null;
  let firstFs = false;
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    if (e.rec && e.src === 'o' && e.kind === 'beneath') { interval = { cursor: 0, at: e }; continue; }
    if (e.rec && e.src === 'o' && e.kind === 'launched' && interval) {
      if (profile && P.on('env.copy-complete') && interval.cursor !== profile.length) R('env.copy-complete', e, `the launch's environment copy read ${interval.cursor} of ${profile.length} expected accesses`);
      interval = null;
      continue;
    }
    if (e.rec && e.src === 't' && e.kind === 'fs') firstFs = true;
    if (!(e.rec && e.src === 't' && (e.kind === 'env' || e.kind === 'process'))) continue;
    if (e.helperCopy) continue;
    const access = e.ev.slice(1);
    const copyFrame = Array.isArray(e.rt) && e.rt[0] === 'node:child_process';
    if (interval) {
      if (P.on('env.copy-origin') && !copyFrame) { R('env.copy-origin', e, 'an environment access inside the launch call with no frame of Node\'s environment copy'); continue; }
      if (P.on('env.copy-version') && !(profile && profile.length)) { R('env.copy-version', e, `Node ${major} makes no environment copy in JavaScript`); continue; }
      const want = profile ? profile[interval.cursor] : null;
      if (P.on('env.copy-cursor') && !(want && JSON.stringify(want) === JSON.stringify(access))) { R('env.copy-cursor', e, `copy access ${JSON.stringify(access)} where ${JSON.stringify(want)} is next`); continue; }
      interval.cursor += 1;
      continue;
    }
    if (copyFrame) { if (P.on('env.copy-interval')) R('env.copy-interval', e, 'an environment copy access outside the record\'s launch call'); continue; }
    // The record's own reads: its folder's root before its first file operation, and the Windows folder the ACL tools are found from (found
    // by enumerating the names, because Windows names are case-blind: one `keys` followed by the one name it selected).
    if (access[0] === 'get' && access[1] === 'POWER_PLATFORM_SKILLS_CONFIG_DIR' && !firstFs) continue;
    const next = events.slice(i + 1).find((x) => x.rec && x.src === 't' && x.kind === 'env');
    if (access[0] === 'keys' && next && next.ev[1] === 'get' && SYSTEM_ROOT.test(next.ev[2])) { next.selected = true; continue; }
    if (access[0] === 'get' && SYSTEM_ROOT.test(access[1]) && e.selected) continue;
    if (P.on('env.ordinary')) R('env.ordinary', e, `the record may not ${access.join(' ')} here`);
  }
  return out;
}

// ---- file system names (descriptors: helpers/strict-page-fs-lifecycle.js) -------------------------------------------------------------
/** A record file-system operation on a name, or a tool's file. Answers the refusing rule id, or null. */
function pathRule(e, { P, record }) {
  const [, op, target] = e.ev;
  const t = String(target);
  if (t.startsWith('fd:') || t === 'number') return null;
  if (toolOf(t)) return P.on('op.target') && op !== 'statSync' ? 'op.target' : null;
  if (P.on('op.forbidden') && TELEMETRY.test(t)) return 'op.forbidden';
  if (P.on('op.target') && t !== DIRS.top && !t.startsWith(`${DIRS.top}/`)) return 'op.target';
  if (!P.on('op.path')) return null;
  if (t === DIRS.top) return op === 'mkdirSync' && e.ev[3] === '{"recursive":true,"mode":448}' ? null : 'op.path';
  // POSIX opens the folder itself, to set its permissions through one descriptor (its flags: strict-page-fs-lifecycle.js `fd.posix-flags`).
  if (t === DIRS.folder) return (op === 'mkdirSync' && e.ev[3] === 'null') || op === 'lstatSync' || (op === 'openSync' && process.platform !== 'win32') ? null : 'op.path';
  if (t !== record.file) return 'op.path';
  if (op === 'openSync') return (e.ev[3] === 'wx' && e.ev[4] === '600') || e.ev[3] === 'r' ? null : 'op.path';
  return ['readFileSync', 'lstatSync', 'unlinkSync'].includes(op) ? null : 'op.path';
}

// ---- processes ------------------------------------------------------------------------------------------------------------------------
// The record's three ACL tools, each with the only arguments it may be given (a /L on each: the record's folder and file are new, so their
// own ACL is set, never a link's target). `sid` is the one whoami answered in this run.
function toolArgs(tool, args, { record, sid }, P) {
  if (tool === 'whoami') return JSON.stringify(args) === JSON.stringify(['/user', '/fo', 'csv', '/nh']) ? null : 'acl.target';
  if (tool === 'icacls') {
    if (P.on('acl.target') && args[0] !== DIRS.folder) return 'acl.target';
    if (P.on('acl.sid') && args[3] !== `*${sid}:(OI)(CI)F`) return 'acl.sid';
    return JSON.stringify([args[1], args[2], args[4]]) === JSON.stringify(['/inheritance:r', '/grant:r', '/L']) ? null : 'acl.target';
  }
  if (P.on('acl.target') && !(args[0] === DIRS.folder || args[0] === record.file)) return 'acl.target';
  return JSON.stringify(args.slice(1)) === JSON.stringify(['/S', '/L']) ? null : 'acl.target';
}

// The options process-runner.js hands each of the three tools, exactly as the code supplies them (before the preload adds anything): text
// answers, 20 seconds, no window, no shell, nothing to read and both outputs kept.
const TOOL_OPTIONS = JSON.stringify([
  ['encoding', ['s', 'utf8']], ['timeout', ['n', '20000']], ['windowsHide', ['b', true]],
  ['stdio', ['a', '#', 3, [['s', 'ignore'], ['s', 'pipe'], ['s', 'pipe']]]], ['shell', ['b', false]],
]);
const optionsText = (options) => JSON.stringify(options, (k, v) => (Array.isArray(v) && v[0] === 'a' && typeof v[1] === 'number' ? ['a', '#', ...v.slice(2)] : v));

/** The record's preload-traced process start (`spawn` facts): the same tool, the same arguments as asked. */
function spawnRule(e, ctx, P) {
  const tool = toolOf(e.ev[2]);
  if (P.on('op.executable') && (!tool || e.ev[1] !== 'spawnSync')) return 'op.executable';
  if (!tool) return null;
  let args;
  try { args = JSON.parse(e.ev[3]); } catch { return 'acl.target'; }
  return toolArgs(tool, args, ctx, P);
}

/**
 * A process the record asks for, as the observer saw the call (`launch`), and the `launched` the same call id answered with. Windows ASCII
 * roots use the three tools only; the PowerShell helper is a named fallback the ordinary run must not take (`launch.fast-only`).
 */
function launchRule(e, launched, ctx, P) {
  const [, , api, file, args, options] = e.ev;
  // POSIX sets permissions through descriptors: the record starts nothing there.
  if (process.platform !== 'win32') return P.on('launch.posix-none') ? 'launch.posix-none' : null;
  if (api === 'Worker') {
    if (P.on('launch.fast-only') && !ctx.fallback) return 'launch.fast-only';
    return null;
  }
  const tool = toolOf(file);
  if (P.on('op.executable') && (!tool || api !== 'spawnSync')) return 'op.executable';
  if (!tool) return null;
  if (P.on('launch.tool-options') && optionsText(options) !== TOOL_OPTIONS) return 'launch.tool-options';
  if (!Array.isArray(args) || (tool !== 'whoami' && !ctx.sid)) return 'acl.sid';
  const why = toolArgs(tool, args, ctx, P);
  if (why) return why;
  if (P.on('launch.outcome') && (!launched || launched[2] !== api || launched[3] !== 'returned' || launched[4] !== 0)) return 'launch.outcome';
  if (tool === 'whoami') {
    if (!launched || !launched[7]) return 'acl.sid';
    ctx.sid = launched[7];
  } else if (P.on('acl.sid') && launched && launched[7] && launched[7] !== ctx.sid) return 'acl.sid';
  return null;
}

/** Which of the record's ACL verifications a launch is: 'file' (cacls of the record file), 'folder', or null. */
function aclOf(e, record) {
  const [, , api, file, args] = e.ev;
  if (api !== 'spawnSync' || toolOf(file) !== 'cacls' || !Array.isArray(args)) return null;
  return args[0] === record.file ? 'file' : args[0] === DIRS.folder ? 'folder' : null;
}

// The exact module edges the record adds (each `requester -> requested`, .js under scripts/host unless an engine path is given), and the
// builtins each requester may ask for. Anything else the record requests is a first product load of its own.
const HOST = (n) => `<PLUGIN>/scripts/host/${n}.js`;
const EDGES = new Set([
  ['<PLUGIN>/scripts/genpage-upload.js', HOST('page-create-record')], [HOST('page-operations-node'), HOST('page-create-record')],
  [HOST('page-create-record'), HOST('create-intent-store')], [HOST('page-create-record'), '<PLUGIN>/engine/features/pages/page-upload.js'],
  [HOST('page-create-record'), '<PLUGIN>/engine/features/pages/page-name-taken.js'], [HOST('page-create-record'), 'node:crypto'],
  [HOST('create-intent-store'), HOST('private-folder')], [HOST('create-intent-store'), HOST('private-file-parts')],
  ...['fs', 'os', 'path', 'crypto'].map((b) => [HOST('create-intent-store'), `node:${b}`]),
  [HOST('private-file-parts'), HOST('private-folder')], ...['crypto', 'fs', 'path', 'string_decoder'].map((b) => [HOST('private-file-parts'), `node:${b}`]),
  [HOST('private-folder'), HOST('process-runner')], [HOST('private-folder'), HOST('windows-access-helper')],
  ...['crypto', 'fs', 'path'].map((b) => [HOST('private-folder'), `node:${b}`]),
  [HOST('process-runner'), HOST('output-redaction')], ...['child_process', 'fs', 'path'].map((b) => [HOST('process-runner'), `node:${b}`]),
  [HOST('windows-access-helper'), 'node:path'], [HOST('windows-access-helper'), 'node:worker_threads'],
].map(([a, b]) => `${a}>${b}`));
const edgeAllowed = (requester, requested) => EDGES.has(`${requester}>${requested}`);

// The PowerShell helper's fixed launch, as windows-access-helper-worker.js must make it (the Windows positive pins it; strict-page-effects.js
// holds a captured run to it).
const HELPER = {
  worker: HOST('windows-access-helper-worker'),
  shell: () => path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  args: ['-NoProfile', '-NonInteractive', '-Command'],
  stdio: ['pipe', 'pipe', 'ignore'],
  bounds: { startMs: 30000, requestMs: 20000, endMs: 5000, lineBytes: 1024 * 1024, queued: 16, signal: 12 },
};

module.exports = {
  expectedRecord, copyProfile, envAuthorize, pathRule, spawnRule, launchRule, aclOf, edgeAllowed, toolOf, DIRS, HELPER, flag, sha256, TELEMETRY,
};
