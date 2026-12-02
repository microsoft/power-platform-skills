'use strict';
// The tables a lookup-metadata read is asked for (the table.lookupMetadata operation, printed by scripts/get-lookup-metadata.js): the
// names a --tables value holds, and the rule a name is held to before anything is read. Moved here from the script, which keeps its
// own usage words for a name that breaks the rule.

// A table logical name as Dataverse writes one: lower case, a letter or an underscore first. The reader holds a name to the same rule.
// Defined in the data-only contract/operation-inputs.js, which table.lookupMetadata's descriptor reads without evaluating this module.
const { TABLE_LOGICAL_NAME } = require('../../contract/operation-inputs.js');

/**
 * The names of a --tables value: its comma-separated pieces, trimmed and lower-cased, the empty ones dropped and a name given twice kept
 * once, in the order first met.
 * @param {string} text
 * @returns {string[]}
 */
function tableNames(text) {
  const names = [];
  for (const piece of String(text).split(',')) {
    const name = piece.trim().toLowerCase();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * How a programmatic list of tables (scripts/get-lookup-metadata.js `readLookups`, an export) is read so its callers keep the contract it
 * had before the read was an operation, when the list went to the plugin's reader as given. The reader lower-cases each name (so
 * ['Opportunity'] reads opportunity), reads the names one by one, and refuses — with its own error, code and words — a list that is
 * empty or not a list (LOOKUP_TABLES_REQUIRED, nothing read) and the first name that is not a logical name (LOOKUP_TABLE_NAME_INVALID,
 * after the names before it were read). The operation's input is stricter (lower-case logical names, every one checked before any
 * read), so the names it is given are those lower-cased names up to the first bad one, and `refused`, when present, is what the caller
 * hands the reader itself afterwards, which refuses it before any request exactly as it did.
 * @param {unknown} tables
 * @returns {{ names: string[], refused?: unknown }}
 */
function lookupReadOf(tables) {
  if (!Array.isArray(tables) || !tables.length) return { names: [], refused: tables };
  const names = tables.map((name) => String(name).toLowerCase());
  const bad = names.findIndex((name) => !TABLE_LOGICAL_NAME.test(name));
  return bad === -1 ? { names } : { names: names.slice(0, bad), refused: [tables[bad]] };
}

module.exports = { TABLE_LOGICAL_NAME, tableNames, lookupReadOf };
