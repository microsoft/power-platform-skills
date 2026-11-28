'use strict';
// app.verify — read the environment and report which of the spec's artifacts are deployed as declared. Read-only.
//
// The spec is validated first with verify's own leniency (`validateForVerify`: rules an earlier release did not enforce are
// warnings, so an app it built can still be verified). A spec that still fails is SPEC_INVALID; its warnings are reported first.
// Warnings are streamed through `warn` as they are found — a CLI prints them as they happen, a hosted caller reads `warnings`.

const { R } = require('../contract/result-schema.js');
const { VERIFY_CHECK_KINDS, ENVIRONMENT_NAMED_CHECK_KINDS } = require('../contract/result-registries.js');

module.exports = {
  id: 'app.verify',
  summary: 'Verify a deployed app against its App Spec: report what is present, missing or could not be checked.',
  mutates: false,
  // Reads the environment, plus the workspace baseline and web resource content from the app folder.
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  // The methods run() calls on a capability's port; 'files' is presence only (the delegates read the app folder themselves).
  calls: { environment: ['verifyDeployment'] },
  // The legacy members it still delegates to (verify-model-app.js holds the verify gate).
  legacy: ['migrateAppSpec', 'validateForVerify'],
  services: [],
  conditionalServices: [],
  // The views beyond its ports: the warning sink, and the failure helper (with CODES) for a spec it cannot verify.
  uses: ['warn', 'failure'],
  // Its run's tokens go to the environment's port (bindings.js usesTokens).
  tokens: 'environment',
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec', 'env', 'specPath', 'workspaceDir'],
    properties: {
      spec: { type: 'any', description: 'the App Spec as read from app-spec.json (a legacy spec is migrated first)' },
      env: { type: 'string', description: 'the environment URL to verify' },
      specPath: { type: 'string', description: 'where the spec was read from; relative content paths resolve against its folder' },
      workspaceDir: { type: 'string', description: 'the app workspace whose baseline and managed bindings are read' },
      languageCode: { type: 'any', description: 'the authoring language the build used (LCID), when given' },
      inspectComponents: { type: 'boolean', description: 'also inspect command-bar controls' },
    },
  },
  // `input` is the engine's frozen snapshot: the implementation is handed copies it may change.
  async run({ input, ports, warn, failure, CODES, tokens, copy }) {
    const spec = ports.legacy.migrateAppSpec(copy(input.spec));
    const validation = ports.legacy.validateForVerify(spec);
    for (const message of validation.warnings || []) warn(message);
    if (!validation.ok) {
      return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for verification', { details: { errors: validation.errors } });
    }
    // The rest of the input is copied without the spec, which was copied once above: the delegate owns every part of what it is handed.
    const { spec: admitted, ...rest } = input;
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a CLI shim's call is unchanged.
    return ports.environment.verifyDeployment({ ...copy(rest), spec }, { warn, ...(tokens ? { tokens } : {}) });
  },
  // The answer (result-schema.js): the report of scripts/lib/verify-spec.js and the component inspection of verify-model-app.js. A
  // check's kind is an engine value (VERIFY_CHECK_KINDS, every kind the checkers emit); its name is what the spec declared, except for
  // the kinds whose name the environment supplied (a page the spec does not list, a managed record's key), which are withheld. A
  // check's detail and note, a reason, an error and a component problem are diagnostics — a reader's exception text among them.
  result: R.object({
    report: R.object({
      ok: R.boolean,
      checks: R.list(R.object({
        kind: R.engine(VERIFY_CHECK_KINDS),
        name: { ...R.authored, withheld: { when: 'kind', in: ENVIRONMENT_NAMED_CHECK_KINDS, code: 'ENVIRONMENT_NAME_WITHHELD' } },
        present: R.boolean,
        detail: R.code('VERIFY_CHECK_DETAIL'),
        note: R.code('VERIFY_CHECK_NOTE'),
      })),
      missing: R.counted,
      unableToRun: R.boolean,
      environmentSkipped: R.counted,
      phaseSkipped: R.counted,
      unverified: R.counted,
      errors: R.findings('VERIFY'),
    }),
    components: R.object({
      ok: R.boolean,
      summary: R.object({ pass: R.count, fail: R.count, unverified: R.count }),
      problems: R.counted,
      note: R.code('COMPONENTS_NOTE'),
    }),
  }),
};
