'use strict';
// A minimal in-memory `files` and `locks` (the ports of scripts/lib/state/*.js): enough to run helpers/state-ports-contract.js against a
// second implementation, so the contract is proven to say what the modules rely on rather than what Node happens to do. Not a
// simulation of a file system: no links, no permissions, no Windows sharing — the Node adapters keep those, and their own tests
// prove them. Paths are '/'-joined text under a root of the caller's naming.
const notFound = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });

function createMemoryStatePorts(root = '/memory') {
  const fileTexts = new Map();
  const folders = new Set([root]);
  const held = new Set();
  const norm = (p) => p.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  const dirname = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
  const basename = (p, ext) => { const b = norm(p).slice(norm(p).lastIndexOf('/') + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
  const stat = (kind) => ({ isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => false, nlink: 1 });
  const read = (p) => { const k = norm(p); if (!fileTexts.has(k)) throw notFound(p); return fileTexts.get(k); };
  const write = (p, text) => { const k = norm(p); if (!folders.has(dirname(k))) throw notFound(p); fileTexts.set(k, String(text)); };
  const children = (dir) => {
    const k = norm(dir);
    if (!folders.has(k)) throw notFound(dir);
    const names = [...fileTexts.keys(), ...folders].filter((p) => p !== k && dirname(p) === k);
    return names.map((p) => ({ name: basename(p), isFile: () => fileTexts.has(p), isDirectory: () => folders.has(p) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  };
  const files = Object.freeze({
    join: (...parts) => norm(parts.join('/')),
    resolve: (...parts) => norm(parts.join('/')),
    basename,
    dirname,
    readText: read,
    readBytes: (p) => new TextEncoder().encode(read(p)),
    lstat: (p) => { const k = norm(p); if (fileTexts.has(k)) return stat('file'); if (folders.has(k)) return stat('dir'); throw notFound(p); },
    readdir: (dir) => children(dir).map((e) => e.name),
    readdirEntries: children,
    unlink: (p) => { if (!fileTexts.delete(norm(p))) throw notFound(p); },
    mkdirp: (dir) => { for (let k = norm(dir); !folders.has(k); k = dirname(k)) folders.add(k); },
    writeAtomic: (p, text) => write(p, text),
    writeSafe: (p, text, options = {}) => {
      if (options.exclusive && fileTexts.has(norm(p))) throw Object.assign(new Error(`${p} already exists`), { code: 'UNSAFE_OUTPUT', reason: 'exists' });
      write(p, text);
    },
    appendSafe: (p, text) => write(p, (fileTexts.get(norm(p)) || '') + text),
    removeSafe: (p) => { fileTexts.delete(norm(p)); },
    safeDir: (dir) => files.mkdirp(dir),
    appSource: (rootDir, file) => norm(`${rootDir}/${file}`),
  });
  const locks = Object.freeze({
    takeRecordLock: (dir, lockFile) => {
      const key = norm(`${dir}/${lockFile}`);
      if (held.has(key)) return { ok: false, reason: 'held' };
      held.add(key);
      return { ok: true, path: key };
    },
    release: (lease) => { if (lease && lease.ok) held.delete(lease.path); },
    pauseSync: () => undefined,
  });
  return { files, locks, root };
}

module.exports = { createMemoryStatePorts };
