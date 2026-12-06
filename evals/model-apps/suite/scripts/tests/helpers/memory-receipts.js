'use strict';
// An in-memory `receipts` port (the quarantine protocol's file operations, engine/features/configuration/configuration-create-state.js)
// over the in-memory `files` of helpers/memory-state-ports.js: the second implementation helpers/receipts-port-contract.js runs on, so
// the contract says what the receipt relies on rather than what Node happens to do.
//
// memory-state-ports.js keeps no links, so the links live here (a link and a copy carry the file's bytes as they are, as a disk's do). A
// name joins a link group when it is linked; it stays in the group only while its file is the one it had then
// (`files.readVersioned(name).version`): an atomic replace gives a name a new file, as a rename over it does on a disk, and an unlink
// takes it out. identity() counts the names still in the group as `nlink`.
const failure = (code, message) => Object.assign(new Error(message), { code });

function createMemoryReceipts(files) {
  const groups = new Map();
  const identities = new Map();
  let nextIno = 1n;
  let staged = 0;
  const memberOf = (k) => {
    const now = files.readVersioned(k);
    if (!now) return null;
    for (const [ino, members] of groups) {
      if (members.get(k) === now.version) return { ino, members };
    }
    return null;
  };
  const live = (members) => [...members].filter(([k, version]) => (files.readVersioned(k) || {}).version === version).length;
  const identity = (p) => {
    const k = files.resolve(p);
    const st = files.lstat(k);
    if (!st.isFile()) return { isFile: () => false, isDirectory: () => st.isDirectory(), isSymbolicLink: () => false, nlink: 1n, dev: 1n, ino: 0n };
    const linked = memberOf(k);
    let ino;
    let nlink = 1n;
    if (linked) {
      ino = linked.ino;
      nlink = BigInt(live(linked.members));
    } else {
      const key = `${k}\n${files.readVersioned(k).version}`;
      if (!identities.has(key)) identities.set(key, nextIno++);
      ino = identities.get(key);
    }
    return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, nlink, dev: 1n, ino };
  };
  const exists = (k) => { try { files.lstat(k); return true; } catch { return false; } };
  return Object.freeze({
    identity,
    probe: (p) => files.lstat(p).isFile() && (files.readBytes(p), true),
    link(existing, name) {
      const from = files.resolve(existing);
      const to = files.resolve(name);
      if (!files.lstat(from).isFile()) throw failure('EPERM', `EPERM: operation not permitted, link '${existing}' -> '${name}'`);
      if (exists(to)) throw failure('EEXIST', `EEXIST: file already exists, link '${existing}' -> '${name}'`);
      const was = identity(from).ino;
      files.writeAtomic(to, files.readBytes(from));
      let group = memberOf(from);
      if (!group) {
        group = { ino: was, members: new Map([[from, files.readVersioned(from).version]]) };
        groups.set(was, group.members);
      }
      group.members.set(to, files.readVersioned(to).version);
    },
    unlinkRetry: (p) => files.unlink(p),
    copyExclusive(from, to) {
      if (exists(files.resolve(to))) throw failure('EEXIST', `EEXIST: file already exists, copyfile '${from}' -> '${to}'`);
      files.writeAtomic(to, files.readBytes(from));
    },
    fsync: (p) => { if (!files.lstat(p).isFile()) throw failure('EISDIR', `EISDIR: illegal operation on a directory, open '${p}'`); },
    assertPlainFile(p) {
      let st;
      try { st = identity(p); } catch (e) { if (e && e.code === 'ENOENT') return; throw e; }
      if (!st.isFile() || st.nlink > 1n) throw failure('UNSAFE_OUTPUT', `refusing to write ${p}: it is not a plain file`);
    },
    invalidateSnapshot: () => ({ ok: true }),
    stagedName: (file) => `${file}.0.0.s${++staged}.tmp`,
  });
}

module.exports = { createMemoryReceipts };
