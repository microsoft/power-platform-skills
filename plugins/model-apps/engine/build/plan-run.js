'use strict';
// The dry run of the build command (no --apply), as the `app.plan` operation runs it (engine/operations/app-plan.js) and as the command
// line's own runBuildCommand hands a plan to it (scripts/build-model-app.js): the configuration create receipt and the legacy copies read
// as warnings, the plan host made, the diff since the last apply, the spec validated, the plan body run (./plan-body.js) and the
// construction settled. Answers { ok, payload } exactly as runBuildCommand answered a dry run: `ok` only when the plan and a verify it
// carries succeeded, the payload the plan's result with the receipt's note beside it.
//
// Pure: what it reads of the machine is its ports, all on `files` (engine/contract/app-plan-ports.js), each read once here. The rest is
// handed in by the caller: `validate(spec, { profile })`, the App Spec validation the caller's host binds, `url`, the parser a
// publish the customization lock refused is read with ({ parse(text) -> URL facts | null }), and `waits`, the wait, clock and draw of
// a retry's backoff (only a caller that set `opts.maxRetries` reaches them: the operation's options carry none).
//
// The order of what it does is the command line's before the dry run became the engine's, step for step: the plan host started (its
// engine entry and socket made), the receipt guard, the legacy copies, the baseline's path, the content reader, the environment's
// origin, the host made, then - inside the boundary that settles the construction and cleans it up - the diff, the validation, the
// source check and the body, which draws the run's id. Before all of it, a spec with no solution or no app gets the validation's refusal.

const { takePorts } = require('../support/required-ports.js');
const { PLAN_PORTS } = require('../contract/app-plan-ports.js');
const { makeThrottleBudget } = require('../transport/throttle-budget.js');
const { diffPhases, summarizeDiff } = require('../contract/phase-diff.js');
const { dataverseOrigin } = require('../contract/dataverse-origin.js');
const { missingAppParts } = require('../contract/app-unique-name.js');
const { settleNet } = require('./root-settle.js');
const { planBody } = require('./plan-body.js');
const { buildValidationOptions } = require('../support/stages.js');

// The operation's plan never retries (its retry allowance is 0: app-plan.js PLAN_OPTIONS has no maxRetries), so it never waits, reads
// the clock or draws a backoff. The body still takes all three, and a table settlement checks its wait is a function before it looks
// at its list.
const NEVER = (what) => () => { throw new Error(`a plan never ${what}`); };
const NO_WAITS = Object.freeze({ sleep: NEVER('waits'), clock: () => NEVER('reads the clock'), random: NEVER('draws a backoff') });

/**
 * @param {{ env: string, spec: object, languageCode?: unknown, changedOnly?: boolean, workspaceDir: string, acknowledgeQuarantined?: string,
 *   opts: object, getToken?: Function }} input `opts` the build options of a dry run, owned by this call (it sets `preResolvedLanguageCode`
 *   and `configurationQuarantineAcknowledgment` on it, as runBuildCommand did); `getToken` the old dispatcher path's token source, read
 *   as the plan host is made. Each member is read once, `getToken` excepted (read twice when given, as the command line read it).
 * @param {{ files: object, validate: Function, url: { parse: Function }, tokens?: object,
 *   waits?: { sleep: Function, clock: Function, random: Function } }} host `files` the plan's files port (PLAN_PORTS); `waits.clock()`
 *   answers the clock function itself, taken once where the body resolves its dependencies and then called bare
 * @returns {Promise<{ ok: boolean, payload: object }>}
 */
async function runPlanCommand(input, { files: given, validate, url, tokens, waits = NO_WAITS }) {
  const { files } = takePorts('runPlanCommand', { files: given }, PLAN_PORTS);
  const { env, spec, changedOnly, workspaceDir, acknowledgeQuarantined, opts } = input;
  // The receipt guard below names the app, and an app without its solution or its name cannot be named: said here as the validation says
  // it, naming every missing part, before anything of the workspace or the environment is looked at.
  if (missingAppParts(spec).length) return { ok: false, payload: { ok: false, errors: validate(spec, buildValidationOptions(opts)).errors } };
  const report = (text) => files.report(text);
  const planHost = files.openPlanHost(env, tokens ? { tokens } : undefined);
  // A dry run resolves no authoring language: it writes nothing, and the read is a round trip a plan does not need.
  opts.preResolvedLanguageCode = undefined;
  // #807: the configuration create receipt, read before the host is made. An apply stops on what it finds; a dry run sends no write,
  // so the finding is a warning and a `configurationCreate` note on its result. Any other failure (a malformed acknowledgment) stops it.
  let configurationCreateNote = null;
  try {
    if (acknowledgeQuarantined !== undefined) opts.configurationQuarantineAcknowledgment = files.acknowledgeQuarantines(workspaceDir, acknowledgeQuarantined);
    files.assertConfigurationCreatesClear(workspaceDir, { spec, env, languageCode: undefined, phases: opts.phases, quarantineAcknowledgment: opts.configurationQuarantineAcknowledgment });
  } catch (err) {
    if (!err || typeof err.code !== 'string' || !err.code.startsWith('configuration-create-')) throw err;
    configurationCreateNote = { code: err.code, ...(err.unitId ? { unitId: err.unitId } : {}), ...(err.nextStep ? { nextStep: err.nextStep } : {}) };
    report(`\u26a0 ${err.message} An --apply of this App Spec stops here until the receipt is resolved.\n`);
  }
  // #807: environment-variable and connection-reference copies an earlier plugin version left in the workspace: an apply stops on
  // one that is not proven clean; a dry run warns.
  try {
    await files.assertLegacyConfigurationCopiesClean(workspaceDir);
  } catch (err) {
    report(`\u26a0 ${err && err.message ? err.message : String(err)} An --apply of this App Spec stops here until the files are dealt with.\n`);
  }
  // Where the baseline an earlier apply left is: named here, outside the diff's advisory catch, so a workspace it cannot name fails
  // the plan before the host is made.
  const readLastApplied = files.lastApplied(workspaceDir);
  // The diff below hashes page and web resource sources the way the build resolves them: from the app folder, confined to it.
  const readContent = files.contentReaderFor(opts.appDir);
  // The environment an apply keeps its baseline under: a plan keeps none, but reads it where a build does, so an address that names no
  // environment fails here, before the host is made, with the build's own error.
  dataverseOrigin(env);
  // The run's budget for waiting out a throttled service, made before anything that sends; a long wait is told on stderr.
  const throttle = makeThrottleBudget({ warn: (m) => report(`\u26a0 ${m}\n`) });
  const { built, transport, provisionedLanguages } = await planHost.make({
    spec, workspaceDir, throttle, previewPush: opts.previewPush === true, ...(input.getToken ? { getToken: input.getToken } : {}),
  });
  // From here the construction is made: whatever throws below reaches `net`, which settles it once (a plan's settles as it is).
  const net = settleNet(built, { report });
  const { publicationBarrier: rootBarrier, sendObserver, workflowEffectGate, managedCreateGate, createNotConfirmed } = built;
  const { sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient } = built.made;
  if (folderNote) report(`\u26a0 ${folderNote}\n`);
  let r;
  try {
    // #3 (track the diff): when an earlier apply left a snapshot, say which phases changed since. Advisory only, never fatal; the
    // current spec is annotated with its sources' hashes so a source edit that left the spec as it was still reads as a change.
    try {
      const prior = readLastApplied();
      if (prior !== undefined) report(`\n\u25b8 ${summarizeDiff(diffPhases(files.annotateContentHashes(spec, readContent), prior))}\n`);
    } catch { /* advisory only - never block a dry-run */ }
    const v = validate(spec, buildValidationOptions(opts));
    if (!v.ok) {
      r = { ok: false, errors: v.errors };
    } else {
      const fileErrors = files.appSourceFileErrors(spec, opts.appDir);
      if (fileErrors.length) {
        r = { ok: false, errors: fileErrors };
      } else {
        const deps = {
          log: (m) => report(m + '\n'),
          warn: (m) => report(`\u26a0 ${m}\n`),
          sdk, provisionSdk, journal: null, throttle, publicationBarrier: rootBarrier, sendObserver, latchBindingGroups: built.latchBindingGroups, runBuild: built.runBuild,
          ...(commandStateClient ? { commandStateClient } : {}),
          ...(workflowEffectGate ? { workflowEffectGate } : {}),
          ...(managedCreateGate ? { managedCreateGate } : {}), ...(changedOnly && !managedCreateGate ? { changedOnlyPlan: true } : {}),
          ...(previewHttpClient ? { previewHttpClient } : {}), ...(createNotConfirmed ? { createNotConfirmed } : {}),
          provisionedLanguages,
          transport,
        };
        // What the body takes from this machine where `deps` has none (plan-body.js): the plan host roots nothing, so the run makes
        // its own create port, connection reader and barrier, each at the point a build makes it.
        r = await planBody(spec, opts, deps, v, {
          ...waits, url,
          runId: () => files.runId(), creates: () => files.creates(), connections: (e) => files.connections(e), publicationBarrier: () => files.publicationBarrier(),
        });
      }
    }
    r = await net.ok(r); // a plan's r comes back as it is
  } catch (error) {
    throw await net.thrown(error);
  } finally {
    cleanup();
  }
  const ok = r.ok && (!r.verify || r.verify.ok);
  return { ok, payload: configurationCreateNote && r && typeof r === 'object' ? { ...r, configurationCreate: configurationCreateNote } : r };
}

// The grant:role: approval check the plan and build operations make of the tokens they are handed (operations/shared/plan-options.js
// grantTokenFindings, which only calls this when there are tokens). The approval-key module is required here, when the check is first
// made, and not at the top of this file or of the shared option list: the operation catalogue loads both with the operation, so a
// require in either would put the module in every plan's start-up - also a plan that declares no grant and is handed no token. A
// load that throws reaches the caller, which refuses the tokens (fail closed).
const checkGrantTokens = (spec, tokens) => require('../features/security/grant-approval.js').checkGrantTokens(spec, tokens);

module.exports = { runPlanCommand, checkGrantTokens };
