'use strict';
// app.verify — read the environment and report which of the spec's artifacts are deployed as declared. Read-only.
//
// The spec is migrated and validated here first, with verification's own leniency (VERIFY_LENIENCY: rules an earlier release did
// not enforce are warnings, so an app it built can still be verified). A spec that still fails is SPEC_INVALID; its warnings are
// reported first. Warnings are streamed through `warn` as they are found — a CLI prints them as they happen, a hosted caller reads
// `warnings`.

const { R } = require('../contract/result-schema.js');
const { VERIFY_CHECK_KINDS, ENVIRONMENT_NAMED_CHECK_KINDS } = require('../contract/result-registries.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { portReadsOnly } = require('../support/local-inputs.js');

// The deploy profile, so a malformed spec is a structured refusal rather than a later throw when the reads dereference
// spec.entities / schemaName; with every rule below made a warning, because verification creates and updates nothing and the spec
// of an app an earlier release built must still reach its deployment. Every other entry point keeps each of them an error.
// `relationshipCollisions`: a spec built before the collision gate; the endpoint check names the holder.
// `columnValues`: the two column rules (an AutoNumber column needs a format; `required` is true, false or "recommended"). They keep a
// BUILD from misreading a column's declaration, and verification only reads whether each column exists — so the spec of an app built
// from a value they refuse (an AutoNumber column made as plain text, a `required: "true"` made not required) must still be verified.
// The warning names the column and the fix for the next build. Not the structural profile: that would also skip the checks of pages
// and forms that verification relies on.
// `fieldOptionKeys`: a key a form's `fieldOptions` entry does not take. The build refuses one, because it would drop it and never apply
// the option, but a release before that check accepted it and built the form without the option. Every other finding about the entry
// stays an error.
// `primaryAttributeKeys`: a key a table's `primaryAttribute` does not take; an earlier release accepted and ignored it.
// `viewKeys`: a key a `views[]` entry or one of its filters does not take; the build refuses one, because it would build the view
// without that part, but an earlier release accepted it.
// `declaredKeyCollisions`: two declared views (or two declared charts) on one table with one name. A build refuses them, because one
// --authorize adopt:/overwrite: approval would name both, but verification takes no approval and only reads what was deployed.
const VERIFY_LENIENCY = Object.freeze({
  profile: 'deploy', relationshipCollisions: 'warn', columnValues: 'warn', fieldOptionKeys: 'warn', primaryAttributeKeys: 'warn', viewKeys: 'warn', declaredKeyCollisions: 'warn',
});

module.exports = {
  id: 'app.verify',
  summary: 'Verify a deployed app against its App Spec: report what is present, missing or could not be checked.',
  mutates: false,
  // Reads the environment, plus the workspace baseline and web resource content from the app folder.
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  // The methods run() calls on a capability's port; 'files' is presence only (the delegates read the app folder themselves).
  calls: { environment: ['verifyDeployment'] },
  // The App Spec contract's URL rules and the running plugin's version (a spec's `minimumPluginVersion`), for the validation above.
  services: ['url', 'facts'],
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
  // `input` is the engine's frozen snapshot. A port the host names as its own read-only one (support/local-inputs.js: the command line's
  // stock deployment check) is handed the spec as it is, with the migration and the validator, which only read it — a second copy
  // of a large spec would only double what the run holds — and its answer is made the caller's own (snapshot.js `copy.owned`), so
  // nothing in it is a frozen piece of the snapshot. Any other implementation is handed, as it always was, copies it may change:
  // the spec copied once before the migration, and the rest of the input.
  async run({ input, ports, warn, failure, CODES, tokens, copy, facts }) {
    const shared = portReadsOnly(facts, 'environment.verifyDeployment');
    const spec = migrateAppSpec(shared ? input.spec : copy(input.spec));
    const validation = validateAppSpec(spec, VERIFY_LENIENCY, facts);
    for (const message of validation.warnings || []) warn(message);
    if (!validation.ok) {
      return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for verification', { details: { errors: validation.errors } });
    }
    // The rest of the input is copied without the spec, which is handled above: the delegate owns every part of what it is handed
    // that it may change.
    const { spec: admitted, ...rest } = input;
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a CLI shim's call is unchanged.
    // Not awaited here: the delegate's answer is returned as it always was, so this frame is not on the stack of what it sends.
    const answer = ports.environment.verifyDeployment({ ...copy(rest), spec }, { warn, ...(tokens ? { tokens } : {}) });
    return shared ? Promise.resolve(answer).then((value) => copy.owned(value)) : answer;
  },  // The answer (result-schema.js): the report of scripts/lib/verify-spec.js and the component inspection of verify-model-app.js. A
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
