'use strict';
// The contracts of the two ports the transport modules' pure halves were given when they were split from their Node bindings
// (scripts/lib/transport/*.js, bound for engine/transport/). Each case is run on the Node implementation and on the in-memory one
// (helpers/memory-transport-ports.js) by tests/transport-ports-contract.test.js, so a pure half tested over memory is tested over
// what Node does.
//
// files.readdirEntries(dir) — workspace-configuration-memory.js lists a storage's folders through it:
//   the entries of a folder (not its sub-folders' entries), each `{ name, isFile(), isDirectory() }`: a file is isFile() and not
//   isDirectory(), a folder the other way round; anything else (a symbolic link, a device) is neither — the listing keeps only
//   isFile() entries, so a link to a file is not taken for one (Node's Dirent says the same). In no promised order (Node gives the
//   file system's), so the cases sort.
//   A folder that is absent throws an error whose `code` is 'ENOENT' — the one failure the listing reads as "nothing here"; a path
//   that is a file throws one whose `code` is 'ENOTDIR', which the listing does NOT read as "nothing here" and lets through.
//   (The link case is in the text and not in a case: making a symbolic link needs a privilege a Windows runner may not have.)
// scratch — throwaway-sdk.js and sdk-first.js make the SDK's required workspace in one:
//   make(prefix) a folder no other call was given, empty, whose last path segment starts with `prefix`. A prefix is a name — no
//                path separator — ending in '-' (every caller's); how a prefix without one is spelled is not promised (Node's
//                adds the '-', lib/temp-workspace.js).
//   remove(dir) it and all it holds, folders inside folders too; removing a folder that is already gone does not throw.
//
// A fixture is what an implementation hands a case:
//   files:   ({ tree }) → { port, dir(...segments) } — `tree` an object of folders (objects) and files (strings), laid out first
//   scratch: () → { port, exists(path), put(dir, relative) } — `put` writes a file at a '/'-separated path inside a folder the port
//            made, making the folders on the way; `exists` answers for a folder or a file

const assert = require('node:assert/strict');

const names = (entries) => entries.map((e) => e.name).sort();

const FILES_CASES = Object.freeze([
  {
    name: 'a folder lists its files and folders by name, and says which are files',
    run({ files }) {
      const { port, dir } = files({ tree: { store: { 'a.json': '{}', 'b.meta.json': '{}', sub: {} } } });
      const entries = port.readdirEntries(dir('store'));
      assert.deepEqual(names(entries), ['a.json', 'b.meta.json', 'sub']);
      assert.deepEqual(entries.filter((e) => e.isFile()).map((e) => e.name).sort(), ['a.json', 'b.meta.json']);
    },
  },
  {
    name: 'a file is isFile() and not isDirectory(), a folder isDirectory() and not isFile(), and a sub-folder is not listed into',
    run({ files }) {
      const { port, dir } = files({ tree: { store: { 'a.json': '{}', sub: { 'deep.json': '{}' } } } });
      const byName = Object.fromEntries(port.readdirEntries(dir('store')).map((e) => [e.name, e]));
      assert.deepEqual(Object.keys(byName).sort(), ['a.json', 'sub']);
      assert.deepEqual([byName['a.json'].isFile(), byName['a.json'].isDirectory()], [true, false]);
      assert.deepEqual([byName.sub.isFile(), byName.sub.isDirectory()], [false, true]);
    },
  },
  {
    name: 'a path that is a file throws ENOTDIR, not ENOENT',
    run({ files }) {
      const { port, dir } = files({ tree: { store: { 'a.json': '{}' } } });
      assert.throws(() => port.readdirEntries(dir('store', 'a.json')), (err) => err && err.code === 'ENOTDIR');
    },
  },
  {
    name: 'an empty folder lists nothing',
    run({ files }) {
      const { port, dir } = files({ tree: { store: {} } });
      assert.deepEqual(port.readdirEntries(dir('store')), []);
    },
  },
  {
    name: 'a folder that is absent throws ENOENT',
    run({ files }) {
      const { port, dir } = files({ tree: { store: {} } });
      assert.throws(() => port.readdirEntries(dir('store', 'missing')), (err) => err && err.code === 'ENOENT');
    },
  },
]);

const SCRATCH_CASES = Object.freeze([
  {
    name: 'make gives a fresh folder each call, named with the prefix',
    run({ scratch }) {
      const { port, exists } = scratch();
      const one = port.make('contract-');
      const two = port.make('contract-');
      try {
        assert.notEqual(one, two);
        for (const dir of [one, two]) {
          assert.ok(exists(dir), dir);
          assert.match(String(dir).split(/[\\/]/).filter(Boolean).pop(), /^contract-/);
        }
      } finally {
        port.remove(one);
        port.remove(two);
      }
    },
  },
  {
    name: 'remove takes the folder and what it holds, and a second remove does not throw',
    run({ scratch }) {
      const { port, exists, put } = scratch();
      const dir = port.make('contract-');
      put(dir, 'held.json');
      port.remove(dir);
      assert.equal(exists(dir), false);
      assert.doesNotThrow(() => port.remove(dir));
    },
  },
  {
    name: 'remove takes folders inside folders, and only the folder it was given',
    run({ scratch }) {
      const { port, exists, put } = scratch();
      const dir = port.make('contract-');
      const other = port.make('contract-');
      try {
        put(dir, 'a/b/held.json');
        put(other, 'kept.json');
        const held = `${dir}/a/b/held.json`;
        assert.ok(exists(held));
        port.remove(dir);
        assert.equal(exists(dir), false);
        assert.equal(exists(held), false);
        assert.ok(exists(other));
        assert.ok(exists(`${other}/kept.json`));
      } finally {
        port.remove(other);
      }
    },
  },
  {
    name: 'make names the folder by its prefix: different prefixes, different starts, and the folder is empty',
    run({ scratch }) {
      const { port, exists } = scratch();
      const a = port.make('contract-a-');
      const b = port.make('contract-b-');
      try {
        const last = (dir) => String(dir).split(/[\\/]/).filter(Boolean).pop();
        assert.ok(last(a).startsWith('contract-a-'), a);
        assert.ok(last(b).startsWith('contract-b-'), b);
        assert.equal(exists(`${a}/anything`), false);
      } finally {
        port.remove(a);
        port.remove(b);
      }
    },
  },
]);

module.exports = { FILES_CASES, SCRATCH_CASES };
