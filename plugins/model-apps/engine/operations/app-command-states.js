'use strict';
// app.commandStates — the modern command buttons (appaction rows) of an app's tables, each with its row id, bar, scope, stored hidden /
// disabled state, and whether it is a candidate for a row-state edit with every reason when it is not:
// { app, entity?, location?, optimisticConcurrency, tables, count, candidates, commands } (features/commands/command-list.js; the
// vocabulary is contract/command-state-contract.js). Read-only: the reads go through the read-only command-state transport, built here
// over the port's one GET method, so no write can be sent. Its port is the environment's raw reader, two methods:
// `commandStateGet(url)` (an absolute same-origin URL in, the raw `{ status, headers, body }` answer out) and `apiUrl(path)` (where the
// API root is). The command line (scripts/list-command-states.js) binds the plugin's az-token client and its throwaway SDK's dataverse
// client; a hosted host binds its own. A host that binds none, or one without those methods, is refused CAPABILITY_UNAVAILABLE naming
// the port before any read; the API root is parsed by the url service, which a host that has none is refused for by name. A failed or
// incomplete read is the thrown error with its command-state code (OPERATION_FAILED, kept whole under full diagnostics, so the
// command line prints the reader's own code and words) — never an empty listing.
const { R } = require('../contract/result-schema.js');
const { BARS } = require('../contract/command-state-contract.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { createCommandStateTransport } = lazyFunctions(() => require('../features/commands/command-state-transport.js'));
const { listCommands } = lazyFunctions(() => require('../features/commands/command-list.js'));
const { TABLE_NAME } = require('../managed/app-components.js');

module.exports = {
  id: 'app.commandStates',
  summary: 'List the modern command buttons of an app\'s tables, each with its stored state and whether a row-state edit may change it.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['commandStateGet', 'apiUrl'] },
  services: ['url'],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['app'],
    properties: {
      app: { type: 'string', description: 'the app\'s unique name' },
      entity: { type: 'string', description: 'one table\'s logical name, in any letter case; without it, every table of the app' },
      location: { type: 'string', description: `only the buttons of one bar: ${BARS.join(', ')}` },
    },
  },
  async run({ input, ports, failure, CODES, facts }) {
    // The input shape checks types only; the entity and the bar are held here to the rules the command line holds its flags to, before
    // any read, each refusal naming its field as a finding (what the safe envelope keeps of an INVALID_INPUT). The entity is compared in
    // lower case, as the reader reads it; the app is the reader's to refuse, as it always was.
    const bad = [
      ...(input.entity === undefined || TABLE_NAME.test(input.entity.toLowerCase()) ? [] : ['entity']),
      ...(input.location === undefined || BARS.includes(input.location) ? [] : ['location']),
    ];
    if (bad.length) {
      return failure(CODES.INVALID_INPUT, `${bad.join(' and ')} ${bad.length === 1 ? 'is' : 'are'} not valid: the entity is a table logical name and the location one of ${BARS.join(', ')}. Nothing was read.`, {
        details: { field: bad[0] }, safe: { findings: bad.map((field) => ({ code: 'invalid', path: [field] })) },
      });
    }
    // The transport takes the host's parser as a port answering null for no URL; the url service's parser throws there instead.
    const url = { parse: (text) => { try { return facts.parseUrl(text); } catch { return null; } } };
    // A host's port may answer asynchronously (across a realm, every port does), while the transport asks for the API root synchronously,
    // once, as apiUrl('/'); so the root is asked here first and the transport is handed it, below which every path it builds is joined.
    const root = await ports.environment.apiUrl('/');
    const reader = createCommandStateTransport({
      client: { get: (target) => ports.environment.commandStateGet(target) },
      apiUrl: (path) => (path === '/' ? root : `${String(root).replace(/\/$/, '')}${path}`),
    }, { url });
    return listCommands(reader, { app: input.app, entity: input.entity, location: input.location });
  },
  // The entity and the bar are the caller's; the app's id, its tables and every command are the environment's, so a safe answer
  // counts them and hands none out.
  result: R.object({
    app: R.object({ uniqueName: R.presence, appId: R.presence }),
    entity: R.authored,
    location: R.engine(BARS),
    optimisticConcurrency: R.boolean,
    tables: R.counted,
    count: R.count,
    candidates: R.count,
    commands: R.counted,
  }),
};
