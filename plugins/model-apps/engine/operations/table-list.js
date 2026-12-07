'use strict';
// table.list — the tables of an environment, optionally the ones a search names: { search?, exact?, type?, count, tables: [{ logicalName,
// displayName, schemaName, isCustom }], missing? } (engine/read/table-list.js says how, scripts/list-tables.js what each flag means).
// Read-only. Its port is the environment's one method `findTables(term, options)`: the tables whose logical, schema or display name holds
// `term` (none: every table), `options` `{ customOnly: true }` for the custom ones — the vendored SDK's findTables, which the command line
// binds over its throwaway SDK; a hosted host binds its own. A host that binds no environment port, or one without findTables, is refused
// CAPABILITY_UNAVAILABLE naming the port before any read. A type outside custom|standard|all is INVALID_INPUT before any read; a failed
// read is the thrown error, OPERATION_FAILED and kept whole under full diagnostics, so the command line prints its own words.
const { R } = require('../contract/result-schema.js');
const { TABLE_TYPES } = require('../contract/table-types.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { listTables } = lazyFunctions(() => require('../read/table-list.js'));

module.exports = {
  id: 'table.list',
  summary: 'List the tables of the environment, or the ones a search names (by substring, or exactly by logical name), optionally only the custom or the standard ones.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['findTables'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      terms: { type: 'array', description: 'search terms; each keeps the tables whose logical, schema or display name contains it (any letter case); none = every table' },
      exact: { type: 'boolean', description: 'with terms: only the tables whose logical name IS a term, and `missing` names the terms with no table' },
      type: { type: 'string', enum: TABLE_TYPES, description: 'custom, standard or all (the default)' },
    },
  },
  async run({ input, ports }) {
    return listTables(input, (term, options) => ports.environment.findTables(term, options));
  },
  // The tables are the environment's and the terms the caller's: a safe answer counts them.
  result: R.object({
    search: R.counted,
    exact: R.boolean,
    type: R.engine(TABLE_TYPES),
    count: R.count,
    tables: R.counted,
    missing: R.counted,
  }),
};
