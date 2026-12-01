'use strict';
// table.lookupMetadata — the lookup columns of the tables a generative page reads, each with its complete target set and the concrete
// paths a page can filter a target through: { tables: [{ logicalName, primaryIdAttribute, primaryNameAttribute, lookups }] }, only
// after every table and every relationship page was read (the genpage planner saves it as lookup-metadata.json). Read-only. Its one
// port is the environment's lookup reader, `lookupMetadata(tables)`: the command line (scripts/get-lookup-metadata.js) binds the
// plugin's reader over the SDK it builds (scripts/lib/lookup-metadata.js, which says how the targets and paths are read and why a
// shared path is never a target discriminator), and a hosted host binds its own. A host that binds none, or one without that method,
// is refused CAPABILITY_UNAVAILABLE naming the port before any read. A failed or incomplete read is the thrown error, with its code
// (OPERATION_FAILED, kept whole under full diagnostics, so the command line prints the reader's own code and words) — never a shorter
// candidate list.
const { R } = require('../contract/result-schema.js');
const { TABLE_LOGICAL_NAME } = require('../features/tables/lookup-tables.js');

module.exports = {
  id: 'table.lookupMetadata',
  summary: 'Read the lookup columns of tables, each with its complete target set and the concrete paths a page can filter a target through.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['lookupMetadata'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['tables'],
    properties: {
      tables: { type: 'array', description: 'the logical names of the tables to read, at least one, each read once' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    // The input shape checks types only; the names are held here to the rule the command line holds its --tables to, before any read,
    // the refusal naming the field as a finding (what the safe envelope keeps of an INVALID_INPUT).
    if (!input.tables.length || !input.tables.every((name) => typeof name === 'string' && TABLE_LOGICAL_NAME.test(name))) {
      return failure(CODES.INVALID_INPUT, 'tables is not valid: name at least one table, each a table logical name. Nothing was read.', {
        details: { field: 'tables' }, safe: { findings: [{ code: 'invalid', path: ['tables'] }] },
      });
    }
    // The reader answers { ok: true, tables } or throws: the operation's answer is the tables, the envelope says it succeeded.
    const read = await ports.environment.lookupMetadata(input.tables);
    return { tables: read.tables };
  },
  // The tables, their columns, targets and paths are the environment's: a safe answer counts the tables read and hands none out.
  result: R.object({
    tables: R.counted,
  }),
};
