'use strict';
// The tables a lookup-metadata read is asked for (the table.lookupMetadata operation, printed by scripts/get-lookup-metadata.js): the
// names a --tables value holds, and the rule a name is held to before anything is read. Moved here from the script, which keeps its
// own usage words for a name that breaks the rule.

// A table logical name as Dataverse writes one: lower case, a letter or an underscore first. The reader holds a name to the same rule.
const TABLE_LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;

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

module.exports = { TABLE_LOGICAL_NAME, tableNames };
