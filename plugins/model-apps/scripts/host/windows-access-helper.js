'use strict';
// ONE Windows PowerShell helper per thread that uses it, for what `cacls` and `icacls` cannot be asked (host/private-folder.js): the access list of a path by its literal name, the exact
// replacement of a folder's access list, and how the machine writes an account.
//
// ONE PER THREAD THAT USES IT. This module's state is a thread's: a second thread that loads it and asks has a helper of its own, with the same bounds, which ends with that thread. The
// plugin's own callers - the import of scripts/solution-settings.js and the data fix of scripts/data-fix.js, through host/private-folder.js - run on the main thread and nowhere else, so
// a process of the plugin's has one. (There is no broker that would give several threads one program.)
//
// WHY IT IS KEPT. Windows PowerShell takes about a second to start, and a path the fast programs cannot take - one outside ASCII, which is any path under a profile like `C:\Users\Jos\u00e9` -
// needs it for every read: started once per call it cost two to three seconds a private file. Kept, it costs that start once, and a request after it some tens of milliseconds.
//
// WHAT IS KEPT ACROSS REQUESTS, AND WHAT NEVER IS. The helper is kept, and nothing else: it holds no folder, no file, no list and no verdict. Every request names its path and is answered from the
// system at that moment, so a folder or a file is read again for every private file that is made.
//
// HOW IT IS ASKED. The callers are synchronous (a private file is made before the next line runs), and a thread that is blocked cannot read a pipe. So a second thread owns the program
// (windows-access-helper-worker.js) and this one sleeps on a shared signal until that thread has an answer, or the time is up:
//   request   `<n> read <path>`  -  `<n> replace <path> <list>`  -  `<n> spell <list>`        one line; n counts the requests of this thread
//   answer    `<n> ok <value> [<value>]`  -  `<n> no`                                          one line: the request's own number, then what it asked for - or that it could not be done
// A value is base64 of its UTF-16 text (`-` for an empty text), so a line is ASCII whatever the path: a program's output crosses the console's code page, in which another character does not
// arrive as it was. Each answer is checked WHOLE - its number, its word, how many values it has, each value's encoding - and anything else is a protocol error.
//
// ITS BOUNDS.
//   time      it is started on the first request, and has START_TIMEOUT_MS to say `ready`; a request has REQUEST_TIMEOUT_MS.
//   output    a line it prints may be LINE_BYTES long, and QUEUED_MESSAGES may wait to be taken: its thread enforces both BEFORE a byte is kept or a message handed over (see the thread's file).
//   its end   a time-out, a protocol error, an answer after the program has gone: the helper is ENDED and the request has no answer (the caller takes the folder for not certified, and
//             refuses what it cannot then make private); the next request starts another. MORE OUTPUT THAN ITS BOUNDS is not "no answer": the request FAILS, with an error (code
//             HELPER_OVERFLOW) that the caller cannot take for a folder that is not certified - the lock-down ends there, and nothing is changed by a second helper. The thread marks the
//             overflow where this thread reads it at once, not behind the lines that are still waiting. A helper is ended THROUGH THE PROGRAM'S OWN HANDLE, which its thread holds: the
//             thread is asked to end it, the wait - bounded - is for the thread to ACKNOWLEDGE that request (not for the program's exit), and then the thread is terminated. A process number is never signalled - by the time a number is used it may be another process's - and nothing is left listening on the process.
//   the end of the thread and of the process   need nothing of this module, and so hold for a process that is KILLED, which runs nothing: the program's standard input is a pipe of this
//             process, which closes with the thread that owns it and with the process, and the program's loop ends when its input does (pinned by tests that kill the process - after a
//             request, while the helper starts, while a request is blocked - and wait for the program to go). Neither the thread nor its port keeps the process from ending.
// Where Windows PowerShell cannot be started, is blocked, or restricts its language, no request has an answer: that is the stated limit of host/private-folder.js.
const path = require('node:path');
// The bounds below are counted on the process's own clock, which only runs forward: this thread sleeps while it waits, and the computer's clock can be set back meanwhile.
const { performance } = require('node:perf_hooks');

const START_TIMEOUT_MS = 30 * 1000;
const BEGIN_TIMEOUT_MS = 3 * 1000;
const REQUEST_TIMEOUT_MS = 20 * 1000;
// How long a wait stays unsaid. A caller waits with the whole thread, so nothing else can say that the command is still at work.
const NOTICE_MS = 5 * 1000;
const NOTICE = 'Still working: waiting for Windows PowerShell to check that a private folder is yours alone. This can take a minute or two on a new or busy machine.\n';
// A line is an answer: a path (at most 32,767 characters) and an access list (at most 64 KiB as the system holds it), each as base64 of UTF-16 - far below this.
const LINE_BYTES = 1024 * 1024;
// A request has one answer; the thread hands over its start and that. More than this many messages waiting is a program that prints what nobody asked for.
const QUEUED_MESSAGES = 16;
// How long the thread has to acknowledge the request to end the program (made through the program's handle; the program's exit itself is not waited for).
const END_WAIT_MS = 5 * 1000;

// The program: a loop over its standard input. Every statement is a constant of this file; what a request names arrives as data on a line and is never read as script. It stops at a request's
// first error and answers `no` for it. `read` answers the name .NET took the path for and the access section of its descriptor as Windows serialises it (empty for a path with no list at
// all); `replace` looks at the folder first and does nothing to a link or to what is not a folder, then writes the list through that very item - the access list and nothing else, in one write
// (not Set-Acl, which asks for the audit privilege when the folder's list is protected: measured); `spell` gives a list back as the system writes it.
//
// NO CMDLET: ONLY THE LANGUAGE AND .NET. `Get-Item` and `New-Object` belong to modules, and Windows PowerShell finds the module of the first cmdlet a program names by reading every module that is installed,
// unless this user has a list of them already (the module analysis cache in the user's local application data). A new profile - a fresh virtual machine, a build agent - has none.
// The same .NET objects made by their type's name look no command up.
// See: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_modules#module-autoloading
// `GetAttributes` throws where nothing is at the name; the `Attributes` of an item made by name would answer -1, which has every one of them set.
// See: https://learn.microsoft.com/dotnet/api/system.io.directoryinfo.setaccesscontrol and https://learn.microsoft.com/dotnet/api/system.security.accesscontrol.rawsecuritydescriptor
const SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '$u=[Text.Encoding]::Unicode',
  '$A=[System.Security.AccessControl.AccessControlSections]::Access',
  "function Dec($s){if($s -eq '-'){''}else{$u.GetString([Convert]::FromBase64String($s))}}",
  "function Enc($s){if($s -eq ''){'-'}else{[Convert]::ToBase64String($u.GetBytes($s))}}",
  "[Console]::Out.WriteLine('ready')",
  "while(($l=[Console]::In.ReadLine()) -ne $null){$f=$l.Split(' ');try{"
    + "if($f[1] -eq 'read'){$p=Dec $f[2];if([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::Directory){$i=[IO.DirectoryInfo]::new($p)}else{$i=[IO.FileInfo]::new($p)};$o=(Enc $i.FullName)+' '+(Enc ($i.GetAccessControl($A).GetSecurityDescriptorSddlForm($A)))}"
    + "elseif($f[1] -eq 'replace'){$p=Dec $f[2];$t=[IO.File]::GetAttributes($p);if(-not ($t -band [IO.FileAttributes]::Directory) -or ($t -band [IO.FileAttributes]::ReparsePoint)){throw 'not a plain folder'};"
    + '$i=[IO.DirectoryInfo]::new($p);$n=[System.Security.AccessControl.DirectorySecurity]::new();$n.SetSecurityDescriptorSddlForm((Dec $f[3]),$A);$i.SetAccessControl($n);$o=Enc $i.FullName}'
    + "elseif($f[1] -eq 'spell'){$o=Enc ([System.Security.AccessControl.RawSecurityDescriptor]::new((Dec $f[2])).GetSddlForm($A))}"
    + "else{throw 'no such request'};"
    + "[Console]::Out.WriteLine($f[0]+' ok '+$o)}catch{[Console]::Out.WriteLine($f[0]+' no')}}",
].join(';');

const encoded = (text) => (text === '' ? '-' : Buffer.from(text, 'utf16le').toString('base64'));
// The text a value stands for, or null when it is not a value: whole UTF-16 units, written the one way base64 writes those bytes.
function decoded(value) {
  if (value === '-') return '';
  const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
  return bytes.length === 0 || bytes.length % 2 !== 0 || bytes.toString('base64') !== value ? null : bytes.toString('utf16le');
}

// The bounds and the program, as one object - so that the tests of the bounds can have a start that never comes and an answer that is none.
const limits = { beginMs: BEGIN_TIMEOUT_MS, startMs: START_TIMEOUT_MS, requestMs: REQUEST_TIMEOUT_MS, lineBytes: LINE_BYTES, queued: QUEUED_MESSAGES, endMs: END_WAIT_MS, noticeMs: NOTICE_MS, script: SCRIPT };

let helper = null;
let requests = 0;
// Why the last request had no answer, as a category and never as what the program printed (which can name a path or an account), or null when it had one. Only the caller of `spell` reads it
// (host/private-folder.js): a time-out - and only a time-out - is asked once more THERE, and never here: a request is made once by this module, so a replacement is never written twice.
//   timeout       the start, or the request, outlasted its bound: the program was slow, which says nothing about what was asked
//   ended         the program could not be started, or ended before it was ready or before it answered: it has gone, and was not slow
//   refused       `<n> no`: the request could not be done
//   malformed     a start or an answer that is not one
//   unavailable   no thread can be had
//   invalid-answer  an answer in the protocol that cannot be used: an empty spelling. The program answered, so it is not slow, and the helper is kept (as at `no`)
// And in which phase (`phase`), so that a slow start is told apart from a slow answer: `startup` (the program and its `ready`, or no thread) or `request` (a helper that had started). Both
// are fixed words of this module. The retry rule does not look at the phase: a time-out in either phase is asked once more by the caller, and nothing else is.
let failure = null;
let phase = null;
// When the maker is told that this request is being waited for: once per process (of this thread), and never on stdout, which is the command's answer.
let noticeAt = Infinity;
let noticed = false;

// The next message of the helper's thread, waited for - this thread sleeps meanwhile - for at most `ms`; null when the time is up. The thread sets the signal after every message, so a message
// is either there to take or announced by the signal: it is cleared BEFORE the port is looked at again, and so no announcement is lost. A message taken is one fewer waiting (the thread's
// count of them), and the last message of a helper - that its program has ended - is remembered.
function next(started, ms) {
  const { receiveMessageOnPort } = require('node:worker_threads');
  const until = performance.now() + ms;
  for (;;) {
    const got = receiveMessageOnPort(started.port);
    if (got) {
      Atomics.sub(started.signal, 1, 1);
      if (got.message && got.message.ended !== undefined) started.over = true;
      return got.message;
    }
    const now = performance.now();
    const left = until - now;
    if (left <= 0) return null;
    if (!noticed && now >= noticeAt) {
      noticed = true;
      // It leaves the process at once, to a console, a file or a pipe, although this thread sleeps next (pinned by a test that reads it meanwhile).
      process.stderr.write(NOTICE);
    }
    Atomics.wait(started.signal, 0, 0, noticed ? left : Math.min(left, Math.max(1, noticeAt - now)));
    Atomics.store(started.signal, 0, 0);
  }
}

// The helper is ended - at a time-out, a protocol error, more output than its bounds: its thread, which holds the program's handle, is asked to end the program, and acknowledges the
// request; then the thread is terminated, which closes the program's input should it still be there. No process number is signalled.
function end(started = helper) {
  if (!started || started.ended) return;
  started.ended = true;
  if (helper === started) helper = null;
  if (!started.over) {
    try {
      started.port.postMessage(null);
    } catch {
      // The port has gone, and the thread with it.
    }
    const until = performance.now() + limits.endMs;
    while (!started.over && performance.now() < until) next(started, until - performance.now());
  }
  started.port.close();
  started.worker.terminate().catch(() => {});
}

// Whether the helper's thread found more output than a helper has - and the error a request then fails with. It is the request's END, and not "no answer": see the top of this file.
const overflowed = (started) => Atomics.load(started.signal, 2) === 1;
function overflow(started) {
  end(started);
  return Object.assign(new Error('the access helper printed more than an answer can be'), { code: 'HELPER_OVERFLOW' });
}

function endWithoutAnswer(started) {
  end(started);
  // The worker can overflow while a queued message is being taken or while it is handling the stop request.
  if (overflowed(started)) throw overflow(started);
  return null;
}

// A thread of this process ended before it began (`doubted`; host/private-account-folder.js saw it): the next one here is given BEGIN_TIMEOUT_MS to begin, which costs it milliseconds. One that begins
// ends the doubt. One that does not is the proof for this module (`threadless`): no other is started, and a request is answered as where none can be had.
let doubted = false;
let threadless = false;
function threadEnded() { doubted = true; }
function begins(started) {
  const until = performance.now() + limits.beginMs;
  for (let left = limits.beginMs; Atomics.load(started.signal, 3) !== 1 && left > 0; left = until - performance.now()) Atomics.wait(started.signal, 3, 0, left);
  return Atomics.load(started.signal, 3) === 1;
}

// Where the program's temporary folder is made (windows-access-helper-worker.js says why it has one of its own), from whoever uses the helper; asked at each start, as the configuration folder is.
let tempFolder = () => null;
function tempIn(folder) { tempFolder = folder; }

function start(env) {
  const { Worker, MessageChannel } = require('node:worker_threads');
  const { port1, port2 } = new MessageChannel();
  const shared = new SharedArrayBuffer(16);
  let worker;
  try {
    if (threadless) throw new Error('no thread');
    worker = new Worker(path.join(__dirname, 'windows-access-helper-worker.js'), { workerData: { port: port2, signal: shared, env: { ...env }, script: limits.script, lineBytes: limits.lineBytes, queued: limits.queued, temp: tempFolder() }, transferList: [port2] });
  } catch {
    // No thread can be had: there is no helper, which the caller takes as it takes a program that cannot be started.
    port1.close();
    failure = 'unavailable';
    phase = 'startup';
    return null;
  }
  // The thread does not keep the process from ending, and a failure of it is the helper's (the request then has no answer): it is not this thread's uncaught error.
  worker.unref();
  worker.on('error', () => {});
  const started = { worker, port: port1, signal: new Int32Array(shared), pid: null, over: false, ended: false };
  if (doubted) {
    threadless = !begins(started);
    doubted = false;
    if (threadless) {
      failure = 'unavailable';
      phase = 'startup';
      started.worker.terminate().catch(() => {});
      port1.close();
      return null;
    }
  }
  // One bound for the whole start: the program started, and its `ready`.
  const until = performance.now() + limits.startMs;
  const first = next(started, limits.startMs);
  started.pid = first && Number.isInteger(first.pid) ? first.pid : null;
  const ready = started.pid === null ? null : next(started, Math.max(0, until - performance.now()));
  if (overflowed(started)) throw overflow(started);
  if (!ready || ready.line !== 'ready') {
    // No message at all within the bound is a time-out; a first message with no process number is a program that could not be started, which ends the thread's messages (`{ ended }`).
    if (started.pid === null) failure = first === null ? 'timeout' : 'ended';
    else failure = ready === null ? 'timeout' : ready.ended !== undefined ? 'ended' : 'malformed';
    phase = 'startup';
    return endWithoutAnswer(started);
  }
  return started;
}

/**
 * One request and its answer: the values it answered (`count` of them), or null when it has no answer - the helper cannot be started, the request could not be done, the time is up, or the
 * answer is not exactly an answer to this request.
 */
function ask(verb, values, count, env = process.env) {
  failure = null;
  phase = null;
  noticeAt = performance.now() + limits.noticeMs;
  // What the helper said that no request asked for - that its program has exited - is the end of that helper: the request is made of a new one.
  if (helper && overflowed(helper)) throw overflow(helper);
  if (helper && next(helper, 0) !== null) endWithoutAnswer(helper);
  if (!helper) helper = start(env);
  const started = helper;
  if (!started) return null;
  requests += 1;
  const id = String(requests);
  started.port.postMessage([id, verb, ...values.map(encoded)].join(' '));
  const message = next(started, limits.requestMs);
  if (overflowed(started)) throw overflow(started);
  const parts = message && typeof message.line === 'string' ? message.line.split(' ') : [];
  // `<n> no`: the request could not be done; the helper is as it was.
  if (parts.length === 2 && parts[0] === id && parts[1] === 'no') {
    failure = 'refused';
    phase = 'request';
    return null;
  }
  const answer = parts.length === 2 + count && parts[0] === id && parts[1] === 'ok' ? parts.slice(2).map(decoded) : null;
  if (answer === null || answer.includes(null)) {
    failure = message === null ? 'timeout' : message.ended !== undefined ? 'ended' : 'malformed';
    phase = 'request';
    return endWithoutAnswer(started);
  }
  return answer;
}

/** The name Windows PowerShell took `literal` for and the access section of its descriptor, as `{ name, access }` - or null. */
function read(literal, env) {
  const answer = ask('read', [literal], 2, env);
  return answer && { name: answer[0], access: answer[1] };
}

/** The folder `literal` is given exactly the access list `list`, in one write; answers whether it was done, by the name PowerShell wrote to. */
function replace(literal, list, env) {
  const answer = ask('replace', [literal, list], 1, env);
  return answer !== null && answer[0] === literal;
}

/** The access list `list` as this machine writes it - or null. */
function spell(list, env) {
  const answer = ask('spell', [list], 1, env);
  // An empty spelling is no spelling: no answer, of its own category - never `timeout`, so it is not asked again. The caller refused '' before and refuses null now, with the same text.
  if (answer && answer[0] === '') {
    failure = 'invalid-answer';
    phase = 'request';
    return null;
  }
  return answer && answer[0];
}

// `pid` (a number to look for, never one to signal), `queued` (the messages waiting to be taken), `end` and `limits` are for the tests of the bounds; `failure` is why the last request had no
// answer and `phase` where it ended (`startup` or `request`): fixed words only, never what the program printed.
module.exports = { read, replace, spell, end, threadEnded, tempIn, failure: () => failure, phase: () => phase, pid: () => (helper ? helper.pid : null), queued: () => (helper ? Atomics.load(helper.signal, 1) : 0), limits };
