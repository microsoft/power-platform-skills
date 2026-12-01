'use strict';
// The contracts of the two ports the transport modules' pure halves were given when they were split from their Node bindings
// (scripts/lib/transport/*.js, bound for engine/transport/). Each case is run on the Node implementation and on the in-memory one
// (helpers/memory-transport-ports.js) by tests/transport-ports-contract.test.js, so a pure half tested over memory is tested over
// what Node does.
//
// files.readdirEntries(dir) — workspace-configuration-memory.js lists a storage's folders through it:
//   the entries of a folder, each with `name` and `isFile()`; in no promised order (Node gives the file system's), so the cases sort;
//   a folder that is absent throws an error whose `code` is 'ENOENT' — the one failure the listing reads as "nothing here".
// scratch — throwaway-sdk.js and sdk-first.js make the SDK's required workspace in one:
//   make(prefix) a folder no other call was given, whose last path segment starts with `prefix`;
//   remove(dir) it and all it holds; removing a folder that is already gone does not throw.
//
// A fixture is what an implementation hands a case:
//   files:   ({ tree }) → { port, dir(...segments) } — `tree` an object of folders (objects) and files (strings), laid out first
//   scratch: () → { port, exists(dir), put(dir, name) } — `put` writes a file into a folder the port made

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
]);

module.exports = { FILES_CASES, SCRATCH_CASES };
