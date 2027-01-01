'use strict';
// app.verify - read the environment and report which of the spec's artifacts are deployed as declared. Read-only.
//
// The spec is migrated and validated here first, with verification's own leniency (VERIFY_LENIENCY: rules an earlier release did
// not enforce are warnings, so an app it built can still be verified). A spec that still fails is SPEC_INVALID; its warnings are
// reported first. Warnings are streamed through `warn` as they are found - a CLI prints them as they happen, a hosted caller reads
// `warnings`.

const { R } = require('../contract/result-schema.js');
const { VERIFY_CHECK_KINDS, ENVIRONMENT_NAMED_CHECK_KINDS } = require('../contract/result-registries.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { portReadsOnly } = require('../support/local-inputs.js');
const { VERIFY_RUN_PORTS } = require('../contract/app-verify-ports.js');
// The verification and its reader load at the first verify, not with the catalog.
const { verifyDeployment } = lazyFunctions(() => require('../verify/verify-run.js'));

// The deploy profile, so a malformed spec is a structured refusal rather than a later throw when the reads dereference
// spec.entities / schemaName; with every rule below made a warning, because verification creates and updates nothing and the spec
// of an app an earlier release built must still reach its deployment. Every other entry point keeps each of them an error.
// `relationshipCollisions`: a spec built before the collision gate; the endpoint check names the holder.
// `columnValues`: the two column rules (an AutoNumber column needs a format; `required` is true, false or "recommended"). They keep a
// BUILD from misreading a column's declaration, and verification only reads whether each column exists - so the spec of an app built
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
// `sampleDataKeys`: a table's sample rows with a key value the same as another's only to Dataverse's collation, or of another type. A build
// refuses them, because it could take one row for another on a re-run, but an earlier release built them - and verification reads no sample rows at all. A value
// repeated exactly is a warning too, unless 2.30.0 refused it (contract/sample-row-key.js repeatsOlderKey).
// `grantTables`: a privilege on something that is no table logical name. 2.30.0 accepted it and stopped at its security phase, with the app made.
// `ruleValues`: a business rule's text on a lookup, or a recommendation without its acceptanceText. An earlier release accepted it and stopped at its rules phase.
const VERIFY_LENIENCY = Object.freeze({
  profile: 'deploy', relationshipCollisions: 'warn', columnValues: 'warn', fieldOptionKeys: 'warn', primaryAttributeKeys: 'warn', viewKeys: 'warn', declaredKeyCollisions: 'warn', sampleDataKeys: 'warn', grantTables: 'warn', ruleValues: 'warn',
});

module.exports = {
  id: 'app.verify',
  summary: 'Verify a deployed app against its App Spec: report what is present, missing or could not be checked.',
  mutates: false,
  // Reads the environment, plus the workspace baseline and web resource content from the app folder.
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  // The methods run() calls on a capability's port (contract/app-verify-ports.js); 'files' is presence only (the environment's members read the
  // workspace and the app folder).
  calls: { environment: VERIFY_RUN_PORTS },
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
  // `input` is the engine's frozen snapshot. The command line's own environment (named read-only by its host, support/local-inputs.js:
  // its stock deployment check stands beside the members) is handed the spec as it is, with the migration and the validator, which only
  // read it - a second copy of a large spec would only double what the run holds - and its answer is made the caller's own (snapshot.js
  // `copy.owned`), so nothing in it is a frozen piece of the snapshot. Any other environment is handed, as it always was, copies it may
  // change: the spec copied once before the migration, and the rest of the input.
  async run({ input, ports, warn, failure, CODES, tokens, copy, facts }) {
    const shared = portReadsOnly(facts, 'environment.verifyDeployment');
    const spec = migrateAppSpec(shared ? input.spec : copy(input.spec));
    const validation = validateAppSpec(spec, VERIFY_LENIENCY, facts);
    for (const message of validation.warnings || []) warn(message);
    if (!validation.ok) {
      return failure(CODES.SPEC_INVALID, 'the App Spec is not valid for verification', { details: { errors: validation.errors } });
    }
    const { spec: admitted, ...rest } = input;
    // Each member is called through the port at the run's call, with the port as its receiver and the run's own arguments
    // (admission has refused a host that lacks one, before this run).
    const environment = {
      checkWorkspace: (...args) => ports.environment.checkWorkspace(...args),
      workspaceRefusal: (...args) => ports.environment.workspaceRefusal(...args),
      clientAuth: (...args) => ports.environment.clientAuth(...args),
      openClient: (...args) => ports.environment.openClient(...args),
      openSession: (...args) => ports.environment.openSession(...args),
      openPageBackend: (...args) => ports.environment.openPageBackend(...args),
      environmentOrigin: (...args) => ports.environment.environmentOrigin(...args),
      readBaseline: (...args) => ports.environment.readBaseline(...args),
      readVerifyManifest: (...args) => ports.environment.readVerifyManifest(...args),
      specFolder: (...args) => ports.environment.specFolder(...args),
      isolatedReader: (...args) => ports.environment.isolatedReader(...args),
      readerHost: (...args) => ports.environment.readerHost(...args),
      verifySpec: (...args) => ports.environment.verifySpec(...args),
    };
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a command line's own run signs as it
    // always did. Not awaited here: this frame is not on the stack of what the verification sends.
    const answer = verifyDeployment({ ...(shared ? rest : copy(rest)), spec }, { warn, auth: tokens ? { tokens } : {} }, environment);
    return shared ? answer.then((value) => copy.owned(value)) : answer;
  },  // The answer (result-schema.js): the report of the verify pass and the component inspection (engine/verify/verify-run.js). A
  // check's kind is an engine value (VERIFY_CHECK_KINDS, every kind the checkers emit); its name is what the spec declared, except for
  // the kinds whose name the environment supplied (a page the spec does not list, a managed record's key), which are withheld. A
  // check's detail and note, a reason, an error and a component problem are diagnostics - a reader's exception text among them.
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
