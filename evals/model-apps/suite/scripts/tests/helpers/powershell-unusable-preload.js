'use strict';
// Makes Windows PowerShell unusable for the process it is loaded into with --require, and for its threads (which take the same start options), in the way POWERSHELL_WAY names:
//   absent        there is no such program: starting it is ENOENT
//   blocked       the program is there and the system refuses to start it (a file that is no program: the same failure to Node, an error from spawn)
//   constrained   it runs, held to the constrained language, which refuses method calls: https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_language_modes
//   silent        it starts and never answers; the helper's bounds are shortened, so that the wait is the test's
//   machine       nothing is changed here: the machine's own policy is what is tested
// Every other program is started as it is.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const way = process.env.POWERSHELL_WAY;
const isPowerShell = (file) => /^powershell(?:\.exe)?$/i.test(path.win32.basename(String(file)));
const CONSTRAINED = "$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage';";
function instead(file, args) {
  if (way === 'absent') return [path.join(os.tmpdir(), 'no-such-program.exe'), args];
  if (way === 'blocked') {
    const no = path.join(os.tmpdir(), 'not-a-program.exe');
    if (!fs.existsSync(no)) fs.writeFileSync(no, 'not a program');
    return [no, args];
  }
  const at = args.findIndex((arg) => /^-(?:Command|EncodedCommand)$/i.test(arg));
  const script = /^-Enc/i.test(args[at]) ? Buffer.from(args[at + 1], 'base64').toString('utf16le') : args[at + 1];
  return [file, [...args.slice(0, at), '-Command', way === 'silent' ? '$null=[Console]::In.ReadLine();$null=[Console]::In.ReadLine();Start-Sleep 60' : CONSTRAINED + script]];
}
if (way !== 'machine') {
  for (const name of ['spawn', 'spawnSync']) {
    const real = childProcess[name];
    childProcess[name] = function start(file, args, options) {
      if (!isPowerShell(file)) return real.apply(this, arguments);
      const [program, given] = instead(file, args);
      return real.call(this, program, given, name === 'spawnSync' && way === 'silent' ? { ...options, timeout: 500 } : options);
    };
  }
}
