'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { environmentFingerprint, workspaceRoot } = require('./page-ownership-records.js');
const { writeFileAtomic } = require('./apply-snapshot-store.js');
const { withRecordLease } = require('./record-lease.js');

const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_BYTES = 1024;
const DIRECTORY = 'primary-length-receipts';

// A receipt is created only when the metadata cache refused a fresh table's length even after bounded retries. Its two IDs
// cannot authorize a write to a replacement table or column; the writer independently checks them against Dataverse.
function openPrimaryLengthReceipts({ workspaceDir, environment, solution, app, warn }) {
  const rootOf = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    return root ? workspaceRoot(path.join(root, DIRECTORY), create) : null;
  };
  const key = (table) => `${createHash('sha256').update(JSON.stringify([environmentFingerprint(environment), String(solution).toLowerCase(), String(app).toLowerCase(), table])).digest('hex')}.json`;
  const checkedRead = (root, name, table) => {
    const file = path.join(root, name);
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) return null;
    let d;
    try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error instanceof SyntaxError) return null; throw error; }
    const length = (n) => Number.isInteger(n) && n >= 1 && n <= 850;
    if (!d || d.version !== 2 || d.table !== table || typeof d.column !== 'string' || !/^[a-z][a-z0-9_]*$/.test(d.column) || typeof d.tableId !== 'string' || typeof d.columnId !== 'string' || !GUID.test(d.tableId) || !GUID.test(d.columnId) || !length(d.asked) || !length(d.expectedLength)) return null;
    return { table, column: d.column, tableId: d.tableId, columnId: d.columnId, asked: d.asked, expectedLength: d.expectedLength, tried: false };
  };
  const guarded = (table, fn) => {
    try { return fn(); } catch { if (typeof warn === 'function') warn(`Could not keep or read the pending primary name column length for ${table} in this workspace. If a rebuild does not set it, change the length in Power Apps.`); return null; }
  };
  const change = (table, debt, clear) => guarded(table, () => {
    const root = rootOf(Boolean(debt));
    const name = key(table);
    if (!root) return false;
    const held = withRecordLease(root, name, () => {
      const file = path.join(root, name);
      // A new, observed refusal replaces even a malformed receipt. Only clearing needs to trust the old contents.
      if (debt) writeFileAtomic(file, `${JSON.stringify({ version: 2, table, column: debt.column, asked: debt.asked, expectedLength: debt.expectedLength, tableId: debt.tableId, columnId: debt.columnId })}\n`);
      else {
        const current = checkedRead(root, name, table);
        if (current && ['tableId', 'columnId', 'column', 'asked', 'expectedLength'].every((field) => current[field] === clear[field])) fs.unlinkSync(file);
      }
    });
    return held.ok === true;
  });
  return {
    read: (table) => guarded(table, () => { const root = rootOf(false); return root ? checkedRead(root, key(table), table) : null; }),
    note: (table, debt) => change(table, debt),
    clear: (table, debt) => change(table, null, debt),
  };
}

module.exports = { openPrimaryLengthReceipts };
