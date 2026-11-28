'use strict';
// An in-test fake of the hosted service's per-solution run table: one row per solution, whose run record is ONE JSON
// value in a text column with a size limit. It keeps the semantics the service's store has, as far as they are known:
//   - a write replaces the whole value of the column (no member-level merge);
//   - every write is conditional on the row's ETag (If-Match) and changes it; a stale ETag is refused (412,
//     ROW_PRECONDITION) and nothing is written; a create of a solution that has a row is refused (ROW_EXISTS — the
//     solution name is the row's key);
//   - a value longer than the column is refused (ROW_TOO_LONG) and nothing is written — never truncated;
//   - every write sets the row's `modifiedOn` from the STORE's clock, and every read answers that clock as `now` (the
//     response's Date header); the test moves the clock, no timer runs.
//   - the table has NO uniqueness key on the solution (as observed in the service's table): two writers that both
//     "create if absent" can leave two rows for one solution. `plantDuplicate(key, text)` makes that state, and a read
//     answers every row of the solution (`rows`) beside the first (`row`).
// Faults: failNext(op, { committed }) makes the next 'create' | 'update' | 'remove' fail before it is applied, or apply
// it and lose the answer (the rejection carries `uncertain: true`). `requests` logs every call, for counting writes.
//
// The budget check: a version-3 run record says how large it may grow during its run (`reservedChars`, computed at
// admission). A write longer than the record's own reservation is a bug in that estimate, not a runtime condition, so
// the fake throws TEST_BUDGET_EXCEEDED (and logs it in `budgetViolations`) and the test that made it fails.

function createFakeRunTable({ maxChars = 1048576, start = 1_700_000_000_000 } = {}) {
  const rows = new Map();
  let etags = 0;
  let now = start;
  const faults = [];
  const requests = [];
  const nextEtag = () => { etags += 1; return `W/"${etags}"`; };
  const fault = (op) => {
    const i = faults.findIndex((f) => f.op === op);
    return i < 0 ? null : faults.splice(i, 1)[0];
  };
  const err = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
  const lost = (f, op) => { if (f) throw Object.assign(new Error(`${op}: the answer was lost`), { uncertain: true }); };
  const duplicates = new Map();
  const budgetViolations = [];
  const checkBudget = (key, text) => {
    let record;
    try { record = JSON.parse(text); } catch (e) { return; }
    if (record && record.v === 3 && Number.isInteger(record.reservedChars) && text.length > record.reservedChars) {
      budgetViolations.push({ key, chars: text.length, reserved: record.reservedChars });
      throw err('TEST_BUDGET_EXCEEDED', `the run record of ${key} is ${text.length} characters, more than the ${record.reservedChars} its run reserved at admission`);
    }
  };

  async function create(key, text) {
    const f = fault('create');
    requests.push({ op: 'create', key, chars: text.length });
    if (f && !f.committed) throw new Error('create: the store refused the write');
    if (text.length > maxChars) throw err('ROW_TOO_LONG', `the record is ${text.length} characters; the column holds ${maxChars}`, { size: text.length });
    if (rows.has(key)) throw err('ROW_EXISTS', `the solution ${key} has a run row`);
    checkBudget(key, text);
    const row = { etag: nextEtag(), text, modifiedOn: now };
    rows.set(key, row);
    lost(f, 'create');
    return { etag: row.etag };
  }

  async function update(key, text, etag) {
    const f = fault('update');
    requests.push({ op: 'update', key, chars: text.length });
    if (f && !f.committed) throw new Error('update: the store refused the write');
    if (!etag) throw new TypeError('every update of the run row is conditional on its ETag');
    if (text.length > maxChars) throw err('ROW_TOO_LONG', `the record is ${text.length} characters; the column holds ${maxChars}`, { size: text.length });
    const row = rows.get(key);
    if (!row || row.etag !== etag) throw err('ROW_PRECONDITION', `412: the run row of ${key} is not at ${etag}`);
    checkBudget(key, text);
    const next = { etag: nextEtag(), text, modifiedOn: now };
    rows.set(key, next);
    lost(f, 'update');
    return { etag: next.etag };
  }

  async function remove(key, etag) {
    const f = fault('remove');
    requests.push({ op: 'remove', key, chars: 0 });
    if (f && !f.committed) throw new Error('remove: the store refused the write');
    const row = rows.get(key);
    if (!row || row.etag !== etag) throw err('ROW_PRECONDITION', `412: the run row of ${key} is not at ${etag}`);
    rows.delete(key);
    lost(f, 'remove');
  }

  async function read(key) {
    requests.push({ op: 'read', key, chars: 0 });
    const row = rows.get(key);
    const all = row ? [{ ...row }, ...(duplicates.get(key) || []).map((r) => ({ ...r }))] : [];
    return { row: row ? { ...row } : null, rows: all, now };
  }

  return {
    rows,
    requests,
    now: () => now,
    advance(ms) { now += ms; },
    failNext(op, { committed = false } = {}) { faults.push({ op, committed }); },
    plant(key, text, { modifiedOn = now } = {}) { rows.set(key, { etag: nextEtag(), text, modifiedOn }); },
    plantDuplicate(key, text, { modifiedOn = now } = {}) { duplicates.set(key, [...(duplicates.get(key) || []), { etag: nextEtag(), text, modifiedOn }]); },
    budgetViolations,
    read, create, update, remove,
    /** The run-record store port of one solution (engine/journal/run-record.js). */
    bind(key) {
      return { read: () => read(key), create: (text) => create(key, text), update: (text, etag) => update(key, text, etag) };
    },
    writes(key) { return requests.filter((r) => r.key === key && r.op !== 'read'); },
  };
}

module.exports = { createFakeRunTable };
