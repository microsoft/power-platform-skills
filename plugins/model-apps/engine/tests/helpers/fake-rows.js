'use strict';
// An in-test fake of an environment table of journal rows: one row per key, each with an ETag that changes on every
// write — the shape engine/journal/row.js expects of a hosted store (a Dataverse row read and written with If-Match).
//
// Faults, for the contract and recovery tests: `failNext(op, { committed })` makes the next `op` ('create' | 'update' |
// 'remove') reject. With `committed: false` the store is unchanged and the rejection is a plain failure; with
// `committed: true` the write is applied and its answer is lost — the rejection carries `uncertain: true`.

function createFakeRows() {
  const table = new Map();
  let etags = 0;
  const faults = [];
  const log = [];
  const nextEtag = () => { etags += 1; return `W/"${etags}"`; };
  const fault = (op) => {
    const i = faults.findIndex((f) => f.op === op);
    return i < 0 ? null : faults.splice(i, 1)[0];
  };
  const fail = (f, op, key) => {
    if (!f) return;
    throw Object.assign(new Error(`${op} of ${key}: ${f.committed ? 'the answer was lost' : 'the store refused the write'}`), { uncertain: Boolean(f.committed) });
  };

  const rows = {
    async get(key) { const row = table.get(key); return row ? { ...row } : null; },
    async create(key, text) {
      const f = fault('create');
      if (f && !f.committed) fail(f, 'create', key);
      if (table.has(key)) throw Object.assign(new Error(`a row of ${key} exists`), { code: 'ROW_EXISTS' });
      const row = { etag: nextEtag(), text };
      table.set(key, row);
      log.push(['create', key]);
      fail(f, 'create', key);
      return { etag: row.etag };
    },
    async update(key, text, etag) {
      const f = fault('update');
      if (f && !f.committed) fail(f, 'update', key);
      const row = table.get(key);
      if (!row || row.etag !== etag) throw Object.assign(new Error(`the row of ${key} is not at ${etag}`), { code: 'ROW_PRECONDITION' });
      const next = { etag: nextEtag(), text };
      table.set(key, next);
      log.push(['update', key]);
      fail(f, 'update', key);
      return { etag: next.etag };
    },
    async remove(key, etag) {
      const f = fault('remove');
      if (f && !f.committed) fail(f, 'remove', key);
      const row = table.get(key);
      if (!row || row.etag !== etag) throw Object.assign(new Error(`the row of ${key} is not at ${etag}`), { code: 'ROW_PRECONDITION' });
      table.delete(key);
      log.push(['remove', key]);
      fail(f, 'remove', key);
    },
  };

  return {
    rows,
    table,
    log,
    failNext(op, { committed = false } = {}) { faults.push({ op, committed }); },
    plant(key, text) { table.set(key, { etag: nextEtag(), text }); },
  };
}

module.exports = { createFakeRows };
