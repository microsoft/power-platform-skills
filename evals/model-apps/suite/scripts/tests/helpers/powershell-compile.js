'use strict';
// A folder of the test's own for what Windows PowerShell's Add-Type writes as it compiles, removed once that PowerShell has gone.
//
// WHY: .NET's TempFileCollection compiles in the temporary folder. For an administrator, as on a hosted runner, it makes a folder there named by eight random characters (kkmvrtcg); it deletes the
// files after the compile, but that folder only when the collection is finalised, which Add-Type leaves to the end of the process. A PowerShell that is ended, or that gets too little processor time as
// it ends, exits without it - with status 0 in the second case - and the folder stays in the suite's temporary folder, which fails the run. A file another program still reads, a virus scanner say,
// stays in the same way. For anyone else the files are made in the temporary folder itself, and are left only by a PowerShell that is ended while it compiles.
// See: https://learn.microsoft.com/dotnet/api/system.codedom.compiler.tempfilecollection
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The PowerShell that runs `command`, an Add-Type, with that folder as its temporary one, and gives the process, and every child it starts after, the one it had. No backtick: callers put it in theirs.
const compiling = (command) => `$given = $env:TEMP, $env:TMP
$env:TEMP = $env:TMP = $env:POWERSHELL_COMPILE_FOLDER
$env:POWERSHELL_COMPILE_FOLDER = $null
try {
${command}
} finally { $env:TEMP, $env:TMP = $given }`;

/** The folder of one PowerShell: `env`, what its environment gets for `compiling`, and `remove()`, for when it has gone. */
function compileFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-compile-'));
  return { env: { POWERSHELL_COMPILE_FOLDER: dir }, remove: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }) };
}

module.exports = { compiling, compileFolder };
