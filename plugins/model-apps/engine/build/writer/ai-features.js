'use strict';
// The AI features phase. Moved from host/sdk-build.js unchanged.

const { selectSummaryTables } = require('../../contract/ai-candidates.js');
const { resolveAiFlags, encodeAiFlags, rebucketNonEnablingSkips, rebucketPendingPublish } = require('../../contract/ai-app-settings.js');
const { buildPromptSpec } = require('../../features/ai/prompt.js');
const { odataLit } = require('../../contract/odata.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The ai-features phase.
async function aiFeaturesPhase(callInputs, attemptState) {
  const { spec, opts, provision } = callInputs;
  const { runner, result, pendingAiReconfirm } = attemptState;

  {
    const solutionUniqueName = spec.solution && spec.solution.uniqueName;
    const appUnique = appUniqueName(spec);
    const flags = resolveAiFlags(spec);
    // NOTE: an app-scope setting write lands in the app's UNPUBLISHED layer, and does nothing until the
    // app is published. The SDK proves it where it is and reports it `applied` with `pendingPublish`
    // (rebucketPendingPublish moves that to a bucket of its own; before the SDK could read that layer, the
    // same write came back `notPersisted`). This phase runs moments after `app-shell` created the app, and
    // the `publish` phase is later and opt-in - so what is not in force yet is put there after publish by
    // the block at the end of this function: a saved override only needs the publish (which the publish
    // phase has already done, when it ran) and is then PROVED, while one the SDK did not save at all is
    // re-issued by the fetch -> publish -> write sequence measured to work live. An ALREADY-published app -
    // the common case on a rebuild/edit - applies immediately and needs neither.
    await runner.run('ai-features', 'enable app AI features', async () => {
      // The SDK confirms each app-scope write by polling for its `appsettings` override row, keyed by
      // appmoduleid. That id is normally resolved from the app's unique NAME - but a freshly created
      // appmodule is not readable until it is PUBLISHED (Dataverse omits it from list queries and 404s
      // the by-id retrieve), and this phase runs moments after `app-shell` created it. The by-name
      // lookup is the ONLY piece that fails pre-publish; the `appsettings` proof query itself works
      // fine. Passing the id we already hold skips the lookup entirely and lets the write be proven
      // here, in the same phase that made it.
      //
      // The SDK still re-checks the id against the published app when the app IS readable, so a stale
      // or wrong id is rejected rather than silently used to configure another app.
      //
      // A modest retry budget still helps: on an established app the override row is queryable ~580ms
      // after the write (measured live), so the SDK's 4-attempt/500ms default is tight but the budget
      // is only ever spent when the row is genuinely absent.
      const encodedFlags = encodeAiFlags(flags);
      const r = rebucketPendingPublish(rebucketNonEnablingSkips(await provision.setAppAiFeatures(appUnique, encodedFlags, {
        solutionUniqueName,
        appModuleId: result.created.app || undefined,
        verifyAttempts: 8,
        verifyDelayMs: 1000,
      }), encodedFlags));
      result.created.ai.appFeatures = r;
      // `applied` is the SDK's ONLY success bucket: a feature reaches it only when the APP-SCOPE
      // override row is proven present holding the requested value. Every other bucket is a
      // non-success the build must surface, because reporting them as plain success was the
      // false-PASS half of ADO 6603383 (features were pushed onto `applied` while writing nothing):
      //   pendingPublish - the plugin's own bucket (rebucketPendingPublish): the SDK proved the row in
      //                  the app's UNPUBLISHED layer, so it is saved and takes effect once the app is
      //                  published. Deferred like the rest: the publish phase puts it in force when the
      //                  build publishes, and otherwise the post-publish pass publishes the app - it is
      //                  not written again, its row is already saved.
      //   notPersisted - the write returned 204 but no override was observed for the whole retry
      //                  budget; Dataverse can accept an app-scope write and store nothing.
      //   skipped      - as notPersisted, PLUS the feature's org readiness gate reads off, which is
      //                  offered as the explanation. Since AB#6688904 the SDK ATTEMPTS every write
      //                  and reads the gate only afterwards, to explain a failure that happened -
      //                  it no longer pre-empts the write, so this bucket is now evidence, not a
      //                  prediction. Only a request that turns the feature ON keeps this bucket:
      //                  rebucketNonEnablingSkips moves any other to notPersisted (the SDK's own
      //                  test for "turns on" is wrong for grid search and M365).
      //   unverified   - the write was issued but the proof could not be READ (no access to
      //                  appsettings/settingdefinitions/appmodules, or a transport error).
      //   failed       - the write threw. The SDK keeps going so the rest of the batch still
      //                  reports, so this arrives as data, never as an exception.
      //
      // RE-CONFIRMATION (safety net): with `appModuleId` supplied above, the SDK can prove the
      // override row here, pre-publish, so the normal path decides the verdict in this phase. The
      // deferral below remains for the residual cases the proof genuinely cannot settle yet - a
      // transient read failure, or a row that has not materialized inside the retry budget. Deciding
      // "NOT PERSISTED" on those would print a scary and WRONG verdict that `--verify` then
      // contradicts in the same run, so the buckets are recorded and re-proved after publish (see
      // `reconfirmAiFeatures` below) against the identical override-row oracle the verifier uses.
      // The re-proof can only ever UPGRADE a feature, never hide a real failure.
      //
      // `skipped` is deferred WITH the rest, and that is the plugin half of AB#6688904. On a freshly
      // created app NO app-scope write persists until the app is published, so the SDK's post-write
      // gate read fires for every feature - and for the ones that happen to have a distinct org gate
      // (`nlSearch`, `nlChart`, `formFillSmartPaste`) an org-wide `false` then labels them `skipped`.
      // Treating that as a final answer would abandon them before the one sequence measured to work,
      // and `--verify` would then fail on an override row the build gave up on writing. The reported
      // environment ran a working app at `NLGridSearchSetting = 2` with `EnableNLGridSearch` off, so
      // a gate reading off is not proof the app-scope write cannot land - only the retry can settle
      // it. Anything still `skipped` after the retry is reported as an admin action, not a defect.
      //
      // Derive the non-success buckets from the RESULT, not a fixed list: a bucket added by a future
      // SDK revision is then reported verbatim rather than silently dropped (which is the very bug
      // class this phase exists to remove). `outcomes` is per-feature detail, not a bucket.
      const problemKeys = Object.keys(r || {}).filter((k) => k !== 'applied' && k !== 'outcomes' && Array.isArray(r[k]) && r[k].length);
      for (const key of problemKeys) {
        for (const feature of r[key]) {
          const outcome = (r.outcomes || []).find((o) => o && o.feature === feature);
          pendingAiReconfirm.push({ feature, bucket: key, reason: outcome && outcome.reason });
        }
      }
      const parts = [];
      if (r.applied && r.applied.length) parts.push(`applied: ${r.applied.join(', ')}`);
      if (pendingAiReconfirm.length) parts.push(`retrying after publish: ${pendingAiReconfirm.map((p) => p.feature).join(', ')}`);
      return parts.length ? parts.join('; ') : '(none)';
    });
    // Same rule as the plan: `selectSummaryTables` owns the default-vs-override decision, so calling
    // it unconditionally is what lets `default: 'off'` + `tables[x].enabled: true` opt a single table
    // back in. Short-circuiting here made the plan and the execution agree only by both being wrong.
    const tables = selectSummaryTables(spec);
    // Row summaries are an AI Builder / Copilot-LICENSED capability, gated per environment
    // INDEPENDENTLY of the `EnableFormInsights` org setting: an environment can report the feature
    // "on" and still refuse the publish. Live-observed on an environment whose gate reads on:
    //   HTTP 403 from .../api/data/v9.0/AIModelPublish
    //   {"operationStatus":"Error","error":{"type":"Error","code":"ModelNotSupported",
    //     "message":"This scenario is not supported in this environment.",
    //     "properties":{"exceptionStackTrace":"   at Microsoft.PowerAI...LicenseChecker..."}}}
    // - i.e. a licence check, reported as a 6 KB .NET stack trace the operator can do nothing with.
    //
    // Halting there abandons a build that already created the solution, tables, columns, views, the
    // app and its AI feature settings, for a reason no change to the spec can fix. So degrade the way
    // business rules and `app.newLook` already do: skip the artifact, say so specifically, and let the
    // rest of the build finish. Nothing wrong is written - the summary simply does not exist, and the
    // skip is recorded on the result so the run summary reports it instead of implying it was created.
    let aiSummaryGateWarned = false;
    const pendingAiSummaryReports = [];
    // `tables` keys are documented as entity schemaNames matched CASE-INSENSITIVELY, and
    // `selectSummaryTables` honours that when deciding what to build. Looking the override back up by
    // exact (or merely lower-cased) key therefore selected the table but dropped its `instruction` and
    // `columns` whenever the author's spelling differed from the entity's - silently substituting the
    // generated default prompt for the one they wrote. Build the same case-folded index the selector
    // uses so the two agree.
    const summaryOverrides = new Map();
    for (const [key, val] of Object.entries((spec.ai.summaries && spec.ai.summaries.tables) || {})) {
      summaryOverrides.set(String(key).toLowerCase(), val);
    }
    const DUPLICATE_MODEL_REASON = 'a model with this name already exists';
    // An org without the AI template a row summary is built from. The SDK reads the template before its first write and refuses with its own
    // code (`configureRowSummary`: ROW_SUMMARY_TEMPLATE_NOT_FOUND, "Nothing was written"), where it used to publish a model that named no template and let the
    // platform answer. It is the same kind of environment gate as the licence refusal below - nothing in the spec can fix it - so it skips the same way.
    // The code is the SDK's word for an EMPTY template list and for nothing else (cds-maker-sdk 9a0c9f03):
    //   GET /msdyn_aitemplates?$select=msdyn_aitemplateid&$filter=msdyn_uniquename eq 'GptPowerPrompt'&$top=1   ->   { "value": [] }    the org has no template: this code
    // Every other answer it cannot read as a template - no `value` list, a first row that is no row (`[ null ]`), a row without a GUID `msdyn_aitemplateid` (`[ {} ]`) - is a
    // ConnectionError, which stops the build like any read that failed (and is run again when it was the service that failed it, host/retry-policy.js). So the code needs no
    // confirming read of the build's own: before that SDK it was raised for `[ {} ]` and `[ null ]` as well, and 2.16.0 read the list a second time to tell them apart.
    const NO_TEMPLATE_REASON = 'no row-summary AI template in this environment';
    const aiSummaryUnsupported = (err) => {
      if (err && err.code === 'ROW_SUMMARY_TEMPLATE_NOT_FOUND') return NO_TEMPLATE_REASON;
      const detail = `${(err && err.message) || ''} ${JSON.stringify((err && err.cause) || '')}`;
      // Match the platform's own error CODE, not the prose: the message is localized and the status
      // alone (403/400) is also what a plain privilege or validation failure returns, which must
      // still halt. `err.cause` carries the parsed error BODY (where `code` lives) while `err.message`
      // carries only the localized text, so both are searched - on a non-English org the code is
      // reachable only through `cause`.
      //
      // `DuplicateRecordKey` is in this set for a specific, measured reason. `configureRowSummary`
      // CREATES the `msdyn_aimodel` row and THEN publishes it, so on a gated environment the licence
      // check fails at publish with the row already committed:
      //   HTTP 400 ... "code":"DuplicateRecordKey" ... Cannot insert duplicate key row in object
      //   'dbo.msdyn_AIModelBase' with unique index 'ndx_Uniquename'. The duplicate key value is
      //   (<table> row summary, ...)
      // on the NEXT build. Without this, skipping the licence gate would make the first build pass
      // and every rebuild fail. A same-name model is reported below, never deleted by name.
      //
      // The two are reported as DIFFERENT reasons: telling an operator their environment is
      // unlicensed when the real cause is a leftover row sends them to the wrong place entirely.
      if (/DuplicateRecordKey/i.test(detail)) return DUPLICATE_MODEL_REASON;
      return /ModelNotSupported|not supported in this environment/i.test(detail)
        ? 'unsupported in this environment'
        : false;
    };
    // configureRowSummary can return an existing configuration, and a refused publish throws
    // without returning its new model id. The SDK's own post-publish rollback uses the exact id
    // it created; this caller has no such receipt after a throw, so matching names only justify
    // a read-only report. A remaining model is recoverable; deleting an unproven one is not.
    const reportKeptSummaryModels = async (logical) => {
      const modelName = `${String(logical).toLowerCase()} row summary`;
      try {
        const rows = await familiesOf(provision).records.queryRecords('msdyn_aimodel', {
          select: ['msdyn_aimodelid', 'msdyn_name'],
          filter: `msdyn_name eq '${odataLit(modelName)}'`,
          paginate: true,
        });
        for (const row of rows || []) {
          if (typeof opts.warn === 'function') opts.warn(`row summary for ${logical}: kept same-name AI model ${row.msdyn_aimodelid}; this attempt returned no created-model id, so cleanup cannot be attributed to this run.`);
        }
        if (!(rows && rows.length) && typeof opts.warn === 'function') opts.warn(`row summary for ${logical}: no created-model id was returned; model cleanup was not attempted.`);
      } catch (e) {
        if (typeof opts.warn === 'function') opts.warn(`row summary for ${logical}: could not list same-name AI models (${(e && e.message) || e}); no model was deleted because this attempt returned no created-model id.`);
      }
    };
    try {
      for (const logical of tables) {
        const ent = (spec.entities || []).find((e) => String(e.schemaName).toLowerCase() === String(logical).toLowerCase());
        if (!ent) continue;
        const override = summaryOverrides.get(String(logical).toLowerCase());
        await runner.run('ai-features', `row summary for ${logical}`, async () => {
          const promptSpec = buildPromptSpec(ent, { spec, override });
          const res = await provision.configureRowSummary(promptSpec, { solutionUniqueName });
          result.created.ai.summaries[logical] = res;
          return res.modelId;
        }, {
          skipIf: (err) => {
            const reason = aiSummaryUnsupported(err);
            if (!reason) return false;
            result.skipped.aiSummaries.push(logical);
            // Nothing was written for a table the SDK refused before its first write, so there is no model to look for.
            if (reason !== NO_TEMPLATE_REASON) pendingAiSummaryReports.push(logical);
            // Warn ONCE per build: on a gated environment every table skips for the same reason, and
            // N copies of the same paragraph buries the rest of the output.
            if (!aiSummaryGateWarned && typeof opts.warn === 'function') {
              aiSummaryGateWarned = true;
              if (reason === DUPLICATE_MODEL_REASON) {
                opts.warn(`AI row summaries were NOT created: an AI model named "<table> row summary" already exists for a table in this spec, so the platform refused to create another (duplicate key on 'ndx_Uniquename'). Same-name models are kept because this attempt returned no created-model id. Review the reported ids before any separate cleanup. Everything else in the app was built normally.`);
              } else if (reason === NO_TEMPLATE_REASON) {
                opts.warn(`AI row summaries were NOT created: this environment has no 'GptPowerPrompt' AI template, which a row summary is built from (AI Builder provides it), so none can be authored here, and nothing was written for them. Everything else in the app was built normally. Re-run once the environment has the template, or set ai.summaries.default to "off" (with no per-table enabled:true) to stop requesting them.`);
              } else {
                opts.warn(`AI row summaries were NOT created: this environment does not license the row-summary (AI Builder) capability, so there is no supported way to author them here \u2014 the org's 'EnableFormInsights' setting can read ON and the publish still be refused. Everything else in the app was built normally. Re-run against a licensed environment, or set ai.summaries.default to "off" (with no per-table enabled:true) to stop requesting them.`);
              }
            }
            return reason;
          },
        });
      }
    } finally {
      // Report earlier skipped tables even if a later one halts. skipIf is synchronous, so its
      // read-only inventory must be awaited outside that callback.
      for (const logical of pendingAiSummaryReports) await reportKeptSummaryModels(logical);
    }
  }
}

module.exports = { aiFeaturesPhase };
