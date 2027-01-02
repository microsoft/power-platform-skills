'use strict';
// The pre-flight safety gate of an apply (apply-body.js buildModelAppHeld), recomputed immediately before the write loop: the
// collision gate, and the fail-closed gate on destructive operations with the approval record that binds a later
// --allow-destructive run to the list a maker reviewed. It answers a refusal (`{ ok: false, errors }`, the journal closed) or
// nothing, having put the removals this run may make in `found`. The text is the entry's as it was, at its indent. Pure: what it
// reads and writes it is handed by the body (`held`), which took each from its host before its first effect.

const { createApplyApprovals, DESTRUCTIVE_APPROVAL_FILE } = require('./apply-approvals.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { classifyOps } = lazyFunctions(() => require('../features/app/op-diff.js'));

async function destructivePreflight(spec, opts, deps, held, found) {
  const { log, journal, counts, approvalAtStart, recordApproval, runsRemovalPhases, discoverOpDiffState, normalizeFormId } = held;
  const { authorizedFormRemovalMap, removalRecordFromOps, findNewlyUnapprovedRemovals, formatNewRemovalDetail } = createApplyApprovals({ normalizeFormId });
  // Pre-flight safety gate (apply only). Recomputed here - immediately before the write loop - so it
  // reflects live state (TOCTOU). Best-effort discovery (reads only): if there is no provision client or
  // discovery is disabled, the gate is skipped. `deps.discoverOpDiffState` is an injection seam for tests.
  // The gate lives here, in the CLI wrapper, NOT inside runSdkBuild - the pure engine is unaffected.
  // See design section 11 (fail-closed destructive gate) and section 14.
  //
  // #changed-only EXEMPTION: a pages-only fast apply is pre-gated by the changed-only flow (snapshot
  // eligibility + live identity match + classify proved every change is a pure page-content re-upload) and
  // touches NO data model, so the collision/destructive preflight does not apply. Running it would (a) HARD-
  // STOP the fast path in --non-interactive because the app always exists, and (b) do slow full
  // form/sitemap reads for nothing. The pages phase keeps its own removal/shared/membership safety gates.
  const isFastApply = !!(opts.changedOnly && opts.changedOnly.fastApply);
  if (opts.apply && !isFastApply && (deps.discoverOpDiffState || (deps.provisionSdk && opts.checkCollisions !== false))) {
    const nonInteractive = opts.nonInteractive === true;
    const allowDestructive = opts.allowDestructive === true;
    let state;
    let discoveryError = null;
    const priorApproval = allowDestructive && opts.workspaceDir ? approvalAtStart : { exists: false };
    if (priorApproval.error) {
      const msg = `${priorApproval.file} could not be read as a destructive approval record \u2014 delete it or re-run without --allow-destructive to see the list again.`;
      log(`\n\u2717 ${msg}`);
      if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'destructive-approval-unreadable', detail: priorApproval.file, ...counts });
      return { ok: false, errors: [msg] };
    }
    try {
      // On an apply this is the only discovery, in an attempt lease: the command holds no provision SDK there (host/engine-build-deps.js).
      state = deps.discoverOpDiffState
        ? await deps.discoverOpDiffState(spec, deps.provisionSdk)
        : await discoverOpDiffState(spec, deps.provisionSdk, { workspaceDir: opts.workspaceDir, environment: opts.env });
    } catch (err) { discoveryError = err; }
    // An edit that could not be saved waits in the workspace and cannot be settled: it says itself what to do, and no flag goes past it.
    if (discoveryError && discoveryError.code === 'save-conflict-unreadable') {
      log(`\n\u2717 ${discoveryError.message}`);
      if (journal) journal.close({ status: 'halt', phase: 'preflight', label: discoveryError.code, detail: '', ...counts });
      return { ok: false, errors: [discoveryError.message] };
    }
    // Fail-closed: a discovery failure means we CANNOT verify the apply is non-destructive (a transient
    // 429/timeout/auth error mid-read leaves `state` unknown). Refuse to write - UNLESS the user already
    // authorized destruction with --allow-destructive, in which case the gate below would not block
    // anything anyway. Do NOT swallow-and-proceed: that silently disables the safety gate exactly when
    // the environment is unhealthy, letting an unattended-collision overwrite or a form/sitemap removal
    // slip through (design section 11 - "can't verify safety => refuse", not "=> proceed"). Re-running usually
    // clears a transient read failure; --allow-destructive is the explicit escape hatch.
    if (discoveryError && priorApproval.exists) {
      const msg = `preflight safety check could not run (discovery failed: ${(discoveryError && discoveryError.message) || discoveryError}) \u2014 live removals cannot be compared with the approved list in ${DESTRUCTIVE_APPROVAL_FILE}. Re-run to retry before writing.`;
      log(`\n\u2717 ${msg}`);
      if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'destructive-approval-compare-failed', detail: String((discoveryError && discoveryError.message) || discoveryError), ...counts });
      return { ok: false, errors: [msg] };
    }
    if (discoveryError && !allowDestructive) {
      const msg = `preflight safety check could not run (discovery failed: ${(discoveryError && discoveryError.message) || discoveryError}) \u2014 refusing to write without verifying the apply is non-destructive. Re-run to retry, or pass --allow-destructive to proceed without the check.`;
      log(`\n\u2717 ${msg}`);
      if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'discovery-error', detail: String((discoveryError && discoveryError.message) || discoveryError), ...counts });
      return { ok: false, errors: [msg] };
    }
    if (state) {
      const col = state.collision || {};
      if (col.appId !== undefined) found.judgedApp = { id: col.appId, approved: !nonInteractive || allowDestructive, sent: col.unfinished && !col.appExists ? col.unfinished.sent : null };
      // (1) Collision gate. Unattended, an existing app is a HARD stop unless authorized - there is no
      //     human to see a warning and Ctrl-C (design section 11). Interactively we preserve today's behavior:
      //     warn + proceed to UPDATE the existing app.
      if (col.appExists || col.solutionExists) {
        const which = [col.appExists ? `app '${col.appUnique}'${col.changed ? ` (created by this build and not finished; since then ${col.changed.changes.join(', ')})` : ''}` : null, col.solutionExists ? `solution '${col.solutionName}'` : null].filter(Boolean).join(' and ');
        if (col.appExists && nonInteractive && !allowDestructive) {
          const msg = `${which} already exist(s) and this is a non-interactive run \u2014 refusing to overwrite an existing app. Re-run with --allow-destructive to authorize updating it, which also makes its unpublished edits live, or give the spec another unused app.uniqueName, which leaves this app where it is.`;
          log(`\n\u2717 ${msg}`);
          if (journal) journal.close({ status: 'halt', phase: 'preflight', label: which, detail: 'app-collision (non-interactive)', ...counts });
          return { ok: false, errors: [msg] };
        }
        log(`\n\u26a0 ${which} already exist(s) \u2014 this build will UPDATE the existing app (idempotent reuse), not create a fresh one. Use a different name for a new app.`);
        if (journal) journal.record({ phase: 'preflight', status: 'collision', label: which, detail: JSON.stringify({ appExists: col.appExists, solutionExists: col.solutionExists }) });
      }
      // (2) Fail-closed destructive-op gate. ANY content removal (explicit-layout form-field prune or a
      //     dropped sitemap target) requires --allow-destructive, interactive or not - the env var /
      //     --non-interactive suppress prompts only, they never grant destructive authority. The
      //     app-collision op is handled above (interactive/non-interactive nuance), so exclude it here.
      //     An 'app-main-forms-removal' (app.mainFormsOnUpdate "exact" on an existing app) is authorized by the
      //     flag for this run: the approval record holds form fields and sitemap targets only, so it neither
      //     records nor compares it (the engine refuses it too without the flag).
      const diff = classifyOps(spec, state, { teardown: false });
      const removals = diff.destructive.filter((o) => o.kind === 'form-field-removal' || o.kind === 'sitemap-removal' || o.kind === 'app-main-forms-removal');
      found.authorizedFormRemovals = authorizedFormRemovalMap(state, removals);
      const currentApproval = removalRecordFromOps(removals);
      found.currentDestructiveApproval = currentApproval;
      if (state.sitemap) found.authorizedSitemapRemovals = new Set(currentApproval.sitemapRemovals);
      if (removals.length && !allowDestructive) {
        // The stop of a save that met a change sent the maker here to see that change: a field somebody added is said to be one.
        const added = (o) => {
          const form = o.kind === 'form-field-removal' && state.forms.find((one) => one.formId === o.formId && one.addedMeanwhile);
          const fields = form ? form.addedMeanwhile(o.fields) : [];
          return fields.length ? `. Of these someone else, or another build, added ${fields.join(', ')} to the form after this folder had read it` : '';
        };
        const lines = removals.map((o) => `  \u2022 ${o.label} \u2014 ${o.detail}${added(o)}`);
        // --authorize names one change it consents to and never approves a removal on this list, so a run that was given one is
        // told so: otherwise "without --allow-destructive" reads as if the key it was given had been ignored.
        const authorizeGiven = [opts.authorizedDestructive, opts.authorizedAdoption, opts.authorizedOverwrite, opts.authorizedWebResourceAdoption, opts.authorizedWebResourceOverwrite, opts.publicationRisk, opts.configurationApprovals, opts.configurationRetirements, opts.authorizedRoleGrants,
          ...(opts.commandStateApprovals ? [opts.commandStateApprovals.rows, opts.commandStateApprovals.tables] : [])]
          .some((s) => s && s.size > 0);
        const msg = `refusing ${removals.length} destructive operation(s) without --allow-destructive${authorizeGiven ? ' (the --authorize keys given approve none of them)' : ''}:\n${lines.join('\n')}`;
        if (opts.workspaceDir) {
          try {
            // The newest refusal is the list the maker is looking at, so it replaces any older record.
            const lock = await recordApproval(currentApproval);
            if (!lock.locked) log(`\n\u26a0 could not lock the workspace to write ${DESTRUCTIVE_APPROVAL_FILE} (${lock.reason}) \u2014 re-run this refusal before approving it with --allow-destructive.`);
          } catch (err) {
            // Approval records are a safety aid for the NEXT invocation. The refusal itself is the
            // primary guard, so a disk failure must not replace the exact destructive-op list the maker
            // needs to review now.
            log(`\n\u26a0 could not write ${DESTRUCTIVE_APPROVAL_FILE}: ${(err && err.message) || err}`);
          }
        }
        log(`\n\u2717 ${msg}`);
        if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'destructive-ops', detail: removals.map((o) => o.kind).join(','), ...counts });
        return { ok: false, errors: [msg] };
      }
      if (allowDestructive && opts.workspaceDir) {
        if (priorApproval.exists) {
          const newlyUnapproved = findNewlyUnapprovedRemovals(currentApproval, priorApproval.record);
          if (newlyUnapproved.length) {
            try {
              const lock = await recordApproval(currentApproval);
              if (!lock.locked) log(`\n\u26a0 could not lock the workspace to refresh ${DESTRUCTIVE_APPROVAL_FILE} (${lock.reason})`);
            } catch (err) { log(`\n\u26a0 could not refresh ${DESTRUCTIVE_APPROVAL_FILE}: ${(err && err.message) || err}`); }
            const lines = newlyUnapproved.map((o) => `  \u2022 ${o.label} \u2014 ${formatNewRemovalDetail(o)}`);
            const msg = `refusing ${newlyUnapproved.length} destructive operation(s) that were not on the list the maker approved:\n${lines.join('\n')}`;
            log(`\n\u2717 ${msg}`);
            if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'destructive-ops-new', detail: newlyUnapproved.map((o) => o.kind).join(','), ...counts });
            return { ok: false, errors: [msg] };
          }
        }
        // Persist the gate-time list BEFORE the first mutation. If the engine later keeps a new field
        // and then fails, the next approved run must still be bound to what this run saw. That holds
        // for an EMPTY list too: with nothing recorded, a retry after a failure that kept a field
        // another maker added would have removed it without showing it. A run without the removal
        // phases can keep nothing, so it records only a list it actually has.
        if (removals.length || runsRemovalPhases) {
          let lock = null;
          let writeError = null;
          try { lock = await recordApproval(currentApproval, { ifOurs: true }); } catch (err) { writeError = err; }
          // Fail closed: only a list that is verifiably on disk binds a retry. The comparison above was
          // with the record this run read; a record some other build wrote since then (or one that can
          // no longer be read) means that comparison no longer describes what is on disk. Either way,
          // stop before any write rather than run unbound.
          const halt = writeError
            ? `could not record what this run may remove in ${DESTRUCTIVE_APPROVAL_FILE} (${(writeError && writeError.message) || writeError}) \u2014 nothing was changed; fix the workspace folder and re-run.`
            : !lock.locked
              ? `could not lock the workspace to record what this run may remove (${lock.reason}) \u2014 re-run once no other build or teardown of this workspace is running.`
              : lock.value === 'unreadable'
                ? `${DESTRUCTIVE_APPROVAL_FILE} could not be read while this build was starting \u2014 nothing was changed; check the workspace folder and re-run.`
                : lock.value !== 'written'
                  ? `${DESTRUCTIVE_APPROVAL_FILE} changed while this build was starting \u2014 another build may be using this workspace. Re-run once it has finished.`
                  : null;
          if (halt) {
            log(`\n\u2717 ${halt}`);
            if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'destructive-approval-changed', detail: halt, ...counts });
            return { ok: false, errors: [halt] };
          }
        }
      }
    }
  }
}

module.exports = { destructivePreflight };
