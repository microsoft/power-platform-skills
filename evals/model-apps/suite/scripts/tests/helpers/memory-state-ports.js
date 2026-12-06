'use strict';
// An in-memory `files` and `locks` (the ports of engine/state/*.js and the feature halves): a second implementation that runs helpers/state-ports-contract.js,
// so the contract is proven to say what the modules rely on rather than what Node happens to do — and an example of what a host that
// keeps these records elsewhere has to honour. Not a simulation of a file system: no links, no permissions, no Windows sharing — the
// Node adapters keep those, and their own tests prove them. Paths are '/'-joined text under a root of the caller's naming, and a
// relative path is resolved against that root.
//
// What it honours, because the contract asks it (and the modules rely on it):
//   - an atomic replace is staged and then published in one step: an interrupted one (interruptNextWrite) leaves the previous text,
//     never part of the new one;
//   - a lock is released only by the handle that holds it NOW: a second, stale release of an earlier holder's handle frees nothing;
//   - a record's size is its UTF-8 byte length (lstat().size), which the 1 MiB guards read;
//   - safeDir({ create: false }) refuses a folder that is not there, or is a file; an exclusive write over a taken name fails with
//     code 'IO_ERROR', reason 'exists'; appSource takes only a confined relative path to a file that is there;
//   - readVersioned / writeIfVersion are a compare-and-set: versions never repeat, so a write made between a read and a write is seen;
//   - a write of bytes keeps those bytes: readBytes answers them as they were written (text is kept as text, read back as its UTF-8);
//   - readText is Node's fs.readFileSync(file, 'utf8') (helpers/state-ports-contract.js, engine/tests/port-conformance/writer-files.js):
//     a byte order mark and line ends kept, each ill-formed UTF-8 subpart one U+FFFD, a lone surrogate written in a text read back as
//     U+FFFD (Node writes it as EF BF BD), and a name that is not there, or a folder, failing with Node's code and message;
//   - appSource takes '/' and '\' alike as separators, as host/app-source-path.js does on every host, and refuses with its messages.
// It loads in a hosted realm too (engine/tests/helpers/hosted-realm.js): it reaches no Node global, and a realm caller hands its own
// `url` port, so the Node one (scripts/host/node/url.js) is required only when none is given.
const { isAppSourcePath } = require('../../../../../../plugins/model-apps/engine/contract/app-source-path.js');
const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { isBytes, ownedCopy } = require('../../../../../../plugins/model-apps/engine/support/bytes.js');

const failure = (code, message, extra) => Object.assign(new Error(message), { code, ...extra });
const notFound = (p) => failure('ENOENT', `ENOENT: no such file or directory, '${p}'`);
// A stored file is a text or, when bytes were written, a copy of those bytes. A text is read back as the UTF-8 it would be on a disk:
// a lone surrogate, which UTF-8 cannot hold, is U+FFFD (as Node's write makes it EF BF BD and its read answers U+FFFD).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const bytesOf = (stored) => (typeof stored === 'string' ? encodeUtf8(stored) : ownedCopy(stored));
const textOf = (stored) => (typeof stored === 'string' ? stored.replace(LONE_SURROGATE, '\uFFFD') : decodeUtf8(stored, UTF8_MODES.REPLACE));
// The app source refusals, worded as host/app-source-path.js resolveAppSource words them.
const APP_SOURCE_INVALID = 'must be an app-folder-confined relative path (no parent escape, rooted or drive path, or alternate stream)';

function createMemoryStatePorts(root = '/memory', { url } = {}) {
  const fileTexts = new Map();
  const versions = new Map();
  const folders = new Set(['/', root]);
  const held = new Map();
  let nextVersion = 1;
  let nextToken = 1;
  let interrupt = false;
  const norm = (p) => p.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  // '.' and '..' segments are taken out, as a host's own path resolution does.
  const collapse = (p) => { const out = []; for (const seg of p.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') out.pop(); else out.push(seg); } return `/${out.join('/')}`; };
  const absolute = (p) => collapse(String(p).startsWith('/') ? String(p) : `${root}/${p}`);
  const dirname = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
  const basename = (p, ext) => { const b = norm(p).slice(norm(p).lastIndexOf('/') + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
  const stat = (kind, size) => ({ isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => false, nlink: 1, size });
  const stored = (p) => { const k = absolute(p); if (!fileTexts.has(k)) throw notFound(p); return fileTexts.get(k); };
  const read = (p) => textOf(stored(p));
  // What fs.readFileSync answers for a name it cannot read whole: a folder is EISDIR at the read, anything else not there ENOENT at
  // the open — Node's codes and messages, which a caller may report (other names keep this port's own wording).
  const readable = (p) => {
    const k = absolute(p);
    if (fileTexts.has(k)) return fileTexts.get(k);
    if (folders.has(k)) throw failure('EISDIR', 'EISDIR: illegal operation on a directory, read', { syscall: 'read' });
    throw failure('ENOENT', `ENOENT: no such file or directory, open '${p}'`, { syscall: 'open', path: p });
  };
  // The one step that gives a name its new text: a staged text is published whole, or (interrupted) not at all.
  const publish = (p, text) => {
    const k = absolute(p);
    if (!folders.has(dirname(k))) throw notFound(p);
    if (folders.has(k)) throw failure('EISDIR', `EISDIR: illegal operation on a directory, '${p}'`);
    const staged = isBytes(text) ? ownedCopy(text) : String(text);
    if (interrupt) {
      interrupt = false;
      throw failure('EIO', `EIO: i/o error, publishing '${p}'`);
    }
    fileTexts.set(k, staged);
    versions.set(k, `v${nextVersion++}`);
  };
  const children = (dir) => {
    const k = absolute(dir);
    if (!folders.has(k)) throw notFound(dir);
    const names = [...fileTexts.keys(), ...folders].filter((p) => p !== k && dirname(p) === k);
    return names.map((p) => ({ name: basename(p), isFile: () => fileTexts.has(p), isDirectory: () => folders.has(p) })).sort((a, b) => (a.name < b.name ? -1 : 1));
  };
  const safeDir = (dir, { create = false } = {}) => {
    const k = absolute(dir);
    if (fileTexts.has(k)) throw failure('UNSAFE_OUTPUT', `refusing to use ${dir} as an output directory: it is not a directory`, { reason: 'not-directory' });
    if (!folders.has(k)) {
      if (!create) throw failure('UNSAFE_OUTPUT', `refusing to use ${dir} as an output directory: it could not be inspected (ENOENT)`, { reason: 'uninspectable' });
      files.mkdirp(k);
    }
    return k;
  };
  const files = Object.freeze({
    join: (...parts) => norm(parts.join('/')),
    resolve: (...parts) => parts.reduce((at, part) => collapse(String(part).startsWith('/') ? String(part) : `${at}/${part}`), root),
    joinResolved: (base, ...parts) => files.join(files.resolve(base), ...parts),
    basename,
    dirname,
    readText: (p) => textOf(readable(p)),
    readBytes: (p) => bytesOf(readable(p)),
    lstat: (p) => { const k = absolute(p); if (fileTexts.has(k)) return stat('file', bytesOf(fileTexts.get(k)).length); if (folders.has(k)) return stat('dir', 0); throw notFound(p); },
    readdir: (dir) => children(dir).map((e) => e.name),
    readdirEntries: children,
    unlink: (p) => { const k = absolute(p); if (!fileTexts.delete(k)) throw notFound(p); versions.delete(k); },
    mkdirp: (dir) => {
      const made = [];
      for (let k = absolute(dir); !folders.has(k); k = dirname(k)) {
        if (fileTexts.has(k)) throw failure('EEXIST', `EEXIST: file already exists, mkdir '${dir}'`);
        made.push(k);
      }
      for (const k of made) folders.add(k);
    },
    writeAtomic: (p, text) => publish(p, text),
    writeSafe: (p, text, options = {}) => {
      safeDir(dirname(absolute(p)));
      if (options && options.exclusive && (fileTexts.has(absolute(p)) || folders.has(absolute(p)))) {
        throw failure('IO_ERROR', `refusing to write ${p}: it already exists`, { reason: 'exists' });
      }
      publish(p, text);
    },
    appendSafe: (p, text) => {
      safeDir(dirname(absolute(p)));
      publish(p, (fileTexts.has(absolute(p)) ? read(p) : '') + text);
    },
    removeSafe: (p) => { const k = absolute(p); fileTexts.delete(k); versions.delete(k); },
    safeDir,
    // No links here, so a name is taken by a file or a folder, and what was made is always what the name holds ('moved' never).
    createNew: (p, text) => {
      const k = absolute(p);
      if (fileTexts.has(k) || folders.has(k)) return 'taken';
      publish(p, text);
      return null;
    },
    appSource: (rootDir, file) => {
      if (!isAppSourcePath(file)) throw failure('APP_SOURCE_PATH', APP_SOURCE_INVALID, { reason: 'invalid-path' });
      const k = absolute(`${absolute(rootDir)}/${file.replace(/\\/g, '/')}`);
      if (!fileTexts.has(k)) throw failure('APP_SOURCE_PATH', 'does not exist or is not a file', { reason: 'not-file' });
      return k;
    },
    readVersioned: (p) => { const k = absolute(p); return fileTexts.has(k) ? { text: textOf(fileTexts.get(k)), version: versions.get(k) } : null; },
    writeIfVersion: (p, text, { ifVersion = null } = {}) => {
      const k = absolute(p);
      if ((fileTexts.has(k) ? versions.get(k) : null) !== ifVersion) return { kind: 'conflict' };
      publish(p, text);
      return { kind: 'done', version: versions.get(k) };
    },
  });
  const locks = Object.freeze({
    takeRecordLock: (dir, lockFile) => {
      const key = absolute(`${dir}/${lockFile}`);
      if (held.has(key)) return { ok: false, reason: 'held' };
      const token = `t${nextToken++}`;
      held.set(key, token);
      return { ok: true, path: key, token };
    },
    // Only the handle that holds the lock now frees it: a late or repeated release of an earlier holder's handle is a no-op.
    release: (lease) => { if (lease && lease.ok && held.get(lease.path) === lease.token) held.delete(lease.path); },
    pauseSync: () => undefined,
  });
  // The other ports the state modules take, fixed so a run over this implementation is the same every time: a clock that reads one
  // instant, counted entropy, no scrubbing (a host that keeps a token store hands its own), and URL parsing by the WHATWG `URL` every
  // JavaScript host has (scripts/host/node/url.js is that parse and nothing Node's).
  let counted = 0;
  const ports = Object.freeze({
    files,
    locks,
    clock: Object.freeze({ now: () => Date.UTC(2025, 0, 1) }),
    entropy: Object.freeze({
      uuid: () => `00000000-0000-4000-8000-${String(++counted).padStart(12, '0')}`,
      bytes: (n) => Uint8Array.from({ length: n }, () => ++counted & 0xff),
    }),
    url: url || require('../../../../../../plugins/model-apps/scripts/host/node/url.js').createNodeUrl(),
    redact: Object.freeze({ text: (text) => text }),
  });
  return { files, locks, root, ports, interruptNextWrite: () => { interrupt = true; } };
}

module.exports = { createMemoryStatePorts };
