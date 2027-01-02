'use strict';
// A `node --require` preload that records every file-system MUTATION an entry script attempts, so a record can prove what the command
// line wrote (and that it wrote nothing else) instead of only what was left behind at its exit: a scratch folder made and removed again
// leaves no trace in the folder, and is still a write.
//
// Attempted, not succeeded: each call is logged BEFORE it runs, whatever it then answers. What counts as a mutation is every public
// `node:fs` entry that creates, changes or removes an entry or its bytes — the sync, callback and promise forms of: appendFile, chmod,
// chown, copyFile, cp, link, lchmod, lchown, lutimes, mkdir, mkdtemp, rename, rm, rmdir, symlink, truncate, unlink, utimes, writeFile;
// an `open` whose flags are not read-only, and createWriteStream; the descriptor writes (write, writev, ftruncate, fsync,
// fdatasync, fchmod, fchown, futimes) on a descriptor this process opened; and every mutator of a handle `fs.promises.open`
// answered (appendFile, chmod, chown, createWriteStream, datasync, sync, truncate, utimes, write, writeFile, writev), whatever it
// was opened for. Descriptors 0–2 are the process's streams, which
// the record keeps whole apart, so they are not logged here.
//
// When FS_EFFECTS_LOG names a file, the list is written there as the process exits: one line per call, `<op> <path>[ -> <path>]`,
// consecutive repeats collapsed to `<line> ×<n>`. A folder `mkdtemp` made is named by its order (`<mkdtemp1>`, …) in its own line's
// answer and in every later line, so a random suffix is not in the record. Paths are as the script gave them; the caller normalizes
// its own work folder. The log file itself, and the socket spy's (SOCKET_SPY_LOG, written at exit too), are not in the record.
//
// FS_EFFECTS_DETAIL=1 (the command-line differential, helpers/cli-differential.js) writes each call as an object instead, with what the
// line leaves out: { line, n?, mode?, flags?, data?, result }. `mode` is a permission argument (chmod, mkdir, open, writeFile) as octal
// text, `flags` an open flag (or copyFile's, rm's options), `data` the bytes a write handed over (base64: what was written, even to a file
// deleted before the run ended), and `result` how the call ended — `ok` or the error's code — as its throw, callback or promise reported
// it. Repeats are collapsed only when the whole object is the same. A write stream's bytes (createWriteStream, of `node:fs` or of a handle)
// are its entry's `data` too: what was handed to its write() and end(), in order, joined at exit — Node writes them to the descriptor
// from its own code, which is not logged, so the stream itself is spied on. Without the variable, the format above is unchanged.
const fs = require('node:fs');

// A THREAD of the process (the one that owns the Windows access helper's program) loads this file too, and is not recorded: it makes no file-system call of the command's, and the log is
// written once, by the process.
if (!require('node:worker_threads').isMainThread) return;

const log = process.env.FS_EFFECTS_LOG;
const detail = process.env.FS_EFFECTS_DETAIL === '1';
const ignored = new Set([log, process.env.SOCKET_SPY_LOG].filter(Boolean));
const writeLog = fs.writeFileSync;
const lines = [];
const temps = [];
// A descriptor by the path it was opened with, a read-only open included: a folder is opened so and then given its permissions, and the system hands a closed descriptor's number out again - a
// name kept from a file before it would be another file's, and which one depends on what was open at that moment.
const openedFds = new Map();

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
  return `${op} fd:${openedFds.has(fd) ? openedFds.get(fd) : '<not opened here>'}`;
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
// In detail mode a call is an entry of its own, settled when the call ends; consecutive equal entries are collapsed at exit.
const entries = [];
function record(line, info) {
  if (line === null || ignored.has(line.replace(/^\S+ /, '')) || fromNodeItself()) return null;
  if (!detail) { note(line); return null; }
  const entry = { line, ...(info || {}) };
  entries.push(entry);
  return entry;
}
const settle = (entry, error) => { if (entry) entry.result = error ? (error.code || 'error') : 'ok'; };
const octal = (mode) => (typeof mode === 'number' ? `0o${mode.toString(8)}` : typeof mode === 'string' ? `0o${mode}` : undefined);
const bytesOf = (data, encoding) => {
  if (typeof data === 'string') return Buffer.from(data, typeof encoding === 'string' ? encoding : 'utf8').toString('base64');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  if (data !== undefined && data !== null && typeof data !== 'function') return `<${typeof data === 'object' ? 'iterable' : typeof data}>`;
  return undefined;
};
const clean = (info) => Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined));
// What the line leaves out of a call, by operation: its permission bits, its flags and the bytes it hands over.
function infoOf(op, args) {
  const options = (at) => (args[at] !== null && typeof args[at] === 'object' && !ArrayBuffer.isView(args[at]) ? args[at] : {});
  switch (op) {
    case 'writeFile': case 'appendFile': {
      const o = typeof args[2] === 'string' ? { encoding: args[2] } : options(2);
      return clean({ data: bytesOf(args[1], o.encoding), mode: octal(o.mode), flags: o.flag });
    }
    case 'chmod': case 'lchmod': case 'fchmod': return clean({ mode: octal(args[1]) });
    case 'mkdir': return clean(typeof args[1] === 'number' || typeof args[1] === 'string' ? { mode: octal(args[1]) } : { mode: octal(options(1).mode), flags: options(1).recursive ? 'recursive' : undefined });
    case 'open': return clean({ flags: args[1] === undefined || typeof args[1] === 'function' ? undefined : String(args[1]), mode: typeof args[2] === 'function' ? undefined : octal(args[2]) });
    case 'stream': { const o = typeof args[1] === 'string' ? {} : options(1); return clean({ flags: o.flags, mode: octal(o.mode) }); }
    case 'copyFile': return clean({ flags: typeof args[2] === 'number' ? String(args[2]) : undefined });
    case 'rm': case 'rmdir': return clean({ flags: [options(1).recursive ? 'recursive' : '', options(1).force ? 'force' : ''].filter(Boolean).join(',') || undefined });
    case 'truncate': case 'ftruncate': return clean({ flags: typeof args[1] === 'number' ? String(args[1]) : undefined });
    case 'write': {
      if (typeof args[1] === 'string') return clean({ data: bytesOf(args[1], typeof args[3] === 'string' ? args[3] : undefined) });
      if (!ArrayBuffer.isView(args[1])) return {};
      const view = Buffer.from(args[1].buffer, args[1].byteOffset, args[1].byteLength);
      const o = options(2);
      const offset = typeof args[2] === 'number' ? args[2] : o.offset || 0;
      const length = typeof args[3] === 'number' ? args[3] : o.length === undefined ? view.length - offset : o.length;
      return clean({ data: view.subarray(offset, offset + length).toString('base64') });
    }
    case 'writev': return clean({ data: Array.isArray(args[1]) ? Buffer.concat(args[1].map((b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength))).toString('base64') : undefined });
    case 'symlink': return clean({ flags: typeof args[2] === 'string' ? args[2] : undefined });
    default: return {};
  }
}
// A call ends by throwing (sync), through its callback (the last argument of a callback form) or by its promise; each is reported
// as it was — the wrapper hands back the same answer, rethrows the same error, and its promise rejects whenever the original does.
function settled(entry, args, callbackForm, call) {
  if (entry && callbackForm && typeof args[args.length - 1] === 'function') {
    const callback = args[args.length - 1];
    args[args.length - 1] = function settledCallback(error, ...rest) { settle(entry, error); return callback.call(this, error, ...rest); };
  }
  let answer;
  try { answer = call(args); } catch (error) { settle(entry, error); throw error; }
  if (entry && !callbackForm && answer && typeof answer.then === 'function') {
    return answer.then((value) => { settle(entry, null); return value; }, (error) => { settle(entry, error); throw error; });
  }
  if (entry && !callbackForm) settle(entry, null);
  return answer;
}

// The bytes handed to a write stream, joined at exit into its entry's `data`. A chunk is a Buffer/typed array, or a string in the
// encoding given with it, else in the stream's default encoding (`setDefaultEncoding`, held in `_writableState.defaultEncoding`).
const streamed = [];
function captureStream(entry, stream) {
  if (!entry || !stream || typeof stream.write !== 'function') return stream;
  const chunks = [];
  streamed.push({ entry, chunks });
  const add = (chunk, encoding) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function') return;
    const as = typeof encoding === 'string' ? encoding : (stream._writableState && stream._writableState.defaultEncoding) || 'utf8';
    if (typeof chunk === 'string') chunks.push(Buffer.from(chunk, as));
    // Copied now: a stream holds the caller's buffer until it is written, and a caller may reuse or clear it once the write's callback
    // ran; what was written is what the buffer held at write() / end(), not at exit.
    else if (ArrayBuffer.isView(chunk)) chunks.push(Buffer.from(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
    else chunks.push(Buffer.from(`<${typeof chunk}>`));
  };
  const write = stream.write;
  stream.write = function spiedWrite(chunk, encoding, ...rest) { add(chunk, encoding); return write.call(this, chunk, encoding, ...rest); };
  const end = stream.end;
  stream.end = function spiedEnd(chunk, encoding, ...rest) { add(chunk, encoding); return end.call(this, chunk, encoding, ...rest); };
  return stream;
}

function wrap(target, name, lineOf, after, op) {
  const original = target[name];
  if (typeof original !== 'function') return;
  // createWriteStream answers a stream, not through a callback; every other fs entry not named …Sync takes one.
  const callbackForm = target === fs && !name.endsWith('Sync') && name !== 'createWriteStream';
  target[name] = function spied(...args) {
    const entry = record(lineOf(args), detail && op ? infoOf(op, args) : null);
    const answer = settled(entry, args, callbackForm, (a) => original.apply(this, a));
    return after ? after(args, answer, entry) : answer;
  };
}

for (const op of PATH_OPS) {
  wrap(fs, op, (args) => pathLine(op, args), null, op);
  wrap(fs, `${op}Sync`, (args) => pathLine(op, args), null, op);
  wrap(fs.promises, op, (args) => pathLine(op, args), null, op);
}
for (const op of FD_OPS) {
  wrap(fs, op, (args) => fdLine(op, args[0]), null, op);
  wrap(fs, `${op}Sync`, (args) => fdLine(op, args[0]), null, op);
}
// mkdtemp: the folder it made is named by its order from then on.
// In detail mode the folders' own names are listed too (`mkdtemp` at exit), so the recorder can rename them wherever else they appear.
const made = [];
const named = (dir) => {
  if (typeof dir === 'string') {
    temps.push(dir);
    if (detail) { made.push(dir); entries.push({ line: `  = <mkdtemp${temps.length}>`, result: 'ok' }); } else note(`  = <mkdtemp${temps.length}>`);
  }
  return dir;
};
wrap(fs, 'mkdtempSync', (args) => `mkdtemp ${text(args[0])}`, (args, dir) => named(dir), 'mkdtemp');
wrap(fs.promises, 'mkdtemp', (args) => `mkdtemp ${text(args[0])}`, (args, answer) => answer.then(named), 'mkdtemp');
const mkdtemp = fs.mkdtemp;
fs.mkdtemp = function spiedMkdtemp(prefix, ...rest) {
  const entry = record(`mkdtemp ${text(prefix)}`, detail ? {} : null);
  const callback = rest.pop();
  return mkdtemp.call(this, prefix, ...rest, (error, dir) => { settle(entry, error); if (!error) named(dir); callback(error, dir); });
};
// open: only a writable one is a mutation; its descriptor is then known by its path.
wrap(fs, 'openSync', (args) => (isWritable(args[1]) ? `open ${text(args[0])} ${args[1]}` : null), (args, fd) => {
  openedFds.set(fd, text(args[0]));
  return fd;
}, 'open');
const open = fs.open;
fs.open = function spiedOpen(file, ...rest) {
  const flags = typeof rest[0] === 'function' ? undefined : rest[0];
  const entry = isWritable(flags) ? record(`open ${text(file)} ${flags}`, detail ? infoOf('open', [file, ...rest]) : null) : null;
  const callback = rest.pop();
  return open.call(this, file, ...rest, (error, fd) => { settle(entry, error); if (!error) openedFds.set(fd, text(file)); callback(error, fd); });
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
      // A handle's own methods take what the descriptor forms take after the descriptor: (data, …) for write and writeFile, (mode) for chmod.
      const as = op === 'chmod' ? 'fchmod' : op === 'truncate' ? 'ftruncate' : op;
      const entry = record(`handle.${op} ${handlePaths.has(this) ? handlePaths.get(this) : '<not opened here>'}`, detail ? infoOf(as, [this, ...args]) : null);
      const answer = settled(entry, args, false, (a) => spied.apply(this, a));
      return op === 'createWriteStream' ? captureStream(entry, answer) : answer;
    };
  }
}

wrap(fs.promises, 'open', (args) => (isWritable(args[1]) ? `open ${text(args[0])} ${args[1]}` : null), (args, answer) => answer.then((handle) => {
  handlePaths.set(handle, text(args[0]));
  spyOnHandles(handle);
  return handle;
}), 'open');
wrap(fs, 'createWriteStream', (args) => `createWriteStream ${text(args[0])}`, (args, stream, entry) => captureStream(entry, stream), 'stream');

if (log && detail) {
  process.on('exit', () => {
    for (const { entry, chunks } of streamed) if (chunks.length > 0) entry.data = Buffer.concat(chunks).toString('base64');
    const out = [];
    for (const entry of entries) {
      const last = out[out.length - 1];
      const { n, ...lastEntry } = last || {};
      if (last && JSON.stringify(lastEntry) === JSON.stringify(entry)) last.n = (n || 1) + 1;
      else out.push({ ...entry });
    }
    writeLog(log, JSON.stringify({ calls: out, mkdtemp: made }));
  });
} else if (log) {
  process.on('exit', () => { writeLog(log, JSON.stringify(lines.map(({ line, n }) => (n > 1 ? `${line} ×${n}` : line)))); });
}
