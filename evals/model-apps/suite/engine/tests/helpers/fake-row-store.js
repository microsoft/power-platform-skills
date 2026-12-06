'use strict';
// An in-test fake of the hosted service's ROW store, as a journal built on rows (instead of one text value) would see
// it. It models only behaviour that was measured against the live service; where something was not measured the fake
// says so in a comment and the tests do not pin it. Answers are plain `{ status, code, ... }` objects, never throws,
// because the statuses and codes ARE the contract (the tests pin them).
//
// What is modelled:
//   Uniqueness   an alternate key (one or several columns) refuses a second row with the same values, compared
//                case-insensitively, with 412 / 0x80060892. A key is `Pending` for a while after it is created and does
//                NOT enforce uniqueness then; when it turns active over existing duplicates it becomes `Failed`, which
//                cannot be reactivated (delete it and create it again).
//   Versions     every row has a version, the same number as its ETag (`W/"<n>"`). One counter runs across all tables.
//                Every write bumps it, a no-op write included. A 204 answer carries no ETag; `representation` answers
//                (201 / 200) do. A stale If-Match is refused with 412 / 0x80060882 and nothing is written.
//   Upserts      PATCH by id and PATCH by alternate key, with If-Match / If-None-Match (the table in the test file).
//                Create-only (`If-None-Match: *`) works by id and does NOT work by key (404 / 0x80060891).
//   Change sets  a list of requests that is applied all or nothing. A failed set answers with the FAILING request's
//                status as the outer status and a single part (its `contentId`, status and code); nothing else of the
//                set shows. More than 1,000 requests is refused as a whole (400 / 0x80060888).
//   Columns      a text or memo column refuses a value longer than its maximum (400 / 0x80044331), counted in UTF-16
//                code units (what `string.length` counts), never in bytes; the old value stays.
//   Clock        `createdon` / `modifiedon` are the store's clock in WHOLE SECONDS, so rows written in one second (or in
//                one change set) share a value. `versionnumber` is the finer order. A client cannot set `createdon`
//                (ignored) but can set `overriddencreatedon` (honoured). The test moves the clock; no timer runs.
//   Lost answer  `dropNextChangeSetAnswer({ applied })`: the connection is lost. `applied: false` — the server never
//                read the request, nothing happens. `applied: true` — the server finishes the whole set a moment later
//                (`settleMs` of store time): a read before that sees nothing, a read after sees all of it, never part.
// Not modelled because it was not measured: the version numbers consumed by a rolled-back set, how a null key column
// behaves (a row with a missing key column is simply exempt here), case rules of `$filter` (`query` compares exactly),
// timeouts of long change sets, and the lost answer of a single (non-change-set) request.

const CODES = Object.freeze({
  KEY_VIOLATION: '0x80060892',
  STALE_VERSION: '0x80060882',
  ALREADY_EXISTS: '0x80040237',
  NO_ROW: '0x80040217',
  NO_ROW_BY_KEY: '0x80060891',
  KEY_NOT_USABLE: '0x80060888',
  TOO_MANY_REQUESTS_IN_SET: '0x80060888',
  BAD_HEADER: '0x80060888',
  TOO_LONG: '0x80044331',
  CANNOT_REACTIVATE: '0x80048d19',
});

function createFakeRowStore({ start = 1_700_000_000_000, settleMs = 1000, maxChangeSetRequests = 1000 } = {}) {
  const tables = new Map();
  let version = 1_000_000;
  let idCounter = 0;
  let now = start;
  const pending = [];
  const drops = [];
  const requests = [];

  const iso = () => new Date(Math.floor(now / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const refuse = (status, code, message) => ({ status, code, message });
  const etagOf = (row) => `W/"${row.version}"`;
  const newId = () => { idCounter += 1; return `00000000-0000-4000-8000-${String(idCounter).padStart(12, '0')}`; };
  const table = (name) => {
    const t = tables.get(name);
    if (!t) throw new Error(`the fake has no table ${name}; call defineTable first`);
    return t;
  };
  const cell = (v) => (typeof v === 'string' ? v.toLowerCase() : v);
  const keyTuple = (row, cols) => (cols.every((c) => row.values[c] !== undefined && row.values[c] !== null) ? JSON.stringify(cols.map((c) => cell(row.values[c]))) : null);

  // A pending key turns active (or failed) once the store's clock reaches its activation time.
  function settleKeys(t) {
    for (const key of t.keys.values()) {
      if (key.state !== 'Pending' || now < key.activeAt) continue;
      const seen = new Set();
      let duplicate = false;
      for (const row of t.rows.values()) {
        const tuple = keyTuple(row, key.cols);
        if (tuple === null) continue;
        if (seen.has(tuple)) duplicate = true;
        seen.add(tuple);
      }
      key.state = duplicate ? 'Failed' : 'Active';
    }
  }
  const activeKeys = (t) => { settleKeys(t); return [...t.keys.values()].filter((k) => k.state === 'Active'); };

  function checkValues(t, values) {
    for (const [col, value] of Object.entries(values)) {
      const def = t.columns[col];
      if (def && def.maxLength !== undefined && typeof value === 'string' && value.length > def.maxLength) {
        return refuse(400, CODES.TOO_LONG, `the length of the '${col}' attribute exceeded the maximum allowed length of '${def.maxLength}'`);
      }
    }
    return null;
  }

  // The first active key that another row already holds with the same values (the row itself excluded).
  function violatedKey(t, row) {
    for (const key of activeKeys(t)) {
      const tuple = keyTuple(row, key.cols);
      if (tuple === null) continue;
      for (const other of t.rows.values()) if (other.id !== row.id && keyTuple(other, key.cols) === tuple) return key;
    }
    return null;
  }

  function stamp(row, values, { creating }) {
    const { createdon, overriddencreatedon, versionnumber, modifiedon, ...rest } = values; // createdon / versionnumber: ignored
    Object.assign(row.values, rest);
    version += 1;
    row.version = version;
    row.modifiedOn = iso();
    if (creating) row.createdOn = overriddencreatedon !== undefined ? overriddencreatedon : iso();
  }

  const representation = (t, row) => ({
    id: row.id,
    ...row.values,
    versionnumber: row.version,
    createdon: row.createdOn,
    modifiedon: row.modifiedOn,
    '@odata.etag': etagOf(row),
  });

  function answerWrite(t, row, wantRepresentation, createdNow) {
    if (wantRepresentation) return { status: createdNow ? 201 : 200, id: row.id, etag: etagOf(row), body: representation(t, row) };
    return { status: 204, id: row.id };
  }

  function insert(t, values, wantRepresentation, id) {
    const tooLong = checkValues(t, values);
    if (tooLong) return tooLong;
    const row = { id: id || newId(), values: {}, version: 0, createdOn: '', modifiedOn: '' };
    stamp(row, values, { creating: true });
    const key = violatedKey(t, row);
    if (key) return refuse(412, CODES.KEY_VIOLATION, `Entity Key ${key.name} violated. A record with the same value already exists.`);
    t.rows.set(row.id, row);
    return answerWrite(t, row, wantRepresentation, true);
  }

  function modify(t, row, values, wantRepresentation) {
    const tooLong = checkValues(t, values);
    if (tooLong) return tooLong;
    const before = { values: { ...row.values }, version: row.version, modifiedOn: row.modifiedOn };
    stamp(row, values, { creating: false });
    const key = violatedKey(t, row);
    if (key) {
      Object.assign(row, before);
      return refuse(412, CODES.KEY_VIOLATION, `Entity Key ${key.name} violated. A record with the same value already exists.`);
    }
    return answerWrite(t, row, wantRepresentation, false);
  }

  const badHeader = (ifNoneMatch) => (ifNoneMatch !== undefined && ifNoneMatch !== '*'
    ? refuse(400, CODES.BAD_HEADER, `If-None-Match must be the unquoted *; got ${ifNoneMatch}`) : null);

  function conditionsOnExisting(row, { ifMatch, ifNoneMatch }) {
    if (ifNoneMatch === '*') return refuse(412, CODES.ALREADY_EXISTS, 'the row already exists');
    if (ifMatch !== undefined && ifMatch !== '*' && ifMatch !== etagOf(row)) {
      return refuse(412, CODES.STALE_VERSION, "The version of the existing record doesn't match the RowVersion property provided.");
    }
    return null;
  }

  // ---- the four request kinds; each answers { status, code?, id?, etag?, body? }
  function doCreate({ table: name, values, representation: rep }) {
    return insert(table(name), values, rep);
  }

  function doUpdate({ table: name, id, values, ifMatch, ifNoneMatch, representation: rep }) {
    const t = table(name);
    const bad = badHeader(ifNoneMatch);
    if (bad) return bad;
    const row = t.rows.get(id);
    if (!row) {
      if (ifMatch !== undefined) return refuse(404, CODES.NO_ROW, 'the row does not exist'); // update-only: creates nothing
      return insert(t, values, rep, id); // a plain PATCH by id is an upsert
    }
    return conditionsOnExisting(row, { ifMatch, ifNoneMatch }) || modify(t, row, values, rep);
  }

  function doUpsertByKey({ table: name, key, values, ifMatch, ifNoneMatch, representation: rep }) {
    const t = table(name);
    const cols = Object.keys(key);
    const usable = activeKeys(t).find((k) => k.cols.length === cols.length && k.cols.every((c) => cols.includes(c)));
    if (!usable) return refuse(400, CODES.KEY_NOT_USABLE, 'the key in the request URI is not valid for this table (no active alternate key with these columns)');
    const bad = badHeader(ifNoneMatch);
    if (bad) return bad;
    const probe = { values: key };
    const wanted = keyTuple(probe, usable.cols);
    const row = [...t.rows.values()].find((r) => keyTuple(r, usable.cols) === wanted);
    if (!row) {
      // Create-only by key does not work: the server looks the row up first and answers "does not exist".
      if (ifMatch !== undefined || ifNoneMatch === '*') return refuse(404, CODES.NO_ROW_BY_KEY, 'A record with the specified key values does not exist');
      return insert(t, { ...key, ...values }, rep);
    }
    return conditionsOnExisting(row, { ifMatch, ifNoneMatch }) || modify(t, row, values, rep);
  }

  function doRemove({ table: name, id, ifMatch }) {
    const t = table(name);
    const row = t.rows.get(id);
    if (!row) return refuse(404, CODES.NO_ROW, 'the row does not exist');
    if (ifMatch !== undefined && ifMatch !== '*' && ifMatch !== etagOf(row)) {
      return refuse(412, CODES.STALE_VERSION, "The version of the existing record doesn't match the RowVersion property provided.");
    }
    t.rows.delete(id);
    return { status: 204 };
  }

  // A request that is not one of the four row kinds (a table create, a publish, a request whose URL names an earlier
  // request of its set): `run(api)` does its work through the same row kinds, inside the set's all-or-nothing, and
  // answers `{ status, ... }`. Measured (the probe): every kind tried rides in a set and rolls back with it — except a
  // publish, whose rollback the probe could not observe. `keepOnRollback: true` lets a caller model a request whose
  // effect does NOT roll back (it is applied again after the set is restored); a test that uses it says which
  // measurement it follows.
  const api = {
    create: (t, values, o = {}) => doCreate({ table: t, values, ...o }),
    update: (t, id, values, o = {}) => doUpdate({ table: t, id, values, ...o }),
    upsertByKey: (t, key, values, o = {}) => doUpsertByKey({ table: t, key, values, ...o }),
    remove: (t, id, o = {}) => doRemove({ table: t, id, ...o }),
    read: (t, id) => { const tb = table(t); const row = tb.rows.get(id); return row ? representation(tb, row) : null; },
    rows: (t) => { const tb = table(t); return [...tb.rows.values()].map((r) => representation(tb, r)); },
    etagOf: (t, id) => { const row = table(t).rows.get(id); return row ? etagOf(row) : null; },
  };
  const doCustom = ({ run }) => run(api);

  const KINDS = { create: doCreate, update: doUpdate, upsertByKey: doUpsertByKey, remove: doRemove, custom: doCustom };

  function snapshot() {
    return [...tables.values()].map((t) => ({ t, rows: new Map([...t.rows].map(([id, r]) => [id, { ...r, values: { ...r.values } }])) }));
  }
  function restore(snap) { for (const { t, rows } of snap) t.rows = rows; }

  function runChangeSet(ops) {
    if (ops.length > maxChangeSetRequests) {
      return { status: 400, parts: [], error: refuse(400, CODES.TOO_MANY_REQUESTS_IN_SET, `the change set holds more than ${maxChangeSetRequests} operations`) };
    }
    const snap = snapshot();
    const parts = [];
    for (let i = 0; i < ops.length; i += 1) {
      const res = KINDS[ops[i].op](ops[i]);
      if (res.status >= 300) {
        // The rollback leaves the version counter advanced: what a rolled-back set consumes was not measured.
        restore(snap);
        for (const kept of ops.slice(0, i).filter((o) => o.op === 'custom' && o.keepOnRollback)) kept.run(api);
        return { status: res.status, parts: [{ contentId: ops[i].contentId || i + 1, ...res }] };
      }
      parts.push({ contentId: ops[i].contentId || i + 1, ...res });
    }
    return { status: 200, parts };
  }

  // Sets that the server finishes after the client has gone commit whole once the store's clock reaches them.
  function settle() {
    const due = pending.filter((p) => p.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt);
    for (const set of due) {
      pending.splice(pending.indexOf(set), 1);
      runChangeSet(set.ops);
    }
  }
  const settleAll = () => { settle(); for (const t of tables.values()) settleKeys(t); };

  const exec = (kind, args) => {
    settleAll();
    requests.push({ op: kind, table: args.table });
    return KINDS[kind](args);
  };

  return {
    CODES,
    requests,
    now: () => now,
    advance(ms) { now += ms; settleAll(); },
    /** The server's `Date` header: the same clock, whole seconds. */
    serverDate: () => iso(),

    defineTable(name, columns = {}) { tables.set(name, { name, columns, rows: new Map(), keys: new Map() }); },
    /** Creates an alternate key; it is `Pending` (not enforced) until `activationMs` of store time have passed. */
    addKey(tableName, keyName, cols, { activationMs = 72000 } = {}) {
      settleAll();
      const t = table(tableName);
      t.keys.set(keyName, { name: keyName, cols, state: 'Pending', activeAt: now + activationMs });
      return { status: 204 };
    },
    keyStatus(tableName, keyName) { settleAll(); const k = table(tableName).keys.get(keyName); return k ? k.state : null; },
    deleteKey(tableName, keyName) { table(tableName).keys.delete(keyName); return { status: 204 }; },
    reactivateKey(tableName, keyName) {
      settleAll();
      const k = table(tableName).keys.get(keyName);
      return k && k.state === 'Failed' ? refuse(400, CODES.CANNOT_REACTIVATE, 'a failed key cannot be reactivated; delete it and create it again') : { status: 204 };
    },

    create: (tableName, values, { representation: rep = false } = {}) => exec('create', { table: tableName, values, representation: rep }),
    update: (tableName, id, values, opts = {}) => exec('update', { table: tableName, id, values, ...opts }),
    upsertByKey: (tableName, key, values, opts = {}) => exec('upsertByKey', { table: tableName, key, values, ...opts }),
    remove: (tableName, id, opts = {}) => exec('remove', { table: tableName, id, ...opts }),
    /** One request of the `custom` kind, outside a set: `run(api)` through the row kinds, answering `{ status, ... }`. */
    custom: (run) => exec('custom', { run }),

    /** One change set. Requests are `{ op: 'create' | 'update' | 'upsertByKey' | 'remove', table, ... }`. */
    changeSet(ops) {
      settleAll();
      requests.push({ op: 'changeSet', size: ops.length });
      const drop = drops.shift();
      if (drop) {
        if (drop.applied) pending.push({ ops, dueAt: now + settleMs });
        throw Object.assign(new Error('changeSet: the answer was lost'), { uncertain: true });
      }
      return runChangeSet(ops);
    },
    dropNextChangeSetAnswer({ applied }) { drops.push({ applied }); },

    read(tableName, id) {
      settleAll();
      requests.push({ op: 'read', table: tableName });
      const t = table(tableName);
      const row = t.rows.get(id);
      return row ? { status: 200, etag: etagOf(row), body: representation(t, row), now: iso() } : { status: 404, code: CODES.NO_ROW };
    },
    /** Rows whose columns equal `where` exactly, ordered by `orderBy` (a column, or `versionnumber`). */
    query(tableName, { where = {}, orderBy } = {}) {
      settleAll();
      requests.push({ op: 'query', table: tableName });
      const t = table(tableName);
      const rows = [...t.rows.values()].filter((r) => Object.entries(where).every(([c, v]) => r.values[c] === v));
      const keyOfRow = (r) => (orderBy === 'versionnumber' ? r.version : r.values[orderBy]);
      if (orderBy) rows.sort((a, b) => (keyOfRow(a) < keyOfRow(b) ? -1 : keyOfRow(a) > keyOfRow(b) ? 1 : 0));
      return { status: 200, value: rows.map((r) => representation(t, r)), now: iso() };
    },
    count: (tableName) => table(tableName).rows.size,
  };
}

module.exports = { createFakeRowStore, ROW_STORE_CODES: CODES };
