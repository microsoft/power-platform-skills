'use strict';
// The descriptor life of the page-create record, judged from what the capture beneath the preload saw (helpers/strict-page-boot.js), not from
// the trace's text. The trace names a descriptor by the path the preload last opened under that number (`fd:<path>`) and a numeric
// `readFileSync(fd)` only by its type (`number`), so a reused number, or another live descriptor, reads like the record's own. Here each
// record descriptor is a GENERATION: the open that made it (number, flags, mode) and the physical identity of what it opened (bigint device
// and inode from the capture's proof sidecar), retired by its own successful close. Every later use names its number, and the proof says
// what that number was at the time of the use.
//
// Capture entries (["c", ordinal, class, op, target, fd, extra, outcome]) are bound one for one to the trace line the preload wrote for the
// same public call: the capture writes its entry when the call returns, the preload its line right after, so the binding is the next `fs`
// trace line of the same operation. A pass-through entry (a call the preload does not trace: from node's own code, or nested in another fs
// call) is never bound to a trace line and never authorises anything. Proof lines are [ordinal, pid, fd, identity, bytes(base64)], identity
// [dev, ino, nlink, mode, size, uid] or ["!", code].
//
// The record's two descriptor lives, as the product makes them (Windows; POSIX adds its own platform checks, registered only there):
//   write:  readFileSync(name) ENOENT -> folder made and made private -> openSync(name, "wx", 0o600) -> fstatSync(fd) (nonzero identity)
//           -> the file's ACL verified (`cacls <file> /S /L`) -> writeSync(fd) slices covering the expected bytes in order -> fstatSync(fd)
//           (size) -> fsyncSync(fd) -> closeSync(fd), all before the first dispatch
//   remove: lstatSync(name) (plain, one link) -> openSync(name, "r") -> fstatSync(fd) (the name's identity) -> readFileSync(fd) (the bytes
//           written) -> closeSync(fd) -> lstatSync(name) (the same identity) -> unlinkSync(name)
// A failed partial write may be cleaned up by identity alone; a completed write never may.
//
// POSIX (host/private-folder.js lockDownPosix; registered only there) makes the folder private through ONE descriptor, and the file through its own:
//   folder: [mkdirSync(folder) -> lstatSync(folder) (the made identity)] -> openSync(folder, O_RDONLY|O_DIRECTORY|O_NOFOLLOW) -> fstatSync(fd) (that
//           identity) -> fchmodSync(fd, 0o700) -> fstatSync(fd) (mode 0700, the current user) -> lstatSync(folder) (the same identity) -> closeSync(fd)
//   file:   openSync(name, "wx", 0o600) -> fstatSync(fd) -> fchmodSync(fd, 0o600) -> fstatSync(fd) (a plain file, mode 0600, the user, one link)
//           -> the writes above
// The flags are the native constants of the judging system (the run's own), compared as the number the call was given.

const ASYNC_OR_OWN = /^(?:promises\.|mkdtempSync$)/;

/** Binds a sequence's capture entries to its trace lines. `parsed`: entries with { src, kind, ev, c } ; `proof`: Map ordinal -> proof line. */
function bind(parsed, proof) {
  const pending = [];
  const problems = [];
  for (const e of parsed) {
    if (e.src === 'c') {
      if (e.c.cls === 'public') pending.push(e.c);
      continue;
    }
    if (e.src !== 't' || e.kind !== 'fs') continue;
    const op = e.ev[1];
    const k = pending.findIndex((c) => c.op === op);
    if (k < 0) { if (!ASYNC_OR_OWN.test(op)) problems.push({ e, why: `a traced ${op} with no capture of its call` }); continue; }
    // The capture of the same call is the oldest unbound one of that operation: two calls of one operation cannot overlap synchronously.
    if (k !== 0) problems.push({ e, why: `a capture of another operation (${pending[0].op}) was left unbound before this ${op}` });
    const c = pending.splice(k, 1)[0];
    e.call = { ...c, proof: proof.get(c.ord) || null };
  }
  for (const c of pending) problems.push({ e: null, why: `a captured public ${c.op} with no trace line`, ord: c.ord });
  return problems;
}

const isId = (id) => Array.isArray(id) && id.length >= 5 && id[0] !== '!';
const TYPE = { dir: 0o040000, file: 0o100000 };
const sameFile = (a, b) => isId(a) && isId(b) && a[0] === b[0] && a[1] === b[1];

/**
 * The record's descriptor operations of one sequence, in order. `events`: the sequence's parsed entries, record ones marked `rec`; `ctx`:
 * { P (strict-page-rules.js plan), side, where, record (strict-page-platform.js expectedRecord), expected (Buffer|null: the exact bytes),
 *   platform: 'win32'|'posix', isAcl(launch or helper request event) -> 'folder'|'file'|null, folder (the record folder's token), uid (POSIX) }. Answers [rejection].
 */
function lifecycle(events, ctx) {
  const { P, record } = ctx;
  const out = [];
  const R = (id, e, why) => out.push(P.reject(id, { event: e ? JSON.stringify(e.key) : null, side: ctx.side, why, where: ctx.where }));
  const fds = new Map();
  const gens = [];
  let gen = 0;
  let lastWrite = null;
  let nameSeen = null;
  let dispatched = false;
  const posix = ctx.platform === 'posix';
  const { O_RDONLY = 0, O_DIRECTORY = 0, O_NOFOLLOW = 0 } = require('node:fs').constants;
  let folderMade = false;
  let folderLook = null;
  const liveRecord = () => gens.filter((g) => g.owner === 'record' && !g.closed);
  const drain = (e, why, pick = () => true) => {
    if (!P.on('fd.drain')) return;
    for (const g of liveRecord().filter(pick)) { R('fd.drain', e, `${why}: record generation ${g.gen} (descriptor ${g.fd}) still open`); g.closed = 'drained'; }
  };
  for (const e of events) {
    // The record is written inside the create's beforeSend, after the reads that come first, so "before the first dispatch" means before the
    // first dispatch that follows the write: a written record must be closed by every dispatch after it, not only by the run's first.
    if (e.src === 't' && e.kind === 'dispatch') { dispatched = true; drain(e, 'a dispatch', (g) => g.mode === 'write'); }
    // A verification of the record's ACL: a `cacls` launch, or, on the named fallback, a read request to the PowerShell helper.
    if (e.src === 'o' && (e.kind === 'launch' || (e.kind === 'port' && e.facts[0] === 'post')) && e.rec && ctx.isAcl) {
      const which = ctx.isAcl(e);
      const g = liveRecord().find((x) => x.mode === 'write');
      if (which === 'file' && g) g.platform = true;
      continue;
    }
    if (e.src !== 't' || e.kind !== 'fs' || !e.call) continue;
    const c = e.call;
    const id = c.proof ? c.proof[3] : null;
    // Every descriptor this sequence opens, the record's or not: a number reused by another open is not the record's.
    if (c.op === 'openSync' && c.outcome === 'ok') {
      const fd = c.extra[2];
      const g = { gen: (gen += 1), fd, owner: e.rec ? 'record' : 'other', target: c.target, flags: c.extra[0], mode: c.extra[1], id, writes: [], cursor: 0 };
      g.mode = e.rec ? (c.extra[0] === 'wx' ? 'write' : ctx.folder && c.target === ctx.folder ? 'dir' : 'read') : 'other';
      if (posix && g.mode === 'dir') {
        if (P.on('fd.posix-flags') && Number(c.extra[0]) !== (O_RDONLY | O_DIRECTORY | O_NOFOLLOW)) R('fd.posix-flags', e, `the folder is opened with ${c.extra[0]}, not as a folder that is never a link`);
        else if (P.on('fd.posix-dir') && folderMade && !sameFile(id, folderLook)) R('fd.posix-dir', e, 'the folder opened is not the folder that was made');
      }
      g.flagsGiven = c.extra[0];
      g.modeGiven = c.extra[1];
      fds.set(fd, g);
      gens.push(g);
      if (e.rec && g.mode === 'read') g.name = nameSeen;
      continue;
    }
    if (!e.rec) {
      if (c.op === 'closeSync' && c.outcome === 'ok' && fds.has(c.fd) && fds.get(c.fd).owner === 'other') fds.get(c.fd).closed = true;
      continue;
    }
    if (ctx.folder && c.target === ctx.folder && (c.op === 'mkdirSync' || c.op === 'lstatSync')) {
      if (c.op === 'mkdirSync') folderMade = c.outcome === 'ok';
      else if (c.outcome === 'ok') {
        folderLook = id;
        for (const g of liveRecord()) if (g.mode === 'dir') g.finalLook = id;
      }
      continue;
    }
    if (c.op === 'lstatSync' && c.target === record.file) {
      if (c.outcome === 'ok') nameSeen = { e, id, plain: isId(id) && id[2] === 1 && (Number(id[3]) & 0o170000) === 0o100000 };
      const g = gens.filter((x) => x.owner === 'record' && x.mode === 'read').pop();
      if (g && g.closed) g.finalName = nameSeen;
      continue;
    }
    if (c.op === 'unlinkSync' && c.target === record.file) { unlink(e, c, id); continue; }
    if (c.fd === null) continue;
    // ---- a use of a descriptor --------------------------------------------------------------------------------------------------------
    let g = fds.get(c.fd);
    if (!(g && g.owner === 'record')) {
      if (P.on('fd.generation')) { R('fd.generation', e, `descriptor ${c.fd} is not a generation the record opened`); continue; }
      // Without the generation binding, a use is taken for the record's latest live descriptor: the trace's own view of it.
      g = liveRecord().pop() || gens.filter((x) => x.owner === 'record').pop();
      if (!g) continue;
    }
    if (g.closed && P.on('fd.live')) { R('fd.live', e, `record generation ${g.gen} was retired by its close before this ${c.op}`); continue; }
    if (P.on('fd.identity') && !sameFile(id, g.id)) { R('fd.identity', e, `descriptor ${c.fd} is not the file the record opened (${JSON.stringify(id)} for ${JSON.stringify(g.id)})`); continue; }
    if (c.outcome !== 'ok') { if (c.op === 'writeSync') g.failedWrite = true; continue; }
    switch (c.op) {
      case 'fchmodSync': g.chmod = c.extra ? c.extra[0] : null; g.readback = null; break;
      case 'fstatSync':
        if (posix && g.chmod && !g.readback && (g.mode === 'dir' || g.mode === 'write')) { readback(e, g, id); break; }
        if (!g.verified) g.verified = isId(id) && id[0] !== '0' && id[1] !== '0';
        else if (g.writes.length) g.sized = { after: g.writes.length, size: Number(c.extra[0]) };
        if (g.mode === 'read') g.rechecked = g.name && sameFile(id, g.name.id);
        break;
      case 'writeSync': {
        if (P.on('fd.verified') && !g.verified) { R('fd.verified', e, 'a write before the descriptor\'s identity was verified'); break; }
        if (posix && P.on('acl.posix-readback') && !g.platform) { R('acl.posix-readback', e, 'a write before the file\'s permissions were set and read back from its descriptor'); break; }
        if (P.on('fd.verify-before-write') && !g.platform) { R('fd.verify-before-write', e, 'a write before the file\'s ACL was verified'); break; }
        const [n, , , position] = c.extra;
        const at = position === null ? g.cursor : position;
        const bytes = c.proof && c.proof[4] ? Buffer.from(c.proof[4], 'base64') : null;
        const want = ctx.expected ? ctx.expected.subarray(at, at + n) : null;
        if (P.on('fd.slices') && (at !== g.cursor || !(n > 0) || !bytes || (want && !want.equals(bytes)))) {
          R('fd.slices', e, `a slice at ${at} of ${n} bytes where the next expected slice starts at ${g.cursor}`);
          break;
        }
        g.writes.push([at, n]);
        g.cursor = Math.max(g.cursor, at + n);
        g.synced = false;
        lastWrite = g;
        break;
      }
      case 'fsyncSync': g.synced = g.writes.length > 0; break;
      case 'readFileSync': g.read = c.proof && c.proof[4] ? Buffer.from(c.proof[4], 'base64') : null; break;
      case 'closeSync': {
        if (posix && g.mode === 'dir') {
          if (P.on('acl.posix-mode') && g.chmod !== '700') R('acl.posix-mode', e, `the folder was given ${g.chmod || 'no'} permissions before its descriptor was closed`);
          else if (P.on('acl.posix-readback') && !g.readback) R('acl.posix-readback', e, 'the folder\'s permissions were not read back from its descriptor');
          else if (P.on('fd.posix-dir') && !(g.finalLook && sameFile(g.finalLook, g.id))) R('fd.posix-dir', e, 'the folder\'s name was not looked at again, as the same folder, before its descriptor was closed');
        }
        if (g.mode === 'write') {
          const total = g.writes.reduce((s, [, n]) => s + n, 0);
          const length = ctx.expected ? ctx.expected.length : null;
          if (P.on('fd.total') && length !== null && total !== length && !g.failedWrite) R('fd.total', e, `${total} bytes written of ${length}`);
          else if (P.on('fd.size') && !g.failedWrite && !(g.sized && g.sized.after === g.writes.length && g.sized.size === total)) R('fd.size', e, 'no descriptor size check after the last write');
          else if (P.on('fd.flush-before-close') && !g.failedWrite && !g.synced) R('fd.flush-before-close', e, 'closed without a successful fsync after its last write');
        }
        g.closed = true;
        break;
      }
      default: break;
    }
  }
  drain(null, 'the end of the sequence');

  // The permissions just set, read back from the same descriptor: exactly 0700 on a folder, 0600 on a plain file with one link, the current user's.
  function readback(e, g, id) {
    g.readback = id;
    const want = g.mode === 'dir' ? ['700', 0o700, TYPE.dir] : ['600', 0o600, TYPE.file];
    if (P.on('acl.posix-mode')) {
      const ok = g.chmod === want[0] && isId(id) && (Number(id[3]) & 0o7777) === want[1] && (Number(id[3]) & 0o170000) === want[2] && id[5] === String(ctx.uid) && (g.mode === 'dir' || id[2] === 1);
      if (!ok) { R('acl.posix-mode', e, `the ${g.mode === 'dir' ? 'folder' : 'file'} read back is not ${want[0]}, the current user's${g.mode === 'dir' ? '' : ', with one link'}`); return; }
    }
    if (g.mode === 'write') g.platform = true;
  }

  function unlink(e, c, id) {
    const wg = gens.filter((x) => x.owner === 'record' && x.mode === 'write').pop() || null;
    const rg = gens.filter((x) => x.owner === 'record' && x.mode === 'read' && x.closed && (!wg || x.gen > wg.gen)).pop() || null;
    if (!rg) {
      // Cleanup by identity alone: only after this run's own write failed part-way, and only of the file that write made.
      if (P.on('fd.unlink-shortcut') && !(wg && wg.failedWrite && sameFile(id, wg.id))) R('fd.unlink-shortcut', e, 'an unlink without reading the record back, after a write that did not fail');
      return;
    }
    if (P.on('fd.unlink-name') && !(rg.name && rg.name.plain)) R('fd.unlink-name', e, 'the name was not checked as a plain single-link file before it was opened');
    else if (P.on('fd.unlink-recheck') && !rg.rechecked) R('fd.unlink-recheck', e, 'the open descriptor was not checked against the name');
    else if (P.on('fd.unlink-bytes') && !(rg.read && ctx.expected && rg.read.equals(ctx.expected))) R('fd.unlink-bytes', e, 'the bytes read back are not the record\'s');
    else if (P.on('fd.unlink-final-name') && !(rg.finalName && rg.name && sameFile(rg.finalName.id, rg.name.id) && sameFile(id, rg.name.id))) R('fd.unlink-final-name', e, 'the name was not checked again, as the same file, before the unlink');
  }
  return out;
}

module.exports = { bind, lifecycle, sameFile, isId };
