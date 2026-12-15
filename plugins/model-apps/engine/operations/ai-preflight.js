'use strict';
// ai.preflight — the AI readiness report of an environment, optionally for one app: { features: [{ feature, enabled, setting,
// effectiveValue?, effectiveScope?, inEffect?, effectiveDefault?, effectiveIndeterminate? }], adminActions, appError? }
// (features/app/ai-preflight.js says how the gates and the effective settings are read and judged). Read-only. Its one port is the
// environment's maker client, two read methods of it: the command line (scripts/ai-preflight.js) binds the SDK it builds over its az
// client and workspace, and a hosted host binds its own. A host that binds none, or one without those methods, is refused
// CAPABILITY_UNAVAILABLE naming the port before any read. A failed readiness read is the thrown error, which the dispatcher reports as
// OPERATION_FAILED, kept whole under full diagnostics (the command line rethrows it, so its output is the script's own).
const { R } = require('../contract/result-schema.js');
const { FEATURE_META } = require('../contract/ai-feature-meta.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { readAiPreflight } = lazyFunctions(() => require('../features/app/ai-preflight.js'));

module.exports = {
  id: 'ai.preflight',
  summary: 'Report which AI features are ready in the environment (or for one app), each feature\'s effective setting, and the admin actions for the ones that are off.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['getAiReadiness', 'queryRecords'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: [],
    properties: {
      app: { type: 'string', description: 'the unique name of the app whose app-scope settings are read beside the environment\'s' },
    },
  },
  async run({ input, ports }) {
    // The reader is handed the pinned methods only, as arrows that look each up at call time, as the script's own calls did.
    const environment = {
      getAiReadiness: (options) => ports.environment.getAiReadiness(options),
      queryRecords: (table, options) => ports.environment.queryRecords(table, options),
    };
    return readAiPreflight(environment, { app: input.app });
  },
  // The feature keys and the booleans are the engine's; a setting's name and value, the admin action's wording round them, and the
  // reason an app could not be resolved come from the environment, so a safe answer marks them present and hands none out.
  result: R.object({
    features: R.list(R.object({
      feature: R.engine(Object.keys(FEATURE_META)),
      enabled: R.boolean,
      setting: R.presence,
      effectiveValue: R.presence,
      effectiveScope: R.presence,
      inEffect: R.boolean,
      effectiveDefault: R.boolean,
      effectiveIndeterminate: R.boolean,
    })),
    adminActions: R.counted,
    appError: R.presence,
  }),
};
