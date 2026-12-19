'use strict';
// connector.describe - what a connector offers, so a generative page can be bound to it: the operations of a REST/action connector
// (`form: 'operations'`), the parameters and response of one operation (`'operation'`), or the columns of a tabular connector's table
// (`'table'`). The answer is the connector service's own JSON, with `source` ('sdk' or 'pac') and, when pac answered because the SDK
// route refused, `fallback` (features/app/connector-request.js answerOf). Read-only. Its one port is the environment's connector reader,
// `connectorAnswer(request)` -> `{ source, value, fallback? }`: the command line (scripts/connector.js) binds the SDK-first rule with
// its pac fallback (host/sdk-first.js, host/pac-fallback.js - a local tool, which is why that binding is the command line's), and a
// hosted host binds its own. A host that binds none, or one without that method, is refused CAPABILITY_UNAVAILABLE naming the port
// before any read. The request is held to the rules the command line holds its flags to before the read; a failed read is the thrown
// error with its code and the reason pac was asked (OPERATION_FAILED, kept whole under full diagnostics, so the command line prints
// its own words).
const { R } = require('../contract/result-schema.js');
const { FORMS, SOURCES, CONNECTION_ID, plainValue } = require('../contract/operation-inputs.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { connectorShortName, answerOf } = lazyFunctions(() => require('../features/app/connector-request.js'));

module.exports = {
  id: 'connector.describe',
  summary: 'Read what a connector offers: its operations, one operation\'s parameters and response, or a tabular connector\'s columns.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['connectorAnswer'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['form', 'connector', 'connectionId'],
    properties: {
      form: { type: 'string', description: `the question: ${FORMS.join(', ')}` },
      connector: { type: 'string', description: 'the connector\'s short name (shared_office365users) or its full API id' },
      connectionId: { type: 'string', description: 'the connection\'s id, as list-connections prints it' },
      operation: { type: 'string', description: 'the operation id (form operation only)' },
      dataset: { type: 'string', description: 'the dataset (form table only, with table)' },
      table: { type: 'string', description: 'the table (form table only, with dataset)' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    // The input shape checks types only; the values are held here to the rules the command line holds its flags to, before any read,
    // each refusal naming its field as a finding (what the safe envelope keeps of an INVALID_INPUT).
    const connector = connectorShortName(input.connector);
    const { form } = input;
    const bad = [
      ...(FORMS.includes(form) ? [] : ['form']),
      ...(connector ? [] : ['connector']),
      ...(CONNECTION_ID.test(input.connectionId) ? [] : ['connectionId']),
      ...((form === 'operation' ? plainValue(input.operation, 256) : input.operation === undefined) ? [] : ['operation']),
      ...((form === 'table' ? plainValue(input.dataset, 1000) : input.dataset === undefined) ? [] : ['dataset']),
      ...((form === 'table' ? plainValue(input.table, 1000) : input.table === undefined) ? [] : ['table']),
    ];
    if (bad.length) {
      return failure(CODES.INVALID_INPUT, `${bad.join(' and ')} ${bad.length === 1 ? 'is' : 'are'} not valid for this question. Nothing was read.`, {
        details: { field: bad[0] }, safe: { findings: bad.map((field) => ({ code: 'invalid', path: [field] })) },
      });
    }
    const request = {
      form, connector, connectionId: input.connectionId,
      ...(form === 'operation' ? { operation: input.operation } : {}),
      ...(form === 'table' ? { dataset: input.dataset, table: input.table } : {}),
    };
    return answerOf(await ports.environment.connectorAnswer(request));
  },
  // Everything but `source` is the connector service's (or pac's): a safe answer counts the lists, says which answer parts are there,
  // and hands none of their text out.
  result: R.object({
    operations: R.counted,
    operation: R.presence,
    parameters: R.counted,
    response: R.presence,
    table: R.presence,
    columns: R.counted,
    source: R.engine(SOURCES),
    fallback: R.presence,
  }),
};
