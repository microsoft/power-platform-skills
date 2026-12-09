'use strict';
// app.plan — the dry-run build plan: what a build of this spec would create, update or leave alone. Live (the default) it resolves
// create-versus-reuse against the environment, read-only; with `options.livePlan: false` it is the offline, spec-only listing.
//
// The plan runs in the engine (engine/build/plan-run.js, plan-body.js): the configuration receipt and the legacy copies read as
// warnings, the plan host made, the diff since the last apply, the spec validated with the engine's own contract, the build's phases
// run with `apply` off. What it reads of the machine is its `files` port (engine/contract/app-plan-ports.js), each method read once.
// Its `{ ok, payload }` answer is the result, as the build command answered a dry run. The apply path is NOT an engine operation yet.
//
// A plan can never apply. `options` has a closed shape, PLAN_OPTIONS: every option the command line's dry run passes, each with its
// type, and nothing else (an apply-only option such as `buildLease` is not in it). `apply` is admitted only when absent or the
// Boolean false, and whatever the caller sent, the delegate is handed the engine's own `apply: false`.
//
// The options arrive as plain data (the engine snapshots its input): the command line's Sets arrive as lists of strings and its Maps
// as lists of [key, value] entries (scripts/host/engine-node-host.js encodes them). run() rebuilds them, in a copy the delegate owns,
// into the Set and Map objects build-model-app.js made, so the plan reads exactly the options the command line's dry run reads.

const { VALIDATION_PROFILES } = require('./spec-validate.js');
const { PLAN_PORTS } = require('../contract/app-plan-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { runPlanCommand } = lazyFunctions(() => require('../build/plan-run.js'));
const { R } = require('../contract/result-schema.js');
const { PLAN_PHASES, PLAN_ITEM_STATES, PLAN_ITEM_OPS, PLAN_PUBLICATION_KINDS, COMMAND_STATE_PLAN_STATUSES, CONFIGURATION_CREATE_CODES, PUSH_PREVIEW_DISCLAIMERS } = require('../contract/result-registries.js');

const isString = (v) => typeof v === 'string';
const isBoolean = (v) => typeof v === 'boolean';
const isStrings = (v) => Array.isArray(v) && v.every(isString);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasExactly = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
// A Map the command line made, as entries: [[key, { <field>: string | null }], …] (configuration-artifacts.js readDeploymentBindings).
const isBindingEntries = (field) => (v) => Array.isArray(v) && v.every((entry) => Array.isArray(entry) && entry.length === 2 && isString(entry[0])
  && hasExactly(entry[1], [field]) && (entry[1][field] === null || isString(entry[1][field])));

// Each option: its check, and how run() rebuilds it for the delegate (the identity when it is plain already).
const asSet = (v) => new Set(v);
const PLAN_OPTIONS = Object.freeze({
  apply: { check: (v) => v === false },
  sampleData: { check: isBoolean },
  publish: { check: isBoolean },
  livePlan: { check: isBoolean },
  verify: { check: isBoolean },
  allowDestructive: { check: isBoolean },
  nonInteractive: { check: isBoolean },
  previewPush: { check: isBoolean },
  phases: { check: (v) => v === null || isStrings(v) },
  // The validation profile the build checks the spec with (build-model-app.js), any the validator knows — 'structural' included.
  profile: { check: (v) => VALIDATION_PROFILES.includes(v) },
  languageCode: { check: (v) => (typeof v === 'number' && Number.isFinite(v)) || isString(v) },
  appDir: { check: isString },
  env: { check: isString },
  workspaceDir: { check: isString },
  authorizedDestructive: { check: isStrings, rebuild: asSet },
  authorizedAdoption: { check: isStrings, rebuild: asSet },
  authorizedOverwrite: { check: isStrings, rebuild: asSet },
  authorizedWebResourceAdoption: { check: isStrings, rebuild: asSet },
  authorizedWebResourceOverwrite: { check: isStrings, rebuild: asSet },
  publicationRisk: { check: isStrings, rebuild: asSet },
  configurationApprovals: { check: isStrings, rebuild: asSet },
  configurationRetirements: { check: isStrings, rebuild: asSet },
  commandStateApprovals: {
    check: (v) => hasExactly(v, ['rows', 'tables']) && isStrings(v.rows) && isStrings(v.tables),
    rebuild: (v) => ({ rows: new Set(v.rows), tables: new Set(v.tables) }),
  },
  configurationBindings: {
    check: (v) => hasExactly(v, ['environmentVariables', 'connectionReferences', 'errors'])
      && isBindingEntries('value')(v.environmentVariables) && isBindingEntries('connectionId')(v.connectionReferences) && isStrings(v.errors),
    rebuild: (v) => ({ environmentVariables: new Map(v.environmentVariables), connectionReferences: new Map(v.connectionReferences), errors: v.errors }),
  },
});

// The option names, and the names inside them, as the engine-owned tokens a safe finding's path may carry (safe-envelope.js).
const ADMIT_TOKENS = Object.freeze([...Object.keys(PLAN_OPTIONS), 'rows', 'tables', 'environmentVariables', 'connectionReferences', 'errors']);

module.exports = {
  id: 'app.plan',
  summary: 'Plan a build of an App Spec (dry run): list what would be created or changed, without changing anything.',
  mutates: false,
  // A plan reads the app folder: page sources and web resource content are hashed into it.
  capabilities: ['files'],
  conditionalCapabilities: [{ capability: 'environment', when: 'the plan is live (options.livePlan is not false)', applies: (input) => !(input.options && input.options.livePlan === false) }],
  // Every App Spec feature the spec uses is planned, so each must be allowed.
  features: 'spec',
  // Every method the plan calls, all on `files` (engine/contract/app-plan-ports.js).
  calls: PLAN_PORTS,
  // A live plan reads the environment, so its run's tokens go with it (bindings.js usesTokens); an offline plan does no credential work.
  tokens: 'environment',
  // The App Spec contract's facts (this plugin's version, the URL rules) and the URL parser a publish the customization lock refused is
  // read with.
  services: ['url', 'facts'],
  conditionalServices: [],
  // A path that is decided by the profile beside the operation itself (contract/request-policy.js OPERATION_VARIANTS).
  // `when` is what describe() shows beside the variant when a profile does not have it on.
  variants: [{ id: 'app.plan.changedOnly', when: 'changedOnly is true', applies: (input) => input.changedOnly === true }],
  input: {
    type: 'object',
    required: ['spec', 'env', 'workspaceDir', 'options'],
    properties: {
      spec: { type: 'any', description: 'the App Spec, migrated to schemaVersion 2' },
      env: { type: 'string', description: 'the environment URL the plan is for' },
      workspaceDir: { type: 'string', description: 'the app workspace (baseline and snapshots are read from it, never written by a plan)' },
      languageCode: { type: 'any', description: 'an explicit authoring language (LCID), when given' },
      changedOnly: { type: 'boolean', description: 'plan the changed-only fast path' },
      // The plan validates it as an apply would, so a dry run says whether the acknowledgment would let the apply through.
      acknowledgeQuarantined: { type: 'string', description: 'the --acknowledge-quarantined-configuration value: the quarantine ids the maker accepts, as given' },
      options: { type: 'object', description: 'the build options of a dry run (phases, livePlan, approvals …), a closed list; apply is absent or false' },
    },
  },
  admitTokens: ADMIT_TOKENS,
  // Findings for options the plan cannot take: { code, path, problem } (the problem is the full-diagnostics text).
  admit(input) {
    const findings = [];
    for (const [name, value] of Object.entries(input.options)) {
      const option = Object.prototype.hasOwnProperty.call(PLAN_OPTIONS, name) ? PLAN_OPTIONS[name] : null;
      if (!option) {
        findings.push({ code: 'unknown-property', path: ['options', name], problem: `options.${name} is not a plan option` });
      } else if (!option.check(value)) {
        findings.push(name === 'apply'
          ? { code: 'not-in-enum', path: ['options', 'apply'], problem: 'app.plan never applies: options.apply must be absent or false (an apply is not an engine operation yet)' }
          : { code: 'wrong-type', path: ['options', name], problem: `options.${name} has the wrong type` });
      }
    }
    return findings;
  },
  // A plan that refused the spec answers { ok: false, payload: { errors } | { error } }: under safe diagnostics that is a
  // PLAN_REFUSED failure rather than a successful answer carrying the build's own text (create-with-profile.js). The answer is
  // read in one `look` (an embedding run's reading marks a throw there: redaction.js A FAILURE).
  refusal(answer, { engineError, CODES, look = (read) => read() }) {
    // Each member is read once: a second look could answer otherwise (a list that turns into nothing is still the refusal it was).
    const errors = look(() => {
      if (!answer || answer.ok !== false) return null;
      const payload = answer.payload;
      if (!payload) return [];
      const listed = payload.errors;
      if (Array.isArray(listed)) return listed;
      const single = payload.error;
      return single !== undefined ? [single] : [];
    });
    if (errors === null) return null;
    return engineError(CODES.PLAN_REFUSED, 'the build refused to plan this App Spec', { outcome: 'nothing', details: { errors } });
  },
  // The answer (result-schema.js), the dry-run payload of scripts/host/sdk-build.js runSdkBuildPhases and the configuration-create
  // summary build-model-app.js adds. What the plan lists is drawn from the spec (labels, descriptions, the app's name) and is
  // authored; phases, states and codes are engine values. Everything the environment, a read or the SDK said is a diagnostic: why a
  // state is unknown (a failed read's message — sdk-build.js annotateLivePlan), a preview's error, the push preview's per-artifact
  // lists (they carry live ids and captions), the command-state plan's rows and reason, a configuration unit's id and next step. The
  // preview's disclaimer is the engine's own sentence (PUSH_PREVIEW_DISCLAIMER), which push-preview.js takes from the engine.
  result: R.object({
    ok: R.boolean,
    payload: R.object({
      ok: R.boolean,
      dryRun: R.boolean,
      livePlan: R.boolean,
      plan: R.list(R.authored),
      planItems: R.list(R.object({
        phase: R.engine(PLAN_PHASES),
        label: R.authored,
        state: R.engine(PLAN_ITEM_STATES),
        stateWhy: R.code('PLAN_STATE_REASON'),
        wouldHalt: R.boolean,
        op: R.engine(PLAN_ITEM_OPS),
        destructive: R.boolean,
        description: R.authored,
        publication: R.object({ kind: R.engine(PLAN_PUBLICATION_KINDS), app: R.authored }),
      })),
      pushPreview: R.object({
        ok: R.boolean,
        allEvaluated: R.boolean,
        previews: R.counted,
        notPrepared: R.counted,
        requiresSchema: R.counted,
        notEvaluated: R.counted,
        summary: R.object(Object.fromEntries(['ready', 'refused', 'unknown', 'noChange', 'requiresSchema', 'notPrepared', 'notEvaluated'].map((k) => [k, R.count]))),
        gets: R.count,
        sharedRequests: R.count,
        writeAttempts: R.count,
        disclaimer: R.engine(PUSH_PREVIEW_DISCLAIMERS),
        error: R.code('PUSH_PREVIEW_ERROR'),
      }),
      commandStatePlan: R.object({
        status: R.engine(COMMAND_STATE_PLAN_STATUSES),
        reason: R.code('COMMAND_STATE_PLAN_REASON'),
        rows: R.counted,
        tables: R.counted,
      }),
      configurationCreate: R.object({
        code: R.engine(CONFIGURATION_CREATE_CODES),
        unitId: R.code('CONFIGURATION_CREATE_UNIT'),
        nextStep: R.code('CONFIGURATION_CREATE_NEXT_STEP'),
      }),
      errors: R.findings('SPEC', 'ERROR'),
      warnings: R.findings('SPEC', 'WARNING'),
    }),
  }),
  async run({ input, ports, copy, tokens, facts }) {
    const { env, workspaceDir, languageCode, changedOnly, acknowledgeQuarantined } = input;
    const given = copy(input.options);
    const opts = {};
    for (const [name, value] of Object.entries(given)) opts[name] = PLAN_OPTIONS[name].rebuild ? PLAN_OPTIONS[name].rebuild(value) : value;
    opts.apply = false;
    // A live plan's reads are signed with the run's tokens when the host gave the engine a token source (the dispatcher), so a batch
    // reads each plan's token under the identity signed in when that plan started, as app.verify does. The command line's own engine
    // has no token source: its plan signs with the process's, as before.
    // Each method of the files port is reached by its own call (the engine pinned each once, at admission).
    const files = {
      report: (text) => ports.files.report(text),
      appSourceFileErrors: (spec, appDir) => ports.files.appSourceFileErrors(spec, appDir),
      acknowledgeQuarantines: (dir, raw) => ports.files.acknowledgeQuarantines(dir, raw),
      assertConfigurationCreatesClear: (dir, receipt) => ports.files.assertConfigurationCreatesClear(dir, receipt),
      assertLegacyConfigurationCopiesClean: (dir) => ports.files.assertLegacyConfigurationCopiesClean(dir),
      contentReaderFor: (appDir) => ports.files.contentReaderFor(appDir),
      lastApplied: (dir) => ports.files.lastApplied(dir),
      annotateContentHashes: (spec, reader) => ports.files.annotateContentHashes(spec, reader),
      runId: () => ports.files.runId(),
      creates: () => ports.files.creates(),
      connections: (env) => ports.files.connections(env),
      publicationBarrier: () => ports.files.publicationBarrier(),
      openPlanHost: (env, options) => ports.files.openPlanHost(env, options),
    };
    return runPlanCommand({ env, spec: copy(input.spec), languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts }, {
      files,
      validate: (spec, options) => validateAppSpec(spec, options, facts),
      // The transport takes the parser as a port answering null for no URL; the url service's parser throws there instead.
      url: { parse: (text) => { try { return facts.parseUrl(text); } catch { return null; } } },
      ...(tokens ? { tokens } : {}),
    });
  },
  PLAN_OPTIONS,
};
