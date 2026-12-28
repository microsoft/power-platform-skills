'use strict';
// A folder, and a file in it, that only the current user can use.
//
// Why: the copy of the settings file that `pac solution import` is given (solution-settings.js importThroughPac) holds the values the maker filled in - a secret among them - and it is made in the temporary
// folder, which is the least private place there is: what the folder grants other accounts is INHERITED by everything made inside it, and a shared temporary folder (C:\Windows\Temp, a CI machine's, a
// remote desktop host's) grants a good deal. The file's own mode does not help on Windows, where Node reads 0o600 as "not read-only" and nothing else. A data fix keeps its plan, its review and its
// results - business data - in a folder made the same way.
//
//   POSIX    the folder is opened without following a link, and through that one handle it is looked at, set to 0700 and read back: its mode - every bit of it - and its owner; then its name must still be that
//            folder. The file is created exclusively as 0600 (and set to it, which a umask cannot undo), and read back: its mode, its owner, and that it is not a link or a second name of another file.
//   Windows  the folder's access list is made exactly one entry - full control for the current user - and read back; the file made in it inherits that entry alone, and is read back too. The folder's
//            list is set before any file exists and the file's is read before any byte is written, so no value is ever in a place others can read.
//
// FAIL CLOSED: anything that cannot be set, or does not read back as it was set - a file system with no access lists (FAT), a tool that cannot be started, another list - is an error with a `reason`,
// and nothing is written. The caller does not run pac then. The error's `reason` is the plugin's own words (a tool, a step, a number) and never a path or a value, so it can be shown as it is.
//
// NEVER WIDER, and why. A private folder is locked down again for every file put in it (a data fix writes its plan, its review, its journal and its results into one folder), so the lock-down also runs on
// a folder that already holds business data. `icacls /reset` gives a folder the list its parent hands down, which is wider than the private one it replaces and which the files inside take on at once,
// and a process stopped between two steps leaves the folder in a state between. So NOTHING HERE RESETS A LIST, and no list is changed in two steps: a folder that is already the user's alone is not
// touched, and any other is given the user's list in ONE write - before it, the list it had; after it, the user's alone; at no moment, and after no stop, one that grants any account more than the
// list before. What is looked at before a change is also whether the name is a plain folder: a link there is refused, and no call follows one, so no other folder's rules can be changed by putting a
// link in this one's place. And nothing is written into the folder before it is private.
//
// Windows: ONE RULE - NOTHING HERE READS A LIST. EQUALITY CERTIFIES; EVERYTHING ELSE IS REPLACED.
//   E    D:PAI(A;OICI;FA;;;<the user>)    the one text that means "this folder is the user's alone": protected (P: it takes nothing from its parent), one entry, allow (A), handed to the files
//                                         and folders made inside (OICI), full control (FA), the user. (AI is a marker the system keeps.)
//   Ef   D:AI(A;ID;FA;;;<the user>)       what a file made in such a folder has: that one entry, handed down (ID).
// A folder or a file is the user's alone when the WHOLE reply of the program that was asked is exactly the record expected - the path that was asked and E (Ef), character for character. The
// target's list is never parsed or classified: text that Windows writes in a way this did not foresee is then simply "not E", and never a list that
// was misread as private, nor one that is refused for its looks.
//   the folder                                   what is done to it                         what is read back, and what follows
//   made here by non-recursive mkdir, with       ONE `icacls` call: inheritance off and     E: private. Anything else - the folder was made where there is nothing to inherit, and was given
//   a known identity and a name `cacls` and      the user's grant, in one write             the default list of whoever makes a folder; the call did not work - the EXACT REPLACEMENT
//   `icacls` take
//   any other: it was there already, or its      nothing                                    E: private, and NOTHING IS CHANGED - a second file in the folder, and every folder an earlier
//   name is one those programs cannot take                                                  release made private. Anything else: the EXACT REPLACEMENT
//   first look refused (EPERM)                  verify the parent listing twice, then      first successful look gives the folder's identity; as for any other exact replacement, read back E
//                                                the EXACT REPLACEMENT
//   the EXACT REPLACEMENT                        the folder is given exactly E, by its      E: private. Anything else: REFUSED - `the folder's access list is not the current user's alone`.
//                                                literal path, in one write                 Where it cannot be done: REFUSED - `the folder's access list could not be replaced`
//   a file made in the folder                    nothing                                    Ef: its bytes are written. Anything else: REFUSED, and the file stays empty
// WHY THE ONE `icacls` CALL IS ONLY FOR A FOLDER MADE HERE. A folder that this lock-down's own mkdir has just made holds what its parent handed down and nothing of its own - or, where the parent
// hands nothing down, its maker's default list - and for both, taking inheritance off and granting the user in one write is never wider. A folder that was THERE can hold anything: an inherited deny
// beside an allow of its own for an overlapping account, which that call would turn into the allow alone. Such a folder is never given a call that depends on what it holds: its list is replaced
// whole, by a write that is the same whatever was there. So what a program REPLIES can never cause a wrong change - a reply is compared, and is used for nothing else.
//   whoami /user /fo csv /nh              the current user's SID - never the account NAME, which is localised and not always unique
//   icacls <dir> /inheritance:r /grant:r *<SID>:(OI)(CI)F /L
//                                         THE ONE CALL (measured: a reader polling the list across some 400 calls saw the list before and the list after, never one between). `/inheritance:r`
//                                         removes every inherited entry and stops the folder inheriting; `/grant:r` gives the user full control that a file made in the folder inherits (`*` makes
//                                         icacls read the SID as a SID); `/L` keeps it off a link's target. A call that did not work changed nothing, and is not the end: the replacement follows.
//   cacls <path> /S /L                    WHERE A LIST IS READ: from the STANDARD OUTPUT of the program that reads it, as SDDL. Nothing about a list is written to disk, so there is no file
//                                         another account could rewrite before it is read, and none a stopped run leaves behind. `icacls` prints a list only in the words of the system's language
//                                         and writes SDDL only to a file (`/save`); `cacls /S` is the one program of the system's that PRINTS it (some 15-40 ms): the path, a space, the list in
//                                         double quotes, CR LF and an empty line. It prints the name it FOUND (asked for `C:\work\plan.` or `C:\work\PLAN` it prints `C:\work\plan`), so a reply
//                                         about another name is not the record expected. It is DEPRECATED - its own page says so and names icacls - so where it cannot be started, the lists are
//                                         read through the helper below, for the rest of the process.
//   A PATH `cacls` CANNOT TAKE (namedForFastPath, asked for every path named to a program - the folder's, and a file's just the same): one Win32 spells another way, or one that is not ASCII. Node
//                                         opens a path as it is written - it makes a folder named `plan.` beside `plan` - while Win32, and so `cacls` and `icacls`, drop a name's trailing dots
//                                         and spaces and take a device's name for the device. And a name outside ASCII does not come back from `cacls` as it went in (the console's code page:
//                                         `caf\u00e9` as other bytes, a name outside it as `??`), so its reply cannot be compared. Such a path - every path under a profile like `C:\Users\Jos\u00e9` - is
//                                         read through the helper, by its literal name.
//   THE HELPER                            host/windows-access-helper.js: ONE Windows PowerShell per thread that uses it - the plugin's own callers are on the main thread, so one per process -
//                                         started when it is first needed and bounded (a time-out for its start and for every request, a limit on what it may print, ended on any answer
//                                         that is not one, and with its thread and the process). It does three things: it reads the access section of a path's descriptor by the
//                                         path's literal name (`\\?\C:\work\plan.`, the form Node itself opens) - the reply certifies only when it names that very path and its access section is
//                                         exactly E (Ef), which is never empty; it does THE EXACT REPLACEMENT - the folder, looked at first (a link, or what is not a folder, is left alone), is
//                                         given the list `D:PAI(A;OICI;FA;;;<SID>)` through that very item, in one write (measured with a polling reader and with a stop after every step: the
//                                         list before or the user's alone, never one between; the files in the folder take on the entry the new list hands down); and it says how the machine
//                                         writes an account. What is kept between two requests is the helper, and how the machine writes the user: NEVER what a folder or a file was found to be
//                                         - each private file reads its folder, and itself, again.
//   HOW E IS WRITTEN FOR THE USER         with the user's SID in full, as `whoami` gave it - which is what the three calls of the releases before this left on a folder, as `cacls` prints it
//                                         (pinned with the real programs: private-folder-lockdown.test.js), so a folder such a release made private is found private and not touched. Five accounts
//                                         the system writes by a two-letter name instead: the three service accounts (SY, LS, NS: S-1-5-18, -19, -20 - a CI agent running as LocalSystem) and the
//                                         machine's OWN Administrator and Guest (LA, LG: the RIDs 500 and 501 of the machine's own account domain - the account a virtual machine or a CI runner is
//                                         made with). A RID proves nothing - every domain has an Administrator 500, written in full - so for a SID that COULD be one of the five the machine is
//                                         asked how it writes E for that SID. If the helper cannot prove either spelling, a bounded icacls check reads a file born private in a disposable
//                                         folder. Only a proven spelling is kept, and the real folder and file are still read back exactly. Helper overflow always refuses.
// See: https://learn.microsoft.com/windows-server/administration/windows-commands/icacls , https://learn.microsoft.com/windows-server/administration/windows-commands/cacls (deprecated),
//      https://learn.microsoft.com/windows-server/administration/windows-commands/whoami , https://learn.microsoft.com/windows/win32/secauthz/security-descriptor-string-format ,
//      https://learn.microsoft.com/windows/win32/secauthz/sid-strings and https://learn.microsoft.com/windows/win32/fileio/naming-a-file
//
// A FOLDER THAT CANNOT BE LOOKED AT. The name is looked at before anything else (identity first), and Node 20 opens a folder to look at it - which a list that lets the user in nowhere refuses
// (EPERM): an empty list, as the three calls of an earlier release left behind when they were stopped between the second and the third. (Node 22 and later ask the folder's parent, and can
// look.) The look is then made by other means, which need nothing of the folder: its PARENT is listed, and the name must be there exactly once, as a directory - a junction and a symbolic link
// are both listed as links (measured on Node 20, 22 and 26), and are refused. The parent is listed again right before the folder is given the user's list whole by the helper, which looks at the item itself and leaves a
// link or what is not a folder alone - after which it can be looked at, and everything goes on as for any folder: its identity, the read-back. A parent that cannot be listed, a name that is
// not listed as a plain directory: refused, with the look's own failure, and nothing changed.
// After `EPERM` on the first look, another plain directory can take the name before the first successful look after replacement because the parent listing supplies no file ID, the same window the base had.
//
// WHAT THIS CANNOT BIND (stated limits). Node gives no handle on a folder to read its rules through, to make a file relative to, or to learn its owner from:
//   - the folder is named by its PATH in every call. The name is looked at before every change and before and after every read (a plain folder, and the same one: device and file number), and `/L`
//     keeps every call off a link's target - but an account that may rename entries in the folder's PARENT can put another folder at the name between two looks, or after the last. The file is then
//     made in that folder (pinned for POSIX, where it is the same: private-folder-lockdown.test.js). The lock-down protects a folder whose parent other accounts cannot write; a workspace whose parent
//     they can is not refused, because nearly every temporary folder is one.
//   - Windows: THE OWNER IS NOT READ. "Never wider" is about what the access list grants to accounts other than the user. A folder's owner other than the user - a folder made by an elevated user is
//     owned by Administrators, so requiring the user as owner would refuse what earlier releases made private - keeps an owner's implicit rights: to read the list and to rewrite it, whatever it says.
//     And replacing a list that held an OWNER RIGHTS entry, which is how those implicit rights are taken away, gives them back. POSIX reads the owner (uid) through the handle.
//   - Windows: WHERE WINDOWS POWERSHELL CANNOT BE USED - it cannot be started, is blocked, or is restricted in its language - there is no exact replacement and no helper. A folder that
//     is already E is found private there as anywhere (what a folder made here needs is said below). REFUSED there, where the releases before this made the folder private in three steps: a folder that was there
//     already and is not E, a folder made here that the one call of icacls does not leave certified as E (below), and a path `cacls` cannot take. A two-letter name can still be proved by the spelling check. A folder asked for in another letter case than it is stored in is read by its literal name, which is the helper's.
//     WHEN THE PLUGIN'S OWN FOLDERS NEED IT. A data fix's plan folder and the folder of an import's settings copy are made by the lock-down (makePrivateFolder, makePrivateTempFolder). THE
//     RULE: after the one call of icacls, the folder is read back. Where that read certifies it as exactly E, it needs NO REPLACEMENT - even where certifying it asked the helper how the machine
//     writes a user the table has a two-letter name for (the machine's own Administrator, `LA`: whoami, icacls, cacls, helper.spell, cacls), or read through the helper a path `cacls` cannot take.
//     Where the read finds a list that is not E, or finds NO list (`cacls` exits with a failure, or the helper reads nothing), the list is replaced whole through the helper and read back again,
//     and a folder that then reads back E is private. Where any step fails - the helper gives no usable answer to how the user is written, prints more than an answer can be, or does
//     not replace (as where it cannot be started), or the read-back is not E - the folder is REFUSED, and NOTHING IS ROLLED BACK: a write that completed before the failure (the one call of
//     icacls, the replacement) stays as it was written. (makePrivateTempFolder then removes the empty folder it made, where the name is still that folder; makePrivateFolder leaves it.)
//     Nothing about the parent is read to decide this: only what the folder
//     reads back. What the one call leaves depends on what the folder holds and on the file system, so the following are OBSERVATIONS, measured for the lists tested
//     (private-folder-lockdown.test.js, helpers/windows-parent-kinds.js), and not guarantees that follow from a parent's flags alone:
//       - under a parent whose list is auto-inherited (`D:AI(...)`, `D:PAI(...)`, as icacls, .NET and Explorer write a list - an app folder's usually is), the new folder held the entries handed
//         down as inherited ones, the call took them all away, and the folder read back E: no helper;
//       - under a parent whose list is NOT auto-inherited (`D:(...)`, `D:P(...)`: a user profile's own folder is written so, and with it the profile's default temporary folder,
//         `%LOCALAPPDATA%\Temp` - a hosted Windows runner's temporary folder among them) handing down SYSTEM, Administrators and the user: on NTFS the call kept those entries, protected
//         (never wider than the folder was made), so the folder did not read back E and was replaced whole; on ReFS the call took them away, and the folder read back E. A parent whose
//         list is not auto-inherited and hands down another list - the user's own full grant alone, say - is not covered by these observations: what the folder reads back decides.
//     A folder made where its parent hands nothing down holds its maker's default list as entries of its own, which the call keeps. The helper is needed too when the call fails, when the
//     folder's path is one `cacls` cannot take or is given in another letter case than stored, when the first look returns EPERM, and for a user the machine writes by a two-letter name.
//   - nothing here keeps out another program that runs as the same user.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { spawnResultSync, envValue } = require('./process-runner.js');

// How long a tool may take. `whoami`, `cacls` and `icacls` answer in milliseconds; this is the bound of a machine that is not answering, not an expected wait. (The helper has its own bounds.)
const TOOL_TIMEOUT_MS = 20 * 1000;

/** An error whose `reason` is the plugin's own words - a tool, a step, a number - so that it can be shown as it is: what THIS module could not do. What became of anything else, and what to do, is the caller's. */
function privateError(reason) {
  const error = new Error(`could not make a private folder: ${reason}`);
  error.code = 'PRIVATE_FOLDER';
  error.reason = reason;
  // What a command that withholds an error's own text shows instead (engine/support/readonly-operations.js): a data fix would otherwise say only that it failed.
  error.publicMessage = `Could not make a private folder: ${reason}.`;
  return error;
}

/**
 * The SID in the output of `whoami /user /fo csv /nh` - one CSV line, the account's name and its SID, whatever the account (a domain's, a local one, an Azure AD one):
 *   "contoso\maker","S-1-12-1-1111111111-2222222222-3333333333-4444444444"
 *   "DESKTOP-ABC123\maker","S-1-5-21-1111111111-2222222222-3333333333-1001"
 * A quote inside the name is doubled (CSV). Anything but exactly that one line is not read - two lines, a header, a third column, text around it - so that nothing but a SID is ever given to icacls. Else null.
 */
function parseUserSid(output) {
  if (typeof output !== 'string') return null;
  const match = /^"(?:[^"]|"")*","(S-1-\d+(?:-\d+)+)"$/.exec(output.trim());
  return match ? match[1] : null;
}

// ---- Windows -----------------------------------------------------------------------------------------------------------------------------------------

// E and Ef (see the top of this file) for an account as the access list writes it: its SID in full, or its two-letter name.
const folderList = (account) => `D:PAI(A;OICI;FA;;;${account})`;
const fileList = (account) => `D:AI(A;ID;FA;;;${account})`;

// THE TABLE: the ONE two-letter name the system may write for a SID a user can have - or null, which is every ordinary user: a domain's, a local one, an Azure AD one.
//   S-1-5-18, -19, -20                the three service accounts: the same SID on every machine
//   S-1-5-21-<a>-<b>-<c>-500, -501    "Local administrator" and "Local guest" - of THIS machine's own account domain only, which the machine knows and the SID does not say
// See: https://learn.microsoft.com/windows/win32/secauthz/sid-strings and https://learn.microsoft.com/windows/win32/secauthz/well-known-sids
const SERVICE_NAMES = Object.freeze({ 'S-1-5-18': 'SY', 'S-1-5-19': 'LS', 'S-1-5-20': 'NS' });
function twoLetterName(sid) {
  if (Object.prototype.hasOwnProperty.call(SERVICE_NAMES, sid)) return SERVICE_NAMES[sid];
  const account = /^S-1-5-21-\d+-\d+-\d+-(500|501)$/.exec(sid);
  return account ? (account[1] === '500' ? 'LA' : 'LG') : null;
}

// What answers nothing: the helper of a caller that gave its own programs (`deps.run`, a test's stand-in) and no helper - the machine's own is never asked on behalf of a stand-in.
const NO_HELPER = Object.freeze({ read: () => null, replace: () => false, spell: () => null });

// Where the tools are looked up: the Windows folder's System32, and nowhere else. The Windows folder is what the environment names (SystemRoot, else windir); a PATH is never consulted, since a folder
// on it that a user can write is a place a program of that name can be put, and the current directory is never searched (process-runner.js resolves absolute PATH entries only). PATHEXT names the one
// extension that is wanted: an .exe, which is started directly, and not a batch file, which would need a shell. (The helper looks Windows PowerShell up the same way, in its fixed folder under it.)
function windowsTools(deps) {
  const run = deps.run || spawnResultSync;
  const env = deps.env || process.env;
  const root = envValue(env, 'SystemRoot', 'win32') || envValue(env, 'windir', 'win32') || 'C:\\Windows';
  const lookup = { platform: 'win32', env: { PATH: path.win32.join(root, 'System32'), PATHEXT: '.EXE', SystemRoot: root } };
  const options = { encoding: 'utf8', timeout: TOOL_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
  const tools = (name, args, timeout = TOOL_TIMEOUT_MS) => run(name, args, { ...options, timeout }, lookup);
  // What was learnt about the machine is remembered per runner: the process runner for a process, a stand-in for a test.
  tools.runner = run;
  const own = deps.run ? NO_HELPER : require('./windows-access-helper.js');
  const given = deps.helper || own;
  // A helper that printed more than its bounds is not a helper without an answer: that request FAILS (host/windows-access-helper.js), and the lock-down ends with it - a folder is not taken
  // for "not the user's alone" on the strength of it, so nothing is replaced and no file is made.
  const failure = () => (typeof given.failure === 'function' ? given.failure() : null);
  // Whether a request of the step being made ran out of time: each step clears it first.
  tools.late = false;
  const asked = (request) => {
    try {
      const answer = request();
      if (failure() === 'timeout') tools.late = true;
      return answer;
    } catch (error) {
      if (error && error.code === 'HELPER_OVERFLOW') throw privateError('the access helper printed more than an answer can be');
      throw error;
    }
  };
  tools.helper = { read: (literal) => asked(() => given.read(literal, env)), replace: (literal, list) => asked(() => given.replace(literal, list, env)), spell: (list) => asked(() => given.spell(list, env)), key: given, failure };
  return tools;
}

// What a tool that did not do its work says: which tool, and the code or the status - never what the tool printed, which can name a path or an account.
function toolFailure(tool, result) {
  if (!result || result.error) return privateError(`${tool} could not be started: ${(result && result.error && (result.error.code || result.error.name)) || 'Error'}`);
  return privateError(`${tool} exited ${result.status}`);
}
// A step of the lock-down that failed, in its own words - or, where a request of it had no answer in time, what was asked: a list that was not read is not a list that is wrong.
function stepError(tools, reason, asked) {
  if (!tools.late) return privateError(reason);
  const error = privateError(`Windows PowerShell did not answer in time when ${asked}`);
  error.publicMessage = `A private folder could not be checked: ${error.reason}.`;
  error.late = true;
  return error;
}
const REPLACING = "it was asked to replace the folder's access list";
const failed = (result) => !result || Boolean(result.error) || result.status !== 0;

function currentUserSid(tools) {
  const who = tools('whoami', ['/user', '/fo', 'csv', '/nh']);
  if (failed(who)) throw toolFailure('whoami', who);
  const sid = parseUserSid(who.stdout);
  if (!sid) throw privateError("whoami did not give the current user's SID");
  return sid;
}

// Whether Win32 - and so `cacls` and `icacls` - names something else by `dir` than Node does. Node opens a path as it is written (it adds the `\\?\` prefix, under which nothing is spelled another
// way); Win32 drops the dots and spaces a name ends in, and takes a name that is a device's - NUL, COM1, `aux.txt` - for the device. A path that already has that prefix, or is of the device namespace
// (`\\.\`), is not one to hand to those programs either. https://learn.microsoft.com/windows/win32/fileio/naming-a-file#naming-conventions
const DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3]|CONIN\$|CONOUT\$)(?:[ .:].*)?$/i;
function win32Respells(dir) {
  const text = String(dir);
  return /^[\\/]{2}[?.][\\/]/.test(text) || text.split(/[\\/]/).some((part) => part !== '.' && part !== '..' && (/[. ]$/.test(part) || DEVICE_NAME.test(part)));
}
// Whether `target` - the folder, or a file in it - may be named to `cacls` and `icacls`: Win32 spells it as Node does, AND it is ASCII. A name outside ASCII does not come back from `cacls` as it
// went in: a program started here writes in the console's code page (measured, code page 437: `caf\u00e9` comes back as the bytes 63 61 66 82, and a name outside the Latin range as `??`), so its reply
// cannot be compared with the path that was asked. Asked before EVERY call of those programs, for the path that call names.
// AND it is short enough: `cacls` refuses a path of 260 characters or more (status 123) whatever the machine allows; its literal name has no such limit.
// https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation (MAX_PATH)
const namedForFastPath = (target) => String(target).length < 260 && !/[^\x20-\x7e]/.test(String(target)) && !win32Respells(target);

// What the machine was found to be, per runner and per helper (a process has one of each): that `cacls` cannot be started, and how the machine writes E for a SID. Nothing about a folder or a file.
const machines = new WeakMap();
function machineOf(key) {
  if (!machines.has(key)) machines.set(key, { noCacls: false, written: new Map() });
  return machines.get(key);
}

// Use icacls, as 2.30.0 did, but grant access on an empty disposable directory before creating the probe so no other user can get a write handle to it at birth.
// Reset first so even legacy inherited entries can be removed, then strip inheritance and grant the numeric SID together: a refused grant cannot leave a probe without access.
// The commands share one time budget and none is retried. Save into the same exclusively opened file and read through that handle, not a name substituted after /save.
function probeSpelling(tools, sid, name, fsx) {
  // Unlike cacls stdout, the UTF-16 save does not depend on the console code page.
  const start = path.resolve(os.tmpdir(), 'model-apps-account-');
  if (win32Respells(start)) return null;
  const until = performance.now() + TOOL_TIMEOUT_MS;
  let dir;
  let identity;
  let probe;
  let fd;
  let opened;
  const sameDir = () => plainFolder(fsx, dir) === identity;
  const sameProbe = () => {
    const at = fsx.lstatSync(probe, { bigint: true });
    return at.isFile() && at.dev === opened.dev && at.ino === opened.ino && at.nlink === 1n;
  };
  try {
    dir = fsx.mkdtempSync(start);
    identity = plainFolder(fsx, dir);
    const icacls = (target, ...args) => {
      if (!sameDir() || (target === probe && !sameProbe())) return false;
      const remaining = Math.ceil(until - performance.now());
      return remaining > 0 && !failed(tools('icacls', [target, ...args, '/L'], remaining));
    };
    if (!icacls(dir, '/reset') || !icacls(dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`) || !sameDir()) return null;
    // Verify the directory from stdout before putting anything in it. cacls may re-encode the parent path, but the generated basename is ASCII.
    // Hold that spelling independently so a different answer from the saved file cannot prove the other spelling.
    const remaining = Math.ceil(until - performance.now());
    if (remaining <= 0) return null;
    const listed = tools('cacls', [dir, '/S', '/L'], remaining);
    if (failed(listed) || typeof listed.stdout !== 'string' || !sameDir()) return null;
    const printed = /^([^"\r\n]+) "([^"\r\n]+)"\r?\n(?:\r?\n)?$/.exec(listed.stdout);
    if (!printed || printed[0] !== listed.stdout || path.basename(printed[1]) !== path.basename(dir)) return null;
    const account = [sid, name].find((spelling) => printed[2] === folderList(spelling));
    if (account === undefined) return null;
    probe = path.join(dir, 'account');
    fd = fsx.openSync(probe, 'wx+', 0o600);
    opened = fsx.fstatSync(fd, { bigint: true });
    if (!icacls(probe, '/save', probe) || !sameDir() || !sameProbe()) return null;
    // The native save is UTF-16LE (with or without a BOM): `account\r\nD:AI(A;ID;FA;;;LA)\r\n`.
    const limit = 1024;
    const buffer = Buffer.alloc(limit);
    const size = fsx.fstatSync(fd).size;
    if (size >= limit || size % 2 !== 0 || fsx.readSync(fd, buffer, 0, size, 0) !== size || performance.now() >= until) return null;
    const text = buffer.toString('utf16le', 0, size).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const record = `account\n${fileList(account)}\n`;
    return text === record || text === `${record}\n` ? folderList(account) : null;
  } catch {
    return null;
  } finally {
    // Don't remove anything put in the probe's place, or change its list again to clean up.
    if (fd !== undefined) try { fsx.closeSync(fd); } catch { /* no maker data */ }
    if (identity !== undefined && folderAt(fsx, dir) === identity) {
      if (opened !== undefined) try { if (sameProbe()) fsx.unlinkSync(probe); } catch { /* no maker data */ }
      try { fsx.rmdirSync(dir); } catch { /* no maker data */ }
    }
  }
}

// Remember only which of the two texts made here Windows proved. Retry a read-only spell once on timeout; without a usable answer, try icacls once.
// Helper overflow throws before reaching this fallback. Neither path repeats a change to the folder or file being certified.
function writtenAs(tools, sid, name, fsx) {
  const known = machineOf(tools.helper.key).written;
  if (!known.has(sid)) {
    const full = folderList(sid);
    const alias = folderList(name);
    const before = tools.late;
    let answer = tools.helper.spell(full);
    if (answer === null && tools.helper.failure() === 'timeout') answer = tools.helper.spell(full);
    if (answer !== full && answer !== alias) answer = probeSpelling(tools, sid, name, fsx);
    if (answer !== full && answer !== alias) throw stepError(tools, "how this machine writes the current user's account could not be asked", "it was asked how this machine writes the current user's account");
    // A time-out made good by icacls is not why a later comparison fails.
    tools.late = before;
    known.set(sid, answer === full ? sid : name);
  }
  return known.get(sid);
}

// Whether `target` has EXACTLY the list `list` makes for the current user - E for a folder, Ef for a file. THE SID IN FULL IS TRIED FIRST, for every user: a list that holds it so is the user's
// alone, and nobody is asked anything - so a user whose SID the table has a name for but which Windows prints in full (another domain's Administrator) needs no Windows PowerShell. Only when
// that is not what is there, and the SID is one of the table's, is the machine asked how it writes the user; a name it gives is then tried, and is tried first from then on. `read` is the
// exact comparison, between two looks at the folder.
function userAlone(tools, sid, target, list, read, fsx) {
  const name = twoLetterName(sid);
  const written = name === null ? sid : machineOf(tools.helper.key).written.get(sid);
  if (read(target, list(written === undefined ? sid : written))) return true;
  if (written !== undefined) return false;
  return writtenAs(tools, sid, name, fsx) === name && read(target, list(name));
}

// Whether the access list of `target` - the folder, or a file in it - is EXACTLY `expected`: the whole reply of the program asked is the record for that path with that list, and nothing else.
//   C:\work\plan "D:PAI(A;OICI;FA;;;S-1-12-1-1111111111-2222222222-3333333333-4444444444)"      what `cacls C:\work\plan /S /L` prints, then CR LF and an empty line
// THE PATH IS NAMED, AND COMPARED, IN ITS ABSOLUTE FORM (path.resolve: a step on the text, and no call to the file system): `cacls` prints the absolute path for a relative one. And it prints
// the name as it is STORED - asked for `C:\WORK\PLAN` it prints `C:\work\plan` - so a reply that does not begin with the path as it was asked is no record of it, whatever it holds: the
// list is then read by the path's literal name, through the helper, whose answer is compared as exactly. Every other reply - another list, no list (`D:NO_ACCESS_CONTROL`), two records, a
// status - is "no", and is looked at no further.
function certified(tools, target, expected) {
  const asked = path.resolve(target);
  const machine = machineOf(tools.runner);
  if (!machine.noCacls && namedForFastPath(asked)) {
    const done = tools('cacls', [asked, '/S', '/L']);
    if (done && !done.error) {
      if (done.status !== 0 || typeof done.stdout !== 'string') return false;
      const reply = done.stdout.replace(/(?:\r?\n)+$/, '');
      if (reply.startsWith(`${asked} "`)) return reply === `${asked} "${expected}"`;
    } else {
      // It could not be started (it is deprecated, and may be gone): the helper reads instead, from here on.
      machine.noCacls = true;
    }
  }
  // The form of the path Node's own file calls open: `\\?\C:\work\plan.` - a name as it is written.
  const literal = path.toNamespacedPath(asked);
  const read = tools.helper.read(literal);
  return Boolean(read) && read.name === literal && read.access === expected;
}

// A vanished name or a non-directory in its path is identity loss: even if the original reappears, cleanup must not look it up again.
function folderStat(fsx, dir, options) {
  try {
    return options ? fsx.lstatSync(dir, options) : fsx.lstatSync(dir);
  } catch (error) {
    const look = error && error.code;
    const reason = `the folder could not be looked at: ${look || (error && error.name) || 'Error'}`;
    throw Object.assign(look === 'ENOENT' || look === 'ENOTDIR' ? lostFolder(reason) : privateError(reason), { look });
  }
}

// Node's lstat reports both symbolic links and Windows junctions as links: neither is a plain folder, whatever it points at.
function plainFolder(fsx, dir) {
  const at = folderStat(fsx, dir, { bigint: true });
  if (at.isSymbolicLink() || !at.isDirectory()) throw lostFolder('the folder is not a plain folder');
  return `${at.dev}:${at.ino}`;
}

// The same look, made through the folder's PARENT - for a folder that cannot be looked at itself (see the top of this file): whether the parent lists the name exactly once, as a directory
// that is not a link. A listing names an entry's kind from the entry itself, so it needs nothing of the folder; a junction and a symbolic link are listed as links. Names are compared without
// their case, as the file system compares them, and two entries that differ only in case (a folder that tells them apart) are not one entry. A parent that cannot be listed is a "no".
function listedAsPlainFolder(fsx, dir) {
  const parent = path.dirname(dir);
  if (parent === dir) return false;
  let entries;
  try {
    entries = fsx.readdirSync(parent, { withFileTypes: true });
  } catch {
    return false;
  }
  const name = path.basename(dir).toLowerCase();
  const found = entries.filter((entry) => String(entry.name).toLowerCase() === name);
  return found.length === 1 && found[0].isDirectory() && !found[0].isSymbolicLink();
}

// Only an identity read right after our mkdir authorizes `icacls`. If the creation look was refused with EPERM, reuse that failure to take the parent-listing route without another initial lookup.
function lockDownWindows(dir, deps, creation = null) {
  const fsx = deps.fs || fs;
  const made = creation?.identity ?? null;
  // Looked at BEFORE anything is asked or changed: a tool would otherwise read and set the rules of whatever a link in the folder's place points at.
  let first = null;
  let unseen = creation?.denied;
  if (!unseen) {
    try {
      first = plainFolder(fsx, dir);
    } catch (error) {
      if (made !== null || error.look !== 'EPERM') throw error;
      unseen = error;
    }
  }
  if (unseen && !listedAsPlainFolder(fsx, dir)) throw unseen;
  if (made !== null && first !== made) throw notTheFolderMade();
  const tools = windowsTools(deps);
  const sid = currentUserSid(tools);
  if (first === null) {
    // Its list lets the user in nowhere, so no list is narrower: the folder is given the user's list whole - looked at through its parent once more, right before - and can then be looked
    // at as any folder is. What follows is what follows for any folder: its identity from here on, and the read-back.
    if (!listedAsPlainFolder(fsx, dir)) throw unseen;
    if (!tools.helper.replace(path.toNamespacedPath(path.resolve(dir)), folderList(sid))) throw stepError(tools, "the folder's access list could not be replaced", REPLACING);
    first = plainFolder(fsx, dir);
    if (creation) creation.identity = first;
  }
  // IDENTITY FIRST. What is at the name NOW must still be the plain folder that was looked at first. Asked before every change, and before AND after every read - of the folder's list and of a
  // file's: a list read while a link, or another folder, stood at the name is the list of that. A look that fails is the end of the lock-down: nothing is changed after it, whatever was read.
  const same = () => {
    if (plainFolder(fsx, dir) !== first) throw lostFolder('the folder is not the folder that was looked at');
  };
  const read = (target, expected) => {
    same();
    const answer = certified(tools, target, expected);
    same();
    return answer;
  };
  const is = (target, list) => {
    tools.late = false;
    return userAlone(tools, sid, target, list, read, fsx);
  };
  // What the one call ended with, kept for the failure's text should the replacement not work either: `icacls exited 5`, `icacls could not be started: ENOENT`.
  let refused = null;
  // The programs are named the path in its absolute form (see certified).
  const named = path.resolve(dir);
  if (made !== null && namedForFastPath(named)) {
    same();
    const done = tools('icacls', [named, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '/L']);
    if (failed(done)) refused = toolFailure('icacls', done).reason;
  }
  if (!is(dir, folderList)) {
    // THE EXACT REPLACEMENT (see the top of this file). What is written is made here, from the SID, and is the same whatever the folder held: nothing a program replied is in it.
    same(); tools.late = false;
    if (!tools.helper.replace(path.toNamespacedPath(named), folderList(sid))) throw stepError(tools, `the folder's access list could not be replaced${refused ? `: ${refused}` : ''}`, `${REPLACING}${refused ? `, after ${refused}` : ''}`);
    if (!is(dir, folderList)) throw stepError(tools, "the folder's access list is not the current user's alone", "the folder's access list was read back");
  }
  return {
    // The access list of a file made in the folder, read back: the one entry the folder hands down, or the file is refused. `takeBack`: a file whose check had no answer in time goes again (private-file-check.js).
    verifyFile: (target, fd, takeBack = false) => {
      if (is(target, fileList)) return;
      const error = stepError(tools, "the file's access list is not the current user's alone", "the new file's access list was read back");
      throw error.late && takeBack ? require('./private-file-check.js').takenBack(error, fsx, target, fd) : error;
    },
  };
}

// ---- POSIX ---------------------------------------------------------------------------------------------------------------------------------------------

function posixUser(deps) {
  const getuid = Object.prototype.hasOwnProperty.call(deps, 'getuid') ? deps.getuid : process.getuid;
  return typeof getuid === 'function' ? getuid() : undefined;
}

// What opening a name that is a link, or is not a folder, answers when it is opened as a folder and without following a link: ELOOP for a link (Linux, macOS; EMLINK on FreeBSD), ENOTDIR for anything that
// is not a folder. See: https://man7.org/linux/man-pages/man2/open.2.html (O_NOFOLLOW, O_DIRECTORY)
const NOT_A_PLAIN_FOLDER = new Set(['ELOOP', 'EMLINK', 'ENOTDIR']);

// A call of the system's about the folder or the file, whose failure is this module's error: what it was doing and the system's code, never the system's own words, which name the path.
function asked(what, call) {
  try {
    return call();
  } catch (error) {
    throw privateError(`${what}: ${(error && (error.code || error.name)) || 'Error'}`);
  }
}

// `made`: which folder this module's own mkdir has just made (folderAt), or null for a folder that was there: the folder that is OPENED must be that one, or nothing is set on it.
function lockDownPosix(dir, deps, made = null) {
  const fsx = deps.fs || fs;
  const uid = posixUser(deps);
  // Whose the folder is cannot be checked where the system does not say who the current user is: that is refused, not skipped - a folder that is somebody else's stays theirs to open whatever its mode.
  if (uid === undefined || uid === null) throw privateError("the folder's owner cannot be checked on this system");
  // ONE handle (see the top of this file). A look at the name followed by a change by name are two steps, and a link put at the name between them makes chmod change what the link points at. The folder
  // is opened instead - as a folder, and never through a link: the open itself refuses one - and what is looked at, changed and read back is what that handle is on, whatever the name leads to meanwhile.
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fsx.constants || {};
  if (![O_RDONLY, O_DIRECTORY, O_NOFOLLOW].every(Number.isInteger)) throw privateError('this system cannot open a folder without following a link');
  let fd;
  try {
    fd = fsx.openSync(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (error) {
    if (error && NOT_A_PLAIN_FOLDER.has(error.code)) throw lostFolder('the folder is not a plain folder');
    const reason = `the folder could not be opened: ${(error && (error.code || error.name)) || 'Error'}`;
    throw error && error.code === 'ENOENT' ? lostFolder(reason) : privateError(reason);
  }
  let identityLost = false;
  try {
    // Looked at BEFORE anything is changed: the permissions of a folder that is somebody else's are not this user's to set (a process that runs as root could).
    const before = asked('the folder could not be looked at', () => made === null ? fsx.fstatSync(fd) : fsx.fstatSync(fd, { bigint: true }));
    if (!before.isDirectory()) throw lostFolder('the folder is not a plain folder');
    if (made !== null && `${before.dev}:${before.ino}` !== made) throw notTheFolderMade();
    if (Number(before.uid) !== uid) throw privateError("the folder is not the current user's");
    asked("the folder's permissions could not be set", () => fsx.fchmodSync(fd, 0o700));
    const after = asked('the folder could not be looked at', () => fsx.fstatSync(fd));
    if (!after.isDirectory()) throw privateError('the folder is not a plain folder');
    // Every permission bit, the set-user-id, set-group-id and sticky bits too (0o7000): a folder that keeps one of them is not 0700 - a set-group-id folder hands its group to what is made in it.
    if ((after.mode & 0o7777) !== 0o700) throw privateError("the folder's permissions are not 0700 after they were set");
    if (after.uid !== uid) throw privateError("the folder is not the current user's");
    // The file is made by NAME, so the name must still be the folder that was set: the same device and file number, and not a link. (What a name can become AFTER this look is the limit the top of
    // this file states: it takes an account that may rename entries in the folder's parent.)
    const named = folderStat(fsx, dir);
    if (named.isSymbolicLink() || !named.isDirectory() || named.dev !== after.dev || named.ino !== after.ino) throw lostFolder('the folder is not a plain folder');
  } catch (error) {
    identityLost = error?.identityLost;
    throw error;
  } finally {
    try {
      fsx.closeSync(fd);
    } catch (error) {
      // Replacing an identity-loss error here would let the caller try cleanup by name.
      if (!identityLost) throw error;
    }
  }
  return {
    verifyFile: (file, fileFd) => {
      // `mode` of openSync is subject to the umask, which can only take bits away: setting the mode on the descriptor makes the file exactly 0600 whatever it was.
      asked("the file's permissions could not be set", () => fsx.fchmodSync(fileFd, 0o600));
      const made = asked('the file could not be looked at', () => fsx.fstatSync(fileFd));
      if (!made.isFile()) throw privateError('the file is not a plain file');
      if ((made.mode & 0o7777) !== 0o600) throw privateError("the file's permissions are not 0600 after they were set");
      if (made.uid !== uid) throw privateError("the file is not the current user's");
      if (made.nlink !== 1) throw privateError('the file has another name');
    },
  };
}

// ---- the two entry points ---------------------------------------------------------------------------------------------------------------------------

/**
 * Makes `dir` - a folder that is there - the current user's alone, and checks that it is. Returns what is needed to check a file made in it (`verifyFile`) and the name the folder goes by
 * (`dir`). Throws an error with `code` 'PRIVATE_FOLDER' and a `reason` when it cannot be done.
 * @param {string} dir
 * @param {object} [deps] - test seams: `platform`, `run` (the process runner's spawnResultSync), `helper` (host/windows-access-helper.js: read, replace, spell), `env`, `fs`, `getuid`
 */
function lockDownFolder(dir, deps = {}) {
  // The folder by its own name: `plan/` names what `plan` leads to, so a link named with a trailing separator is looked through by the very look that is meant to see it.
  const windows = (deps.platform || process.platform) === 'win32';
  const named = withoutTrailingSeparators(dir, windows);
  // `dir` is the one name the folder goes by from here on: what was checked is what a file is made under (createPrivateFile).
  return { ...(windows ? lockDownWindows(named, deps) : lockDownPosix(named, deps)), dir: named };
}

// Keep the identity for both authorization and cleanup; an EPERM look cannot provide one until after the Windows replacement.
function lockDownMade(fsx, named, deps, windows, creation = { identity: null }) {
  if (windows) {
    try {
      creation.identity = plainFolder(fsx, named);
    } catch (error) {
      if (error.look !== 'EPERM') throw error;
      creation.denied = error;
    }
    return lockDownWindows(named, deps, creation);
  }
  creation.identity = folderAt(fsx, named);
  if (creation.identity === null) throw notTheFolderMade();
  return lockDownPosix(named, deps, creation.identity);
}

/**
 * MAKES the folder `dir` - its parent is there, and nothing is at the name: the make is exclusive and not recursive, and its failure is the system's own error (EEXIST, ENOENT) - and makes it the
 * current user's alone. A caller that needs a new private folder makes it HERE: on Windows a folder this has just made is the one that can be locked down by a single call (see the top of this
 * file); one that was made elsewhere is taken for a folder that may hold anything. Returns what lockDownFolder returns.
 * @param {string} dir
 * @param {object} [deps] - test seams: see lockDownFolder
 */
function makePrivateFolder(dir, deps = {}) {
  const windows = (deps.platform || process.platform) === 'win32';
  const named = withoutTrailingSeparators(dir, windows);
  const fsx = deps.fs || fs;
  fsx.mkdirSync(named);
  return { ...lockDownMade(fsx, named, deps, windows), dir: named };
}

// Windows: `C:\work\plan\` and `C:\work\plan/` -> `C:\work\plan` (both characters separate names there). Elsewhere only `/` does: `/tmp/plan//` -> `/tmp/plan`, and `/tmp/plan\` is left as it
// is - a backslash is a character of a name, and `plan\` is another folder than `plan`. A root (`/`, `C:\`) is left as it is: without its separator it is another path, or none.
function withoutTrailingSeparators(dir, windows) {
  const bare = String(dir).replace(windows ? /[\\/]+$/ : /\/+$/, '');
  return bare === '' || (windows && /^[A-Za-z]:$/.test(bare)) ? dir : bare;
}

// What fs.mkdtempSync ends a name with: six characters of letters and digits. https://nodejs.org/api/fs.html#fsmkdtempsyncprefix-options
const TEMP_NAME_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const TEMP_NAME_TRIES = 10;

// Which folder is at a name - its full device and file numbers - or null for a link, for what is not a folder, and for what cannot be looked at.
const lostFolder = (reason) => Object.assign(privateError(reason), { identityLost: true });
const notTheFolderMade = () => lostFolder('the folder is not the folder that was made');
function folderAt(fsx, dir) {
  try {
    const at = fsx.lstatSync(dir, { bigint: true });
    return at.isSymbolicLink() || !at.isDirectory() ? null : `${at.dev}:${at.ino}`;
  } catch {
    return null;
  }
}

/**
 * What `fs.mkdtempSync(start)` does - a new folder named `start` and six random characters, and its path - made HERE and made private before it is handed out. It is made 0700, as mkdtemp
 * makes a folder: on POSIX it is the user's alone from its first instant, whatever the umask, and a stop before its permissions are set and read back leaves nothing wider. On Windows it is "a
 * folder the lock-down has itself just made" and can take the one call of icacls if it can be looked at and named to that tool. A name that is there already is not used: another is drawn, at most
 * TEMP_NAME_TRIES times. A folder that could not be made private is removed only if its identity was read and still matches, and never after the lock-down reported identity loss.
 * @param {string} start - the path the folder's name starts with
 * @param {object} [deps] - test seams: see lockDownFolder; and `randomBytes`
 * @returns {string} the folder
 */
function makePrivateTempFolder(start, deps = {}) {
  const fsx = deps.fs || fs;
  const windows = (deps.platform || process.platform) === 'win32';
  const randomBytes = deps.randomBytes || crypto.randomBytes;
  for (let attempt = 1; ; attempt += 1) {
    const dir = `${start}${Array.from(randomBytes(6), (byte) => TEMP_NAME_CHARACTERS[byte % TEMP_NAME_CHARACTERS.length]).join('')}`;
    try {
      fsx.mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error && error.code === 'EEXIST' && attempt < TEMP_NAME_TRIES) continue;
      throw error;
    }
    const creation = { identity: null };
    try {
      lockDownMade(fsx, dir, deps, windows, creation);
      return dir;
    } catch (error) {
      // Where the lock-down said that the name is no longer the folder that was made, NOTHING is removed by name: what is there is not this call's.
      if (!error.identityLost && creation.identity !== null && folderAt(fsx, dir) === creation.identity) {
        try {
          fsx.rmdirSync(dir);
        } catch {
          // It stays, empty: the failure that is thrown is the one that matters.
        }
      }
      throw error;
    }
  }
}

// A file created EXCLUSIVELY under its name (`wx`: a name that is already there - a file, a link - is never written through) and EMPTY, checked before its first byte, and then written in one go.
function writeExclusive(fsx, folder, file, bytes) {
  const fd = fsx.openSync(file, 'wx', 0o600);
  try {
    folder.verifyFile(file, fd, true);
    fsx.writeFileSync(fd, bytes);
  } finally {
    fsx.closeSync(fd);
  }
}

/**
 * Writes `bytes` to `<dir>/<name>`, a file nobody but the current user can read: the folder is locked down and read back first, the file is created EXCLUSIVELY (`wx`: a name that is already there - a file, a
 * link - is never written through) and EMPTY, its permissions or access list are read back, and only then are the bytes written. So no value is ever in a place others can read, and a failure at any step leaves
 * no byte behind. Returns the file's path. The caller removes the folder, however this ends.
 * @param {string} dir - a folder that is there
 * @param {string} name - a plain file name
 * @param {Buffer|string} bytes
 * @param {object} [deps] - test seams: see lockDownFolder
 */
function createPrivateFile(dir, name, bytes, deps = {}) {
  if (typeof name !== 'string' || !/^[^\\/\u0000]+$/.test(name) || name === '.' || name === '..') throw privateError('the file name is not a plain file name');
  const fsx = deps.fs || fs;
  const folder = lockDownFolder(dir, deps);
  const file = path.join(folder.dir, name);
  writeExclusive(fsx, folder, file, bytes);
  return file;
}

// privateError and writeExclusive are for host/private-file-parts.js, which writes a private file that comes in parts.
module.exports = { createPrivateFile, lockDownFolder, makePrivateFolder, makePrivateTempFolder, parseUserSid, privateError, writeExclusive };
