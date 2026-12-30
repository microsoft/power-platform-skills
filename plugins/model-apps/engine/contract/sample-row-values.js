'use strict';
// Values of sample rows that a column of the declared type cannot take: said where a spec is judged, before anything is
// written, since Dataverse refuses such a row only once the tables and the rows ahead of it are there. The one rule of the spec gate
// (app-spec.js), the loader's check before any group is sent and data.plan (features/tables/entity-provision.js), the provision-entities
// input check and the request policy, so they cannot disagree. Loaded only for a spec that has sample rows.
//
// The column is judged as the App Spec declares it: nothing is read here, so a column that is there already with another type than the
// declared one (a text column the spec calls a number) is not told apart.
//
// Only what no reading of the declared type could take is found here. A value the service may still accept is sent as it always was:
// refusing it would stop a spec that builds today.

const { NOT_LOADED } = require('./sample-row-key.js');

const lower = (v) => String(v === undefined || v === null ? '' : v).toLowerCase();
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (Array.isArray(v) ? v : []);

const NUMBER_COLUMNS = Object.freeze({
  Integer: 'a whole number column', BigInt: 'a big integer column', Decimal: 'a decimal number column',
  Double: 'a floating point number column', Money: 'a money column',
});

// Text in a column of numbers that some reader could take for a number, so it is not refused: '12', ' 12 ', '-3.5', '1,000', '(5)', '$12',
// '1e5', '0x1F', a digit of another script, and the words a floating point reader knows. Whether the service takes each is not known. An
// empty string is let through too. What is left holds no digit ('n/a', '-'), or a letter that is no part of a number ('12 pcs').
const NUMBER_WORDS = /^[+-]?(?:inf|infinity|nan|\u221e)$/i;
function mayBeNumber(text) {
  const t = text.trim();
  if (!t) return text === '';
  if (!/\p{N}/u.test(t)) return NUMBER_WORDS.test(t);
  return /^[+-]?0x[\da-f]+$/i.test(t) || !/\p{L}/u.test(t.replace(/(\d\.?)e(?=[+-]?\d)/i, '$1'));
}
const numberProblem = (what) => (value) => {
  if (typeof value !== 'string' || mayBeNumber(value)) return null;
  return { said: `is ${what}, and ${value.trim() ? `'${value}' is not a number` : 'its value here is only spaces'}`, advice: 'Write a number without quotes, or leave the column out of the row.' };
};

// The columns of a table whose values are looked at, by logical name, each with its check. The primary name column is text whatever a
// columns[] entry of its name says.
function checksOf(spec, entity) {
  const checks = new Map();
  const primary = lower(entity.primaryAttribute && entity.primaryAttribute.schemaName);
  for (const c of listOf(entity.columns)) {
    const name = isRecord(c) ? lower(c.schemaName) : '';
    if (!name || name === primary || checks.has(name) || !Object.hasOwn(NUMBER_COLUMNS, String(c.type))) continue;
    checks.set(name, numberProblem(`${NUMBER_COLUMNS[c.type]} (${c.type})`));
  }
  return checks;
}

const MAX_ROWS_NAMED = 10;
const alsoIn = (rows) => (!rows.length ? '' : ` The same goes for row${rows.length === 1 ? '' : 's'} ${rows.slice(0, MAX_ROWS_NAMED).join(', ')}${rows.length > MAX_ROWS_NAMED ? ` and ${rows.length - MAX_ROWS_NAMED} more` : ''}.`);

/**
 * The findings of a table's sample rows (as the author wrote them), one a column: the first row it is found in, and which others.
 * A column is found in whatever case a row writes it, since the service takes the value under neither spelling.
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
      const problem = check && check(row[key]);
      if (!problem) continue;
      const first = found.get(check);
      if (!first) found.set(check, { row: i, key, problem, others: [] });
      else if (![first.row, first.others.at(-1)].includes(i)) first.others.push(i); // a row can write one column twice, in two letter cases
    }
  });
  return [...found.values()].map(({ row, key, problem, others }) => `sampleData['${table}'][${row}]: ${key} ${problem.said}. `
    + `Dataverse would refuse the row partway through the run, after tables or other rows were written. ${problem.advice}${alsoIn(others)}`);
}

// Where the spec gate puts them (app-spec.js), by whether rows are loaded: errors where the run adds the rows, a warning that says so where
// it judges the spec without adding them, and nothing where the spec is only read to verify, preview or tear down what is deployed.
function reportSampleRowValues({ spec, entity, table, rows, errors, warnings, refuse, notLoaded }) {
  if (!refuse && !notLoaded) return;
  for (const finding of sampleRowValueFindings(spec, entity, rows, table)) {
    if (notLoaded) warnings.push(NOT_LOADED + finding);
    else errors.push(finding);
  }
}

module.exports = { sampleRowValueFindings, reportSampleRowValues };
