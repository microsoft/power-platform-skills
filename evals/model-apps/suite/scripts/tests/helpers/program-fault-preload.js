'use strict';
// A `node --require` preload that makes named PROGRAMS FAIL in the process it is loaded into — the process is otherwise the real command line — so that what the command line does and says when a
// system program refuses can be recorded (helpers/cli-differential.js: a scenario's `programFaults`). It changes nothing else: a call that no fault names is made as it is.
//
// PROGRAM_FAULTS is a JSON list; a start of a program is answered by the FIRST fault that names it:
//   { "program": "icacls.exe",                       the file name of the program started, in any case
//     "target":  "[\\\\/]\\.data-fix[\\\\/][^\\\\/]+$",   optional: a pattern its FIRST argument must match (the folder or file the call is about)
//     "arg":     "/grant:r",                         optional: an argument the call must carry
//     "without": "/save",                            optional: an argument the call must NOT carry
//     "script":  "\\[Console\\]::In\\.ReadLine",       optional: a pattern one of its arguments must match (the script Windows PowerShell is started with)
//     "status":  5                                   the program "ran" and exited with this status, having written nothing — or
//     "missing": "ENOENT" }                          the program could not be started: the error a start answers for a file that is not there
// TWO KINDS OF START. A synchronous one (child_process.spawnSync, which is how scripts/host/process-runner.js starts `whoami`, `cacls` and `icacls`) is answered as spawnSync itself would
// answer (https://nodejs.org/api/child_process.html#child_processspawnsynccommand-args-options): `status` and empty output, or `error` with its `code`. One that is not (child_process.spawn:
// the one Windows PowerShell a process keeps, started from a thread of its own — this file is loaded into that thread too) can only be `missing`: the start throws that error, which is what
// its caller takes for a program that could not be started. Either way the program is NOT started, so a faulted call changes nothing on the machine.
// It must be loaded BEFORE the recorder's preload (cli-differential-preload.js), which lists every program started and how it ended: the recorder then wraps this, and lists the faulted call too.
const childProcess = require('node:child_process');
const path = require('node:path');

const faults = JSON.parse(process.env.PROGRAM_FAULTS || '[]');
const names = (fault, file, args) => {
  if (path.win32.basename(String(file)).toLowerCase() !== String(fault.program).toLowerCase()) return false;
  if (fault.target !== undefined && !new RegExp(fault.target).test(String(args[0] === undefined ? '' : args[0]))) return false;
  if (fault.arg !== undefined && !args.includes(fault.arg)) return false;
  if (fault.without !== undefined && args.includes(fault.without)) return false;
  return fault.script === undefined || args.some((arg) => new RegExp(fault.script).test(String(arg)));
};

if (faults.length) {
  const real = childProcess.spawnSync;
  childProcess.spawnSync = function spawnSync(file, givenArgs, givenOptions) {
    const args = Array.isArray(givenArgs) ? givenArgs : [];
    const options = (Array.isArray(givenArgs) ? givenOptions : givenArgs) || {};
    const fault = faults.find((candidate) => names(candidate, file, args));
    if (!fault) return real.apply(this, arguments);
    const text = options.encoding && options.encoding !== 'buffer';
    const empty = text ? '' : Buffer.alloc(0);
    if (fault.missing) {
      const error = Object.assign(new Error(`spawnSync ${file} ${fault.missing}`), { errno: -4058, code: fault.missing, syscall: `spawnSync ${file}`, path: file, spawnargs: args });
      return { error, status: null, signal: null, output: null, pid: 0, stdout: null, stderr: null };
    }
    return { status: fault.status, signal: null, output: [null, empty, empty], pid: 0, stdout: empty, stderr: empty };
  };
  // A start that is not synchronous goes through ChildProcess.prototype.spawn, whose options hold the program's file and its arguments — the first of them the program itself.
  const realSpawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function spawn(options) {
    const file = options && options.file;
    const fault = file && faults.find((candidate) => candidate.missing && names(candidate, file, (options.args || []).slice(1)));
    if (!fault) return realSpawn.apply(this, arguments);
    const error = Object.assign(new Error(`spawn ${file} ${fault.missing}`), { errno: -4058, code: fault.missing, syscall: `spawn ${file}`, path: file, spawnargs: (options.args || []).slice(1) });
    // Said the way a child says how it ended — the recorder, which wraps this, lists it — and then thrown: nothing was started. (Nobody listens to the child yet, so the event itself throws.)
    try { this.emit('error', error); } catch { /* thrown below */ }
    throw error;
  };
}
