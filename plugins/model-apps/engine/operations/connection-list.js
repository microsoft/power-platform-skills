'use strict';
// connection.list — the environment's connections and connection references, for binding a generative page's connector:
// { connections: [{ connectorId, connectionId, displayName, readyToBind, connectionReferences }], connectionReferences: [{ logicalName,
// connectorId, connectionId }], connectionsSource, connectionsFallback? } — connections bound by a reference first, then by name
// (features/app/connection-list.js). Read-only. Its port is the environment's two readers, called in this order: `connections()` →
// `{ source, value, fallback? }`, the rows of the connections the maker has, and `connectionReferences()` → the `connectionreferences`
// rows Dataverse answers. The command line (scripts/list-connections.js) binds the first to the SDK-first rule with its `pac connection
// list` fallback (lib/sdk-first.js — a local tool, which is why that binding is the command line's) and the second to its Dataverse
// read; a hosted host binds its own. A host that binds neither, or one without both methods, is refused CAPABILITY_UNAVAILABLE naming
// the port before any read. Its third method, `compareNames(a, b)`, is the host's collation, called synchronously: the order the
// command line has always given names is its host's locale (String#localeCompare), which the engine does not reach, so the host
// hands it in (a hosted host binds its own, compare-text.js's code-unit order for one). A failed read is the thrown error with its code (and, for a pac that failed, the reason pac was asked),
// reported as OPERATION_FAILED and kept whole under full diagnostics, so the command line prints its own words.
const { R } = require('../contract/result-schema.js');
const sortReadyToBindFirst = (...args) => require('../features/app/connection-list.js').sortReadyToBindFirst(...args);
const referenceRows = (...args) => require('../features/app/connection-list.js').referenceRows(...args);

module.exports = {
  id: 'connection.list',
  summary: 'List the environment\'s connections and connection references, connections already bound by a reference first.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['compareNames', 'connectionReferences', 'connections'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: { type: 'object', required: [], properties: {} },
  async run({ ports }) {
    const compare = (a, b) => ports.environment.compareNames(a, b);
    const listed = await ports.environment.connections();
    const connectionReferences = referenceRows(await ports.environment.connectionReferences(), compare);
    return {
      connections: sortReadyToBindFirst(listed.value, connectionReferences, compare),
      connectionReferences,
      // Which source answered, so a reader who sees the PAC grid's quirks (or none) knows where the list came from, and why PAC was asked.
      connectionsSource: listed.source,
      ...(listed.fallback ? { connectionsFallback: listed.fallback } : {}),
    };
  },
  // Every connection and reference is the environment's: a safe answer counts them, says which source answered and whether pac was
  // asked, and hands none of their names or ids out.
  result: R.object({
    connections: R.counted,
    connectionReferences: R.counted,
    connectionsSource: R.engine(['sdk', 'pac']),
    connectionsFallback: R.presence,
  }),
};
