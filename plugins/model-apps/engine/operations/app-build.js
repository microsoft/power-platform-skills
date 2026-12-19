'use strict';
// app.build - the apply of the build: what app.plan lists, done. It runs in the engine (engine/build/apply-run.js, apply-body.js) over
// the host's ports (engine/contract/app-apply-ports.js): `files` is the machine as the command line holds it, `environment` what reaches
// the environment, each method read once at admission. Its `{ ok, payload }` answer is the result, as the build command answers an
// apply (scripts/build-model-app.js prints the payload and exits 1 when `ok` is false).
//
// The options are app.plan's closed list (app-plan.js PLAN_OPTIONS), each with the same check and the same rebuild into the Set and
// Map objects the command line makes, except `apply`, which must be the Boolean true: an apply never plans. The members only a dry run
// honours (PLAN_ONLY below: livePlan, previewPush) are refused in any value, as is the 'structural' profile. The build lease is not an
// option (it is a live object, not data): the run is held under the app's lease through `files.appLease`, from before the identity
// read to the answer, as the command line holds it (host/app-operation-lease.js), so a second apply of the same app in the workspace is
// refused before it sends anything.
//
// The command line does not call this operation: it runs the same apply (runApplyCommand) under the lease it took itself, and the
// one-process dispatcher (scripts/modelapps.js) offers no `app.build` line. A host that calls it supplies every member below: the Node
// engine host (scripts/host/engine-node-host.js createNodeEngine with its defaults) serves it under 'local' with the build command's own
// ports (scripts/host/build-apply-node.js), and gives what the command gives (scripts/tests/engine-node-app-build.test.js). Under the
// 'hosting' profile it is policy only (contract/request-policy.js policyOnlyIn): a call is refused OPERATION_NOT_CALLABLE.

const { PLAN_OPTIONS, grantTokenFindings } = require('./shared/plan-options.js');
const { APPLY_PORTS } = require('../contract/app-apply-ports.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { runApplyCommand } = lazyFunctions(() => require('../build/apply-run.js'));
// The build's default phase list, from the one function the command line resolves it with (scripts/build-model-app.js), and the app-folder
// files a spec names (state/content-hash.js, the list the source-file checks go through), each read only when a request needs it.
const { stagePhasesOrResolve } = lazyFunctions(() => require('../support/stages.js'));
const { appSourcePaths } = lazyFunctions(() => require('../state/content-hash.js'));
const { R } = require('../contract/result-schema.js');

const BUILD_OPTIONS = Object.freeze({ ...PLAN_OPTIONS, apply: { check: (v) => v === true } });
const ADMIT_TOKENS = Object.freeze([...Object.keys(BUILD_OPTIONS), 'rows', 'tables', 'environmentVariables', 'connectionReferences', 'errors']);

// The members of the options only a dry run honours, refused in ANY value (true, false or anything else): a host that sends one is
// asking for a plan, and an apply that took it would silently do something else. Every other member is something an apply acts on.
//   livePlan     a dry run's choice to read the environment for its plan (--no-live-plan). An apply reads the environment whatever it
//                says: the command line hands it beside --apply and the apply's requests are the same either way.
//   previewPush  a dry run's preview of the push (--preview-push), which the command line refuses beside --apply.
const PLAN_ONLY = Object.freeze({
  livePlan: 'livePlan is a dry run\'s option (app.plan): an apply always reads the environment, so app.build takes no livePlan',
  previewPush: 'a push preview runs on a dry run with the live plan (app.plan), never on an apply',
});

// The members of the request the options also name (the command line's options repeat them): the request's are the apply's.
const TOP_LEVEL = Object.freeze(['env', 'workspaceDir', 'languageCode']);

// The members of the request whose command-line flag requires a value (scripts/build-model-app.js validateFlags needValue: --env,
// --workspace, --language-code, --acknowledge-quarantined-configuration): the command refuses an empty or blank one ("--<flag> requires
// a value") before it does anything, so a request that gives one explicitly is refused at admission too. Left out keeps its meaning.
const NEEDS_VALUE = Object.freeze(['env', 'workspaceDir', 'languageCode', 'acknowledgeQuarantined']);

// The lease is the operation's, not the apply run's: runApplyCommand is handed the lease the operation holds, as the command line
// hands it the one it took.
const BUILD_CALLS = Object.freeze({ files: Object.freeze([...APPLY_PORTS.files, 'appLease']), environment: APPLY_PORTS.environment });

module.exports = {
  id: 'app.build',
  summary: 'Build an App Spec into an environment (apply): create or update what app.plan lists.',
  mutates: true,
  // The apply reads the app folder (page sources, web resource content) and keeps its journal, baseline and snapshot in the workspace.
  capabilities: ['files', 'environment'],
  conditionalCapabilities: [],
  features: 'spec',
  calls: BUILD_CALLS,
  // An apply sends to the environment, so its run's tokens go to the environment's port (bindings.js usesTokens), as app.plan's do.
  tokens: 'environment',
  services: [],
  conditionalServices: [],
  // A refusal of the lease, before the apply runs, is answered as the run's failure with nothing changed (below).
  uses: ['failure', 'safe'],
  // The changed-only fast path is decided by the profile beside the operation itself, as app.plan's is (contract/request-policy.js
  // OPERATION_VARIANTS): it reads the snapshot the workspace keeps, which a sandboxed engine does not have.
  variants: [{ id: 'app.build.changedOnly', when: 'changedOnly is true', applies: (input) => input.changedOnly === true }],
  input: {
    type: 'object',
    required: ['spec', 'env', 'workspaceDir', 'options'],
    properties: {
      spec: { type: 'any', description: 'the App Spec, migrated to schemaVersion 2' },
      env: { type: 'string', description: 'the environment URL the build applies to' },
      workspaceDir: { type: 'string', description: 'the app workspace (journal, baseline, snapshot and lease are kept in it)' },
      languageCode: { type: 'any', description: 'an explicit authoring language (LCID), when given' },
      changedOnly: { type: 'boolean', description: 'apply through the changed-only fast path' },
      acknowledgeQuarantined: { type: 'string', description: 'the --acknowledge-quarantined-configuration value: the quarantine ids the maker accepts, as given' },
      options: { type: 'object', description: 'the build options of an apply (phases, approvals \u2026), a closed list; apply is true' },
    },
  },
  admitTokens: ADMIT_TOKENS,
  admit(input) {
    const findings = [];
    // The spec is read for its app's name before the lease is taken (appUniqueName names the lease), so a spec that is not an App Spec
    // object with an app and a solution is refused here, with nothing done, rather than throwing out of that read.
    const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!isMap(input.spec)) findings.push({ code: 'not-an-object', path: ['spec'], problem: 'spec must be an App Spec object' });
    else {
      for (const part of ['app', 'solution']) {
        if (input.spec[part] === undefined) findings.push({ code: 'required', path: ['spec', part], problem: `spec.${part} is required` });
        else if (!isMap(input.spec[part])) findings.push({ code: 'not-an-object', path: ['spec', part], problem: `spec.${part} must be an object` });
      }
    }
    for (const [name, value] of Object.entries(input.options)) {
      const option = Object.prototype.hasOwnProperty.call(BUILD_OPTIONS, name) ? BUILD_OPTIONS[name] : null;
      if (!option) findings.push({ code: 'unknown-property', path: ['options', name], problem: `options.${name} is not a build option` });
      else if (Object.prototype.hasOwnProperty.call(PLAN_ONLY, name)) findings.push({ code: 'not-applicable', path: ['options', name], problem: PLAN_ONLY[name] });
      else if (!option.check(value)) {
        findings.push(name === 'apply'
          ? { code: 'not-in-enum', path: ['options', 'apply'], problem: 'app.build always applies: options.apply must be true (a dry run is app.plan)' }
          : { code: 'wrong-type', path: ['options', name], problem: `options.${name} has the wrong type` });
      }
    }
    // The 'structural' profile reads a spec to tear it down or preview it, and lets through findings a build must refuse
    // (scripts/build-model-app.js validateForBuild), so an apply refuses it as the command line does; 'plan' and 'deploy' are admitted.
    if (input.options.profile === 'structural') {
      findings.push({ code: 'not-in-enum', path: ['options', 'profile'], problem: "app.build cannot validate under the 'structural' profile, which lets through findings a build must refuse: use 'plan' or 'deploy'" });
    }
    if (!Object.prototype.hasOwnProperty.call(input.options, 'apply')) {
      findings.push({ code: 'missing-property', path: ['options', 'apply'], problem: 'app.build always applies: options.apply must be true (a dry run is app.plan)' });
    }
    // The request's own env, workspaceDir and languageCode are the apply's (TOP_LEVEL, below): the lease, the sign-in check and the
    // language resolution read them there, and run() hands them to the apply's options. The options may repeat one (the command line's
    // options carry all three), but only with the same value: an apply whose lease guards one workspace while its body writes another,
    // or whose language is resolved from one value while its labels name another, is refused here, before the lease and before any port.
    for (const name of TOP_LEVEL) {
      if (Object.prototype.hasOwnProperty.call(input.options, name) && input.options[name] !== input[name]) {
        findings.push({ code: 'not-in-enum', path: ['options', name], problem: `options.${name} must be the request's own ${name} (or left out): the apply runs with the request's` });
      }
    }
    for (const name of NEEDS_VALUE) {
      if (typeof input[name] === 'string' && !input[name].trim()) {
        findings.push({ code: 'required', path: [name], problem: `${name} requires a value, as its command-line flag does: give one, or leave it out` });
      }
    }
    // The command line reads the files a spec names from the spec's own folder (--spec's directory). A request carries the spec as an
    // object, with no folder, so one that names such files must say where they are (options.appDir): left to the working folder, an apply
    // would find them missing only in its pages or web-resources phase, after it had already changed the environment.
    if (input.options.appDir === undefined && isMap(input.spec) && appSourcePaths(input.spec).length) {
      findings.push({ code: 'required', path: ['options', 'appDir'], problem: 'options.appDir is required: the spec names page or web resource source files, which are read from it' });
    }
    // Every grant approval is matched to a grant this spec declares before the lease is taken, as the command line's --authorize is.
    findings.push(...grantTokenFindings(input.spec, input.options.authorizedRoleGrants));
    return findings;
  },
  // The answer of an apply: whether it applied and whether its verify passed, and - under safe diagnostics - only how many errors,
  // warnings and missing artifacts it had, and whether it carried a refusal or a changed-only decision. Everything else an apply answers
  // (what it created and skipped, its halts, the environment's messages) is the build's own text and environment data, emitted under
  // full diagnostics only.
  result: R.object({
    ok: R.boolean,
    payload: R.object({
      ok: R.boolean,
      errors: R.counted,
      warnings: R.counted,
      error: R.presence,
      verify: R.object({ ok: R.boolean, present: R.count, total: R.count, missing: R.counted, unableToRun: R.boolean }),
      changedOnly: R.presence,
    }),
  }),
  async run({ input, ports, copy, tokens, failure, CODES, safe }) {
    const { env, workspaceDir, languageCode, changedOnly, acknowledgeQuarantined } = input;
    const spec = copy(input.spec);
    const given = copy(input.options);
    const opts = {};
    for (const [name, value] of Object.entries(given)) opts[name] = BUILD_OPTIONS[name].rebuild ? BUILD_OPTIONS[name].rebuild(value) : value;
    opts.apply = true;
    // The request's own values, before any work: the apply body, its writers and the lease's workspace reader take the environment,
    // the workspace and the explicit language from the options (as the command line hands them, both places), so an option a caller
    // left out would otherwise send the body to the working folder's workspace while the lease guards the request's.
    for (const name of TOP_LEVEL) if (input[name] !== undefined) opts[name] = input[name];
    // The phases the command line runs when none are selected (its stagePhasesOrResolve with no selector), not their absence: the journal
    // and the status file record the list a run was given, so an apply without one would write other bytes than the command's.
    if (opts.phases === undefined || opts.phases === null) opts.phases = stagePhasesOrResolve({});
    // Each method of a port is reached by its own call (the engine pinned each once, at admission), with the caller's arguments.
    const files = {
      report: (...args) => ports.files.report(...args),
      acknowledgeQuarantines: (...args) => ports.files.acknowledgeQuarantines(...args),
      assertConfigurationCreatesClear: (...args) => ports.files.assertConfigurationCreatesClear(...args),
      assertLegacyConfigurationCopiesClean: (...args) => ports.files.assertLegacyConfigurationCopiesClean(...args),
      resolvePath: (...args) => ports.files.resolvePath(...args),
      confinedReader: (...args) => ports.files.confinedReader(...args),
      openJournal: (...args) => ports.files.openJournal(...args),
      readBaseline: (...args) => ports.files.readBaseline(...args),
      baselineForBuild: (...args) => ports.files.baselineForBuild(...args),
      invalidateSnapshot: (...args) => ports.files.invalidateSnapshot(...args),
      persistAppliedBaseline: (...args) => ports.files.persistAppliedBaseline(...args),
      protectedConfigurationFull: (...args) => ports.files.protectedConfigurationFull(...args),
    };
    const environment = {
      openEntry: (...args) => ports.environment.openEntry(...args),
      transport: (...args) => ports.environment.transport(...args),
      dataverseRequest: (...args) => ports.environment.dataverseRequest(...args),
      readProvisionedLanguages: (...args) => ports.environment.readProvisionedLanguages(...args),
      readOrgLanguageCode: (...args) => ports.environment.readOrgLanguageCode(...args),
      preflightAuth: (...args) => ports.environment.preflightAuth(...args),
      resolveAuthoringLanguage: (...args) => ports.environment.resolveAuthoringLanguage(...args),
      probeWorkspaceBinding: (...args) => ports.environment.probeWorkspaceBinding(...args),
      dataverseOrigin: (...args) => ports.environment.dataverseOrigin(...args),
      appUniqueName: (...args) => ports.environment.appUniqueName(...args),
      gates: (...args) => ports.environment.gates(...args),
      make: (...args) => ports.environment.make(...args),
      makeGenpageSdk: (...args) => ports.environment.makeGenpageSdk(...args),
      verifySpec: (...args) => ports.environment.verifySpec(...args),
      inlineVerifyReader: (...args) => ports.environment.inlineVerifyReader(...args),
      engineBuildDeps: (...args) => ports.environment.engineBuildDeps(...args),
      validateForBuild: (...args) => ports.environment.validateForBuild(...args),
      runChangedOnlyApply: (...args) => ports.environment.runChangedOnlyApply(...args),
      resolveLiveIdentity: (...args) => ports.environment.resolveLiveIdentity(...args),
      buildModelApp: (...args) => ports.environment.buildModelApp(...args),
      discoverOpDiffState: (...args) => ports.environment.discoverOpDiffState(...args),
    };
    // The lease's own warnings (a stale lock taken over, a release that failed) are the run's report lines, as the command line hands
    // its lease a writer to stderr.
    const warn = (m) => files.report(() => `\u26a0 ${m}\n`);
    // A refusal of the lease itself - the workspace checks the command line makes before its lease (a link at the workspace's name or at
    // its journal's), or the app's lease held by another run - comes before the apply reads, signs in, sends or writes anything: it is
    // answered so (outcome 'nothing'), in the refusal's own words and with it as the cause, as page.upload answers its lease's refusal. A
    // throw once the apply has started is the dispatcher's, as before: whether it changed anything is not known. Under safe diagnostics the
    // refusal's text (it may name the workspace's path) and the thrown value are not handed back, as the dispatcher's own safe answer names
    // only the operation.
    let entered = false;
    // The brand of this call's grant-admission refusal (engine/build/grant-admission.js): an object only this call holds, so an answer
    // is taken for that refusal by identity, never by its code or words.
    const admissionBrand = Object.freeze({});
    let transientBeforeAdmission = false;
    try {
      const answer = await ports.files.appLease({ workspaceDir, appUniqueName: appUniqueName(spec), warn }, (buildLease, leaseEffects) => {
        entered = true;
        transientBeforeAdmission = !!leaseEffects && leaseEffects.transientBeforeAdmission === true;
        return runApplyCommand(
          { env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts: { ...opts, buildLease }, admissionBrand },
          // The run's tokens, when the host gave the engine a token source, sign every request of the apply, as app.plan's do: a host
          // serving several callers signs each one's build as that caller, never as whoever the machine's own sign-in names.
          { files, environment, ...(tokens ? { tokens } : {}) },
        );
      });
      // A refused grant admission sent reads only and came before the workspace was opened. It is answered as having changed nothing
      // only when the host's lease says its own effects before that point (the workspace folder, the lease file) are transient (it
      // hands that beside the lease: host/build-apply-node.js); any other host's are not known, so it is answered 'unknown'.
      if (answer && answer.admission && answer.admission.brand === admissionBrand) {
        const outcome = transientBeforeAdmission ? 'nothing' : 'unknown';
        return failure(CODES.OPERATION_FAILED, answer.admission.message, { outcome, details: { outcome: answer.payload } });
      }
      return answer;
    } catch (e) {
      if (entered) throw e;
      if (safe) return failure(CODES.OPERATION_FAILED, 'operation \'app.build\' failed; it changed nothing', { outcome: 'nothing' });
      return failure(CODES.OPERATION_FAILED, String((e && e.message) || e), { outcome: 'nothing', cause: e });
    }
  },
  BUILD_OPTIONS,
};
