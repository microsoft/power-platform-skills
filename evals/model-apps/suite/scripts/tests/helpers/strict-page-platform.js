'use strict';
// The closed list of what the page-create record may do on this machine, written independently of the product: the record's path from the
// command line alone, the bytes it must hold, and each file-system, environment and process operation it may make, with what it may make it on.
// helpers/strict-page-attribution.js asks this file about each operation it has attributed to the record; anything this file does not name is
// refused under the name the acceptance sheet gives it. Nothing here reads the product's code.
//
// Trace facts are the ordered preload's (helpers/create-ordered-trace-preload.js), for example:
//   ["fs","mkdirSync","<ROOT>/config/model-apps","{\"recursive\":true,\"mode\":448}","ok"]
//   ["fs","openSync","<ROOT>/config/model-apps/page-create/<64 hex>.json","wx","600","ok"]
//   ["fs","writeSync","fd:<ROOT>/config/model-apps/page-create/<64 hex>.json",415,"<16 hex of the bytes>","ok"]
//   ["spawn","spawnSync","C:\\Windows\\System32\\icacls.exe","[\"<ROOT>/config/model-apps/page-create\",\"/inheritance:r\",...]"]
// and the observer's launch facts (helpers/strict-page-boundaries.js): ["launch", api, file, [args], [[option, shape]...]].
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

// The environment the record may read: its folder's root, and the Windows folder the ACL tools are found from (process-runner.js reads it
// by enumerating the names, because Windows names are case-blind).
const ENV_GETS = new Set(['POWER_PLATFORM_SKILLS_CONFIG_DIR', 'SYSTEMROOT', 'SystemRoot', 'windir', 'WINDIR']);
function envRule(facts, frames) {
  if (facts[1] === 'keys') return null;
  // Node 22 and 20 build a launch's environment in JavaScript inside child_process.spawnSync (every key of process.env read once, and
  // NODE_V8_COVERAGE), so those reads are made at the record's one call into it, process-runner.js spawnInvocationSync; Node 26 makes
  // none. What is launched is held to launchRule.
  const inner = Array.isArray(frames) && frames[0];
  if (facts[1] === 'get' && inner && inner[0] === '<PLUGIN>/scripts/host/process-runner.js' && inner[1] === 'spawnInvocationSync') return null;
  if ((facts[1] === 'get' || facts[1] === 'has') && ENV_GETS.has(facts[2])) return null;
  return 'environment event';
}

/**
 * One file-system operation of the record. `handles` is the run's open record descriptors (mutated: an open adds one, a close takes one).
 * Answers null when the operation is one the record may make, or the name of the refusal.
 */
function fsRule(facts, { record, handles }) {
  const [, op, target] = facts;
  const outcome = facts[facts.length - 1];
  const t = String(target);
  // A read of a descriptor the trace names by its type only (readFileSync(fd)): the record's own, while one is open.
  if (t === 'number') return op === 'readFileSync' && handles.open > 0 ? null : 'handle lifetime';
  if (t.startsWith('fd:')) {
    const at = t.slice(3);
    if (at !== record.file || handles.open <= 0) return 'handle lifetime';
    if (!['fstatSync', 'writeSync', 'fsyncSync', 'closeSync', 'readFileSync', 'readSync'].includes(op)) return 'exact path';
    if (op === 'closeSync' && outcome === 'ok') handles.open -= 1;
    return null;
  }
  if (toolOf(t)) return op === 'statSync' ? null : 'target';
  if (TELEMETRY.test(t)) return 'forbidden effect';
  if (t !== DIRS.top && !t.startsWith(`${DIRS.top}/`)) return 'target';
  if (t === DIRS.top) return op === 'mkdirSync' && facts[3] === '{"recursive":true,"mode":448}' ? null : 'exact path';
  if (t === DIRS.folder) return (op === 'mkdirSync' && facts[3] === 'null') || op === 'lstatSync' ? null : 'exact path';
  if (t !== record.file) return 'exact path';
  if (op === 'openSync') {
    if (!((facts[3] === 'wx' && facts[4] === '600') || facts[3] === 'r')) return 'exact path';
    if (outcome === 'ok') handles.open += 1;
    return null;
  }
  return ['readFileSync', 'lstatSync', 'unlinkSync'].includes(op) ? null : 'exact path';
}

// The record's three ACL tools, each with the only arguments it may be given (a /L on each: the record's folder and file are new, so their
// own ACL is set, never a link's target). `sid` is the one whoami answered in this run.
function toolArgs(tool, args, { record, sid }) {
  if (tool === 'whoami') return JSON.stringify(args) === JSON.stringify(['/user', '/fo', 'csv', '/nh']);
  if (tool === 'icacls') return JSON.stringify(args) === JSON.stringify([DIRS.folder, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '/L']);
  return (args[0] === DIRS.folder || args[0] === record.file) && JSON.stringify(args.slice(1)) === JSON.stringify(['/S', '/L']);
}

/** A process the record starts, from the preload's trace (`spawn` facts). */
function spawnRule(facts, ctx) {
  const tool = toolOf(facts[2]);
  if (!tool || facts[1] !== 'spawnSync') return 'executable';
  let args;
  try { args = JSON.parse(facts[3]); } catch { return 'ACL'; }
  if (tool !== 'whoami' && !ctx.sid) return 'ACL';
  return toolArgs(tool, args, ctx) ? null : 'ACL';
}

// The options process-runner.js hands each of the three tools, exactly as the code supplies them (before the preload adds anything): text
// answers, 20 seconds, no window, no shell, nothing to read and both outputs kept.
const TOOL_OPTIONS = JSON.stringify([
  ['encoding', ['s', 'utf8']], ['timeout', ['n', '20000']], ['windowsHide', ['b', true]],
  ['stdio', ['a', '#', 3, [['s', 'ignore'], ['s', 'pipe'], ['s', 'pipe']]]], ['shell', ['b', false]],
]);
const optionsText = (options) => JSON.stringify(options, (k, v) => (Array.isArray(v) && v[0] === 'a' && typeof v[1] === 'number' ? ['a', '#', ...v.slice(2)] : v));

/** A process the record asks for, as the observer saw the call (`launch` facts), and the `launched` facts that followed it. */
function launchRule(facts, launched, ctx) {
  const [, api, file, args, options] = facts;
  if (api === 'Worker') return 'executable';
  const tool = toolOf(file);
  if (!tool || api !== 'spawnSync') return 'executable';
  if (optionsText(options) !== TOOL_OPTIONS) return 'launch input exact';
  if (!Array.isArray(args) || (tool !== 'whoami' && !ctx.sid) || !toolArgs(tool, args, ctx)) return 'ACL';
  if (!launched || launched[1] !== api || launched[2] !== 'returned' || launched[3] !== 0) return 'launch input exact';
  if (tool === 'whoami') {
    if (!launched[6]) return 'ACL';
    ctx.sid = launched[6];
  } else if (launched[6] && launched[6] !== ctx.sid) return 'ACL';
  return null;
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

module.exports = { expectedRecord, envRule, fsRule, spawnRule, launchRule, edgeAllowed, toolOf, DIRS, flag, sha256 };
