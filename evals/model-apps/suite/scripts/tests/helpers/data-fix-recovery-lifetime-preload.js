'use strict';
// A `node --no-warnings --require` preload for the recovery-lifetime check (data-fix-recovery-lifetime.test.js), loaded BEFORE
// helpers/data-fix-org-preload.js: it tells how long a resume of scripts/data-fix.js keeps the approved plan's rows - the before and
// after of every row, tens of MB at 50,000 rows - without holding them itself.
//
// The approved record is the parse of the operation's plan.json (`kind: 'dataFixOperation'`). Its rows array, each row and each row's
// `before` and `after` are tied, through a WeakMap, to ONE instance of a class made for that parse, so the instance lives exactly as long
// as any part of that row graph is reachable; v8.queryObjects collects garbage before it counts, so its count (0 or 1) says whether the
// process still holds any of it - no reading depends on when a collection would have run. The witness keeps only the rows' ids (strings)
// and a WeakRef to the record.
//
// It is read (a) as the settling of the stopped send (engine/data/fix-batch-settle.js reconcileSend) starts and as it returns: the
// approved rows must still be there; and (b) at every read of a forward result (result-NNN-apply.json / -resume.json) after the settling
// returned, BEFORE the file is read: the first is the resume's re-read of the forward results, and by then the record must hold the rows'
// ids in their order and nothing more. Each reading counts first and only then looks at the record (a look holds the record until the
// turn ends, never before the count). Written to the file DATA_FIX_LIFETIME_OUT names as the process exits:
//   { "parses": 1, "rows": 120, "settled": 1,
//     "during": [{ "held": 1, "recordAlive": true, "rowsAre": "rows", "idsExact": true }, ...],
//     "reads": [{ "file": "result-002-apply.json", "held": 0, "recordAlive": true, "rowsAre": "ids", "idsExact": true }, ...] }
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const v8 = require('node:v8');

// Loaded here, before data/fix-batch-log.js takes `createReconciler` from it (by destructuring, as that module is loaded), so the
// reconciler it makes is the one wrapped below.
const settle = require(path.resolve(PLUGIN_ROOT, 'engine', 'data', 'fix-batch-settle.js'));

const FORWARD_RESULT = /^result-\d{3}-(?:apply|resume)\.json$/;
const owners = new WeakMap();
let approved = null;
let parses = 0;
let settled = 0;
const during = [];
const reads = [];

const isObject = (value) => value !== null && typeof value === 'object';
function look() {
  const held = v8.queryObjects(approved.Owner, { format: 'count' });
  const record = approved.record.deref();
  const rows = record && isObject(record.plan) ? record.plan.rows : undefined;
  const idOf = (row) => (typeof row === 'string' ? row : isObject(row) ? row.id : row);
  return {
    held,
    recordAlive: record !== undefined,
    rowsAre: !Array.isArray(rows) ? typeof rows : rows.every((r) => typeof r === 'string') ? 'ids' : rows.every(isObject) ? 'rows' : 'mixed',
    idsExact: Array.isArray(rows) && rows.length === approved.ids.length && rows.every((r, i) => idOf(r) === approved.ids[i]),
  };
}

const parse = JSON.parse;
JSON.parse = function watchedParse(...args) {
  const value = parse.apply(this, args);
  if (isObject(value) && value.kind === 'dataFixOperation' && isObject(value.plan) && Array.isArray(value.plan.rows)) {
    parses += 1;
    if (!approved) {
      class ApprovedRows {}
      const owner = new ApprovedRows();
      owners.set(value.plan.rows, owner);
      for (const row of value.plan.rows) {
        if (!isObject(row)) continue;
        owners.set(row, owner);
        for (const side of [row.before, row.after]) if (isObject(side)) owners.set(side, owner);
      }
      approved = { Owner: ApprovedRows, record: new WeakRef(value), ids: value.plan.rows.map((r) => (isObject(r) ? r.id : r)) };
    }
  }
  return value;
};

const createReconciler = settle.createReconciler;
settle.createReconciler = (deps) => {
  const reconciler = createReconciler(deps);
  return {
    ...reconciler,
    reconcileSend(...args) {
      if (approved) during.push(look());
      try {
        return reconciler.reconcileSend(...args);
      } finally {
        if (approved) during.push(look());
        settled += 1;
      }
    },
  };
};

const { readFileSync, writeFileSync } = fs;
fs.readFileSync = function watchedReadFileSync(file, ...rest) {
  if (settled && approved && typeof file === 'string' && FORWARD_RESULT.test(path.basename(file))) reads.push({ file: path.basename(file), ...look() });
  return readFileSync.call(this, file, ...rest);
};

process.on('exit', () => {
  writeFileSync(process.env.DATA_FIX_LIFETIME_OUT, JSON.stringify({ parses, rows: approved ? approved.ids.length : 0, settled, during, reads }));
});
