'use strict';
// Who may open each file and folder a command leaves behind, on Windows: what `icacls <folder> /save <file> /T` writes, one entry in two lines of UTF-16:
//   run-1\app\plan.json
//   D:PAI(A;;FA;;;SY)(A;;FA;;;S-1-5-21-…-1001)
// The access strings: https://learn.microsoft.com/windows/win32/secauthz/security-descriptor-string-format and …/ace-strings
// The account of the run is written <user>, however Windows spells it: its number, or LA for the machine's built-in Administrator. Every other name stays.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const system = (name) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name);

let sid = null;
/** The SID of the account this runs as: "DOMAIN\name","S-1-5-21-…-500". */
function userSid() {
  if (!sid) { const r = spawnSync(system('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }); sid = (/"(S-1-[\d-]+)"\s*$/.exec(r.stdout || '') || [])[1]; if (!sid) throw new Error(`whoami did not name the account: ${r.stdout}${r.stderr}`); }
  return sid;
}
const account = () => (process.platform === 'win32' && /^S-1-5-21-.*-500$/.test(userSid()) ? 'administrator' : 'user');

// The generic rights a folder hands on, as the file that takes them over has them.
const GIVEN = { GA: 'FA', GXGR: '0x1200a9', SDGXGWGR: '0x1301bf' };
/** An access list, read: whether it is closed to the folder's entries, and each entry. */
function read(sddl, me) {
  const m = /^D:([A-Z_]*)((?:\([^()]*\))*)$/.exec(sddl);
  if (!m || /NO_ACCESS_CONTROL/.test(m[1])) return { text: m ? 'anyone' : `of a form not known: ${sddl}`, entries: [] };
  const entries = [...m[2].matchAll(/\(([^;]*);([^;]*);([^;]*);([^;]*);([^;]*);([^)]*)\)/g)].map(([, type, flags, rights, , , who]) => {
    const pairs = flags.match(/../g) || [];
    return { type, rights: GIVEN[rights] || rights, taken: pairs.includes('ID'), flags: pairs.filter((f) => f !== 'ID').join(''), who: who === me || (who === 'LA' && /-500$/.test(me)) ? '<user>' : who };
  });
  return { closed: /P/.test(m[1].replace(/AI|AR/g, '')), entries };
}
/**
 * An access list as one text. `as its folder`: every entry is one the folder gives (CO, the creator, is <user>, or the administrators for an administrator), so
 * nobody else may open it, and where the run's own folder stands on the machine is not in the text. Else `own` entries, set on the file itself, and those `from the folder`.
 */
function textOf(sddl, me, folder = null) {
  const a = read(sddl, me);
  if (a.text) return a.text;
  if (folder && !folder.text && !a.closed) {
    const gives = (e) => folder.entries.some((f) => f.type === e.type && f.rights === e.rights && (f.who === e.who || (f.who === 'CO' && ['<user>', 'BA'].includes(e.who))));
    if (a.entries.length && a.entries.every(gives)) return 'as its folder';
  }
  const text = (e) => [e.type === 'A' ? null : e.type, e.who, e.rights, e.flags].filter(Boolean).join(' ');
  // The order of entries that all allow says nothing; where one denies, the order is kept.
  const list = (taken) => { const of = a.entries.filter((e) => e.taken === taken).map(text); return a.entries.some((e) => /^(?:D|OD|XD)$/.test(e.type)) ? of : of.sort(); };
  const [own, taken] = [list(false), list(true)];
  return [a.closed ? 'closed to the folder\'s' : null, own.length ? `own [${own.join(', ')}]` : null, taken.length ? `from the folder [${taken.join(', ')}]` : null].filter(Boolean).join(', ') || 'no one';
}

/** Map of '/'-separated path under `dir` to its access. One that cannot be read is an error; one that is not in it, the recorder names. */
function accessOf(dir) {
  const file = path.join(path.dirname(dir), `${path.basename(dir)}.access`);
  // /L: a link's own access, and what it leads to is not gone into. /C: go on after one that cannot be read.
  const { status, stderr } = spawnSync(system('icacls.exe'), [dir, '/save', file, '/T', '/C', '/L', '/Q'], { encoding: 'utf8', windowsHide: true });
  if (status !== 0) throw new Error(`icacls ended ${status}: who may open the files of ${dir} is not known: ${String(stderr).trim().slice(0, 300)}`);
  const lines = fs.readFileSync(file, 'utf16le').replace(/^\uFEFF/, '').split(/\r?\n/);
  fs.rmSync(file);
  const sddl = new Map();
  for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i]) sddl.set(lines[i], lines[i + 1]);
  const folders = new Map();
  const folderOf = (name) => { const at = path.dirname(name); if (!sddl.has(at)) return null; if (!folders.has(at)) folders.set(at, read(sddl.get(at), userSid())); return folders.get(at); };
  const top = `${path.basename(dir)}\\`;
  return new Map([...sddl].filter(([name]) => name.startsWith(top)).map(([name, list]) => [name.slice(top.length).replace(/\\/g, '/'), textOf(list, userSid(), folderOf(name))]));
}

const split = (value) => { const m = /^(.*?) access (.*?)( \(mode was \d+\))?$/s.exec(value === null || value === undefined ? '' : String(value)); return m ? { value: `${m[1]}${m[3] || ''}`, access: m[2] } : { value: value === undefined ? null : value, access: null }; };
/**
 * Takes the access out of each `files` difference and makes it a difference of its own (part `access`), so that what a file holds and who may open it are
 * judged apart. A file that only the version under test leaves is one unless its access is that of its folder, which is compared by itself; who could open a file that is not left any more is none.
 */
function apart(differences) {
  const out = [];
  for (const d of differences) {
    if (d.part !== 'files') { out.push(d); continue; }
    const [a, b] = [split(d.before), split(d.after)];
    // `mode 666 -> 666`: nothing but the access of a file that was there before the command.
    const value = (x) => (x.value !== null && /^mode (\d+) -> \1$/.test(x.value) ? null : x.value);
    const change = (x, y) => (x === null ? 'added' : y === null ? 'removed' : 'changed');
    if (value(a) !== value(b)) out.push({ ...d, change: change(value(a), value(b)), before: value(a), after: value(b), access: [a.access, b.access] });
    // A file neither version made says its access only when that changed; one that only one version made is told by the rule above.
    const gone = value(a) !== null && value(b) === null && b.value === null;
    const fresh = value(b) !== null && a.value === null && b.access === 'as its folder';
    if (a.access !== b.access && !gone && !fresh) out.push({ ...d, part: 'access', change: change(a.access, b.access), before: a.access, after: b.access });
  }
  return out;
}
/** Whether every file a recording holds says who may open it: `access not read` on both versions is no agreement. */
const recorded = (recording) => Object.values(recording.scenarios).every((s) => Object.values(s.files || {}).every((v) => /^removed /.test(v) || / access (?!not read)/.test(v)));

module.exports = { account, accessOf, read, textOf, apart, recorded };