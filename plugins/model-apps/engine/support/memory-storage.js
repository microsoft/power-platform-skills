'use strict';
// A bounded, in-memory WorkspaceStorage (the SDK contract in scripts/vendor/cds-maker-sdk.d.ts), for a host with no file system and
// for tests. It answers as createNodeWorkspaceStorage answers over a folder (engine/tests/support-memory-storage.test.js runs both):
//   readText        the text; null for a missing key, also one under a file; refused for a container (the folder: EISDIR);
//   writeTextAtomic stores the text, creating the containers above it; refused onto a container or under a file (EPERM/EISDIR, EEXIST);
//   deleteFile      removes a file; nothing for a missing key; refused for a container (EPERM/EISDIR);
//   deleteByPrefix  removes the key and all under it, file or container; nothing when missing;
//   ensureContainer creates the container and those above it; refused on or under a file (EEXIST, ENOTDIR);
//   exists          true for a file or a container.
// A refusal is SUPPORT_KIND_CONFLICT. Text is kept as the folder gives it back, a lone surrogate as U+FFFD (utf8.js wellFormedText).
// Each call completes before it returns its promise, so of concurrent writes to one key the last one begun is kept; the folder keeps
// whichever rename lands last, which may be any of them.
//
// Decided differently from the folder, on purpose:
//   - a key is a non-empty array of segments, and a segment that is '' or '.' or '..', or contains '/', '\' or NUL, is refused
//     (SUPPORT_BAD_KEY): path.join would drop, climb or split it, so one key would silently name another; the empty key, which the
//     folder reads as its root and, as a prefix, deletes the whole workspace with, is refused too;
//   - a segment with malformed UTF-16 (a lone surrogate) is refused (SUPPORT_BAD_KEY): a folder stores the name as UTF-8, so
//     'a\ud800' becomes 'a\ufffd' there and two keys become one file;
//   - the key is read ONCE, index by index, into an array this storage owns, and every path is derived from that snapshot: nothing a
//     caller hangs on its array (an own 'join' or 'slice', an index getter that answers differently the second time) is consulted. A key
//     whose reading throws (a revoked Proxy) is SUPPORT_BAD_KEY too;
//   - segments are compared exactly, so 'Case' and 'case' are two keys (a Windows or macOS folder makes them one file).
//
// The portable key subset. Keys that differ only by case, by Unicode normalization (a precomposed and a decomposed '\u00e9'), or by trailing
// dots and spaces in a segment ('f', 'f.', 'f ') are one file on some folder and two here, so code that must run on every storage must
// not rely on such keys staying apart. With { portableKeys: true } this storage refuses (SUPPORT_KEY_COLLISION, details.other the key
// already held) a write or ensureContainer whose key, or a container above it, folds - trailing dots and spaces dropped from each
// segment, then NFC, then lower case - to the fold of a different key it already holds, so a test catches code that relies on a
// distinction a disk does not keep. Reads, exists and deletes stay exact.
// Every refusal is a coded error (errors.js); nothing is thrown uncoded on purpose.
//   - it is bounded. Every node costs the UTF-8 length of its key written with '/', and a file also the UTF-8 length of its text; a
//     write or ensureContainer that would take the total past maxBytes, or the number of nodes (files and containers) past maxEntries,
//     is refused whole (SUPPORT_QUOTA_EXCEEDED) and changes nothing - the prior text and no new container.
// All state is per instance; two storages share nothing.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { utf8ByteLength, wellFormedText } = require('./utf8.js');

const FILE = 'file';
const CONTAINER = 'container';

function requireLimit(options, name) {
  const value = options[name];
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw supportError(SUPPORT_CODES.BAD_OPTION, `${name} must be a positive safe integer`, { option: name });
  }
  return value;
}

function badKey(message, details) {
  return supportError(SUPPORT_CODES.BAD_KEY, message, details);
}

// The caller's key read once, index by index, into a frozen array of checked segments this module owns.
// Nothing is thrown inside the try, and the caught value is never looked at: it is the caller's (a Proxy trap or a getter threw
// it), and reading even its 'name' or 'code' can throw again or claim to be one of ours.
function ownKey(key) {
  const segments = [];
  let isArray = false;
  try {
    isArray = Array.isArray(key);
    const length = isArray ? key.length : 0;
    for (let i = 0; i < length; i += 1) segments.push(key[i]);
  } catch {
    throw badKey('the storage key could not be read');
  }
  if (!isArray || segments.length === 0) throw badKey('a storage key is a non-empty array of segments');
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (typeof segment !== 'string' || segment === '' || segment === '.' || segment === '..' || /[/\\\0]/.test(segment)) {
      throw badKey('a key segment must be a non-empty name with no "/", "\\" or NUL, and not "." or ".."', { index: i });
    }
    if (wellFormedText(segment) !== segment) throw badKey('a key segment must be well-formed UTF-16 (no lone surrogate)', { index: i });
  }
  return Object.freeze(segments);
}

// The owned segments joined with '/', which is unambiguous because no segment may contain one.
const pathOf = (segments, end = segments.length) => segments.slice(0, end).join('/');

// The paths of the containers above a key, outermost first: ['a', 'b', 'c'] -> ['a', 'a/b'].
function ancestorPaths(segments) {
  const paths = [];
  for (let i = 1; i < segments.length; i += 1) paths.push(pathOf(segments, i));
  return paths;
}

// The one name a folder that ignores case, normalization and trailing dots and spaces would keep for a path.
const portableFold = (p) => p.split('/').map((segment) => segment.replace(/[. ]+$/, '').normalize('NFC').toLowerCase()).join('/');

function conflict(message) {
  return supportError(SUPPORT_CODES.KIND_CONFLICT, message);
}

/**
 * @param {{ maxBytes: number, maxEntries: number, portableKeys?: boolean }} options
 */
function createMemoryStorage(options) {
  if (options === null || typeof options !== 'object') throw supportError(SUPPORT_CODES.BAD_OPTION, 'maxBytes and maxEntries are required');
  const maxBytes = requireLimit(options, 'maxBytes');
  const maxEntries = requireLimit(options, 'maxEntries');
  if (options.portableKeys !== undefined && typeof options.portableKeys !== 'boolean') {
    throw supportError(SUPPORT_CODES.BAD_OPTION, 'portableKeys must be a boolean', { option: 'portableKeys' });
  }
  const portableKeys = options.portableKeys === true;
  /** @type {Map<string, { kind: string, text?: string, cost: number }>} */
  const nodes = new Map();
  const totals = { bytes: 0, entries: 0 };
  // With portableKeys: the fold of every path held, to the path itself.
  const folds = new Map();

  // Refused when a path about to be written (the key, or a container above it) folds onto a different path already held.
  function refuseFoldCollision(paths) {
    if (!portableKeys) return;
    for (const p of paths) {
      const other = folds.get(portableFold(p));
      if (other !== undefined && other !== p) {
        throw supportError(SUPPORT_CODES.KEY_COLLISION, 'the key is another spelling of one already held, which some folders store as one file', { other: other.split('/') });
      }
    }
  }

  // The containers to create above `key` (and `key` itself when `self` is true): refused when any of them is a file.
  function containersToAdd(segments, self) {
    const paths = ancestorPaths(segments);
    if (self) paths.push(pathOf(segments));
    refuseFoldCollision(paths);
    const missing = [];
    for (const p of paths) {
      const node = nodes.get(p);
      if (node === undefined) missing.push(p);
      else if (node.kind === FILE) throw conflict('a file is in the way of this key');
    }
    return missing;
  }

  function commit(addBytes, addEntries, apply) {
    if (totals.bytes + addBytes > maxBytes || totals.entries + addEntries > maxEntries) {
      throw supportError(SUPPORT_CODES.QUOTA_EXCEEDED, 'the in-memory storage is full', { maxBytes, maxEntries });
    }
    apply();
    totals.bytes += addBytes;
    totals.entries += addEntries;
  }

  function addContainers(paths) {
    for (const p of paths) {
      nodes.set(p, { kind: CONTAINER, cost: utf8ByteLength(p) });
      if (portableKeys) folds.set(portableFold(p), p);
    }
  }

  function containerCost(paths) {
    return paths.reduce((sum, p) => sum + utf8ByteLength(p), 0);
  }

  function remove(p) {
    const node = nodes.get(p);
    nodes.delete(p);
    if (portableKeys) folds.delete(portableFold(p));
    totals.bytes -= node.cost;
    totals.entries -= 1;
  }

  return {
    async readText(key) {
      const node = nodes.get(pathOf(ownKey(key)));
      if (node === undefined) return null;
      if (node.kind === CONTAINER) throw conflict('the key names a container, not a file');
      return node.text;
    },

    async writeTextAtomic(key, text) {
      const segments = ownKey(key);
      const p = pathOf(segments);
      if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'the stored text must be a string');
      const stored = wellFormedText(text);
      const existing = nodes.get(p);
      if (existing !== undefined && existing.kind === CONTAINER) throw conflict('the key names a container, not a file');
      const missing = containersToAdd(segments, false);
      refuseFoldCollision([p]);
      const cost = utf8ByteLength(p) + utf8ByteLength(stored);
      const freed = existing === undefined ? 0 : existing.cost;
      commit(containerCost(missing) + cost - freed, missing.length + (existing === undefined ? 1 : 0), () => {
        addContainers(missing);
        nodes.set(p, { kind: FILE, text: stored, cost });
        if (portableKeys) folds.set(portableFold(p), p);
      });
    },

    async deleteFile(key) {
      const p = pathOf(ownKey(key));
      const node = nodes.get(p);
      if (node === undefined) return;
      if (node.kind === CONTAINER) throw conflict('the key names a container, not a file');
      remove(p);
    },

    async deleteByPrefix(prefix) {
      const p = pathOf(ownKey(prefix));
      const under = `${p}/`;
      for (const candidate of [...nodes.keys()]) {
        if (candidate === p || candidate.startsWith(under)) remove(candidate);
      }
    },

    async ensureContainer(prefix) {
      const missing = containersToAdd(ownKey(prefix), true);
      commit(containerCost(missing), missing.length, () => addContainers(missing));
    },

    async exists(key) {
      return nodes.has(pathOf(ownKey(key)));
    },

    /** What the storage holds now, against its bounds. */
    usage() {
      return { bytes: totals.bytes, entries: totals.entries };
    },
  };
}

module.exports = { createMemoryStorage };
