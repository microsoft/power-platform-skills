'use strict';
// What every tool of this folder starts from: the versions (released.json), one worktree per version, a temporary folder of their own, and the suite's
// helpers, loaded from the checkout this folder is in (nothing of the suite is copied here).
//
// Versions:  R  the one before the released version
//            P  the released version, which makers have today
//            T  the version under test: --head <commit> (needed); any commit whose plugins the suite's helpers can run
//
// NOTHING HERE REACHES A SERVICE. The suite's harness (helpers/memory-budget.js) sends every TLS connection of a command it runs to a loopback
// fake; children/egress-guard.js, loaded into every Node process below it, refuses anything that is not loopback and writes it down.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { TOOL, readJson, released, before } = require('./lists.js');

const REPO = path.resolve(TOOL, '..', '..');
// Where the versions' checkouts, the temporary folder and the evidence are. Best a short path: some paths below it are long.
const ROOT = path.resolve(process.env.COMPARISON_ROOT || path.join(os.tmpdir(), 'release-comparison'));
const TREES = path.join(ROOT, 'wt');
const TMP = path.join(ROOT, 'tmp');
const OUT = path.join(ROOT, 'out');
const CHILDREN = path.join(TOOL, 'children');
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const HELPERS = path.join(REPO, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers');

for (const dir of [TMP, OUT]) fs.mkdirSync(dir, { recursive: true });
// os.tmpdir() reads these at each call, so everything the suite's helpers make lands there.
for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = TMP;
// The harness builds a command's environment from scratch, but this process starts Node programs of its own as well.
process.env.POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT = '1';
process.env.POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT = '1';

class Unusable extends Error {}

function git(args, { cwd = REPO, allowFailure = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 });
  if (r.status !== 0 && !allowFailure) throw new Unusable(`git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message)).trim()}`);
  return r.status === 0 ? r.stdout.trim() : null;
}

function commitOf(ref) {
  const full = git(['rev-parse', '--verify', `${ref}^{commit}`], { allowFailure: true });
  if (!full) throw new Unusable(`this clone does not have ${ref}. Fetch it first: git fetch --no-tags --depth=1 origin ${ref}`);
  return full;
}

// The plugin version a tree carries, e.g. "2.30.0".
const versionOf = (plugin) => JSON.parse(fs.readFileSync(path.join(plugin, '.plugin', 'plugin.json'), 'utf8')).version;

/** One version's own checkout: its folder, its two plugins, and the facts a run is bound to. A changed or moved checkout is refused. */
function tree(label, ref) {
  const commit = commitOf(ref);
  let dir = path.join(TREES, label);
  const headOf = (at) => (fs.existsSync(at) ? git(['rev-parse', 'HEAD'], { cwd: at, allowFailure: true }) : null);
  // A later head gets a checkout of its own (T-<sha>), so results of an earlier one can always be reproduced.
  if (headOf(dir) !== commit) dir = path.join(TREES, `${label}-${commit.slice(0, 9)}`);
  // With the line ends of the repository, which the reviewed differences were recorded with.
  if (headOf(dir) !== commit) git(['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', 'worktree', 'add', '--quiet', '--detach', dir, commit]);
  const dirty = git(['status', '--porcelain'], { cwd: dir });
  if (dirty) throw new Unusable(`${dir} is not a clean checkout of ${commit}:\n${dirty.slice(0, 600)}`);
  const plugin = path.join(dir, 'plugins', 'model-apps');
  const pcf = path.join(dir, 'plugins', 'pcf');
  return {
    label, commit, dir, plugin, pcf, version: versionOf(plugin), pcfVersion: versionOf(pcf),
    treeId: git(['rev-parse', `${commit}^{tree}`]), pluginTreeId: git(['rev-parse', `${commit}:plugins/model-apps`]), pcfTreeId: git(['rev-parse', `${commit}:plugins/pcf`]),
    // Whether this version asks for a maker's approval of each grant (`--authorize grant:role:…`): an older one refuses the key itself.
    grantKeys: mentions(plugin, 'ROLE_GRANT_UNAUTHORIZED'),
  };
}

// Whether any product source of a plugin holds `text`. Read, never required: a version's code runs only in processes of its own.
function mentions(plugin, text) {
  const walk = (at) => fs.readdirSync(at, { withFileTypes: true }).some((e) => {
    if (e.name === 'node_modules' || e.name === 'vendor' || e.name === 'tests') return false;
    const p = path.join(at, e.name);
    if (e.isDirectory()) return walk(p);
    return e.name.endsWith('.js') && fs.readFileSync(p, 'utf8').includes(text);
  });
  return ['engine', 'scripts'].some((d) => fs.existsSync(path.join(plugin, d)) && walk(path.join(plugin, d)));
}

/** The versions of a run by label, and the suite's helpers (`helper('memory-budget')`). */
function versions({ head } = {}) {
  // The recorder names the scripts of this folder by their path from a version's checkout, and there is none from one drive to another.
  if (path.parse(ROOT).root.toLowerCase() !== path.parse(REPO).root.toLowerCase()) throw new Unusable(`${ROOT} is on another drive than this checkout: set COMPARISON_ROOT to a short folder on ${path.parse(REPO).root}`);
  if (!head) throw new Unusable('give the version under test: --head <commit>');
  const of = (label, said) => {
    const t = tree(label, said.commit);
    if (t.version !== said.version || t.pcfVersion !== said.pcf) throw new Unusable(`released.json says ${said.commit} is ${said.version} with PCF ${said.pcf}, and it is ${t.version} with PCF ${t.pcfVersion}`);
    return t;
  };
  const [R, P, T] = [of('R', before), of('P', released), tree('T', head)];
  const helper = (name) => require(path.join(HELPERS, `${name}.js`));
  // First, always: it wraps crypto.randomUUID so that the ids the fakes draw are known as drawn (cli-differential.js FAKE_LOADED_FIRST).
  helper('cli-differential');
  return { R, P, T, helper, helpersDir: HELPERS };
}

// `--name value`, `--name=value`, and the switches named in `switches`; anything else is refused, so a typo never narrows a run.
function options(argv, { valued = [], switches = [] }) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    const at = arg.indexOf('=');
    const name = arg.slice(2, at < 0 ? undefined : at);
    if (switches.includes(name) && at < 0) out[name] = true;
    else if (valued.includes(name)) {
      const value = at < 0 ? argv[(i += 1)] : arg.slice(at + 1);
      if (value === undefined || value === '') throw new Unusable(`--${name} needs a value`);
      out[name] = value;
    } else throw new Unusable(`unknown option ${arg} (known: ${[...valued, ...switches].map((n) => `--${n}`).join(', ')})`);
  }
  return out;
}

/**
 * `--shard 3/12`: the third of twelve parts of a run. `has(k)` says whether the k-th task is in it: every task is in exactly one part, and
 * neighbours, which take about as long, are in different ones.
 */
function shardOf(text) {
  if (!text) return null;
  const m = /^(\d+)\/(\d+)$/.exec(text);
  if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Unusable(`--shard is <part>/<parts>, not ${text}`);
  return { index: +m[1], of: +m[2], has: (k) => k % +m[2] === +m[1] - 1 };
}
/** What a part says of itself, for merge.js: which part of what, and of which versions, tool and Node. */
const writeShard = (out, kind, shard, v, { total, count }) => writeJson(path.join(out, 'shard.json'), { kind, index: shard.index, of: shard.of, total, count, ...binding(v) });

/** A folder for this run's evidence, named by what ran, on what, and when. */
function outFolder(name, T) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z');
  const dir = path.join(OUT, `${name}-${T.commit.slice(0, 9)}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

// What a result is bound to: without it a table of cells says nothing about which bytes ran.
const binding = (v) => ({
  when: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch,
  tool: digestOfTool(), account: require('./access.js').account(),
  versions: Object.fromEntries(['R', 'P', 'T'].map((k) => [k, { commit: v[k].commit, version: v[k].version, pcf: v[k].pcfVersion, tree: v[k].treeId, plugin: v[k].pluginTreeId, pcfTree: v[k].pcfTreeId }])),
});
function digestOfTool() {
  const hash = require('node:crypto').createHash('sha256');
  const walk = (at) => fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).forEach((e) => {
    const p = path.join(at, e.name);
    if (e.isDirectory()) walk(p); else hash.update(path.relative(REPO, p)).update('\0').update(fs.readFileSync(p)).update('\0');
  });
  for (const dir of [TOOL, HELPERS]) walk(dir);
  return hash.digest('hex');
}

/** Runs `tasks` (functions) `limit` at a time, keeping their order in the answer. */
async function pool(tasks, limit) {
  const out = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next;
      next += 1;
      out[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length || 1)) }, worker));
  return out;
}

/**
 * Runs a tool's main and ends the process with its code (0 nothing red, 1 a red, 2 the check could not be made). The suite's helpers load
 * node:test, which would print a report of its own at a natural end: the process ends itself once its output is written.
 */
function run(main) {
  const finish = (code) => process.stderr.write('', () => process.stdout.write('', () => process.exit(code)));
  Promise.resolve().then(() => main(process.argv.slice(2))).then(finish, (error) => {
    process.stderr.write(`${error instanceof Unusable ? `cannot run: ${error.message}` : error && error.stack ? error.stack : error}\n`);
    finish(2);
  });
}
const say = (text = '') => process.stdout.write(`${text}\n`);
const progress = (text) => process.stderr.write(`  ${text}\n`);

module.exports = {
  TOOL, ROOT, REPO, TMP, OUT, CHILDREN, ENVIRONMENT,
  Unusable, versions, tree, options, shardOf, writeShard, outFolder, writeJson, readJson, binding, pool, run, say, progress,
};
