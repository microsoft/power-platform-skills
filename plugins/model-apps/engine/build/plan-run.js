'use strict';
// The dry run of the build command (no --apply), as the `app.plan` operation runs it (engine/operations/app-plan.js) and as the command
// line's own runBuildCommand hands a plan to it (scripts/build-model-app.js): the configuration create receipt and the legacy copies read
// as warnings, the plan host made, the diff since the last apply, the spec validated, the plan body run (./plan-body.js) and the
// construction settled. Answers { ok, payload } exactly as runBuildCommand answered a dry run: `ok` only when the plan and a verify it
// carries succeeded, the payload the plan's result with the receipt's note beside it.
//
// Pure: what it reads of the machine is its ports, all on `files` (engine/contract/app-plan-ports.js), each read once here. The rest is
// handed in by the caller: `validate(spec, { profile })`, the App Spec validation the caller's host binds, and `url`, the parser a
// publish the customization lock refused is read with ({ parse(text) → URL facts | null }).

const { takePorts } = require('../support/required-ports.js');
const { PLAN_PORTS } = require('../contract/app-plan-ports.js');
const { makeThrottleBudget } = require('../transport/throttle-budget.js');
const { diffPhases, summarizeDiff } = require('../contract/phase-diff.js');
const { settleNet } = require('./root-settle.js');
const { planBody } = require('./plan-body.js');

// A plan never retries (its retry allowance is 0: app-plan.js PLAN_OPTIONS has no maxRetries), so it never waits, reads the clock or
// draws a backoff. The body still takes all three, and a table settlement checks its wait is a function before it looks at its list.
const NEVER = (what) => () => { throw new Error(`a plan never ${what}`); };
const NO_WAITS = Object.freeze({ sleep: NEVER('waits'), now: NEVER('reads the clock'), random: NEVER('draws a backoff') });

/**
 * @param {{ env: string, spec: object, languageCode?: unknown, changedOnly?: boolean, workspaceDir: string, acknowledgeQuarantined?: string,
 *   opts: object, getToken?: Function }} input `opts` the build options of a dry run, owned by this call (it sets `preResolvedLanguageCode`
 *   and `configurationQuarantineAcknowledgment` on it, as runBuildCommand did); `getToken` the old dispatcher path's token source
 * @param {{ files: object, validate: Function, url: { parse: Function }, tokens?: object }} host `files` the plan's files port (PLAN_PORTS)
 * @returns {Promise<{ ok: boolean, payload: object }>}
 */
async function runPlanCommand(input, { files: given, validate, url, tokens }) {
  const { files } = takePorts('runPlanCommand', { files: given }, PLAN_PORTS);
  const { env, spec, changedOnly, workspaceDir, acknowledgeQuarantined, opts } = input;
  const report = (text) => files.report(text);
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
    report(`⚠ ${err.message} An --apply of this App Spec stops here until the receipt is resolved.\n`);
  }
  // #807: environment-variable and connection-reference copies an earlier plugin version left in the workspace: an apply stops on
  // one that is not proven clean; a dry run warns.
  try {
    await files.assertLegacyConfigurationCopiesClean(workspaceDir);
  } catch (err) {
    report(`⚠ ${err && err.message ? err.message : String(err)} An --apply of this App Spec stops here until the files are dealt with.\n`);
  }
  // The diff below hashes page and web resource sources the way the build resolves them: from the app folder, confined to it.
  const readContent = files.contentReaderFor(opts.appDir);
  // The run's budget for waiting out a throttled service, made before anything that sends; a long wait is told on stderr.
  const throttle = makeThrottleBudget({ warn: (m) => report(`⚠ ${m}\n`) });
  const { built, transport, provisionedLanguages } = await files.makePlanHost(
    { env, spec, workspaceDir, throttle, previewPush: opts.previewPush === true, ...(input.getToken ? { getToken: input.getToken } : {}) },
    tokens ? { tokens } : undefined,
  );
  // From here the construction is made: whatever throws below reaches `net`, which settles it once (a plan's settles as it is).
  const net = settleNet(built, { report });
  const { publicationBarrier: rootBarrier, sendObserver, workflowEffectGate, managedCreateGate } = built;
  const { sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient } = built.made;
  if (folderNote) report(`⚠ ${folderNote}\n`);
  let r;
  try {
    // #3 (track the diff): when an earlier apply left a snapshot, say which phases changed since. Advisory only, never fatal; the
    // current spec is annotated with its sources' hashes so a source edit that left the spec as it was still reads as a change.
    try {
      const prior = files.readLastApplied(workspaceDir);
      if (prior !== undefined) report(`\n▸ ${summarizeDiff(diffPhases(files.annotateContentHashes(spec, readContent), prior))}\n`);
    } catch { /* advisory only — never block a dry-run */ }
    const v = validate(spec, { profile: opts.profile || 'deploy' });
    if (!v.ok) {
      r = { ok: false, errors: v.errors };
    } else {
      const fileErrors = files.appSourceFileErrors(spec, opts.appDir);
      if (fileErrors.length) {
        r = { ok: false, errors: fileErrors };
      } else {
        const deps = {
          log: (m) => report(m + '\n'),
          warn: (m) => report(`⚠ ${m}\n`),
          sdk, provisionSdk, journal: null, throttle, sendObserver, latchBindingGroups: built.latchBindingGroups, runBuild: built.runBuild,
          // The plan host roots nothing, so the run makes its own barrier, read only on a halt.
          publicationBarrier: rootBarrier || files.publicationBarrier(),
          ...(commandStateClient ? { commandStateClient } : {}),
          ...(workflowEffectGate ? { workflowEffectGate } : {}),
          ...(managedCreateGate ? { managedCreateGate } : {}), ...(changedOnly && !managedCreateGate ? { changedOnlyPlan: true } : {}),
          ...(previewHttpClient ? { previewHttpClient } : {}),
          provisionedLanguages,
          transport,
          ...NO_WAITS,
          url,
        };
        r = await planBody(spec, opts, deps, v);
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

module.exports = { runPlanCommand };
