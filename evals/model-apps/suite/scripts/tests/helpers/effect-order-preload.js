'use strict';
// A `node --require` preload that records the ORDER of what an entry script does that a maker or the service can see: each request
// it hands the Dataverse transport (counted by helpers/write-request-recorder-preload.js, which this loads first and which loads the
// case's own fake inside it), each file it writes, renames or removes, and each stretch of stdout or stderr. The goldens already pin
// WHAT is printed, written and sent; this pins WHEN, relative to the requests — so loading a module later (at its point of use
// rather than at start-up) cannot move an effect before or after a request without a test failing.
//
//   WRITE_PIN_INNER_PRELOAD   the case's own fake preload, as for the request recorder
//   EFFECT_ORDER_LOG          the file the events are written to, as JSON, when the process exits
//
// An event is [requestsSoFar, kind, detail]: kind is 'out' or 'err' (a run of writes to that stream between two other events is one
// event), or the file operation ('write', 'append', 'rename', 'copy', 'remove', 'mkdir', 'stream') with the path relative to the
// working folder. A name's temporary parts are masked, because they carry a hash, a process id, a clock or random characters: any
// alphanumeric run with a digit in it becomes `#`, and in a `.tmp` name (an atomic write's staging file) everything after the first
// such run is `*`. Anything in the run's own temp folder (TMP points at `tmp/` under it) is recorded as just `tmp`: what the scripts
// keep there (a lease's owner file, a permission probe) is named at random throughout, and only WHEN they touch it is pinned: a
// stretch of operations there between two other events is one event, [requestsSoFar, 'tmp'], because which operations a stretch
// takes is the platform's (a private folder is locked down with icacls on Windows and chmod elsewhere; Node 20 and 22 implement fs.rmSync
// through calls of their own that newer Node does not make).
// A path outside the working folder (the per-user config folder, the system temp folder) is not recorded: what lands there, and when,
// depends on the machine rather than on the script. The working folder is compared by its real path, as is each path, because the
// folder a run is handed is not always the one the process reports: macOS reaches the system temp folder through a symbolic link
// (/var -> /private/var) and a Windows runner's TEMP is an 8.3 short name (C:\Users\RUNNER~1\...).
// The access lists a private folder's Windows lock-down saves beside the folder it locks (`access-list-<pid>-<n>.tmp`, and a probe
// file when the account it checks is not the one running) are not recorded: whether they are made depends on the platform and the
// account, not on when the script does it.
// A file operation made while another synchronous one runs (Node 20 and 22 implement fs.rmSync through fs.unlinkSync and fs.rmdirSync)
// is part of it, not an effect of its own, so only the outer call is recorded.
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const { log } = require('./write-request-recorder-preload.js');

const writeFileSync = fs.writeFileSync;
const realpath = fs.realpathSync.native;
const cwd = process.cwd();
const events = [];

// The real path of `abs`, which need not exist yet: its nearest existing folder's real path, with the rest of it appended.
function real(abs) {
  const rest = [];
  for (let dir = abs; ;) {
    try {
      return path.join(realpath(dir), ...rest);
    } catch {
      const up = path.dirname(dir);
      if (up === dir) return abs;
      rest.unshift(path.basename(dir));
      dir = up;
    }
  }
}
const root = real(cwd);

function where(p) {
  if (typeof p !== 'string' && !(p instanceof URL) && !Buffer.isBuffer(p)) return null;
  const abs = real(path.resolve(cwd, p instanceof URL ? fileURLToPath(p) : String(p)));
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const name = rel.split(path.sep).join('/');
  if (name === 'tmp' || name.startsWith('tmp/')) return 'tmp';
  if (/(^|\/)access-list-[^/]*\.tmp$/.test(name)) return null;
  // A random UUID group can be all letters (`…-aadf-…`), so a UUID is replaced whole before the digit-bearing runs.
  return name.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#-#-#-#-#').replace(/[A-Za-z0-9]*\d[A-Za-z0-9]*/g, '#').replace(/(^|\/)([^/#]*#)[^/]*\.tmp$/, '$1$2*.tmp');
}

function note(kind, detail) {
  const last = events[events.length - 1];
  if (detail === 'tmp') kind = 'tmp';
  if ((kind === 'out' || kind === 'err' || kind === 'tmp') && last && last[0] === log.length && last[1] === kind) return;
  events.push(detail === undefined || kind === 'tmp' ? [log.length, kind] : [log.length, kind, detail]);
}

let inside = 0;
function wrap(target, name, kind, argIndex = 0) {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function effectOrderWrapped(...args) {
    if (inside === 0) {
      const at = where(args[argIndex]);
      if (at !== null) note(kind, at);
    }
    inside += 1;
    try {
      return original.apply(this, args);
    } finally {
      inside -= 1;
    }
  };
}

for (const target of [fs, fs.promises]) {
  const sync = target === fs ? 'Sync' : '';
  for (const [base, kind] of [['writeFile', 'write'], ['appendFile', 'append'], ['rename', 'rename'], ['copyFile', 'copy'], ['unlink', 'remove'], ['rm', 'remove'], ['rmdir', 'remove'], ['mkdir', 'mkdir']]) {
    wrap(target, base + sync, kind);
    if (target === fs) wrap(target, base, kind);
  }
}
wrap(fs, 'createWriteStream', 'stream');

for (const [stream, kind] of [[process.stdout, 'out'], [process.stderr, 'err']]) {
  const real = stream.write;
  stream.write = function effectOrderWrite(...args) {
    note(kind);
    return real.apply(this, args);
  };
}

process.on('exit', () => {
  if (!process.env.EFFECT_ORDER_LOG) return;
  events.push([log.length, 'end']);
  writeFileSync(process.env.EFFECT_ORDER_LOG, JSON.stringify(events));
});
