'use strict';
// In-memory implementations of the transport ports (contracts: helpers/transport-ports-contract.js), for testing the pure halves
// (scripts/lib/transport/*.js) with no disk. Paths are '/'-joined strings; nothing here reads the process or the file system.

const enoent = (dir) => Object.assign(new Error(`ENOENT: no such file or directory, scandir '${dir}'`), { code: 'ENOENT' });

/**
 * `files` over a tree of folders (objects) and files (strings), rooted at '/'.
 * @param {object} tree
 */
function createMemoryFiles(tree = {}) {
  const at = (dir) => {
    let node = tree;
    for (const part of String(dir).split('/').filter(Boolean)) {
      if (node === null || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(node, part)) return undefined;
      node = node[part];
    }
    return node;
  };
  return Object.freeze({
    readdirEntries(dir) {
      const node = at(dir);
      if (node === undefined) throw enoent(dir);
      if (typeof node !== 'object') throw Object.assign(new Error(`ENOTDIR: not a directory, scandir '${dir}'`), { code: 'ENOTDIR' });
      return Object.keys(node).map((name) => {
        const isFile = typeof node[name] === 'string';
        return Object.freeze({ name, isFile: () => isFile, isDirectory: () => !isFile });
      });
    },
  });
}

/** `scratch` over a set of folder names; `exists` and `put` are for a test to look in it. */
function createMemoryScratch() {
  const folders = new Map();
  let next = 0;
  const port = Object.freeze({
    make(prefix) {
      next += 1;
      const dir = `/scratch/${prefix}${next}`;
      folders.set(dir, new Set());
      return dir;
    },
    remove(dir) {
      folders.delete(dir);
    },
  });
  return {
    port,
    exists: (dir) => folders.has(dir),
    put: (dir, name) => folders.get(dir).add(name),
  };
}

module.exports = { createMemoryFiles, createMemoryScratch };
