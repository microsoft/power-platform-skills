'use strict';
// The thread that owns the Windows PowerShell helper (host/windows-access-helper.js): it starts the program, passes each request line to it, and hands every line it prints back - one message a
// line - to the thread that asked, which is BLOCKED meanwhile and so could not read a pipe itself. Nothing is decided here: a line is passed on as it is.
//
// workerData: { port, signal, env, script, lineBytes, queued }
//   port     where requests arrive (a line of text each; null asks for the end) and where what happened goes: { pid } once the program is started, { line } for each line it prints,
//            { ended } - once, and last - when it could not be started, has exited, or was ASKED TO END here: that message acknowledges the request to end, made through the program's
//            handle; the program's exit itself is not waited for
//   signal   an Int32Array's buffer. [0] is set to 1, and its waiter woken, after every message - the asking thread sleeps on it (Atomics.wait) and then takes its messages. [1] counts the
//            messages handed over and not yet taken: this thread adds to it, the asking thread takes from it. [2] is set to 1 when the program printed more than its bounds: the asking
//            thread reads it there, at once - not behind the messages that are still waiting. [3] is set to 1 as this thread begins
//   env      the environment the lookup reads the Windows folder from
//   script   what the program is given to run: the helper's loop over its standard input
// WHAT THE PROGRAM PRINTS IS BOUNDED HERE, BEFORE IT IS KEPT OR HANDED OVER. A line may be `lineBytes` long: a chunk that would make the line being read longer is not added to it. And
// `queued` messages may wait for the asking thread: one more is not handed over. Past either, the program is ENDED - through its own handle, which this thread holds - and the one last
// message says so. The asking thread then has no answer, and whoever asked refuses.
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread, workerData } = require('node:worker_threads');
const { spawnProcess, envValue } = require('./process-runner.js');
const { configRoot } = require('./config-root.js'); // here, and not in the command's own thread: most commands never start the program

// WHAT THE PROGRAM LEAVES WHEN IT IS ENDED AS IT STARTS. Windows PowerShell writes two files into its temporary folder at every start, to see whether the machine's policy lets scripts run, and removes them
// some milliseconds later:
//   __PSScriptPolicyTest_3gooxfhb.cvu.ps1
//   __PSScriptPolicyTest_gnbvcywm.aha.psm1
// Node ends the programs a process started together with that process, and so does a kill: in those milliseconds both files stay, and nothing of ours runs any more that could remove them (measured). So the
// program's temporary folder is one of this plugin's own, never the user's, and each start removes there what an earlier one left. Only files of that name, and only ones older than any start can take:
// a start of another build may be under way.
const POLICY_TEST = /^__PSScriptPolicyTest_[a-z0-9]{8}\.[a-z0-9]{3}\.psm?1$/i;
const LEFT_MS = 10 * 60 * 1000;
// The folder, or null where there can be none: the program then has the one it inherits.
function ownTemp() {
  try {
    const dir = path.join(configRoot(), 'model-apps', 'powershell-temp');
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir).filter((n) => POLICY_TEST.test(n))) {
      const file = path.join(dir, name);
      try { if (Date.now() - fs.lstatSync(file).mtimeMs > LEFT_MS) fs.unlinkSync(file); } catch { /* another start removed it */ }
    }
    return dir;
  } catch {
    return null;
  }
}

function serve({ port, signal: shared, env, script, lineBytes, queued }) {
  const signal = new Int32Array(shared);
  Atomics.store(signal, 3, 1);
  Atomics.notify(signal, 3);
  let child = null;
  let stopped = false;
  const hand = (message) => {
    Atomics.add(signal, 1, 1);
    port.postMessage(message);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  };
  // THE END, once: the program is ended through the handle of the very process that was started - never by a process number, which may be another process's by then - and one last
  // message says why. Nothing is handed over after it.
  const stop = (why, overflow = false) => {
    if (stopped) return;
    stopped = true;
    if (overflow) Atomics.store(signal, 2, 1);
    if (child) {
      try {
        child.stdout.destroy();
        child.kill();
      } catch {
        // It has gone already.
      }
    }
    hand({ ended: why });
  };
  const tell = (message) => {
    if (stopped) return;
    if (Atomics.load(signal, 1) >= queued) stop('it printed more than was taken', true);
    else hand(message);
  };
  const notStarted = (error) => stop(`could not be started: ${(error && (error.code || error.name)) || 'Error'}`);
  // Asked to end (null), also when there is no program: the asking thread waits for the last message.
  port.on('message', (line) => {
    if (line === null) stop('ended');
    else if (!stopped && child) child.stdin.write(`${line}\n`);
  });

  // Windows PowerShell from its fixed folder in the Windows folder's System32, and nowhere else (host/private-folder.js says why a PATH is never consulted). It is given no module path of a newer
  // PowerShell, with which it cannot load its own modules: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_psmodulepath
  const root = envValue(env, 'SystemRoot', 'win32') || envValue(env, 'windir', 'win32') || 'C:\\Windows';
  const lookup = { platform: 'win32', env: { PATH: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0'), PATHEXT: '.EXE', SystemRoot: root } };
  const temp = ownTemp();
  const replaced = temp ? ['psmodulepath', 'temp', 'tmp'] : ['psmodulepath'];
  const inherited = { ...Object.fromEntries(Object.entries(env).filter(([name]) => !replaced.includes(name.toLowerCase()))), ...(temp ? { TEMP: temp, TMP: temp } : {}) };

  try {
    // stdin and stdout are pipes; what it writes to stderr is not read (a failed request is answered on stdout). No window.
    child = spawnProcess('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { env: inherited, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }, lookup);
  } catch (error) {
    notStarted(error);
    return;
  }
  child.on('error', notStarted);
  child.on('exit', (code, sign) => stop(`exited ${sign || code}`));
  // A write to a program that has gone is its `exit`, told above: the error of the pipe is not a second thing to tell.
  child.stdin.on('error', () => {});
  // What it prints is ASCII (base64 and a few fixed words), a line ended by CR LF: a character is a byte.
  let pending = '';
  child.stdout.setEncoding('latin1');
  child.stdout.on('data', (chunk) => {
    let rest = chunk;
    while (!stopped && rest.length > 0) {
      const end = rest.indexOf('\n');
      const piece = end < 0 ? rest : rest.slice(0, end);
      if (pending.length + piece.length > lineBytes) {
        stop('it printed a line longer than an answer can be', true);
        return;
      }
      pending += piece;
      if (end < 0) return;
      tell({ line: pending.replace(/\r$/, '') });
      pending = '';
      rest = rest.slice(end + 1);
    }
  });
  tell({ pid: child.pid });
}

// Started as the helper's thread, it serves. Required - nothing in the plugin does; a check that loads every module on its own does - it does nothing.
if (!isMainThread && workerData && workerData.port) serve(workerData);

// The entry file of a thread: it exports nothing.
module.exports = {};
