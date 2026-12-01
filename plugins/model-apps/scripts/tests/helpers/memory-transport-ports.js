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

/**
 * `scratch` over a set of paths (folders and files, '/'-joined); `exists` and `put` are for a test to look in it. Paths, not one name
 * per folder, so that removing a folder is seen to take what is inside its sub-folders too.
 */
function createMemoryScratch() {
  const paths = new Set();
  let next = 0;
  const port = Object.freeze({
    make(prefix) {
      next += 1;
      const dir = `/scratch/${prefix}${next}`;
      paths.add(dir);
      return dir;
    },
    remove(dir) {
      for (const p of [...paths]) if (p === dir || p.startsWith(`${dir}/`)) paths.delete(p);
    },
  });
  return {
    port,
    exists: (p) => paths.has(p),
    put: (dir, relative) => {
      if (!paths.has(dir)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${dir}/${relative}'`), { code: 'ENOENT' });
      let at = dir;
      for (const part of relative.split('/')) paths.add((at = `${at}/${part}`));
    },
  };
}

module.exports = { createMemoryFiles, createMemoryScratch };
