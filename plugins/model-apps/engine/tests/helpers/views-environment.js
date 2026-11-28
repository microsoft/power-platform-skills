'use strict';
// A minimal in-memory environment for create-one (engine/operations/create-one.js) in the run-record tests: rows by
// client-chosen id with a saved and a published layer, a duplicate key refused, and a log of every request sent.
// `loseNext('create' | 'publish')` applies the next such request and then rejects as a lost answer would.

function createViewsEnvironment() {
  const saved = new Map();
  const published = new Map();
  const sent = [];
  const losing = new Set();
  const lose = (op) => { if (losing.delete(op)) throw Object.assign(new Error(`${op}: no answer`), { status: 0 }); };
  return {
    saved,
    published,
    sent,
    loseNext(op) { losing.add(op); },
    port: {
      async create(id, body) {
        sent.push(['create', id]);
        if (saved.has(id)) throw Object.assign(new Error('duplicate key'), { status: 412 });
        saved.set(id, { ...body });
        lose('create');
      },
      async readSaved(id) { return saved.has(id) ? { ...saved.get(id) } : null; },
      async readPublished(id) { return published.has(id) ? { ...published.get(id) } : null; },
      async publish(entity) {
        sent.push(['publish', entity]);
        for (const [id, body] of saved) if (body.returnedtypecode === entity) published.set(id, { ...body });
        lose('publish');
      },
    },
  };
}

// A view definition for `n`, under entity `entity`, and its deterministic id.
const viewBody = (entity, n) => ({ name: `View ${n}`, returnedtypecode: entity, querytype: 0, fetchxml: `<fetch><entity name="${entity}"/></fetch>` });
const idOf = (sha256Hex) => (key) => { const h = sha256Hex(key); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

module.exports = { createViewsEnvironment, viewBody, idOf };
