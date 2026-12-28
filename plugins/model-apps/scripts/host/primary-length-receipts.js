'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { environmentFingerprint, workspaceRoot } = require('./page-ownership-records.js');
const { writeFileAtomic } = require('./apply-snapshot-store.js');
const { withRecordLease } = require('./record-lease.js');

const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_BYTES = 1024;

// A receipt is created only when the metadata cache refused a fresh table's length even after bounded retries. Its two IDs
// cannot authorize a write to a replacement table or column; the writer independently checks them against Dataverse.
function openPrimaryLengthReceipts({ workspaceDir, environment, solution, warn }) {
  const key = (table) => `primary-length-${createHash('sha256').update(JSON.stringify([environmentFingerprint(environment), String(solution).toLowerCase(), table])).digest('hex')}.json`;
  const checkedRead = (root, name, table) => {
    const file = path.join(root, name);
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) throw new Error('invalid receipt file');
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || d.version !== 1 || d.table !== table || !/^[a-z][a-z0-9_]*$/.test(d.column) || typeof d.tableId !== 'string' || typeof d.columnId !== 'string' || !GUID.test(d.tableId) || !GUID.test(d.columnId) || !Number.isInteger(d.asked) || d.asked < 1 || d.asked > 850) throw new Error('invalid receipt contents');
    return { table, column: d.column, tableId: d.tableId, columnId: d.columnId, asked: d.asked, tried: false };
  };
  const guarded = (table, fn) => {
    try { return fn(); } catch { if (typeof warn === 'function') warn(`Could not keep or read the pending primary name column length for ${table} in this workspace. If a rebuild does not set it, change the length in Power Apps.`); return null; }
  };
  const change = (table, debt, clear) => guarded(table, () => {
    const root = workspaceRoot(workspaceDir, Boolean(debt));
    const name = key(table);
    if (!root) return false;
    const held = withRecordLease(root, name, () => {
      const current = checkedRead(root, name, table);
      const file = path.join(root, name);
      if (debt) writeFileAtomic(file, `${JSON.stringify({ version: 1, table, column: debt.column, asked: debt.asked, tableId: debt.tableId, columnId: debt.columnId })}\n`);
      else if (current && ['tableId', 'columnId', 'column', 'asked'].every((field) => current[field] === clear[field])) fs.unlinkSync(file);
    });
    return held.ok === true;
  });
  return {
    read: (table) => guarded(table, () => { const root = workspaceRoot(workspaceDir); return root ? checkedRead(root, key(table), table) : null; }),
    note: (table, debt) => change(table, debt),
    clear: (table, debt) => change(table, null, debt),
  };
}

module.exports = { openPrimaryLengthReceipts };
