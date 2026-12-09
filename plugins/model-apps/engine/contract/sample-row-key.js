'use strict';
// Whether a table's sample rows have a key a re-run can find them by - the rule and its words. It is its own module, apart from
// app-spec.js, because it is one responsibility; app-spec.js binds it to the contract (see sampleRowKey there) and re-exports it.
// It requires nothing, so it adds no edge to the contract's require cycle.

// EXACT identity of a sample-data key value: which repeated key values are the 'duplicate' refusal (sampleRowKeyOf below), told
// apart from values that are only the same to Dataverse's collation.
//
// Type-sensitive: `1` and `'1'` are not EXACT duplicates. They are still one key to Dataverse, and sampleRowKey refuses them as
// the same text.
function sampleKeyIdentity(v) {
  return JSON.stringify([typeof v, v]);
}

// A sample record's value for column `col` (a lower-case logical name): its OWN property of exactly that name. The loader hands the
// SDK the key column in lower case, and the SDK reads each row's key as `body[matchOn.toLowerCase()]` - an exact, case-sensitive
// property read (vendor/cds-maker-sdk.v2.core.cjs, seedRecordGraph). A row that writes the column as 'Contoso_Code' therefore has
// NO value in it to the SDK, which would send that row without looking it up first; so it has none here either.
function sampleRecordValue(rec, col) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return undefined;
  return Object.prototype.hasOwnProperty.call(rec, col) ? rec[col] : undefined;
}

// A key value the lookup can carry: a string with something besides whitespace in it (a blank name is no name to look up), a
// FINITE number (NaN and Infinity are not values a column holds), or a Boolean. Not undefined, null, or an object.
function filledKeyValue(x) {
  if (typeof x === 'string') return x.trim() !== '';
  if (typeof x === 'number') return Number.isFinite(x);
  return typeof x === 'boolean' || typeof x === 'bigint';
}

// The key a table's sample rows are found by on a re-run, and the first reason they cannot be. Callers use app-spec.js's
// sampleRowKey, which hands this the facts only the contract knows; it is ONE decision for the author-time gate (validateAppSpec),
// the loader (chooseMatchOn and the check before any group is sent, entity-provision.js), the provision-entities input check, the
// request policy's sampleDataKeyed rule and the auto-number lint, so they cannot disagree.
//
// Why a key is required: the loader hands seedRecordGraph a `matchOn` column, and a re-run looks every row up by it (a server
// `$filter=<col> eq '<v>' or ...`) before inserting. A row with no key value cannot be looked up, so each build would insert it again,
// and an insert whose answer was lost could never be told apart from one that never happened.
//
// A key is, in this order: the first SINGLE-COLUMN alternate key on a TEXT column that every row fills, else the primary name column
// when every row fills it. Not a key:
//   * a multi-column key - it cannot be passed as `matchOn`;
//   * a key on a lookup column - the column is set through `$parent` binds, not a value the lookup filter can compare;
//   * a key on a column of any other type (a number, a Choice, a date, a Boolean, money, multi-line text). The SDK always writes the
//     lookup's value as quoted text (`<col> eq '5'`), and Dataverse answers a quoted value compared with a non-text column with an
//     HTTP 400 ('A binary operator with incompatible types was detected'), so such a key stopped every build with sample data at
//     its sample-data phase. Multi-line text cannot be an alternate key at all. Such a table is decided by its primary name, exactly
//     as a table without that key is;
//   * a key on a column the spec does not declare (an existing table's column): its type is not known here, and it is not taken for
//     text - a whole-number key was looked up as `numberofemployees eq '3'`. It is still enforced unique (checks 1 and 2 below).
// "Filled" is filledKeyValue above.
//
// Two values are the SAME key when Dataverse would find one by the other. The SDK sends each as text (`String(v)`), the server
// compares it under the environment's collation - case-insensitive always, and accent-insensitive under the default collation - and
// the loader takes back a returned row that is the same under that fold (entity-provision.js foldedKeyAnswers). `collationKey` is the
// fold: app-spec.js's dashboardNameKey, measured against a live environment (see it for what is folded and what is kept, e.g. a
// LEADING space stays significant). It cannot read the target's collation, so it folds as the default one does; an environment with an
// accent-sensitive collation would tell 'Caf\u00e9' and 'Cafe' apart, and is still refused such a pair.
//
// The checks, in order, each answered by the first row that fails it:
//   1. 'unkeyed'      - no key: no text single-column key every row fills, and no primary name every row fills - unless a declared
//                       single-column key holds one value, exactly, in two rows: that is check 2's 'duplicate', always an error;
//   2. 'duplicate'    - the same value, exactly, in two rows: first in the chosen key, then in every other single-column alternate
//                       key (Dataverse enforces each of them unique, so a second row would be refused mid-seed). Found before any
//                       fold, so a pair that differs only by case cannot hide a later exact repeat;
//   3. 'same-text'    - two values of the chosen key that are one key under the fold;
//   4. 'mixed-types'  - the chosen key holds a number in one row and a string in another (they cannot both be right for one column,
//                       and a re-run compares them as text);
//   5. 'key-duplicate'- two values of another TEXT single-column alternate key that are one under the fold.
// Mixed types in ANOTHER key are not a re-run problem: a re-run never looks rows up by it.
//
// `rows` are keyed by column as the SDK will read them (a Choice label already its option value: resolveSampleRecords).
// `facts.columnKind(col)` names a lower-case column's kind: 'text', 'lookup', 'unknown' (the spec does not declare it), or its App
// Spec type. Answers
// { column, source: 'alternateKey' | 'primaryName' | null, problem } where problem is null or { kind, column, row, otherRow, value,
// otherValue, ... }; `sampleRowKeyFinding` words it.
function sampleRowKeyOf(entity, rows, facts) {
  const { columnKind, collationKey } = facts;
  const valueOf = sampleRecordValue;
  const list = Array.isArray(rows) ? rows : [];
  const primary = entity && entity.primaryAttribute && typeof entity.primaryAttribute.schemaName === 'string' && entity.primaryAttribute.schemaName
    ? entity.primaryAttribute.schemaName.toLowerCase() : null;
  // Every single-column alternate key that is not a lookup (each is enforced unique), and of those the text ones a re-run can look up by.
  // A key on a column whose type is not known ('unknown': the spec does not declare it) is enforced unique too, but is no candidate.
  const singles = [];
  const undeclaredKeys = [];
  let unusableKey = false;
  for (const k of (entity && Array.isArray(entity.alternateKeys) ? entity.alternateKeys : [])) {
    const cols = (k && Array.isArray(k.columns) ? k.columns : []).map((c) => String(c).toLowerCase());
    const kind = cols.length === 1 ? columnKind(cols[0]) : null;
    if (cols.length === 1 && kind !== 'lookup') {
      if (!singles.includes(cols[0])) singles.push(cols[0]);
      if (kind === 'unknown') { if (!undeclaredKeys.includes(cols[0])) undeclaredKeys.push(cols[0]); } else if (kind !== 'text') unusableKey = true;
    } else if (cols.length) unusableKey = true;
  }
  const textKeys = singles.filter((c) => columnKind(c) === 'text');
  if (!list.length) return { column: null, source: null, problem: null };
  const everyRowFills = (col) => list.every((r) => filledKeyValue(valueOf(r, col)));
  const filledRows = (col) => list.map((_, i) => i).filter((i) => filledKeyValue(valueOf(list[i], col)));
  const firstRepeat = (col, identity) => {
    const seen = new Map();
    for (const i of filledRows(col)) {
      const v = valueOf(list[i], col);
      const id = identity(v);
      if (seen.has(id)) return { row: i, otherRow: seen.get(id), value: v, otherValue: valueOf(list[seen.get(id)], col) };
      seen.set(id, i);
    }
    return null;
  };
  let column = textKeys.find(everyRowFills) || null;
  let source = column ? 'alternateKey' : null;
  if (!column && primary && everyRowFills(primary)) { column = primary; source = 'primaryName'; }
  if (!column) {
    // Name the row a maker most needs to fix: the first that fills no candidate key at all, else the first without a primary name.
    const candidates = primary ? [...textKeys, primary] : textKeys;
    let row = list.findIndex((r) => !candidates.some((c) => filledKeyValue(valueOf(r, c))));
    if (row < 0) row = primary ? list.findIndex((r) => !filledKeyValue(valueOf(r, primary))) : 0;
    const value = primary ? valueOf(list[row], primary) : undefined;
    // The column written in another case: the SDK cannot read it, and the maker needs to be told why a value they can see is none.
    const rec = list[row];
    const written = rec && typeof rec === 'object' && !Array.isArray(rec)
      ? Object.keys(rec).find((k) => k !== k.toLowerCase() && candidates.includes(k.toLowerCase()) && filledKeyValue(rec[k]))
      : undefined;
    const miscased = written === undefined ? null : { written, column: written.toLowerCase() };
    // An exact repeat in a declared single-column key is the long-standing error that no profile downgrades. It is found before the
    // rows are called unkeyed (which verification takes as a warning), so a table with no key cannot hide it.
    for (const col of singles) {
      const exact = firstRepeat(col, sampleKeyIdentity);
      if (exact) return { column: null, source: null, problem: { ...exact, kind: 'duplicate', column: col, source: 'otherKey' } };
    }
    return { column: null, source: null, problem: { kind: 'unkeyed', column: primary, row, value, unusableKey, undeclaredKeys, miscased } };
  }
  const others = singles.filter((c) => c !== column);
  for (const col of [column, ...others]) {
    const exact = firstRepeat(col, sampleKeyIdentity);
    if (exact) return { column, source, problem: { ...exact, kind: 'duplicate', column: col, source: col === column ? source : 'otherKey' } };
  }
  const folded = (v) => collationKey(String(v));
  const same = firstRepeat(column, folded);
  if (same) return { column, source, problem: { ...same, kind: 'same-text', column, source } };
  const firstType = typeof valueOf(list[0], column);
  const mixed = list.findIndex((r) => typeof valueOf(r, column) !== firstType);
  if (mixed >= 0) {
    return { column, source, problem: { kind: 'mixed-types', column, source, row: mixed, otherRow: 0, value: valueOf(list[mixed], column), otherValue: valueOf(list[0], column) } };
  }
  for (const col of others) {
    if (columnKind(col) !== 'text') continue;
    const other = firstRepeat(col, folded);
    if (other) return { column, source, problem: { ...other, kind: 'key-duplicate', column: col } };
  }
  return { column, source, problem: null };
}

// What the same-text findings say of the fold, in one place.
const FOLD_WORDS = 'Dataverse\'s default collation ignores case and accents, and trailing spaces';

// The words for a sampleRowKeyOf problem, the same at the gate, the loader and the provision-entities input check, so a maker sees
// one finding wherever the spec is refused. `table` is the sampleData key as the author wrote it; `authored`, when given, are the
// rows as written (before resolveSampleRecords), so a repeated Choice key can name the two spellings of one option.
function sampleRowKeyFinding(table, entity, problem, authored) {
  const at = `sampleData['${table}'][${problem.row}]`;
  const q = (v) => (typeof v === 'string' ? `'${v}'` : String(v));
  if (problem.kind === 'duplicate') {
    const col = problem.column;
    const rows = Array.isArray(authored) ? authored : null;
    const raw = rows ? sampleRecordValue(rows[problem.row], col) : problem.value;
    const prev = rows ? sampleRecordValue(rows[problem.otherRow], col) : problem.otherValue;
    // Two DIFFERENT spellings of one option read as a false alarm unless the message says why they are the same.
    const alias = raw === undefined || prev === undefined || sampleKeyIdentity(prev) === sampleKeyIdentity(raw) ? '' : ` (the same option as '${String(prev)}')`;
    const shown = raw === undefined ? problem.value : raw;
    const head = `sampleData['${table}']: duplicate ${col} value '${String(shown)}' in rows ${problem.otherRow} and ${problem.row}${alias}.`;
    if (problem.source === 'otherKey') return `${head} ${col} is an alternate key, so Dataverse refuses a second row with the same value. Make ${col} unique across the sample rows.`;
    const why = problem.source === 'alternateKey'
      ? `${col} is the single-column alternate key used as matchOn`
      : `${col}, the primary name, is used as matchOn (no single-column text alternate key is filled in every row)`;
    return `${head} ${why}, so Dataverse could resolve or deduplicate the wrong row. Make ${col} unique across the sample rows.`;
  }
  if (problem.kind === 'unkeyed') {
    const primary = problem.column;
    const missing = primary
      ? `this row has no ${primary} value${typeof problem.value === 'string' ? ' (it is blank)' : ''}`
      : `${table} declares no primary name column`;
    const miscased = problem.miscased
      ? ` It writes the column as '${problem.miscased.written}': a row's columns are read by their logical name, exactly, so write it ${problem.miscased.column}.`
      : '';
    const unusable = problem.unusableKey ? ' A multi-column alternate key, or one on a lookup or non-text column, cannot be used to find a sample row.' : '';
    const undeclared = (problem.undeclaredKeys || []).map((col) => ` The spec does not declare ${col}, so the type of its alternate key is not known and it cannot be `
      + `used to find a sample row: declare ${col} among ${table}'s columns, with its type.`).join('');
    return `${at}: ${missing}, and ${table} has no single-column text alternate key that every row fills, so a re-run could not find this row and would add it again.${miscased}${unusable}${undeclared} `
      + `${primary ? `Give every row a unique ${primary}, or declare` : 'Declare'} a single-column alternate key on a text column and give every row a unique value in it.`;
  }
  if (problem.kind === 'mixed-types') {
    return `${at}: ${problem.column} value ${q(problem.value)} is a ${typeof problem.value}, but row ${problem.otherRow} gives a ${typeof problem.otherValue} (${q(problem.otherValue)}). `
      + `A re-run finds sample rows by ${problem.column}, and compares its values as text \u2014 give every row in ${problem.column} a value of the same type.`;
  }
  const pair = `${at}: ${problem.column} value ${q(problem.value)} and row ${problem.otherRow}'s ${q(problem.otherValue)} are one value to Dataverse (${FOLD_WORDS})`;
  const why = problem.kind === 'key-duplicate'
    ? `${problem.column} is an alternate key, so Dataverse refuses the second row`
    : `a re-run finds sample rows by ${problem.column}, so it would take one row for the other and add the second again`;
  return `${pair}; ${why}. Make the two values differ by more than case, accents or trailing spaces.`;
}

module.exports = { sampleKeyIdentity, sampleRecordValue, filledKeyValue, sampleRowKeyOf, sampleRowKeyFinding, FOLD_WORDS };
