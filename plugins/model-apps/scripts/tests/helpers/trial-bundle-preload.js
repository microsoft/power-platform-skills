'use strict';
// TEST-ONLY. The trial lane: run any test file on a newer SDK bundle without copying it into the plugin.
//
//   MODEL_APPS_TRIAL_SDK_VENDOR=<folder> node --require scripts/tests/helpers/trial-bundle-preload.js --test <files>
//
// <folder> holds a newer build's cds-maker-sdk.v2.core.cjs and cds-maker-sdk.v2.node.cjs (build.js --v2 --out <folder>), and must
// lie outside the repository, where nothing can commit it. While this module is loaded, those two files stand in for the vendored
// ones (scripts/vendor/…) as if they had been swapped in:
//   - a `require` that resolves to either vendored file loads the trial folder's file instead. The trial adapters file requires its
//     sibling core by a relative path, so the pair stays one runtime identity, as the vendored pair is;
//   - `fs.readFileSync` of either vendored file answers the trial file's bytes, so a test that evaluates the bundle's text in a bare
//     realm, scans it, or hashes it sees the newer bundle too. Only readFileSync: it is how every test reads the bundle's text;
//   - NODE_OPTIONS gains this preload, so a process a test starts (a script run end to end) is in the lane as well. A test that
//     gives its child an environment of its own (built from scratch, or with NODE_OPTIONS removed: the route oracle's runner, the
//     op-closure driver, the teardown-plan oracle do) gets the preload and the trial variable added to a copy of that environment
//     by the child_process functions, which this module wraps: a swapped-in bundle would reach that child, so the lane must too;
//   - a copy of the plugin a test makes (the route oracle's kit runs one) holds its own scripts/vendor files. One that is today's
//     vendored file byte for byte is served from the trial folder too; one a test changed on purpose keeps its own bytes.
// Two loads keep today's bundle on purpose: helpers/push-result-bundles.js compares today's bundle with the trial one side by side,
// so its `today()` must stay today's, and a module inside a vendor folder (today's adapters requiring today's core) resolves as it
// would without the lane.
//
// What the lane still cannot reach: a bundle read other than by `require` or `fs.readFileSync` (fs.promises, a stream), and the
// committed PROVENANCE.v2.json, d.ts and code table, which stay today's.
//
// Nothing in production names the variable or this file (trial-bundle-preload.test.js scans for both), so the plugin's own code
// cannot be made to run another bundle by its environment; only a test process started with this preload can.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const TRIAL_ENV = 'MODEL_APPS_TRIAL_SDK_VENDOR';
const FILES = ['cds-maker-sdk.v2.core.cjs', 'cds-maker-sdk.v2.node.cjs'];
const VENDOR = path.resolve(__dirname, '..', '..', 'vendor');
const REPOSITORY = path.resolve(__dirname, '..', '..', '..', '..', '..');
const SIDE_BY_SIDE = [path.join(__dirname, 'push-result-bundles.js')];
// Loaded twice in one process (once by --require and once through NODE_OPTIONS) it must still hook once.
const INSTALLED = Symbol.for('model-apps.trial-bundle-lane');

// Windows paths compare without regard to case (a drive letter may arrive as `d:` from one caller and `D:` from another).
const key = (file) => (process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file));
const inside = (dir, root) => {
  const relative = path.relative(key(root), key(dir));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

function trialFolder() {
  const given = process.env[TRIAL_ENV];
  if (!given) throw new Error(`${TRIAL_ENV} is not set: the trial lane needs the folder that holds the newer ${FILES.join(' and ')}`);
  const dir = path.resolve(given);
  if (inside(dir, REPOSITORY)) {
    throw new Error(`${TRIAL_ENV} names ${dir}, inside the repository (${REPOSITORY}); put the trial bundle in a folder outside the repository, where it cannot be committed and is never today's vendor folder`);
  }
  for (const file of FILES) {
    if (!fs.existsSync(path.join(dir, file))) throw new Error(`${TRIAL_ENV} names ${dir}, which has no ${path.join(dir, file)}`);
  }
  return dir;
}

// `<anything>/scripts/vendor/<file>` and `<anything>/scripts/tests/helpers/push-result-bundles.js`, in the plugin or a copy of it.
// Tails are compared as text (key() would resolve them against the current drive).
const tail = (...parts) => {
  const text = path.join(path.sep, ...parts);
  return process.platform === 'win32' ? text.toLowerCase() : text;
};
const VENDOR_TAIL = tail('scripts', 'vendor');
const SIDE_BY_SIDE_TAIL = tail('scripts', 'tests', 'helpers', path.basename(SIDE_BY_SIDE[0]));
const inVendorFolder = (file) => key(path.dirname(file)).endsWith(VENDOR_TAIL);

function install() {
  const dir = trialFolder();
  const trialFiles = new Map(FILES.map((file) => [file, path.join(dir, file)]));
  const served = new Map(FILES.map((file) => [key(path.join(VENDOR, file)), trialFiles.get(file)]));
  const readFileSync = fs.readFileSync;

  // A copy's file is served when its bytes are today's vendored file's. Remembered per path, size and mtime, so a test that plants
  // a changed file at a path the lane has already answered for is seen afresh.
  const todayBytes = new Map();
  const copies = new Map();
  const servedFile = (file) => {
    const k = key(file);
    if (served.has(k)) return served.get(k);
    const base = path.basename(file);
    if (!trialFiles.has(base) || !inVendorFolder(file)) return undefined;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return undefined;
    }
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const known = copies.get(k);
    if (known && known.stamp === stamp) return known.trial;
    if (!todayBytes.has(base)) todayBytes.set(base, readFileSync(path.join(VENDOR, base)));
    const today = todayBytes.get(base);
    const trial = stat.size === today.length && readFileSync(file).equals(today) ? trialFiles.get(base) : undefined;
    copies.set(k, { stamp, trial });
    return trial;
  };

  const sideBySide = new Set(SIDE_BY_SIDE.map(key));
  const keepsToday = (parent) => {
    const from = parent && parent.filename;
    return !!from && (sideBySide.has(key(from)) || key(from).endsWith(SIDE_BY_SIDE_TAIL) || inVendorFolder(from));
  };

  const resolve = Module._resolveFilename;
  Module._resolveFilename = function resolveInLane(request, parent, ...rest) {
    const resolved = resolve.call(this, request, parent, ...rest);
    if (keepsToday(parent)) return resolved;
    return servedFile(resolved) || resolved;
  };

  // The module loader reads a file's source with this same function, so a require of today's file that is kept today's (above)
  // must read today's bytes: a read made by the loader itself is passed through. Every require the lane redirects already names
  // the trial file, so passing the loader through changes nothing for those.
  fs.readFileSync = function readInLane(file, ...rest) {
    const trial = typeof file === 'string' || file instanceof URL ? servedFile(file instanceof URL ? require('node:url').fileURLToPath(file) : file) : undefined;
    if (!trial || readByLoader()) return readFileSync.call(this, file, ...rest);
    return readFileSync.call(this, trial, ...rest);
  };

  // Forward slashes: NODE_OPTIONS reads a backslash as an escape.
  const option = `--require ${JSON.stringify(__filename.replace(/\\/g, '/'))}`;
  const withLane = (env) => {
    const out = { ...env };
    // Windows environment names are case-insensitive, and a copied environment may spell one differently; elsewhere `node_options`
    // is another variable, which the child would not read as NODE_OPTIONS.
    const sameName = process.platform === 'win32' ? (k, name) => k.toUpperCase() === name : (k, name) => k === name;
    const named = (name) => Object.keys(out).find((k) => sameName(k, name)) || name;
    const options = named('NODE_OPTIONS');
    if (!(out[options] || '').includes(option)) out[options] = `${out[options] || ''} ${option}`.trim();
    // Added only when the environment does not name it: one that sets it, even to nothing, keeps its own (the lane's own test
    // starts processes without a usable trial folder on purpose, to see the lane refuse).
    if (!(named(TRIAL_ENV) in out)) out[TRIAL_ENV] = dir;
    return out;
  };
  Object.assign(process.env, withLane({ NODE_OPTIONS: process.env.NODE_OPTIONS, [TRIAL_ENV]: dir }));

  // Every child_process function that takes an options object takes it after the command (and its argument array, when given),
  // so the first plain object among the arguments is the options. Only one that names an `env` is changed, and on a copy: an
  // environment the caller keeps (to assert on, or reuse) is never written to. Without `env` the child inherits process.env,
  // which carries the lane already.
  const childProcess = require('node:child_process');
  const { promisify } = require('node:util');
  const laneArgs = (args) => {
    const at = args.findIndex((arg, i) => i > 0 && arg && typeof arg === 'object' && !Array.isArray(arg));
    if (at > 0 && args[at].env && typeof args[at].env === 'object') args[at] = { ...args[at], env: withLane(args[at].env) };
    return args;
  };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const original = childProcess[name];
    const inLane = function inLane(...args) {
      return original.apply(this, laneArgs(args));
    };
    // exec and execFile carry their own promisified form ({ stdout, stderr }), which util.promisify finds by this symbol; a
    // wrapper without it would promisify to stdout alone.
    if (original[promisify.custom]) {
      const custom = original[promisify.custom];
      inLane[promisify.custom] = function inLanePromised(...args) {
        return custom.apply(this, laneArgs(args));
      };
    }
    childProcess[name] = inLane;
  }
}

// Whether the caller of readFileSync is Node's own module loader (its frames are `node:internal/modules/…`), read from the stack:
// the frame right below this file's own.
function readByLoader() {
  const frames = (new Error().stack || '').split('\n').slice(1).filter((line) => !line.includes(__filename));
  return /node:internal\/modules\//.test(frames[0] || '');
}

if (!globalThis[INSTALLED]) {
  install();
  globalThis[INSTALLED] = true;
}
