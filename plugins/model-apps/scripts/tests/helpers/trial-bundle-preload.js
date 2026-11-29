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
//     gives its child an environment of its own, without NODE_OPTIONS, takes that child out of the lane.
// Two loads keep today's bundle on purpose: helpers/push-result-bundles.js compares today's bundle with the trial one side by side,
// so its `today()` must stay today's, and a module inside the vendor folder (today's adapters requiring today's core) resolves as it
// would without the lane.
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

function install() {
  const dir = trialFolder();
  const served = new Map(FILES.map((file) => [key(path.join(VENDOR, file)), path.join(dir, file)]));
  const sideBySide = new Set(SIDE_BY_SIDE.map(key));
  const keepsToday = (parent) => {
    const from = parent && parent.filename;
    return !!from && (sideBySide.has(key(from)) || key(path.dirname(from)) === key(VENDOR));
  };

  const resolve = Module._resolveFilename;
  Module._resolveFilename = function resolveInLane(request, parent, ...rest) {
    const resolved = resolve.call(this, request, parent, ...rest);
    const trial = served.get(key(resolved));
    return trial && !keepsToday(parent) ? trial : resolved;
  };

  // The module loader reads a file's source with this same function, so a require of today's file that is kept today's (above)
  // must read today's bytes: a read made by the loader itself is passed through. Every require the lane redirects already names
  // the trial file, so passing the loader through changes nothing for those.
  const readFileSync = fs.readFileSync;
  fs.readFileSync = function readInLane(file, ...rest) {
    const trial = typeof file === 'string' || file instanceof URL ? served.get(key(file instanceof URL ? require('node:url').fileURLToPath(file) : file)) : undefined;
    if (!trial || readByLoader()) return readFileSync.call(this, file, ...rest);
    return readFileSync.call(this, trial, ...rest);
  };

  // Forward slashes: NODE_OPTIONS reads a backslash as an escape.
  const option = `--require ${JSON.stringify(__filename.replace(/\\/g, '/'))}`;
  if (!(process.env.NODE_OPTIONS || '').includes(option)) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} ${option}`.trim();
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
