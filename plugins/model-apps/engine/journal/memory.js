'use strict';
// The memory journal: cells in a Map. It is NOT durable — a restart loses every record — and says so
// (`durable: false`), so an operation that needs to recover after a crash refuses to start on it.
// `store` (createMemoryStore) lets two journals of one process share their cells, as two readers of one file would;
// nothing outlives the process.

const { createJournal } = require('./journal.js');

function createMemoryStore() {
  return { cells: new Map(), minted: 0 };
}

function createMemoryJournal({ codec, store = createMemoryStore() }) {
  const { cells } = store;
  const mint = () => { store.minted += 1; return `m${store.minted}`; };
  return createJournal({
    codec,
    durable: false,
    cells: {
      async load(scope) { const c = cells.get(scope); return c ? { ...c } : null; },
      async insert(scope, text) {
        if (cells.has(scope)) return null;
        const revision = mint();
        cells.set(scope, { revision, text });
        return revision;
      },
      async swap(scope, expected, text) {
        const c = cells.get(scope);
        if (!c || c.revision !== expected) return false;
        if (text === null) { cells.delete(scope); return null; }
        const revision = mint();
        cells.set(scope, { revision, text });
        return revision;
      },
    },
  });
}

module.exports = { createMemoryJournal, createMemoryStore };
