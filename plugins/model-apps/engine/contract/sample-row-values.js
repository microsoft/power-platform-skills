'use strict';
// Values of sample rows that a column of the declared type cannot take: said where a spec is judged, before anything is
// written, since Dataverse refuses such a row only once the tables and the rows ahead of it are there. The one rule of the spec gate
// (app-spec.js), the loader's check before any group is sent and data.plan (features/tables/entity-provision.js), the provision-entities
// input check and the request policy, so they cannot disagree. Loaded only for a spec that has sample rows.
//
// The column is judged as the App Spec declares it: nothing is read here, so a column that is there already with another type than the
// declared one (a text column the spec calls a number) is not told apart.
//
// Only what the service was seen to refuse is found here (measured live, one row a value). A value it takes, or that was not measured, is sent
// as it always was: refusing it would stop a spec that builds today.

const { NOT_LOADED, sampleRowWrites, statusReasonTargets } = require('./sample-row-key.js');

const lower = (v) => String(v === undefined || v === null ? '' : v).toLowerCase();
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (Array.isArray(v) ? v : []);

const NUMBER_COLUMNS = Object.freeze({
  Integer: 'a whole number column', BigInt: 'a big integer column', Decimal: 'a decimal number column',
  Double: 'a floating point number column', Money: 'a money column',
});

// What Dataverse does with text in a column of numbers (each refusal is 400 0x80048d19 but for infinity and NaN):
//   Decimal, Money, BigInt   takes no text at all: '12' is refused
//   Integer                  takes '12', ' 12 ' and '+5', a plain whole number; refuses '1,000', '1,5', '1.5', '.5', '12.', '1e5', '5%', '2026-01-01', '1/2', '1:30'
//   Double                   takes '12', ' 12 ', '+5', '1,000', '1.5', '1e5', '.5' and '12.'; refuses '5%', '2026-01-01', '1/2' and '1:30'
//   each of them             refuses '', only spaces, 'lots', '12 pcs', '0x1F', '$12', '(5)', '1 000', '1.000,5', digits of another script, NaN,
//                            infinity and true; takes null, which means no value
// Text of another shape ('#5', '1_000') was not measured in a Double and is let through there.
const TAKES_NO_TEXT = new Set(['Decimal', 'Money', 'BigInt']);
const isNumber = (text) => /\d/.test(text) && !/[^\P{N}0-9]|\p{L}/u.test(text.replace(/(\d\.?)e(?=[+-]?\d)/i, '$1'));
const NOT_PLAIN = /[\p{Sc}()]|\S\s+\S|\.[^,]*,/u; // a currency sign, brackets, a space inside, or a comma after the point
const WHOLE = /^[+-]?\d+$/;
const NOT_FLOATING = /[%/:]|\d-\d/; // a percentage, a fraction, a time or a date; '1e-5' has no digit before its minus

// Whether a number written without quotes, which a spec's JSON holds as a double, is the number the text says: not '9007199254740993', which
// becomes 9007199254740992. Text that is not plain digits says nothing of it.
function keptWithoutQuotes(text) {
  const parts = (t) => { const m = /^(?=.*\d)([+-]?)0*(\d*)(?:\.(\d*?)0*)?$/.exec(t); return m && [m[1] === '-' ? '-' : '', m[2], m[3] || ''].join('|'); };
  const said = parts(text.trim());
  return said === null || said === parts(String(Number(text)));
}
const WRITE_A_NUMBER = 'Write a number without quotes, or leave the column out of the row.';
const numberProblem = (type, what) => (value) => {
  if (value === true) return { said: `is ${what}, and true is not a number`, advice: WRITE_A_NUMBER };
  if (typeof value !== 'string') return null;
  const text = value.trim();
  let said;
  if (!text) said = `its value here is ${value ? 'only spaces' : 'empty text'}`;
  else if (!isNumber(text)) said = `'${value}' is not a number`;
  else if (TAKES_NO_TEXT.has(type)) said = `it does not take '${value}', which is text`;
  else if (NOT_PLAIN.test(text)) said = `'${value}' is not a plain number`;
  else if (type === 'Double' && NOT_FLOATING.test(text)) said = `'${value}' is not a plain number`;
  else if (type === 'Integer' && !WHOLE.test(text)) said = `'${value}' is not a plain whole number`;
  else return null;
  return { said: `is ${what}, and ${said}`, advice: keptWithoutQuotes(value) ? WRITE_A_NUMBER
    : 'Written without quotes this number would lose digits, so leave the column out of the row and set the value after the build.' };
};

// A value in a lookup column under the column's own name. The Web API has no such property: a lookup is set through its navigation property
// (`<lookup>@odata.bind`), so a create with `"contoso_projectid": "Apollo"` is refused with 400 0x80048d19, and one with null or an object there
// as well (live). The navigation property has the lookup's schema name (`contoso_ProjectId`): under that spelling a plain value is refused too, but
// the service says that it expects an object or null there, so those two are let through.
// See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api#associate-table-rows-on-create
const LEAVE_OUT = 'Leave the column out of the row.';
// `navigation`: that name, in each spelling the spec declares it.
const lookupProblem = (navigation, advice) => (value, key) => {
  const plain = ['string', 'number', 'boolean', 'bigint'].includes(typeof value);
  if (!plain && (value === undefined || navigation.has(key) || key !== lower(key))) return null;
  if (value === null) return { said: 'is a lookup column, and null under this name is refused too', advice: LEAVE_OUT };
  return { said: `is a lookup column, and ${plain ? `a plain value (${typeof value === 'string' ? `'${value}'` : value})` : 'an object under this name'} does not set one`, advice: advice() };
};
// A Customer column has two navigation properties, named for the account and the contact, and none of its own name: text (an id among it) and null
// are refused under it (live). They start with its schema name, in its case (`column`): `contoso_buyerid_account` is no property of a column made as contoso_BuyerId (live). `$parent` cannot set one, since no relationship of the spec places it. Another value was not measured.
const customerProblem = (column, note) => (value) => (typeof value === 'string' || value === null ? {
  said: `is a Customer column, which is a lookup, and ${value === null ? 'null' : `a plain value ('${value}')`} does not set one`,
  advice: value ? `For a row that is already there: "${column}_account@odata.bind": "/accounts(<row id>)", or "${column}_contact@odata.bind": "/contacts(<row id>)".${note}` : LEAVE_OUT,
} : null);
// How to set the lookup `rel` declares. `$parent` selects a sample row of a table that entities[] declares; `lookup` names the relationship
// where the two tables have several (app-spec.js resolveParentRelationship).
function bindAdvice(spec, rel) {
  const same = (a, b) => lower(a) === lower(b);
  const parent = listOf(spec.entities).find((e) => isRecord(e) && same(e.schemaName, rel.referenced));
  const bind = `"${rel.lookup.schemaName}@odata.bind": "/<entity set name>(<row id>)"`;
  if (!parent) return `Set it with ${bind}, or declare ${rel.referenced} in entities[], with sample rows of its own, and use "$parent".`;
  const several = listOf(spec.relationships).filter((r) => isRecord(r) && r.type === 'OneToMany' && same(r.referenced, rel.referenced) && same(r.referencing, rel.referencing)).length > 1;
  const name = lower(parent.primaryAttribute && parent.primaryAttribute.schemaName) || '<column>';
  return `Use "$parent" to bind a sample row of ${parent.schemaName}: "$parent": { "entity": "${parent.schemaName}", ${several ? `"lookup": "${rel.lookup.schemaName}", ` : ''}"match": { "${name}": "..." } }. For a row that is already there: ${bind}.`;
}

// The columns of a table, by logical name: { types, spellings, check }, `check` made by the first declaration. The lookups relationships[] places on it come first, then its declared columns. The primary name
// column is text. A name declared with two types is not judged (oneType): a build creates one of the two and skips the other as a column that is there, and a value the service takes in that one must not
// stop the spec here.
const oneType = ({ types }) => (types.size === 1 ? [...types][0] : null);
function declaredOf(spec, entity) {
  const declared = new Map();
  // Only of a table the app did not make: such a column can have been made in another case than the spec's (opportunity's is customerid_account, of CustomerId).
  const note = entity.existing === true ? ' A column that was in the table before this app can have that name in another case.' : '';
  const declare = (schemaName, type, check = () => null) => {
    const name = lower(schemaName);
    if (!name) return;
    if (!declared.has(name)) declared.set(name, { types: new Set(), spellings: new Set(), check });
    declared.get(name).types.add(type);
    declared.get(name).spellings.add(schemaName);
  };
  for (const r of listOf(spec.relationships)) {
    if (isRecord(r) && r.type === 'OneToMany' && lower(r.referencing) === lower(entity.schemaName) && r.lookup) declare(r.lookup.schemaName, 'Lookup', (spellings) => lookupProblem(spellings, () => bindAdvice(spec, r) + note));
  }
  declare(entity.primaryAttribute && entity.primaryAttribute.schemaName, 'Text');
  for (const c of listOf(entity.columns)) {
    if (!isRecord(c)) continue;
    const type = c.type || 'Text';
    if (type === 'Lookup') declare(c.schemaName, type, (spellings) => lookupProblem(spellings, () => `Use "$parent", over a OneToMany relationship that declares this lookup, to bind a sample row, or "<navigation property>@odata.bind" for a row that is already there.`));
    else if (type === 'Customer') declare(c.schemaName, type, () => customerProblem(c.schemaName, note));
    else declare(c.schemaName, type, Object.hasOwn(NUMBER_COLUMNS, String(type)) ? () => numberProblem(type, `${NUMBER_COLUMNS[type]} (${type})`) : undefined);
  }
  return declared;
}
function checksOf(spec, entity) {
  const checks = new Map();
  for (const [name, column] of declaredOf(spec, entity)) {
    const judge = oneType(column) ? column.check(column.spellings) : null;
    if (judge) checks.set(name, judge);
  }
  return checks;
}

// Text with a comma that a Double column takes: Dataverse drops the comma, a decimal one too, and stores what is left (live, for one number format of the
// signed-in user: '1,000' as 1000, '1,5' as 15). A build that sends it succeeds, so it is a warning.
function commaFindings(spec, entity, rows, table) {
  const floating = new Map([...declaredOf(spec, entity)].filter(([, column]) => oneType(column) === 'Double'));
  const found = new Map();
  if (floating.size) listOf(rows).forEach((row, i) => {
    for (const [key, value] of Object.entries(isRecord(row) ? row : {})) {
      const column = floating.get(lower(key));
      if (!column || typeof value !== 'string' || !value.includes(',') || column.check(column.spellings)(value, key)) continue;
      if (!found.has(column)) found.set(column, { i, key, value, others: [] });
      else if (found.get(column).i !== i) found.get(column).others.push(i);
    }
  });
  return [...found.values()].map(({ i, key, value, others }) => `sampleData['${table}'][${i}]: ${key} is ${NUMBER_COLUMNS.Double} (Double), and '${value}' has a comma. `
    + `Dataverse takes it without a word, and it may be read as ${Number(value.replaceAll(',', ''))}. Write a number without quotes.${alsoIn(others)}`);
}

const BIND = '@odata.bind';
/**
 * The binds a table's rows write themselves whose name is, but for the case of its letters, that of a lookup or Customer column the spec places on the table: [{ row, name, right }], one a name,
 * `right` the names in the case the spec declares. A build that makes the column gives it that name; one that is there already keeps its own, which the spec does not say.
 */
function miscasedBinds(spec, entity, rows) {
  const written = new Map();
  listOf(rows).forEach((row, i) => { if (isRecord(row)) for (const key of Object.keys(row)) if (key.endsWith(BIND) && !written.has(key)) written.set(key, i); });
  if (!written.size) return [];
  const names = new Map(); // a name in lower case -> the right ones
  const related = new Set(listOf(spec.relationships).filter((r) => isRecord(r) && r.type === 'OneToMany' && r.lookup && lower(r.referencing) === lower(entity.schemaName)).map((r) => lower(r.lookup.schemaName)));
  for (const [column, facts] of declaredOf(spec, entity)) {
    const type = oneType(facts);
    const ends = type === 'Customer' ? ['_account', '_contact'] : type === 'Lookup' && related.has(column) ? [''] : [];
    for (const end of ends) names.set(column + end, [...facts.spellings].map((s) => s + end));
  }
  return [...written].flatMap(([key, row]) => {
    const name = key.slice(0, -BIND.length);
    const right = names.get(lower(name));
    return right && !right.includes(name) ? [{ row, name, right }] : [];
  });
}

const MAX_ROWS_NAMED = 10;
const alsoIn = (rows) => (!rows.length ? '' : ` The same goes for row${rows.length === 1 ? '' : 's'} ${rows.slice(0, MAX_ROWS_NAMED).join(', ')}${rows.length > MAX_ROWS_NAMED ? ` and ${rows.length - MAX_ROWS_NAMED} more` : ''}.`);

/**
 * The findings of a table's sample rows (as the author wrote them), one a column and way out of it: the first row it is found in, and which others.
 * A column is found in whatever case a row writes it, since the service takes such a value under neither spelling.
 * @param {object} spec
 * @param {object} entity
 * @param {object[]} rows
 * @param {string} [table] the sampleData key as written, when the caller has it
 * @returns {string[]}
 */
function sampleRowValueFindings(spec, entity, rows, table = Object.keys(spec.sampleData || {}).find((k) => lower(k) === lower(entity.schemaName)) || entity.schemaName) {
  const checks = checksOf(spec, entity);
  if (!checks.size) return [];
  const checkOf = new Map(); // by the key as rows write it, so that a table of many rows folds each spelling once
  const found = new Map();
  listOf(rows).forEach((row, i) => {
    if (!isRecord(row)) return;
    for (const key of Object.keys(row)) {
      if (!checkOf.has(key)) checkOf.set(key, checks.get(key.toLowerCase()) || null);
      const check = checkOf.get(key);
      const problem = check && check(row[key], key);
      if (!problem) continue;
      const same = `${key.toLowerCase()} ${problem.advice}`;
      const first = found.get(same);
      if (!first) found.set(same, { row: i, key, problem, others: [] });
      else if (![first.row, first.others.at(-1)].includes(i)) first.others.push(i); // a row can write one column twice, in two letter cases
    }
  });
  return [...found.values()].map(({ row, key, problem, others }) => `sampleData['${table}'][${row}]: ${key} ${problem.said}. `
    + `Dataverse would refuse the row partway through the run, after tables or other rows were written. A row that is there already is not written again, so there this value never reaches the column. ${problem.advice}${alsoIn(others)}`);
}

// The rows (their indexes) in an inactive status: by a status reason the table declares under the Inactive state, or by a `statuscode` of the row's own that
// is declared to be one - such a reason's value, or 2, the platform's own Inactive, in a table the app makes. Dataverse adds a row only in the Active state, and
// refuses these with every state code: 400 0x80048408 (live). It is no finding of the rows' values above, which stop a build wherever they are: a row
// that is there already, or left out, is not sent, and a deployed reason can have another state than the spec's, so only a look at the environment tells (features/tables/inactive-sample-rows.js).
function inactiveStatusRows(spec, entity, rows) {
  const { statusOf } = sampleRowWrites(spec, entity, rows);
  let inactive = null; // the codes known to be inactive ones
  const ofItsOwn = (code) => {
    if (!inactive) {
      const declared = statusReasonTargets(entity);
      inactive = new Set(declared.filter((r) => r.stateCode === 1).map((r) => r.value));
      if (require('./form-order.js').isOwnCustomTable(spec, entity.schemaName) && !declared.some((r) => r.value === 2)) inactive.add(2);
    }
    return inactive.has(code);
  };
  return listOf(rows).flatMap((row, i) => {
    const status = statusOf(i); // undefined where the row names no reason; a reason's own code and state are written over the row's
    return (status === undefined ? isRecord(row) && typeof row.statuscode === 'number' && ofItsOwn(row.statuscode) : status !== null && status.statecode === 1) ? [i] : [];
  });
}
const inactiveStatusFinding = (table, rows, [first, ...others]) => `sampleData['${table}'][${first}]: the ${rows[first].statusReason ? `status reason '${rows[first].statusReason}'` : `status code ${rows[first].statuscode}`} is one of the Inactive state, and Dataverse refuses to add a row in that state. `
  + `Give it an Active status reason or none, and deactivate the row in the app after the build.${alsoIn(others)}`;
// The same row where a run stops on it, which knows more: why it has to add the row. `missing`: the column and the value its lookup asked for, `{ column, value, name }` with `name` for the table's name column. A maker who renamed
// the row in the app sees this too, and has one row, not none: under its present name the lookup finds it, and a row that is there is not sent, whatever its status. Without the status alone the build could add it a second time.
function inactiveRowStop(table, rows, [first, ...others], { missing = null, empty = false } = {}) {
  const row = rows[first], own = row.statusReason ? 'statusReason' : 'statuscode';
  const why = missing ? `No row ${missing.name ? 'named' : `whose ${missing.column} is`} '${missing.value}' was found` : empty ? 'This table has no rows' : 'This table was made in this run';
  const renamed = missing ? `If you ${missing.name ? 'renamed that row' : `changed the ${missing.column} of that row`} in the app, use its present ${missing.name ? 'name' : 'value'} here and in each \`$parent.match\` that names the row. Otherwise remove` : 'Remove';
  return `sampleData['${table}'][${first}]: ${why}, so the build would add ${missing ? 'it' : 'this one'}, and Dataverse adds no row as Inactive ('${row[own]}'). ${renamed} \`${own}\` from this row; you can deactivate it in the app after the build.${alsoIn(others)}`;
}

// Where the spec gate puts them (app-spec.js), by whether rows are loaded: errors where the run adds the rows, a warning that says so where
// it judges the spec without adding them, and nothing where the spec is only read to verify, preview or tear down what is deployed.
function reportSampleRowValues({ spec, entity, table, rows, errors, warnings, refuse, notLoaded }) {
  if (!refuse && !notLoaded) return;
  // Said and not refused: a column an earlier build made in another case has that name, and the row is right; and a row that is there already, or left out, is not sent at all.
  for (const { row, name, right } of miscasedBinds(spec, entity, rows)) {
    warnings.push(`sampleData['${table}'][${row}]: '${name}${BIND}' is not how the App Spec writes that column. Dataverse tells these names apart by case, and refuses a row with one it does not have. Write ${right.map((r) => `'${r}${BIND}'`).join(' or ')}, unless the column was made in the other case before.`);
  }
  warnings.push(...commaFindings(spec, entity, rows, table));
  // Said here, and refused by a run that has to add the row.
  const inactive = inactiveStatusRows(spec, entity, rows);
  if (inactive.length) warnings.push(inactiveStatusFinding(table, rows, inactive));
  // A state code without a status is passed over, and the row stored as Active (live), so it stops nothing.
  const passedOver = listOf(rows).flatMap((row, i) => (isRecord(row) && row.statecode === 1 && !row.statusReason && (row.statuscode === undefined || row.statuscode === null) ? [i] : []));
  if (passedOver.length) warnings.push(`sampleData['${table}'][${passedOver[0]}]: Dataverse passes over statecode 1 when it adds a row, without a word: the row is added as Active. Leave statecode out, and deactivate the row in the app after the build.${alsoIn(passedOver.slice(1))}`);
  for (const finding of sampleRowValueFindings(spec, entity, rows, table)) {
    if (notLoaded) warnings.push(NOT_LOADED + finding);
    else errors.push(finding);
  }
}

module.exports = { sampleRowValueFindings, reportSampleRowValues, miscasedBinds, inactiveStatusRows, inactiveStatusFinding, inactiveRowStop };
