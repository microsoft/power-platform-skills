'use strict';
// AI settings, the AI description and the summary tables.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { odataLit } = require('../contract/odata.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { AI_APP_SETTING, resolveAiFlags, specOptsIntoAi, featureWantValue, sameSettingValue, proofBudget } = require('../contract/ai-app-settings.js');
const { resolveAppModuleId } = require('../features/app/ai-app-settings.js');
const { selectSummaryTables } = require('../contract/ai-candidates.js');

/**
 * AI settings, the AI description and the summary tables.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerAi(ctx) {
  const { spec, read, opts, plan } = ctx;
  const { proveAppOverride } = ctx.ports.aiSettings;

  // AI app features. The verifier previously had NO awareness of `spec.ai` at all, so a build whose
  // every requested AI feature was skipped (admin gate off) or silently not persisted still reported a
  // clean PASS - a false success signal for automation (ADO 6603383).
  //
  // The oracle is the APP-SCOPE OVERRIDE ROW, not the effective value. `RetrieveSetting(name,
  // { appUniqueName })` FALLS BACK to the environment value when the app has no override, so a
  // matching effective read does NOT prove the build's app-scope write landed: if the environment
  // already holds the requested value, a write the platform silently ignored reads back as a match
  // and verify reports PASS for a feature that was never applied to this app. That is precisely the
  // false-PASS in ADO 6603383, so this proves the override in `appsettings` instead - the same
  // authoritative signal the SDK's own `setAppAiFeatures` uses to decide its `applied` bucket.
  //
  // CRITICAL: the set checked here is `resolveAiFlags(spec)`, the EXACT set the build writes - not
  // `spec.ai.appFeatures`. The build seeds a default for every feature whenever `spec.ai` exists, so
  // reconciling only what a spec DECLARED left a spec with `ai.summaries` and no `ai.appFeatures`
  // with three features written and ZERO verified: a clean PASS for features the platform may never
  // have stored. One resolver, both callers.
  //
  // A feature whose write did not persist therefore FAILS here, which is intended: the spec asked for
  // it and it is not configured on the app. That includes one the SDK bucketed as `skipped` - since
  // AB#6688904 that means "attempted, absent, and an org gate reads off", i.e. an admin action is
  // outstanding, not that the request was withdrawn. The effective value is still read, but only as
  // context in the failure message ("in effect as X by environment fallback").
  //
  // Reader-gated like the other content checks: this needs BOTH `retrieveSetting` (context) and
  // `queryRecords` (the proof), so an existence-only reader skips it entirely rather than falling
  // back to the unsound effective-value compare. The shipped CLI reader has both.
  plan.section(async ({ add }) => {
  const requestedFeatures = resolveAiFlags(spec);
  if (requestedFeatures && typeof read.retrieveSetting === 'function' && typeof read.queryRecords === 'function') {
    // MUST be the same identity the build wrote under - `appUniqueName(spec)`, which falls back to
    // `<publisherPrefix>_<app.name>` for an authored spec that carries no explicit `app.uniqueName`
    // (neither shipped sample does, and hydrate never emits `ai`, so that is the COMMON case). Reading
    // `spec.app.uniqueName` directly yields undefined there, and the SDK omits the `AppUniqueName` path
    // segment when it is absent - which silently reads the ENVIRONMENT-scoped value instead of the app's.
    const appUnique = appUniqueName(spec);
    // Resolved ONCE for the whole loop (see ai-app-settings.js for why it is never cached longer).
    const app = await resolveAppModuleId(read, appUnique);
    for (const [feature, requested] of Object.entries(requestedFeatures)) {
      const setting = AI_APP_SETTING[feature];
      if (!setting) continue; // unknown key - validation already reports it
      // Feature-aware: `true` is '2' for every AI setting, while `false` is '1' for most and '0' for
      // nlChart. Comparing against the wrong spelling reports a correctly-applied feature as missing.
      const want = featureWantValue(requested, feature);

      // (1) Authoritative: does an app-scope override row exist, holding `want`?
      //     A small retry on the ABSENT case only: an override row can lag briefly behind the write
      //     that created it, and a single read turns that lag into a false FAIL on the build's exit
      //     code (`--verify` gates it). A read ERROR is not retried - see proveAppOverride.
      const proof = app.error ? { error: app.error } : await proveAppOverride(read, app.appModuleId, setting, proofBudget(opts));

      // (2) Context only: what is currently in force (may be the ENVIRONMENT fallback). This read is
      //     genuinely non-load-bearing - it never participates in the comparison, so a transport
      //     failure here can only cost detail in a message, never flip the verdict.
      let effective;
      try {
        const res = await read.retrieveSetting(setting, { appUniqueName: appUnique });
        effective = res && res.value !== undefined && res.value !== null ? String(res.value).trim() : '';
      } catch { /* informational only */ }

      // Fail-closed: when the proof could not be run we could LOOK and looking failed, so we must not
      // claim PASS on the strength of a value that may simply be the environment default.
      const present = !proof.error && proof.exists && sameSettingValue(proof.value, want, feature);
      const inForce = effective === undefined ? '(unreadable)' : effective === '' ? '(unset)' : effective;
      add('ai-feature', feature, present, present ? '' :
        proof.error
          ? `could not prove the app-scope setting '${setting}' was applied: ${proof.error}`
          : !proof.exists
            ? `requested '${want}' but this app has NO app-scope override for '${setting}' (it is in effect as '${inForce}' only by environment fallback, so the app was never configured)`
            : `requested '${want}' but the app-scope override for '${setting}' holds '${proof.value === '' || proof.value === undefined ? '(empty)' : proof.value}'`);
    }
  }
  });

  // App routing description (`app.aiDescription`, #583). Asserted only when the spec sets one: absent
  // means the build left the deployed value alone, so there is nothing to compare. The oracle is the
  // row's own `appmodule.aiappdescription`, found by the SAME identity the build wrote under
  // (`appUniqueName(spec)`). Reader-gated on `queryRecords`; a failed read FAILS the check, because a
  // routing description nobody can read back is not proven applied.
  plan.section(async ({ add }) => {
  const wantAiDescription = spec.app && typeof spec.app.aiDescription === 'string' && spec.app.aiDescription.trim()
    ? spec.app.aiDescription : null;
  if (wantAiDescription && typeof read.queryRecords === 'function') {
    let got;
    let error;
    try {
      const rows = await read.queryRecords('appmodule', { select: ['aiappdescription'], filter: `uniquename eq '${odataLit(appUniqueName(spec))}'`, top: 1 });
      if (!rows || !rows[0]) error = `no app module with unique name '${appUniqueName(spec)}' was found`;
      else got = rows[0].aiappdescription;
    } catch (e) {
      error = (e && e.message) || String(e);
    }
    const present = !error && got === wantAiDescription;
    // The description the service answered is read for shapes whole before it is cut: a JWT cut before its second dot is no longer one.
    const shown = (raw) => { const s = diagnosticText(raw); return JSON.stringify(s.length > 80 ? `${s.slice(0, 77)}...` : s); };
    add('app-ai-description', 'app.aiDescription', present, present ? ''
      : error ? `could not read the app's routing description: ${error}`
        : got ? `the deployed routing description ${shown(got)} differs from the spec's`
          : 'the app has no routing description (appmodule.aiappdescription is empty)');
  }
  });

  // AI row summaries (`ai.summaries`). AB#6689110.
  //
  // Without this a spec that REQUESTS a row summary verified clean when none was created: the build
  // legitimately degrades to a skip when the environment does not license AI Builder (see the
  // ai-features phase), but nothing downstream re-asserted the request, so a licensed-environment
  // failure and an unlicensed skip both ended in a green `PASS`. The reporter saw `PASS, 45/45` with
  // the requested summary absent - a build that reports success while a declared artifact does not
  // exist is the one outcome verification exists to prevent.
  //
  // `selectSummaryTables` is the SAME selector the build uses, so the set verified is exactly the set
  // requested - including the `default: 'off'` + per-table `enabled: true` opt-in the reporter used.
  // Duplicating the default-vs-override rule here would let the two drift, which is how a verifier
  // starts proving something other than what was built.
  //
  // The oracle is the `msdyn_aimodel` row the SDK creates, named `<entity> row summary` - the same
  // name the build's own orphan sweep matches, and the name the platform quotes back in its
  // duplicate-key error, so it is the stored value rather than a guess.
  //
  // Reader-gated: `queryRecords` only. A reader without it skips rather than guessing.
  //
  // AI-OPT-IN gated FIRST, via the shared predicate. `selectSummaryTables` is a candidate selector,
  // not an opt-in test: handed a spec with no `ai` block it reads `summaries` as `{}` - "default
  // auto" - and returns every entity with a descriptive column. Calling it ungated made verify FAIL
  // a spec that never mentioned AI, reporting "ai.summaries requests a row summary for 'x'" for a
  // summary nobody requested and the build never created. That is a false failure on the build's own
  // `--verify` exit code, and it hits most specs, since almost every table has a text column.
  const summaryTables = specOptsIntoAi(spec) ? selectSummaryTables(spec) : [];
  if (summaryTables.length && typeof read.queryRecords === 'function') {
    plan.each(summaryTables, async ({ add }, tables) => {
    for (const logical of tables) {
      const modelName = `${String(logical).toLowerCase()} row summary`;
      let rows = null;
      let readError = null;
      try {
        rows = await read.queryRecords('msdyn_aimodel', {
          select: ['msdyn_aimodelid', 'msdyn_name', 'statecode'],
          filter: `msdyn_name eq '${odataLit(modelName)}'`,
          top: 5,
        });
      } catch (e) { readError = (e && e.message) || String(e); }
      // Fail CLOSED. `msdyn_aimodel` is readable by any role that can run the build, so an
      // unreadable list is not evidence of absence - and reporting PASS on a read we could not make
      // is the same false confidence this check exists to remove.
      if (!Array.isArray(rows)) {
        add('ai-summary', logical, false,
          `could not read the AI model list to prove the requested row summary exists${readError ? `: ${readError}` : ''}`);
        continue;
      }
      const active = rows.filter((r) => Number(r && r.statecode) === 1);
      const present = active.length > 0;
      // `statecode` was selected but not USED - existence alone was the test. That is a reachable
      // false PASS rather than a theoretical one: on an environment that does not license the
      // row-summary capability the SDK CREATES the `msdyn_aimodel` row and only then fails to
      // publish it, leaving a committed but unusable row behind (the same orphan the build's own
      // sweep tries to remove, and deliberately leaves in place when it cannot). Verify then found a
      // row with the right name and reported PASS for a summary nobody can use.
      //
      // The encoding is MEASURED from the environment's own metadata, not assumed:
      //   EntityDefinitions(LogicalName='msdyn_aimodel')/Attributes(LogicalName='statecode') ->
      //   0 = Inactive (defaultStatus 0), 1 = Active (defaultStatus 1)
      // See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities
      add('ai-summary', logical, present, present ? `'${modelName}' exists and is active` :
        rows.length
          ? `ai.summaries requests a row summary for '${logical}', and an AI model named '${modelName}' exists but is INACTIVE `
            + `(statecode ${rows.map((r) => Number(r && r.statecode)).join(', ')}). The model row is created before it is published, so an `
            + 'environment that does not license the row-summary (AI Builder) capability leaves exactly this behind \u2014 the summary will not run.'
          : `ai.summaries requests a row summary for '${logical}', but no AI model named '${modelName}' exists in this environment. `
            + 'The build reports this as a skip when the environment does not license the row-summary (AI Builder) capability \u2014 '
            + 'run against a licensed environment, or set the table to enabled:false so the spec stops requesting it.');
    }
    });
  }
}

module.exports = { registerAi };
