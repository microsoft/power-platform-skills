'use strict';
// The two kinds of parent a new Windows folder can be made under, for the tests that make a folder and lock it down with the real programs (private-folder-lockdown.test.js,
// windows-access-helper.test.js). Windows only.
//
// A folder made with no list of its own takes its entries from its parent, and HOW depends on the parent's list:
//   - AUTO-INHERITED (`D:AI(…)`, `D:PAI(…)`: what the system's current writers — icacls, .NET, Explorer — leave): the new folder's entries are marked inherited, and `cacls` prints
//       D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;<user>)
//     The lock-down's one call of icacls (inheritance off, the user's grant) takes every one of them away: the folder is the user's alone.
//   - NOT auto-inherited (`D:(…)`, `D:P(…)`: a list written by a writer older than automatic inheritance, as a user profile's own folder is — `D:P(…)` — and with it the profile's
//     default temporary folder, `%LOCALAPPDATA%\Temp`, which is the suite's temporary folder on a hosted Windows runner): the new folder's list is not marked auto-inherited either, and
//     `cacls` prints
//       D:(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;<user>)
//     What the one call then leaves depends on the FILE SYSTEM, though `cacls` (and .NET) print the same list on both (measured):
//       NTFS — the system volume, and a hosted runner's temporary folder: the entries are the folder's OWN, the call keeps them, and leaves
//         D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;<user>)
//       so the lock-down replaces the list whole (host/private-folder.js);
//       ReFS — a Dev Drive, say: the call takes them away as it does inherited ones, and the folder is the user's alone after it.
//     So what the one call leaves is asked of the system, on a folder made beside the one a test makes (whatOneCallLeaves), never read off the parent's list.
// Which kind the suite's temporary folder is depends on the machine (a developer's TEMP elsewhere is often the first, a runner's the second), so a test that makes folders makes them under
// BOTH: the temporary folder as it is, and a folder this fixture gives a list that is not auto-inherited (on the temporary folder's volume: on NTFS, the case a hosted runner meets).
// See: https://learn.microsoft.com/windows/win32/secauthz/automatic-propagation-of-inheritable-aces ,
//      https://learn.microsoft.com/windows/win32/secauthz/security-descriptor-control and https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-setfilesecurityw
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./temp-dirs.js');
const { compiling, compileFolder } = require('./powershell-compile.js');

const system32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
// `whoami /user /fo csv /nh` prints one line: "contoso\maker","S-1-12-1-1111111111-2222222222-3333333333-4444444444". Asked once a process.
let sid;
const userSid = () => sid || (sid = /"(S-1-\d+(?:-\d+)+)"/.exec(spawnSync(path.join(system32(), 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).stdout)[1]);
// `cacls <path> /S` prints the path, a space and the list in double quotes: C:\work\plan "D:AI(A;OICIID;FA;;;SY)…".
function caclsList(target) {
  const done = spawnSync(path.join(system32(), 'cacls.exe'), [target, '/S'], { encoding: 'utf8', windowsHide: true });
  assert.strictEqual(done.status, 0, 'fixture: cacls prints the list');
  return /"(D:.*)"\s*$/s.exec(done.stdout)[1];
}

// The entries of a list, each `(…)`: none of the lists here has a condition, the one kind of entry with parentheses inside it.
const entriesOf = (list) => list.match(/\([^()]*\)/g) || [];

/**
 * What the lock-down's one call of icacls (host/private-folder.js lockDownWindows: `icacls <dir> /inheritance:r /grant:r *<SID>:(OI)(CI)F /L`) leaves on a folder made in `parent`, as
 * `cacls` prints it — asked of a folder made there for that, and removed again. It is the user's list alone where the parent hands its entries down as inherited ones, and not where they
 * are the folder's own (see above).
 * @param {string} parent
 * @returns {string}
 */
function whatOneCallLeaves(parent) {
  const probe = fs.mkdtempSync(path.join(parent, 'probe-'));
  try {
    const done = spawnSync(path.join(system32(), 'icacls.exe'), [probe, '/inheritance:r', '/grant:r', `*${userSid()}:(OI)(CI)F`, '/L'], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(done.status, 0, `fixture: icacls changes the probe's list: ${done.stdout}${done.stderr}`);
    return caclsList(probe);
  } finally {
    fs.rmdirSync(probe);
  }
}

// The list the fixture writes: the entries a user profile hands down, as the profile writes them — SYSTEM, Administrators and the user, full control, to every folder and file below,
// and no flag of automatic inheritance. It is written by SetFileSecurityW, the writer that stores a list as it is given: every current writer (icacls, cacls /S:, .NET's
// SetAccessControl) marks the list auto-inherited, so none of them can make this kind of parent. PowerShell compiles the one declaration it needs (about a second, once a process).
const LEGACY_WRITE = `
$ErrorActionPreference = 'Stop'
${compiling(`$legacy = Add-Type -Namespace ModelAppsTests -Name LegacyAcl -PassThru -MemberDefinition '[DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool SetFileSecurityW(string name, int what, byte[] descriptor);'`)}
$sd = New-Object System.Security.AccessControl.RawSecurityDescriptor $env:LIST
$bytes = New-Object byte[] $sd.BinaryLength
$sd.GetBinaryForm($bytes, 0)
# 4: DACL_SECURITY_INFORMATION, the access list and nothing else.
if (-not $legacy::SetFileSecurityW($env:DIR, 4, $bytes)) { throw ('SetFileSecurityW failed: ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
`;
let legacyRoot = null;
/**
 * A new, empty folder whose parent's list is NOT auto-inherited, so that a folder made in it holds its parent's entries in a list that is not either (what the one call of icacls leaves on
 * that then depends on the file system: see above). The folders are made in ONE folder of the suite's
 * temporary folder (made on first use, and removed with the test file's other folders) that the fixture gives such a list; a folder made in it, and every folder made in that, has it too
 * (checked here, so that a machine where it does not hold fails here, and not in the test that uses it).
 * @param {string} prefix - the start of the folder's name (mkdtemp adds six random characters)
 * @returns {string}
 */
function notAutoInheritedDir(prefix) {
  if (!legacyRoot) {
    const root = makeTempDir('legacy-parent-');
    const list = `D:(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${userSid()})`;
    // Without the module path of a newer PowerShell this process may have been started from, which Windows PowerShell cannot load its own modules with.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
    const folder = compileFolder();
    const written = spawnSync(path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', LEGACY_WRITE], { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...env, ...folder.env, DIR: root, LIST: list } });
    folder.remove();
    assert.strictEqual(written.status, 0, `fixture: the folder is given a list that is not auto-inherited: ${written.stderr}`);
    legacyRoot = root;
  }
  const dir = fs.mkdtempSync(path.join(legacyRoot, prefix));
  const held = caclsList(dir);
  assert.ok(/^D:\(/.test(held) && entriesOf(held).length === 3 && !entriesOf(held).some((one) => /^\([A-Z]+;[A-Z]*ID/.test(one)), `fixture: a folder made there holds its parent's three entries, none marked inherited, in a list not marked auto-inherited: ${held}`);
  return dir;
}

// Each kind of parent, by a name a test can say, and how to make a new, empty folder of it.
const PARENT_KINDS = [
  ['the temporary folder', makeTempDir],
  ['a parent whose list is not auto-inherited', notAutoInheritedDir],
];

module.exports = { PARENT_KINDS, notAutoInheritedDir, whatOneCallLeaves, entriesOf };
