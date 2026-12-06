'use strict';
// Golden answers of the plan's semantic records (genpage-plan-semantics): the fixed order semanticRecord puts assumptions, decisions,
// lookup rows and paths in is what semanticsHash hashes, so it must not move when the module leaves Node. The table, column and
// target names here sort the same under every host collation (lower case, no name a prefix of another, first difference letter
// against letter or digit against digit): the order of the names a host collation does NOT agree on is the host's own, and is pinned
// by the collation port instead (genpage-plan-semantics.test.js). Self-contained: it is also evaluated inside a bare V8 realm.
function semanticsVectors(m) {
  const map = (entries) => new Map(entries.map((e, i) => [e.key || `k${i}`, e]));
  const row = (table, column, n) => ({ table, column, readProperty: `_${column}_value`, targets: ['contact', 'account', `t${n}`], usedBy: ['R2', 'F1', 'R1'], state: 'observed' });
  const pathOf = (table, column, target) => ({ table, column, target, navigationProperty: `${column}_${target}`, referencedKey: `${target}id` });
  const TABLES = ['opportunity', 'cr2_order', 'contact', 'cr1_order', 'invoice', 'cr9_ticket'];
  const COLUMNS = ['parentid', 'customerid', 'ownerid', 'cr1_regarding'];
  const rows = [];
  const paths = [];
  TABLES.forEach((table, i) => COLUMNS.forEach((column, j) => {
    if ((i + j) % 2) return;
    rows.push(row(table, column, i * 10 + j));
    for (const target of ['contact', 'account', 'lead', 'cr1_site']) paths.push(pathOf(table, column, target));
  }));
  const decisions = ['R2', 'F1', 'R10', 'F10', 'R1', 'F2', 'F3', 'R3'].map((id) => ({ key: id, id, kind: id[0] === 'R' ? 'relationship' : 'filter', definition: `d ${id}`, source: 'A1', quote: null }));
  const assumptions = ['A3', 'A1', 'A10', 'A2'].map((id) => ({ key: id, id, title: `t ${id}`, decision: `x ${id}` }));
  const read = (over = {}) => ({
    assumptions: over.assumptions === undefined ? { sentinel: false, entries: map(assumptions) } : over.assumptions,
    pages: new Map([
      ['pages/b.tsx', { semantics: { sentinel: false, entries: map(decisions) }, lookups: { sentinel: false, rows: map(rows), paths: map(paths), strategy: 'per-target' } }],
      ['a.tsx', { semantics: { sentinel: true }, lookups: { sentinel: true } }],
      ['c.tsx', { semantics: null, lookups: null }],
      ['A.tsx', { semantics: { sentinel: false, entries: map(decisions.slice().reverse()) }, lookups: over.lookups === undefined ? { sentinel: false, rows: map(rows.slice().reverse()), paths: map(paths.slice().reverse()), strategy: 'x' } : over.lookups }],
    ]),
  });
  const attempt = (f) => { try { return f(); } catch (e) { return { threw: String(e && e.message) }; } };
  return JSON.stringify({
    record: m.semanticRecord(read()),
    none: m.semanticRecord(read({ assumptions: null, lookups: null })),
    same: attempt(() => m.compareSemantics(read(), read())),
    changed: attempt(() => m.compareSemantics(read(), read({ assumptions: { sentinel: true }, lookups: { sentinel: false, rows: map(rows.slice(2)), paths: map(paths), strategy: 'x' } }))),
  });
}
module.exports = { semanticsVectors };
