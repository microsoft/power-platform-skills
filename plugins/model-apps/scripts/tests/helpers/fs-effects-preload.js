'use strict';
// A `node --require` preload that records every file-system MUTATION an entry script attempts, so a record can prove what the command
// line wrote (and that it wrote nothing else) instead of only what was left behind at its exit: a scratch folder made and removed again
// leaves no trace in the folder, and is still a write.
//
// Attempted, not succeeded: each call is logged BEFORE it runs, whatever it then answers. What counts as a mutation is every public
// `node:fs` entry that creates, changes or removes an entry or its bytes — the sync, callback and promise forms of: appendFile, chmod,
// chown, copyFile, cp, link, lchmod, lchown, lutimes, mkdir, mkdtemp, rename, rm, rmdir, symlink, truncate, unlink, utimes, writeFile;
// an `open` whose flags are not read-only, and createWriteStream; the descriptor writes (write, writev, ftruncate, fsync,
// fdatasync, fchmod, fchown, futimes) on a descriptor this process opened writable; and every mutator of a handle `fs.promises.open`
// answered (appendFile, chmod, chown, createWriteStream, datasync, sync, truncate, utimes, write, writeFile, writev), whatever it
// was opened for. Descriptors 0–2 are the process's streams, which
// the record keeps whole apart, so they are not logged here.
//
// When FS_EFFECTS_LOG names a file, the list is written there as the process exits: one line per call, `<op> <path>[ -> <path>]`,
// consecutive repeats collapsed to `<line> ×<n>`. A folder `mkdtemp` made is named by its order (`<mkdtemp1>`, …) in its own line's
// answer and in every later line, so a random suffix is not in the record. Paths are as the script gave them; the caller normalizes
// its own work folder. The log file itself, and the socket spy's (SOCKET_SPY_LOG, written at exit too), are not in the record.
const fs = require('node:fs');

const log = process.env.FS_EFFECTS_LOG;
const ignored = new Set([log, process.env.SOCKET_SPY_LOG].filter(Boolean));
const writeLog = fs.writeFileSync;
const lines = [];
const temps = [];
const writableFds = new Map();

const text = (p) => {
  // A handle handed to a path entry (`fs.promises.writeFile(handle, …)`) is named by the path it was opened with.
  if (p !== null && typeof p === 'object' && handlePaths.has(p)) return `handle:${handlePaths.get(p)}`;
  let out = p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString('utf8') : String(p);
  for (const [i, made] of temps.entries()) out = out.split(made).join(`<mkdtemp${i + 1}>`);
  return out;
};
function note(line) {
  const last = lines[lines.length - 1];
  if (last && last.line === line) last.n += 1;
  else lines.push({ line, n: 1 });
}
const isWritable = (flags) => {
  if (flags === undefined || flags === null) return false;
  if (typeof flags === 'number') return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)) !== 0;
  return !/^(r|rs|sr)$/.test(String(flags));
};

const PATH_OPS = ['appendFile', 'chmod', 'chown', 'copyFile', 'cp', 'link', 'lchmod', 'lchown', 'lutimes', 'mkdir', 'rename', 'rm', 'rmdir', 'symlink', 'truncate', 'unlink', 'utimes', 'writeFile'];
const TWO_PATHS = new Set(['copyFile', 'cp', 'link', 'rename', 'symlink']);
const FD_OPS = ['write', 'writev', 'ftruncate', 'fsync', 'fdatasync', 'fchmod', 'fchown', 'futimes'];

function pathLine(op, args) {
  if (op === 'appendFile' || op === 'writeFile' || op === 'truncate') {
    if (typeof args[0] === 'number') return fdLine(op, args[0]);
  }
  if (TWO_PATHS.has(op)) return `${op} ${text(args[0])} -> ${text(args[1])}`;
  return `${op} ${text(args[0])}`;
}
function fdLine(op, fd) {
  if (typeof fd === 'number' && fd <= 2) return null;
  return `${op} fd:${writableFds.has(fd) ? writableFds.get(fd) : '<not opened writable here>'}`;
}
// A call Node's own fs implementation makes is part of the public call already logged, so it is not logged again. Node 20 and 22
// implement rm (and cp) in JavaScript over the public entries (lib/internal/fs/rimraf.js), loaded on its first use — after this
// preload wrapped them — so without this one `rm <mkdtemp1>` would also be logged as each unlink and rmdir it made, under the
// namespaced `//?/` path (`rmdir //?/<mkdtemp1>`). Node 24 removes in C++, where no such call is seen. The caller is the first
// frame outside this file, e.g. `    at rimrafSync (node:internal/fs/rimraf:213:7)` or `    at node:internal/fs/rimraf:121:5`.
function fromNodeItself() {
  const held = {};
  Error.captureStackTrace(held, fromNodeItself);
  const caller = held.stack.split('\n').slice(1).find((frame) => !frame.includes(__filename));
  return caller !== undefined && /^\s*at (?:.*\()?node:internal\//.test(caller);
}
const record = (line) => { if (line !== null && !ignored.has(line.replace(/^\S+ /, '')) && !fromNodeItself()) note(line); };

function wrap(target, name, lineOf, after) {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function spied(...args) {
    record(lineOf(args));
    const answer = original.apply(this, args);
    return after ? after(args, answer) : answer;
  };
}

for (const op of PATH_OPS) {
  wrap(fs, op, (args) => pathLine(op, args));
  wrap(fs, `${op}Sync`, (args) => pathLine(op, args));
  wrap(fs.promises, op, (args) => pathLine(op, args));
}
for (const op of FD_OPS) {
  wrap(fs, op, (args) => fdLine(op, args[0]));
  wrap(fs, `${op}Sync`, (args) => fdLine(op, args[0]));
}
// mkdtemp: the folder it made is named by its order from then on.
const named = (made) => { if (typeof made === 'string') { temps.push(made); note(`  = <mkdtemp${temps.length}>`); } return made; };
wrap(fs, 'mkdtempSync', (args) => `mkdtemp ${text(args[0])}`, (args, made) => named(made));
wrap(fs.promises, 'mkdtemp', (args) => `mkdtemp ${text(args[0])}`, (args, answer) => answer.then(named));
const mkdtemp = fs.mkdtemp;
fs.mkdtemp = function spiedMkdtemp(prefix, ...rest) {
  record(`mkdtemp ${text(prefix)}`);
  const callback = rest.pop();
  return mkdtemp.call(this, prefix, ...rest, (error, made) => { if (!error) named(made); callback(error, made); });
};
// open: only a writable one is a mutation; its descriptor is then known by its path.
wrap(fs, 'openSync', (args) => (isWritable(args[1]) ? `open ${text(args[0])} ${args[1]}` : null), (args, fd) => {
  if (isWritable(args[1])) writableFds.set(fd, text(args[0]));
  return fd;
});
const open = fs.open;
fs.open = function spiedOpen(file, ...rest) {
  const flags = typeof rest[0] === 'function' ? undefined : rest[0];
  if (isWritable(flags)) record(`open ${text(file)} ${flags}`);
  const callback = rest.pop();
  return open.call(this, file, ...rest, (error, fd) => { if (!error && isWritable(flags)) writableFds.set(fd, text(file)); callback(error, fd); });
};
// The handle `fs.promises.open` answers has mutators of its own, which reach the file through its descriptor and none of the
// entries above. Each is logged whatever the handle was opened for: a chmod with the mode the file already has, on a handle opened
// read-only, leaves no trace in the folder and is still an attempt to change it. FileHandle is not exported by `node:fs`, so its
// prototype is reached through the first handle this process opens, and wrapped then, before that handle is handed to its caller.
const HANDLE_OPS = ['appendFile', 'chmod', 'chown', 'createWriteStream', 'datasync', 'sync', 'truncate', 'utimes', 'write', 'writeFile', 'writev'];
const handlePaths = new WeakMap();
let handlesSpied = false;
function spyOnHandles(handle) {
  if (handlesSpied) return;
  handlesSpied = true;
  const proto = Object.getPrototypeOf(handle);
  for (const op of HANDLE_OPS) {
    const spied = proto[op];
    if (typeof spied !== 'function') continue;
    proto[op] = function handleSpied(...args) {
      record(`handle.${op} ${handlePaths.has(this) ? handlePaths.get(this) : '<not opened here>'}`);
      return spied.apply(this, args);
    };
  }
}

wrap(fs.promises, 'open', (args) => (isWritable(args[1]) ? `open ${text(args[0])} ${args[1]}` : null), (args, answer) => answer.then((handle) => {
  handlePaths.set(handle, text(args[0]));
  spyOnHandles(handle);
  return handle;
}));
wrap(fs, 'createWriteStream', (args) => `createWriteStream ${text(args[0])}`);

if (log) {
  process.on('exit', () => { writeLog(log, JSON.stringify(lines.map(({ line, n }) => (n > 1 ? `${line} ×${n}` : line)))); });
}
