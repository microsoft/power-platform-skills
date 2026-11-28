'use strict';
// The row journal: one row per scope in a store that answers an ETag per row — the shape a hosted runtime has, where
// the journal is an environment row rather than a local file. `rows` is the host's port to that store:
//   get(key)                -> { etag, text } | null
//   create(key, text)       -> { etag }   rejects { code: 'ROW_EXISTS' } when the key has a row
//   update(key, text, etag) -> { etag }   rejects { code: 'ROW_PRECONDITION' } when the row's ETag is not `etag`
//   remove(key, etag)       -> void       rejects { code: 'ROW_PRECONDITION' } likewise
// and any other rejection is a failed write; `uncertain: true` on it means the store may have applied it.
// The conditional writes are the service's own compare-and-set (`If-Match`, and a create that a duplicate key refuses).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api

const { createJournal } = require('./journal.js');

function createRowJournal({ codec, rows }) {
  for (const f of ['get', 'create', 'update', 'remove']) if (!rows || typeof rows[f] !== 'function') throw new TypeError(`a row journal needs rows.${f}`);
  const conflict = (code) => (e) => { if (e && e.code === code) return false; throw e; };
  return createJournal({
    codec,
    durable: true,
    cells: {
      async load(scope) {
        const row = await rows.get(scope);
        return row ? { revision: row.etag, text: row.text } : null;
      },
      async insert(scope, text) {
        const made = await rows.create(scope, text).catch(conflict('ROW_EXISTS'));
        return made === false ? null : made.etag;
      },
      async swap(scope, expected, text) {
        if (text === null) {
          const removed = await rows.remove(scope, expected).then(() => true, conflict('ROW_PRECONDITION'));
          return removed ? null : false;
        }
        const updated = await rows.update(scope, text, expected).catch(conflict('ROW_PRECONDITION'));
        return updated === false ? false : updated.etag;
      },
    },
  });
}

module.exports = { createRowJournal };
