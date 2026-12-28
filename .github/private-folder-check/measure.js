'use strict';
// How long a private folder takes under the account that runs this, and whether it is made: node measure.js <name>=<checkout> [<name>=<checkout> ...]
// Each measurement is a process of its own. "new home" is a home folder nothing was ever started from; "same home" is that one again.
const { spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const versions = process.argv.slice(2).filter((a) => a.includes('=')).map((a) => a.split('=')).map(([name, at]) => ({ name, host: path.resolve(at, 'plugins', 'model-apps', 'scripts', 'host') }));
const ROUNDS = Number(process.env.ROUNDS || 5);
const system = process.env.SystemRoot;
const s32 = (file) => path.join(system, 'System32', file);
const POWERSHELL = s32('WindowsPowerShell\\v1.0\\powershell.exe');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'measure-'));
const say = (line) => console.log(line);
let made = 0;
const home = () => { made += 1; const at = path.join(base, `h${made}`); fs.mkdirSync(at); return at; };
const bare = (at) => ({ SystemRoot: system, SystemDrive: process.env.SystemDrive, PATH: s32(''), USERPROFILE: at, HOME: at, TEMP: at, TMP: at, APPDATA: path.join(at, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(at, 'AppData', 'Local') });
const own = () => { const env = { ...process.env }; delete env.PSModulePath; return env; };

const CODE = `const p=require(process.argv[1]);const fs=require('fs');const t=Date.now();let r='made';let d=process.argv[2];
try{if(p.makePrivateFolder)p.makePrivateFolder(d);else{fs.mkdirSync(d);p.lockDownFolder(d)}}catch(e){r='REFUSED: '+e.message}
console.log(JSON.stringify([r,Date.now()-t]));process.exit(0)`;
function folder(version, env, where, name) {
  const r = spawnSync(process.execPath, ['-e', CODE, path.join(version.host, 'private-folder.js'), path.join(where, name)], { env, encoding: 'utf8', timeout: 240000 });
  try { return [...JSON.parse(r.stdout.trim().split('\n').pop()), r.stderr.trim()]; } catch { return [`FAILED ${(r.stderr || String(r.error)).slice(0, 200)}`, -1, '']; }
}
const results = {};
let refused = 0;
function note(version, kind, [what, ms, said]) {
  ((results[kind] ||= {})[version.name] ||= []).push(what === 'made' ? ms : `${what.startsWith('REFUSED') ? 'refused' : 'failed'} ${ms}`);
  if (what !== 'made') { refused += version === versions[versions.length - 1] ? 1 : 0; say(`  ${version.name}, ${kind}: ${what} (${ms} ms)`); }
  if (said) say(`  ${version.name}, ${kind}, stderr: ${said}`);
}

// The helper's program alone, in parts: until `ready`, and until its first answer.
function parts(script, env, request) {
  return new Promise((resolve) => {
    const from = Date.now();
    let ready = null;
    let text = '';
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const end = (answer) => { clearTimeout(timer); child.kill(); resolve(`ready ${ready} answer ${answer}`); };
    const timer = setTimeout(() => end('none in 180 s'), 180000);
    child.stdout.on('data', (chunk) => {
      text += chunk;
      const lines = text.split(/\r?\n/);
      if (ready === null && lines[0] === 'ready' && lines.length > 1) { ready = Date.now() - from; child.stdin.write(`${request}\n`); }
      if (lines.length > 2) end(`${lines[1].split(' ')[1]} ${Date.now() - from}`);
    });
    child.on('exit', () => end('ended'));
  });
}
const utf16 = (t) => Buffer.from(t, 'utf16le').toString('base64');

(async () => {
  const who = /"(S-1-[\d-]+)"/.exec(spawnSync(s32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout)[1];
  const spell = `1 spell ${utf16(`D:PAI(A;OICI;FA;;;${who})`)}`;
  say(`account id ends in -${who.split('-').pop()}, ${os.cpus().length} processors, ${os.release()}`);
  const scripts = versions.map((v) => { try { return { name: v.name, script: require(path.join(v.host, 'windows-access-helper.js')).limits.script }; } catch { return null; } }).filter(Boolean);
  const modules = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', "$env:PSModulePath -split ';' | ForEach-Object { $_ + ' ' + @([IO.Directory]::GetDirectories($_)).Count }"], { env: own(), encoding: 'utf8' });
  say(`modules installed:\n${modules.stdout.trim()}`);

  if (scripts.length) {
    say('the helper alone, milliseconds (the very first of this machine first):');
    for (const round of [1, 2]) for (const { name, script } of [...scripts].reverse()) say(`  ${round} ${name.padEnd(10)} new home   ${await parts(script, bare(home()), spell)}`);
    for (const { name, script } of scripts) say(`    ${name.padEnd(10)} own home   ${await parts(script, own(), spell)}`);
    // WHY: the same program where it can see no module but Windows' own, and where the home holds the list of modules that the account's own home has.
    const old = scripts[0].script;
    say(`    ${scripts[0].name.padEnd(10)} new home, only Windows' own modules   ${await parts(`$env:PSModulePath=$PSHOME+'\\Modules';${old}`, bare(home()), spell)}`);
    const list = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'PowerShell', 'ModuleAnalysisCache');
    if (fs.existsSync(list)) {
      const at = home();
      const to = path.join(at, 'AppData', 'Local', 'Microsoft', 'Windows', 'PowerShell');
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(list, path.join(to, 'ModuleAnalysisCache'));
      say(`    ${scripts[0].name.padEnd(10)} new home, with the module list copied in   ${await parts(old, bare(at), spell)}`);
    }
    say(`    a Windows PowerShell that does nothing, new home   ${(() => { const t = Date.now(); spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', 'exit'], { env: bare(home()) }); return Date.now() - t; })()}`);
  }

  say('making a private folder:');
  for (let round = 1; round <= ROUNDS; round += 1) {
    for (const version of versions) {
      const at = home();
      note(version, 'new home', folder(version, bare(at), at, 'plan'));
      note(version, 'same home', folder(version, bare(at), at, 'plan2'));
      note(version, 'new home, not ASCII', (() => { const b = home(); return folder(version, bare(b), b, 'caf\u00e9'); })());
      const c = home();
      note(version, 'own home', folder(version, own(), c, 'plan'));
    }
  }
  if (process.env.BUSY) {
    // Two programs a processor that do nothing but calculate, as a build agent at work.
    const busy = os.cpus().flatMap(() => [1, 2]).map(() => spawn(process.execPath, ['-e', 'for(;;);'], { stdio: 'ignore' }));
    for (let round = 1; round <= ROUNDS; round += 1) for (const version of versions) { const at = home(); note(version, 'new home, busy machine', folder(version, bare(at), at, 'plan')); }
    for (const child of busy) child.kill();
  }
  for (const [kind, by] of Object.entries(results)) for (const [name, all] of Object.entries(by)) say(`  ${kind.padEnd(24)} ${name.padEnd(10)} ${all.join(' | ')}`);
  say(refused ? `${refused} refused by ${versions[versions.length - 1].name}` : `none refused by ${versions[versions.length - 1].name}`);
  process.exitCode = refused ? 1 : 0;
})();
