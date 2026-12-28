'use strict';
// The build entry's rules (scripts/build-model-app.js), pure: which effect gates an apply needs, the validation profile a build
// runs, the language flag's reading, the changed-only snapshot guard, when an apply records its baseline, what an apply's result
// says to skill_completed telemetry, and what the command line prints for a failure. The Node entry re-exports each by identity.
//
// completionFor, haltDisplay and assertSnapshotInvalidated take nothing but their arguments. The rest are made over a host
// (createApplyRules); the text below is the entry's as it was, kept at its indent inside the factory. Each takes the members it
// calls first, before it reads its arguments (portsOnUse): protectedConfigurationInPlay(spec, options) and openerPorts (the writer
// ports a binding-group opener reads), validateAppSpec(spec, options), normalizeLanguageCode(value) and writeBaseline(workspaceDir,
// spec, options), each the Node entry's own binding.

const { portsOnUse, HELD } = require('../support/required-ports.js');
const { PHASES } = require('../support/stages.js');
const { declaredFeatureOn } = require('../contract/declared-features.js');
const { captionSharingNoteOf } = require('../managed/form-caption-sharing.js');

const HOST = Object.freeze({ protectedConfigurationInPlay: null, openerPorts: HELD, validateAppSpec: null, normalizeLanguageCode: null, writeBaseline: null });

// The baseline's context, read as persistAppliedBaseline's parameter list read it: the same members in the same order, and the same
// TypeError for a context that is not an object.
const contextOf = ({ spec, opts, workspaceDir, appDirAbs, baselineIdentity }) => ({ spec, opts, workspaceDir, appDirAbs, baselineIdentity });

function createApplyRules(host) {
const take = portsOnUse('createApplyRules', host, HOST);

// Whether this invocation's build needs the workflow effect gate (a rule or a business process flow is declared) and the managed-create
// gate (protected configuration is in play on an apply). The engine host is told them (engineInput).
const gatePredicates = (input) => {
  const { protectedConfigurationInPlay, openerPorts } = take('protectedConfigurationInPlay', 'openerPorts');
  return gatesOf(input, protectedConfigurationInPlay, openerPorts);
};
const gatesOf = ({ spec, env, workspaceDir, opts }, protectedConfigurationInPlay, openerPorts) => Object.freeze({
  workflow: () => declaredFeatureOn('rules') || declaredFeatureOn('bpf'),
  managed: () => opts.apply && protectedConfigurationInPlay(spec, { apply: true, env, workspaceDir, appDir: opts.appDir, ports: openerPorts }),
});

// The validation every build runs on load, with the profile its caller asked for. An APPLY never validates under the structural profile: that profile
// is for reading a spec (teardown, preview), and it takes the findings an earlier release accepted - an unknown key on a view, which the build drops -
// as warnings, so a build under it would write the view without that part. The same gate runs before a --changed-only apply may report a success
// without building (see main), so a spec a build refuses is never certified by a no-op.
function validateForBuild(spec, opts) {
  const { validateAppSpec } = take('validateAppSpec');
  if (opts.apply && opts.profile === 'structural') {
    return { ok: false, errors: ["a build that applies cannot validate under the 'structural' profile, which reads a spec to tear it down or preview it and lets findings through that a build must refuse: use 'plan' or 'deploy'"] };
  }
  return validateAppSpec(spec, { profile: opts.profile || 'deploy' });
}

function parseLanguageCode(value) {
  const { normalizeLanguageCode } = take('normalizeLanguageCode');
  if (value === undefined) return undefined;
  // Shares app-spec's normalizer so the CLI flag, the App Spec field and the resolver can never
  // disagree about which LCIDs are valid.
  const lc = normalizeLanguageCode(value);
  if (lc === null) {
    throw new Error(`--language-code / --languageCode must be digits only, a positive integer LCID up to 65535 (got '${value}')`);
  }
  return lc;
}

// #3: after a clean apply, persist the applied spec so the NEXT dry-run can diff against it and show
// what changed. Only on a real, successful, FULL apply, OR a changed-only fast apply (whose deployed
// state matches the spec: unchanged artifacts persist idempotently and the changed pages were just
// re-uploaded). A partial --stage data apply is NOT the whole desired state, so it must not overwrite
// the snapshot. Gated on EFFECTIVE success (verify passed) - a build that applied but whose auto-verify
// found a silent partial must NOT record its spec as the deployed baseline. Best-effort:
// returns whether the baseline was written, and never throws.
//
// The spec is persisted ANNOTATED with on-disk content hashes (#2) so the next dry-run's diff can
// detect a .tsx / contentPath byte edit, not just a spec-JSON change. It records the content that was
// actually deployed by THIS apply, stamped with the environment and app it was deployed to, and the
// dashboard/page ids this apply resolved there (AB#6726727: the sitemap baseline lines entries up by
// them, and a spec downloaded elsewhere carries another environment's). A page's hash is the one of the
// source the pages phase read and sent (`created.pageSourceShas`), not of the file as it is when the build
// ends: a page saved while the build ran must read as changed next time, and the build's Griffel check
// judges a page against this record (deployed-baseline.js annotateForBaseline). `write` is a test seam.
function persistAppliedBaseline(r, context, ...rest) {
  const { writeBaseline } = take('writeBaseline');
  const { spec, opts, workspaceDir, appDirAbs, baselineIdentity } = contextOf(context);
  const write = rest[0] === undefined ? writeBaseline : rest[0];
  const fullPhaseApply = (opts.phases || PHASES).length === PHASES.length;
  const changedOnlyApplied = !!(r && r.changedOnly && (r.changedOnly.decision === 'fast' || r.changedOnly.decision === 'full'));
  const effectiveSuccess = !!(r && r.ok && (!r.verify || r.verify.ok));
  if (!(effectiveSuccess && opts.apply && !r.dryRun && (fullPhaseApply || changedOnlyApplied))) return false;
  try {
    // A changed-only run that found nothing to apply (`noop`, with no `created`) sent nothing, so it has no source to record: every page keeps the record it had.
    const created = r.created || (r.noop === true ? { pageSourceShas: {} } : r.created);
    write(workspaceDir, spec, { appDir: appDirAbs, ...baselineIdentity, created, previous: opts.baselineSpec });
    return true;
  } catch {
    return false;
  }
}

return Object.freeze({ gatePredicates, validateForBuild, parseLanguageCode, persistAppliedBaseline });
}

// Refuse to mutate unless the changed-only snapshot was demonstrably invalidated (#587 item 3).
//
// Extracted from main() so it can be tested by BEHAVIOUR. The first version of this guard was
// covered only by a source-level test, which proved worthless: both
// `if (false && ...)` and a catch that manufactures `{ ok: true }` passed the whole file. A guard
// whose test survives its own removal is not a guard.
//
// Throws on anything that is not a definite success - `{ ok: false }`, a thrown error, and a
// missing/malformed return alike. A MISSING snapshot is not one of those: invalidateSnapshot
// reports `{ ok: true, reason: 'no snapshot to invalidate' }`, so an ordinary first build is
// unaffected. Halting costs a retry; continuing costs a silently incomplete deployment.
//
// `fence` (optional) is handed to the store as is: `{ expectedGeneration }`, `{ expectAbsent: true }` or `{ expectObserved }` invalidates
// only the snapshot state the caller observed (a protected changed-only apply of a spec that grants, engine/build/apply-run.js). Without it
// the call is unchanged.
// It is a rest parameter so the export's arity, which the apply pins record, stays two.
function assertSnapshotInvalidated(store, workspaceDir, ...fenced) {
  const fence = fenced[0];
  let inv;
  try {
    inv = fence === undefined ? store.invalidateSnapshot(workspaceDir) : store.invalidateSnapshot(workspaceDir, fence);
  } catch (e) {
    inv = { ok: false, reason: e && e.message ? e.message : String(e) };
  }
  if (!inv || inv.ok !== true) {
    throw new Error(
      `refusing to apply: the changed-only snapshot in ${workspaceDir} could not be invalidated `
      + `(${(inv && inv.reason) || 'unknown reason'}). A later --changed-only run would trust it and `
      + 'skip work this apply is about to make necessary. Retry once any concurrent run has finished, '
      + 'or delete the snapshot to re-baseline.'
    );
  }
  return inv;
}

// What an apply's result says, in the closed vocabulary of lib/telemetry/skill-completed.js - never its messages.
//   ok                                   -> success
//   thrown build-locked/pages-locked     -> locked          (another build holds the app; nothing was sent)
//   thrown BuildHalt with a phase        -> halted, haltPhase
//   { ok: false, error }                 -> auth            (the identity preflight refused; runBuildCommand)
//   { ok: true, verify.ok: false }       -> verify-failed   (applied, but the auto-verify found it incomplete)
//   { ok: false, errors } after a step failed -> deploy-failed; before any step -> halted at preflight (spec checks, approvals)
function completionFor(run, { ok, payload, error }) {
  const steps = run.tally.snapshot();
  const stepErrors = Object.values(steps).some((row) => row.error > 0);
  const eventInfo = {
    operation: 'app-build',
    scope: run.changedOnly ? 'changed-only' : run.staged ? 'staged' : 'full',
    publish: !!run.opts.publish,
    steps,
  };
  const verify = payload && payload.verify;
  if (verify) eventInfo.verify = verify.ok ? 'passed' : 'failed';
  else if (payload && !error) eventInfo.verify = 'not-run';
  if (ok) return { outcome: 'success', eventInfo };
  if (error) {
    const code = error && error.code;
    if (code === 'build-locked' || code === 'pages-locked' || code === 'build-lease-invalid' || code === 'workspace-busy') return { outcome: 'failure', errorClass: 'locked', eventInfo };
    const phase = error && typeof error.phase === 'string' ? error.phase : undefined;
    return phase
      ? { outcome: 'failure', errorClass: 'halted', eventInfo: { ...eventInfo, haltPhase: phase } }
      : { outcome: 'failure', errorClass: 'unexpected', eventInfo };
  }
  if (payload && payload.ok && verify && !verify.ok) return { outcome: 'failure', errorClass: 'verify-failed', eventInfo };
  if (payload && typeof payload.error === 'string' && !Array.isArray(payload.errors)) return { outcome: 'failure', errorClass: 'auth', eventInfo: { ...eventInfo, haltPhase: 'preflight' } };
  if (stepErrors) return { outcome: 'failure', errorClass: 'deploy-failed', eventInfo };
  return { outcome: 'failure', errorClass: 'halted', eventInfo: { ...eventInfo, haltPhase: 'preflight' } };
}

// What the CLI prints for a failure: the error's message and then, for a halt that carries one, the display-only caption-sharing note
// (engine/managed/form-caption-sharing.js; a non-enumerable property on the halt or an error it wraps). The note may quote maker form names and
// captions, so it is never part of the message - the message is what buildModelApp's journal persists (build-log.jsonl and
// build-status.json) - and is joined to it here, for the console only, after everything the message says.
// A stop the skill tells its caller to act on by its code (skills/app-builder/SKILL.md) is printed as a result with that code; stderr has the same words either way.
const PRINTED_CODES = new Set(['app-name-taken', 'publish-owed', 'pages-publish-failed']);
function haltDisplay(err) {
  const note = captionSharingNoteOf(err);
  const shown = note && err instanceof Error ? new Error(`${err.message}\n${note}`) : err;
  return err && PRINTED_CODES.has(err.code) ? { ok: false, code: err.code, error: shown.message } : shown;
}

// The three that need no host are held under one name: the entry re-exports each by identity, and the module's own top-level exports stay
// the factory's.
const outcomeRules = Object.freeze({ assertSnapshotInvalidated, completionFor, haltDisplay });

module.exports = { createApplyRules, outcomeRules };
