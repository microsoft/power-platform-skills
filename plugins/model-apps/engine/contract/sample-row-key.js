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
// property read (vendor/cds-maker-sdk.core.cjs, seedRecordGraph). A row that writes the column as 'Contoso_Code' therefore has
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
// Why a key matters: the loader hands seedRecordGraph a `matchOn` column, and a re-run looks every row up by it (a server
// `$filter=<col> eq '<v>' or ...`) before inserting. A row with no key value cannot be looked up, so it is added only
// to a table that has no rows, and left out of any other (features/tables/unkeyed-sample-rows.js).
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
//   1. 'unkeyed'      - no key: no text single-column key every row fills, and no primary name every row fills. Such rows can still be
//                       added (to an empty table: features/tables/unkeyed-sample-rows.js), so it is answered only when no declared key
//                       holds one value in two rows, which Dataverse would refuse partway: those are checks 2, 5 and 6, found first;
//   2. 'duplicate'    - the same value, exactly, in two rows: first in the chosen key, then in every other single-column alternate
//                       key (Dataverse enforces each of them unique, so a second row would be refused mid-seed). Found before any
//                       fold, so a pair that differs only by case cannot hide a later exact repeat;
//   3. 'same-text'    - two values of the chosen key that are one key under the fold;
//   4. 'mixed-types'  - the chosen key holds a number in one row and a string in another (they cannot both be right for one column,
//                       and a re-run compares them as text);
//   5. 'key-duplicate'- two values of another TEXT single-column alternate key that are one under the fold;
//   6. 'key-repeat'   - two rows with the same value, exactly, in every column of a key over several columns or on a lookup
//                       (wholeKeyRepeat below).
// Mixed types in ANOTHER key are not a re-run problem: a re-run never looks rows up by it.
//
// `rows` are keyed by column as the SDK will read them (a Choice label already its option value: resolveSampleRecords).
// `facts.columnKind(col)` names a lower-case column's kind: 'text', 'lookup', 'unknown' (the spec does not declare it), or its App
// Spec type; `facts.written` what the loader writes for row i that the row does not show (sampleRowWrites). Answers
// { column, source: 'alternateKey' | 'primaryName' | null, problem } where problem is null or { kind, column, row, otherRow, value,
// otherValue, ... }; `sampleRowKeyFinding` words it.
function sampleRowKeyOf(entity, rows, facts) {
  return sampleRowKeyDecision(entity, rows, facts, false);
}
// The decision above. `indexed` (sampleRowKeyOfStockPlanCopyInternal's alone) makes its repeat passes by index (indexedRepeat below); the
// checks, their order and their findings are the ones above in both.
function sampleRowKeyDecision(entity, rows, facts, indexed) {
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
  const exactKey = indexed ? indexedExactKey : sampleKeyIdentity;
  const firstRepeat = (col, identity) => {
    if (indexed) return indexedRepeat(list, col, identity);
    const seen = new Map();
    for (const i of filledRows(col)) {
      const v = valueOf(list[i], col);
      const id = identity(v);
      if (seen.has(id)) return { row: i, otherRow: seen.get(id), value: v, otherValue: valueOf(list[seen.get(id)], col) };
      seen.set(id, i);
    }
    return null;
  };
  const folded = indexed ? (v) => indexedFoldKey(v, collationKey) : (v) => collationKey(String(v));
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
    // A repeat in a declared key is found before the rows are called unkeyed, which is only a warning, so a table with no key cannot
    // hide it: Dataverse refuses the second row whatever the rows are looked up by.
    for (const col of singles) {
      const exact = firstRepeat(col, exactKey);
      if (exact) return { column: null, source: null, problem: { ...exact, kind: 'duplicate', column: col, source: 'otherKey' } };
    }
    for (const col of textKeys) {
      const same = firstRepeat(col, folded);
      if (same) return { column: null, source: null, problem: { ...same, kind: 'key-duplicate', column: col } };
    }
    const whole = wholeKeyRepeat(entity, list, facts);
    if (whole) return { column: null, source: null, problem: whole };
    return { column: null, source: null, problem: { kind: 'unkeyed', column: primary, row, value, unusableKey, undeclaredKeys, miscased } };
  }
  const others = singles.filter((c) => c !== column);
  for (const col of [column, ...others]) {
    const exact = firstRepeat(col, exactKey);
    if (exact) return { column, source, problem: { ...exact, kind: 'duplicate', column: col, source: col === column ? source : 'otherKey' } };
  }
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
  return { column, source, problem: wholeKeyRepeat(entity, list, facts) };
}

// The same decision on app.plan's stock plan copy, and only there: its one caller is app-spec.js sampleRowKeyResolvedOnce, which the
// contract reaches from validateStockBuildCliPlanCopyInternal alone, and the contract does not export it. `rows` are the rows as written,
// `resolverOf(report)` makes the traversal's one resolver (app-spec.js sampleRecordResolver) and sets `report.identity` when that
// resolver changes no value (no Choice or MultiChoice column, and an empty option index), and `factsOf(list)` is sampleRowKey's facts
// over the rows decided on. Each record row is resolved as sampleRowKeyResolvedOnce always resolved it - one resolver made at the first
// row it can be, a row that does not resolve kept as written - except that in a list with no hole a row the resolver would only copy
// (plainOwnRow) is kept as it is rather than copied, since the copy would hold the same values under the same own names. The repeat
// passes are then made by index; a row kept as written because it did not resolve, or a hole, leaves the whole decision to the
// ordinary passes, which read each row as they always have.
function sampleRowKeyOfStockPlanCopyInternal(entity, rows, resolverOf, factsOf) {
  const list = Array.isArray(rows) ? rows : [];
  const report = { identity: false };
  let resolve = null;
  let indexed = true;
  for (let i = 0; i < list.length && indexed; i++) indexed = i in list;
  const keyed = list.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    try {
      resolve = resolve || resolverOf(report);
      return indexed && report.identity && plainOwnRow(r) ? r : resolve(r);
    } catch { indexed = false; return r; }
  });
  return sampleRowKeyDecision(entity, keyed, factsOf(keyed), indexed);
}
// A row the resolver copies to an object with the same values under the same own names: made with Object.prototype (the copy's), and
// each own name an enumerable data property other than '__proto__' (the copy takes only enumerable names, calls a getter once, and
// ASSIGNS '__proto__', which sets its prototype instead of defining the name). Symbol keys are not names a key column has.
function plainOwnRow(r) {
  if (Object.getPrototypeOf(r) !== Object.prototype) return false;
  for (const name of Object.getOwnPropertyNames(r)) {
    const d = Object.getOwnPropertyDescriptor(r, name);
    if (name === '__proto__' || !d.enumerable || !('value' in d)) return false;
  }
  return true;
}
// The first repeat of column `col` by index: one pass over the rows and one Map from each filled value's key to the first row that holds
// it. The same answer as the ordinary pass (the rows listed as filled, then read again), on rows whose values are plain data.
function indexedRepeat(list, col, keyOf) {
  const first = new Map();
  for (let i = 0; i < list.length; i++) {
    const value = sampleRecordValue(list[i], col);
    if (!filledKeyValue(value)) continue;
    const key = keyOf(value);
    const row = first.get(key);
    if (row !== undefined) return { row: i, otherRow: row, value, otherValue: sampleRecordValue(list[row], col) };
    first.set(key, i);
  }
  return null;
}
// A filled value's exact identity as a Map key: the value itself. A Map compares keys by SameValueZero, which on a filled value (a non-
// blank string, a finite number, a Boolean) is sampleKeyIdentity's equality: 1 and '1' differ, 0 and -0 are one (JSON writes both as 0),
// and two strings differ unless they are the same (JSON.stringify escapes a lone surrogate). A BigInt is handed to sampleKeyIdentity,
// which throws on it where the ordinary pass does.
function indexedExactKey(v) {
  return typeof v === 'bigint' ? sampleKeyIdentity(v) : v;
}
// collationKey(String(v)), with dashboardNameKey's answer for a string of ASCII characters alone written out: NFKD leaves ASCII as it is
// and none of the marks or letters it folds is ASCII, so it strips trailing U+0020 and lower-cases A-Z. Any other value, and every other
// string, is folded by collationKey itself.
const ASCII_ONLY = /^[\x00-\x7f]*$/;
function indexedFoldKey(v, collationKey) {
  if (typeof v === 'string' && ASCII_ONLY.test(v)) return v.replace(/ +$/, '').toLowerCase();
  return collationKey(String(v));
}

// 6. 'key-repeat' - two rows with the same value in EVERY column of a declared alternate key that checks 2 and 5 do not cover: a key
// over several columns, or a key on a lookup column. Dataverse enforces each alternate key unique, so the second row was refused by
// the service partway through the sample data, after the tables and rows ahead of it were written. Asked last, so it never hides
// or replaces a finding the checks above already make.
//
// The same means EXACTLY the same value the loader writes, nothing looser, because a looser rule would have to guess what the service
// compares (`facts.written`, sampleRowWrites below, holds what the loader writes that the rows do not show):
//   * a value column contributes its value as the SDK writes it (`rows` are resolved: a Choice label is its option value), by
//     sampleKeyIdentity - `1` and '1' differ, and so do 'X', 'x', 'X ' and 'Caf\u00e9' / 'Cafe';
//   * a lookup column contributes the ONE parent sample row the row's last bind through it selects - the parent table and that row's
//     index, however the bind's match is written. Two parent rows are two records: a parent table with two rows of one key is refused
//     by its own checks;
//   * statuscode and statecode, in a row that declares a status reason, are the reason's: the loader writes them over the row's own.
//     The state is the one the build gives the reason. The status code is the option the build inserts for the reason, compared by
//     the reason (one reason is one option, and two are two); its value in the finding is the one the build asks for.
// A row whose key is not complete is passed over: a value column it leaves empty (filledKeyValue: absent, null, blank), a lookup
// it binds no single parent through, or a status reason the table does not declare. Such a row keeps exactly the findings it had (a
// bind that selects none, or several, is refused in its own words). The parts are joined as JSON, so a value that holds a separator
// cannot join two others.
function wholeKeyRepeat(entity, list, { columnKind, written = { parentOf: () => null, statusOf: () => undefined } }) {
  for (const k of (entity && Array.isArray(entity.alternateKeys) ? entity.alternateKeys : [])) {
    const cols = (k && Array.isArray(k.columns) ? k.columns : []).map((c) => String(c).toLowerCase());
    if (!cols.length || (cols.length === 1 && columnKind(cols[0]) !== 'lookup')) continue;
    const seen = new Map();
    for (let i = 0; i < list.length; i++) {
      const parts = [];
      for (const col of cols) {
        const lookup = columnKind(col) === 'lookup';
        const status = !lookup && STATUS_COLUMNS.includes(col) ? written.statusOf(i) : undefined;
        if (status === null) break;
        const parent = lookup ? written.parentOf(i, col) : null;
        const value = lookup ? undefined : (status ? status[col] : sampleRecordValue(list[i], col));
        if (parent) parts.push({ column: col, parent });
        else if (status) parts.push({ column: col, value, statusReason: status.label });
        else if (!lookup && filledKeyValue(value)) parts.push({ column: col, value });
        else break;
      }
      if (parts.length < cols.length) continue;
      const id = JSON.stringify(parts.map((p) => {
        if (p.parent) return ['parent', p.parent.entity, p.parent.row];
        return p.statusReason !== undefined && p.column === 'statuscode' ? ['status reason', p.statusReason] : sampleKeyIdentity(p.value);
      }));
      if (seen.has(id)) {
        const other = seen.get(id);
        return { kind: 'key-repeat', key: String(k.schemaName), column: cols[0], row: i, otherRow: other.row, parts: other.parts, laterParts: parts };
      }
      seen.set(id, { row: i, parts });
    }
  }
  return null;
}
const STATUS_COLUMNS = ['statuscode', 'statecode'];

// The state and value each declared status reason is built at (engine/features/tables/status-reason-targets.js re-exports it). Here,
// beside the key decision that compares the status a sample row declares, because the contract may not load a feature.
const STATE_CODE = { Active: 0, Inactive: 1 };

// The state and the value the build gives each of a table's declared status reasons, in the spec's order: the declared state (Active
// unless it says Inactive; any other word has always read as Active) and the declared `value`, else 100000000 + the reason's place in the
// list. The data-model phase inserts each at these, and verify (status-reasons-keys.js) holds a deployed reason to the same two.
// The state is the spec's own word, read as an own key of STATE_CODE: `constructor` or `toString` is another word, and reads as Active
// too - never as the inherited function, which no request can carry.
function statusReasonTargets(entity) {
  return ((entity && entity.statusReasons) || []).map((statusReason, index) => ({
    statusReason,
    stateCode: Object.hasOwn(STATE_CODE, statusReason.state) ? STATE_CODE[statusReason.state] : 0,
    value: typeof statusReason.value === 'number' ? statusReason.value : 100000000 + index,
  }));
}

// What the loader (entity-provision.js buildSeedGroup, and the SDK's seedRecordGraph) writes for each of a table's rows that `rows`
// do not show, for check 6. `rows` are the rows as written, with their binds and status reasons. Worked out when first asked, once.
//   parentOf(i, lookup) - { table, entity, row }: the parent sample row row i's lookup is bound to, else null;
//   statusOf(i)         - undefined when the row declares no status reason, null when the table does not declare it (the loader
//                         refuses such a row), else { label, statuscode, statecode } for the reason.
function sampleRowWrites(spec, entity, rows, relationshipOf) {
  let parents = null;
  let reasons;
  const list = Array.isArray(rows) ? rows : [];
  return {
    parentOf(i, lookup) {
      if (!parents) parents = list.map((rec) => rowParents(spec, entity, rec, relationshipOf));
      return (parents[i] && parents[i][lookup]) || null;
    },
    statusOf(i) {
      const rec = list[i];
      if (!rec || typeof rec !== 'object' || !rec.statusReason) return undefined;
      if (reasons === undefined) reasons = declaredStatusReasons(entity);
      const label = String(rec.statusReason);
      return reasons && Object.hasOwn(reasons, label) ? { label, ...reasons[label] } : null;
    },
  };
}
// A table's declared status reasons by label, as the data-model phase records them for the loader (entity-provision.js
// applyStatusReasons): a null-prototype map, a later reason of one label over an earlier. Null when the declaration cannot be read:
// the build refuses it in its own words.
function declaredStatusReasons(entity) {
  try {
    const byLabel = Object.create(null);
    for (const { statusReason, stateCode, value } of statusReasonTargets(entity)) byLabel[statusReason.label] = { statuscode: value, statecode: stateCode };
    return byLabel;
  } catch {
    return null;
  }
}
// The parent sample row each lookup of one row is bound to, as the loader binds it: every bind of `$parent`, then of `$parents` (a list,
// or one bind that is not in a list), in that order; a bind with no entity or no match is skipped. The loader refuses the whole row when
// a bind's relationship does not resolve (`relationshipOf`, app-spec.js resolveParentRelationship), its parent table is not declared, or
// its match - each column found case-insensitively, each value equal with `===` - selects no parent row or several; so does this, and
// such a row gives no lookup a parent. Each bind sets `<lookup>@odata.bind` on the body, so a later bind through one lookup replaces an
// earlier one, and only the last counts. A lookup is named in lower case, as a key names it, when exactly one bind name is that name.
function rowParents(spec, entity, rec, relationshipOf) {
  // Keyed by lookup name with no prototype, so a column named like an Object member is only a column.
  const found = Object.create(null);
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return found;
  try {
    const bound = Object.create(null);
    for (const p of [].concat(rec.$parent ? [rec.$parent] : [], rec.$parents || [])) {
      if (!p || !p.entity || !p.match) continue;
      const { rel, error } = relationshipOf(spec, p.entity, entity && entity.schemaName, p.lookup);
      const name = String(p.entity).toLowerCase();
      const parentEntity = (spec.entities || []).find((e) => e.schemaName.toLowerCase() === name);
      if (error || !rel || !parentEntity) return found;
      const data = spec.sampleData || {};
      const table = Object.keys(data).find((t) => t.toLowerCase() === parentEntity.schemaName.toLowerCase());
      const hits = [];
      ((table && Array.isArray(data[table]) && data[table]) || []).forEach((pr, j) => {
        if (Object.entries(p.match).every(([mk, mv]) => {
          const rk = Object.keys(pr).find((x) => x.toLowerCase() === mk.toLowerCase());
          return rk !== undefined && pr[rk] === mv;
        })) hits.push(j);
      });
      if (hits.length !== 1) return found;
      bound[rel.lookup.schemaName] = { table, entity: p.entity.toLowerCase(), row: hits[0] };
    }
    const names = Object.keys(bound);
    for (const nav of names) {
      const lookup = nav.toLowerCase();
      if (names.filter((n) => n.toLowerCase() === lookup).length === 1) found[lookup] = bound[nav];
    }
    return found;
  } catch {
    // Every input the loader cannot bind throws there (relationships that are not a list, a parent row that is not an object, an
    // entity that is not text, a table with no name): such a row is refused by the loader, and in its own words by validation.
    return Object.create(null);
  }
}

// Where the gate puts a problem (app-spec.js validateAppSpec). Rows with no key are a warning in every profile: a build adds them where
// that cannot add one twice, and leaves them out where it could (features/tables/unkeyed-sample-rows.js). `keyFindings` is the errors list for a build and the warnings list for
// the structural profile and read-only verification. An exact repeat in a single-column key is an error everywhere, as it always was.
// A repeated whole key is a finding only where the spec is built: read-only verification and the structural profile (teardown,
// preview) never write a sample row, and read such a spec as they did. Null: nothing to report.
function sampleRowKeyRoute(problem, errors, warnings, keyFindings) {
  if (!problem) return null;
  if (problem.kind === 'unkeyed') return warnings;
  if (problem.kind === 'duplicate') return errors;
  if (problem.kind === 'key-repeat') return keyFindings === errors ? errors : null;
  return keyFindings;
}

// What the same-text findings say of the fold, in one place.
const FOLD_WORDS = 'Dataverse\'s default collation ignores case and accents, and trailing spaces';

// How to give a table's sample rows a key, one sentence: said wherever rows are found to have none.
function sampleRowKeyAdvice(entity) {
  const name = entity && entity.primaryAttribute && entity.primaryAttribute.schemaName;
  return `${name ? `Give every row a unique ${String(name).toLowerCase()}, or declare` : 'Declare'} a single-column alternate key on a text column and give every row a unique value in it.`;
}

// The words for a sampleRowKeyOf problem, the same at the gate, the loader and the provision-entities input check, so a maker sees
// one finding wherever the spec is refused. `table` is the sampleData key as the author wrote it; `authored`, when given, are the
// rows as written (before resolveSampleRecords), so a repeated Choice key can name the two spellings of one option.
function sampleRowKeyFinding(table, entity, problem, authored) {
  const at = `sampleData['${table}'][${problem.row}]`;
  const q = (v) => (typeof v === 'string' ? `'${v}'` : String(v));
  if (problem.kind === 'key-repeat') {
    const rows = Array.isArray(authored) ? authored : null;
    // Each column's value in the earlier row as the author wrote it; a Choice label that the later row writes as its option value
    // (or the other way round) is named in both spellings, so the pair does not read as a false alarm.
    const shown = problem.parts.map((p) => {
      if (p.parent) return `${p.column} binds sampleData['${p.parent.table}'][${p.parent.row}]`;
      if (p.statusReason !== undefined) return `${p.column} ${q(p.value)} (status reason '${p.statusReason}')`;
      const raw = rows ? sampleRecordValue(rows[problem.otherRow], p.column) : undefined;
      const later = rows ? sampleRecordValue(rows[problem.row], p.column) : undefined;
      const first = raw === undefined ? p.value : raw;
      const alias = later === undefined || sampleKeyIdentity(later) === sampleKeyIdentity(first) ? '' : `, which row ${problem.row} writes as ${q(later)}`;
      return `${p.column} ${q(first)}${alias}`;
    }).join(', ');
    return `sampleData['${table}']: rows ${problem.otherRow} and ${problem.row} have the same value in every column of the alternate key ${problem.key}: ${shown}. `
      + 'Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were '
      + 'written. Change one of the two rows so that the key differs.';
  }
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
    return `${at}: ${missing}, and ${table} has no single-column text alternate key that every row fills, so a later build cannot match this row: a build adds these rows only while the table is empty.${miscased}${unusable}${undeclared} ${sampleRowKeyAdvice(entity)}`;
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

module.exports = { sampleKeyIdentity, sampleRecordValue, filledKeyValue, sampleRowKeyOf, sampleRowKeyOfStockPlanCopyInternal, sampleRowWrites, statusReasonTargets, sampleRowKeyRoute, sampleRowKeyAdvice, sampleRowKeyFinding, FOLD_WORDS };
