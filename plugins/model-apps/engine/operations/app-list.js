'use strict';
// app.list — the model-driven apps of an environment, drafts included: { search?, count, apps: [{ id, name, uniqueName, description,
// published, unpublishedChanges }] }, sorted by name then id (features/app/app-list.js says how the two layers are read and why).
// Read-only. Its one port is the environment's raw Dataverse reader, the SDK dataverse client's three methods: the command line
// (scripts/apps.js) binds its throwaway SDK's client, and a hosted host binds its own. A host that binds none, or one without
// those methods, is refused CAPABILITY_UNAVAILABLE naming the port before any read. A failed read is the thrown error (code
// CONNECTION_ERROR, the SDK's own for a read), which the dispatcher reports as OPERATION_FAILED, kept whole under full diagnostics.
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { listApps } = lazyFunctions(() => require('../features/app/app-list.js'));

module.exports = {
  id: 'app.list',
  summary: 'List the model-driven apps of the environment, drafts included, with whether each is published and has unpublished changes.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['get', 'getAbsolute', 'apiUrl'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      search: { type: 'string', description: 'keep only the apps whose name or unique name holds this text, in any letter case' },
    },
  },
  async run({ input, ports }) {
    // The reader is handed to the shared pager as the SDK's client would be: the pinned methods, nothing else.
    const reader = { get: (p) => ports.environment.get(p), getAbsolute: (url) => ports.environment.getAbsolute(url), apiUrl: (p) => ports.environment.apiUrl(p) };
    return listApps(reader, { search: input.search });
  },
  // The search is the caller's; every app is the environment's, so a safe answer counts them and hands none out.
  result: R.object({
    search: R.authored,
    count: R.count,
    apps: R.counted,
  }),
};
