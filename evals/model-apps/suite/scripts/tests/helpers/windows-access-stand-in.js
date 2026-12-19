'use strict';
// A stand-in for the machine that host/private-folder.js asks on Windows: the programs it starts (`whoami`, `cacls`, `icacls` — its `run` seam) and the helper it asks (host/windows-access-helper.js —
// its `helper` seam). It keeps ONE thing per path, as text: the access list. Nothing here reads a list: `cacls` prints the text a path has, the one `icacls` call and the helper's replacement set a
// path's text, and what the lock-down makes of a reply is the lock-down's own business — which is what its tests are about.
//
//   lists      { [path]: text }   what each path has at the start. A path that is not named has `fileList` (a file made in a private folder: the one entry it hands down).
//   writes     (sid) => text      how this machine writes the user: the SID in full (an ordinary user), or a two-letter name (`LA` for the machine's own Administrator)
//   icaclsLeaves (list) => text   what the one call leaves on a folder: the user's alone, unless the test says otherwise (a folder made where nothing is inherited keeps its maker's default list)
//   fail       (name, args) => answer | undefined      an answer to give INSTEAD — for a program (`cacls`), or a request of the helper (`helper.read`) — or undefined for the stand-in's own
//   prints     (path) => text     the path `cacls` prints for the one it was asked: the stored spelling, where the test says the folder was asked for in another letter case
//   powershell false: Windows PowerShell cannot be used on this machine — no request of the helper has an answer
// `calls` is every program started and every request made, in order: ['cacls', 'C:\\work\\plan', '/S', '/L'], ['helper.replace', '\\\\?\\C:\\work\\plan', 'D:PAI(…)'].
const SID = 'S-1-12-1-1111111111-2222222222-3333333333-4444444444';
const WIN_ENV = { SystemRoot: 'C:\\Windows', PATH: 'C:\\evil;C:\\Windows\\System32;C:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
// The two texts that certify (host/private-folder.js): a folder that is the account's alone, and a file made in it.
const E = (account = SID) => `D:PAI(A;OICI;FA;;;${account})`;
const EF = (account = SID) => `D:AI(A;ID;FA;;;${account})`;
const unprefixed = (p) => String(p).replace(/^\\\\\?\\/, '');
const exited = (status, stdout = '') => ({ status, stdout, stderr: '', error: undefined });
const notStarted = (name, code = 'ENOENT') => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error(`spawn ${name} ${code}`), { code }) });

function machine({ sid = SID, lists = {}, writes = (account) => account, fileList, icaclsLeaves, fail = () => undefined, powershell = true, prints = (asked) => asked } = {}) {
  const calls = [];
  const lookups = [];
  const state = new Map(Object.entries(lists));
  const written = (list) => String(list).split(sid).join(writes(sid));
  const listOf = (target) => (state.has(target) ? state.get(target) : fileList === undefined ? EF(writes(sid)) : fileList);
  const run = (name, args, options, lookup) => {
    calls.push([name, ...args]);
    lookups.push({ name, args, options, lookup });
    const instead = fail(name, args);
    if (instead !== undefined) return instead;
    if (name === 'whoami') return exited(0, `"contoso\\maker","${sid}"\r\n`);
    // What `cacls <path> /S /L` prints: the path, a space, the list in double quotes, CR LF and an empty line.
    if (name === 'cacls') return exited(0, `${prints(args[0])} "${listOf(args[0])}"\r\n\r\n`);
    if (name === 'icacls') {
      state.set(args[0], icaclsLeaves ? icaclsLeaves(state.get(args[0])) : written(E(sid)));
      return exited(0, `processed file: ${args[0]}\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n`);
    }
    throw new Error(`the stand-in has no program ${name}`);
  };
  const request = (verb, values, answer) => {
    calls.push([`helper.${verb}`, ...values]);
    const instead = fail(`helper.${verb}`, values);
    if (instead !== undefined) return instead;
    return answer();
  };
  const helper = {
    read: (literal) => request('read', [literal], () => (powershell ? { name: literal, access: listOf(unprefixed(literal)) } : null)),
    replace: (literal, list) => request('replace', [literal, list], () => {
      if (!powershell) return false;
      state.set(unprefixed(literal), written(list));
      return true;
    }),
    spell: (list) => request('spell', [list], () => (powershell ? written(list) : null)),
  };
  const deps = (extra = {}) => ({ platform: 'win32', run, helper, env: WIN_ENV, ...extra });
  return { run, helper, calls, lookups, state, deps, listOf };
}

module.exports = { machine, SID, WIN_ENV, E, EF, exited, notStarted, unprefixed };
