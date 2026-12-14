'use strict';
// A `node --require` preload, loaded FIRST, for comparing two builds of scripts/data-fix.js run on identical folders and identical
// fakes (tests/data-fix-batch-journal-parity.test.js): what is left to chance is fixed, and what the process loads and looks at is traced.
//
//   - the clock stands still at PARITY_CLOCK_AT (an ISO instant): a time written or printed is the same in both builds' runs;
//   - every random draw answers a counter's value (see below): an id drawn (a plan's, a revert plan's, a change set's boundary) is the
//     same in both, as long as both draw the same number of ids in the same order - a draw more or less is a difference; Math.random
//     and a temporary folder's name are a counter's too;
//   - PARITY_TRACE (optional) names a file the process's trace is written to as it exits, as JSON:
//       { modules: [every module it loaded, in load order], probes: [[fs call, path], ...in call order] }
//     with each path made relative to the build's plugin folder (`<plugin>`), the run's app folder (PARITY_APP, `<app>`) and this
//     folder (`<helpers>`), so the two builds' traces compare. A probe is every call of fs that asks about or reads a path: a module the
//     build loads, or a look at the disk it makes, one more or one less, is a different trace.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const at = Date.parse(process.env.PARITY_CLOCK_AT);
if (!Number.isFinite(at)) throw new Error(`data-fix-parity-preload: PARITY_CLOCK_AT is not an instant: ${process.env.PARITY_CLOCK_AT}`);
const RealDate = Date;
function StillDate(...args) {
  if (!new.target) return new RealDate(at).toString();
  return Reflect.construct(RealDate, args.length ? args : [at], new.target);
}
StillDate.prototype = RealDate.prototype;
StillDate.now = () => at;
StillDate.parse = RealDate.parse;
StillDate.UTC = RealDate.UTC;
Object.setPrototypeOf(StillDate, RealDate);
globalThis.Date = StillDate;

// Every random draw is a counter's: an id (Node's or Web Crypto's randomUUID), random bytes (randomBytes, randomFillSync, Web Crypto's
// getRandomValues - a bundled uuid library makes its ids of those), each the n-th draw's own, the same in both builds as long as both
// draw in the same order - a draw more or less is a difference.
let drawn = 0;
const nextId = () => `00000000-0000-4000-8000-${(drawn += 1).toString(16).padStart(12, '0')}`;
const fill = (view) => {
  const bytes = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  drawn += 1;
  for (let filled = 0, block = 0; filled < bytes.length; block += 1) filled += crypto.createHash('sha256').update(`parity:${drawn}:${block}`).digest().copy(bytes, filled);
  return view;
};
crypto.randomUUID = nextId;
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = function randomBytes(size, callback) {
  if (!Number.isSafeInteger(size) || size < 0 || size > 0x7fffffff) return realRandomBytes.call(crypto, size, callback);
  const bytes = fill(Buffer.alloc(size));
  if (typeof callback !== 'function') return bytes;
  process.nextTick(callback, null, bytes);
  return undefined;
};
crypto.randomFillSync = (view) => fill(view);
const webProto = globalThis.crypto && Object.getPrototypeOf(globalThis.crypto);
if (webProto) {
  webProto.randomUUID = nextId;
  webProto.getRandomValues = (view) => fill(view);
}
// Math.random (a temporary file's name) from a fixed seed (mulberry32), and a temporary folder's six characters from a counter.
let seed = 0x9e3779b9;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let folders = 0;
const nextFolder = (prefix) => `${prefix}${(folders += 1).toString(36).padStart(6, '0')}`;
fs.mkdtempSync = (prefix) => {
  const dir = nextFolder(prefix);
  fs.mkdirSync(dir);
  return dir;
};
const realMkdtemp = fs.promises.mkdtemp;
fs.promises.mkdtemp = async (prefix, ...rest) => {
  if (typeof prefix !== 'string') return realMkdtemp(prefix, ...rest);
  const dir = nextFolder(prefix);
  await fs.promises.mkdir(dir);
  return dir;
};
fs.mkdtemp = (prefix, ...rest) => {
  const callback = rest.pop();
  fs.promises.mkdtemp(prefix).then((dir) => callback(null, dir), callback);
};

const traceFile = process.env.PARITY_TRACE;
if (traceFile) {
  const slash = (p) => String(p).replace(/\\/g, '/');
  const roots = [
    [process.env.FAKE_DATA_FIX_PLUGIN || require('./plugin-root.js').PLUGIN_ROOT, '<plugin>'],
    [process.env.PARITY_APP, '<app>'],
    [require('node:os').tmpdir(), '<tmp>'],
    [__dirname, '<helpers>'],
  ].filter(([root]) => root).map(([root, name]) => [slash(path.resolve(root)), name]);
  const pid = new RegExp(`(?<![0-9])${process.pid}(?![0-9])`, 'g');
  const relative = (p) => {
    let text = slash(p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : p);
    for (const [root, name] of roots) {
      if (text.toLowerCase().startsWith(root.toLowerCase())) text = name + text.slice(root.length);
    }
    // A name the process makes of its own id (a hold file's, `.hold-<n>-<pid>-<n>`) is the same name in another process.
    return text.replace(pid, '<pid>');
  };
  const probes = [];
  // A descriptor (a number) is not a path: a read through one is the open before it, already traced.
  const wrap = (owner, name, label) => {
    const real = owner[name];
    if (typeof real !== 'function') return;
    owner[name] = function traced(target, ...rest) {
      if (typeof target !== 'number') probes.push([label, relative(target)]);
      return real.call(this, target, ...rest);
    };
    for (const key of Object.keys(real)) owner[name][key] = real[key];
  };
  for (const name of ['existsSync', 'statSync', 'lstatSync', 'readdirSync', 'accessSync', 'readFileSync', 'openSync', 'opendirSync', 'realpathSync', 'readlinkSync']) wrap(fs, name, name);
  for (const name of ['exists', 'stat', 'lstat', 'readdir', 'access', 'readFile', 'open', 'opendir', 'realpath', 'readlink']) wrap(fs, name, name);
  for (const name of ['stat', 'lstat', 'readdir', 'access', 'readFile', 'open', 'opendir', 'realpath', 'readlink']) wrap(fs.promises, name, `promises.${name}`);
  process.on('exit', () => {
    // What the preloads themselves looked at is not the build's: the trace starts where the entry script is first looked at.
    const entry = relative(path.resolve(process.argv[1]));
    const start = probes.findIndex(([, p]) => p === entry);
    fs.writeFileSync(traceFile, JSON.stringify({ modules: Object.keys(require.cache).map(relative), probes: probes.slice(Math.max(0, start)) }));
  });
}
