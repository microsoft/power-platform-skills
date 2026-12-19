'use strict';
// SINGLE SOURCE OF TRUTH for the per-app AI feature contract.
//
// Before this module the same knowledge lived in four parallel places - the validation allow-list
// (app-spec.js), the setting-name map (verify-spec.js), the build's requested flag set
// (sdk-build.js) and the SDK's own module-private map - and they had already drifted in a way that
// re-opened the bug this area exists to fix: the BUILD writes a default for every feature whenever
// `spec.ai` is present, but verify only reconciled the features a spec DECLARED. A spec carrying
// `ai.summaries` and no `ai.appFeatures` therefore had three features written and ZERO verified,
// so `--verify` reported a clean PASS for features the platform may never have stored - exactly the
// false PASS of ADO 6603383, just narrowed rather than removed.
//
// The reads here (the app module id, the app-scope proof, the effective value) take an injected reader so both the build engine and
// the verifier share one implementation of the authoritative query. The build hands the SDK itself and the verifier its own reader,
// so the record read is taken from the reader's records family (support/sdk-families.js): the SDK's own route for the SDK, and the
// reader itself for a reader that declares no families. Each read is sent through recordQuery below, whose parameter is named as the
// call by name was: a reader with no record read fails in the words these reads have always reported, `read.queryRecords is not a
// function` (V8 words the TypeError by the expression called), not in words naming the families' route.

const { odataLit } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { requirePorts } = require('../../support/required-ports.js');
const { familiesOf } = require('../../support/sdk-families.js');
const recordQuery = (read, set, query) => read.queryRecords(set, query);
// The pure half (the tables, the flag set a build writes and verify reconciles, the value codecs, the proof budget) is
// engine/contract/ai-app-settings.js, re-exported below unchanged. What is added here reads the environment through an injected
// reader, and proveAppOverride waits between its reads through an injected `wait`: the engine has no timer of its own.
const {
  AI_APP_SETTING, AI_SETTING_CODEC, AI_FEATURE_KEYS, AI_FEATURE_MAX_VALUE, DEFAULT_APP_FEATURES, specOptsIntoAi, resolveAiFlags, featureWantValue,
  encodeAiFlags, rebucketNonEnablingSkips, rebucketPendingPublish, sameSettingValue, AI_PROOF_BUDGET, proofBudget, settingIsOn,
} = require('../../contract/ai-app-settings.js');

/**
 * Resolve the `appmoduleid` for an app's unique name via an injected reader.
 *
 * Deliberately NOT cached beyond one call: an app can be deleted and re-imported under the same
 * unique name with a NEW id, and a stale id would prove an override against the wrong app.
 * Returns `{ appModuleId }` on success or `{ error }` when it could not be resolved - the caller
 * must fail CLOSED on `error` rather than assume absence.
 */
async function resolveAppModuleId(read, appUniqueName) {
  try {
    const rows = await recordQuery(familiesOf(read).records, 'appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appUniqueName)}'`, top: 1 });
    const appModuleId = rows && rows[0] && rows[0].appmoduleid;
    if (!appModuleId) return { error: `no app module with unique name '${appUniqueName}' was found` };
    return { appModuleId };
  } catch (e) {
    return { error: `the app module could not be read: ${e && e.message}` };
  }
}

/**
 * Prove whether an APP-SCOPE override row exists for `setting` on this app, and what it holds.
 *
 * This is the ONLY authoritative signal. `RetrieveSetting(name, { appUniqueName })` FALLS BACK to
 * the ENVIRONMENT value when the app has no override, so a matching read-back does NOT prove the
 * app-scope write landed: if the environment already holds the requested value, a write the
 * platform silently ignored reads back as a perfect match. (Live-verified: RetrieveSetting returned
 * the env value while `appsettings` held zero rows for that app+setting.)
 *
 * Returns `{ exists, value }`, or `{ error }` when the proof could not be RUN - the caller must
 * distinguish "verifiably absent" from "could not look" and never report the latter as success.
 *
 * `wait(ms)` answers a promise that settles after about `ms` milliseconds; it is called only between two reads of a retried
 * proof (`opts.attempts` > 1 with a non-zero delay). It is required on every call all the same, and checked before the first read:
 * whether a proof will retry is known only after it has read, so a missing port found then would surface after the reads it
 * should have prevented. The Node binding (scripts/host/ai-app-settings.js) always hands one.
 */
async function proveAppOverride(read, appModuleId, setting, opts = {}, wait) {
  requirePorts('proveAppOverride', { wait }, { wait: null });
  let defId;
  try {
    const defs = await recordQuery(familiesOf(read).records, 'settingdefinition', { select: ['settingdefinitionid'], filter: `uniquename eq '${odataLit(setting)}'`, top: 1 });
    defId = defs && defs[0] && defs[0].settingdefinitionid;
  } catch (e) {
    return { error: `the setting definition could not be read: ${e && e.message}` };
  }
  // A setting the environment has never heard of is NOT the same as an app missing an override:
  // e.g. `m365copilotmodelappenabled` simply does not exist in an org where M365 Copilot was never
  // provisioned, and there is no action a maker could take to satisfy it. Report it as unprovable
  // so the caller can say so precisely instead of alleging a missing override.
  if (!defId) return { error: `no setting definition named '${setting}' exists in this environment`, unsupported: true };
  // Retry ONLY the absent case, and only when the caller asks. An override row can lag briefly
  // behind the write that created it (observed live: the SDK reported a feature not persisted on
  // first apply and clean on a re-run, with the value correct all along), and a verifier that reads
  // once turns that lag into a false FAIL on the build's exit code. A read ERROR is not retried -
  // that is a different condition the caller must surface as "could not look", not "not there yet".
  const attempts = Math.max(1, Math.min(10, opts.attempts || 1));
  const delayMs = Math.max(0, Math.min(5000, opts.delayMs === undefined ? 500 : opts.delayMs));
  let last = { exists: false };
  for (let i = 0; i < attempts; i += 1) {
    if (i > 0 && delayMs) {
      await wait(delayMs);
    }
    try {
      // `appsetting` rows carry the app and definition as lookups; GUID lookup values are compared
      // UNQUOTED in an OData $filter (...?$filter=_parentappmoduleid_value eq 0000...-0000), matching
      // the SDK's own query for the same proof.
      const rows = await recordQuery(familiesOf(read).records, 'appsetting', { select: ['value'], filter: `_parentappmoduleid_value eq ${odataGuid(appModuleId)} and _settingdefinitionid_value eq ${odataGuid(defId)}`, top: 1 });
      if (rows && rows.length) return { exists: true, value: rows[0].value };
      last = { exists: false };
    } catch (e) {
      return { error: `the app-scope override row could not be read: ${e && e.message}` };
    }
  }
  return last;
}

/**
 * Resolve the EFFECTIVE value of a per-app AI setting: the most specific scope that holds a value
 * wins - app-scope override, then the ENVIRONMENT-scope value, then the definition's default.
 *
 * This exists because the org READINESS GATE and the feature's actual setting are different rows,
 * and reading only the gate is actively misleading. Live-measured on a real environment:
 *   gate `EnableNLGridSearch`          = "false"   <- what the readiness report shows
 *   setting `NLGridSearchSetting`      = "2" at ENVIRONMENT scope  <- the feature is ON for every app
 * Reporting that feature as simply "disabled" sends an operator to the admin centre to switch on
 * something already in effect. The gate governs only whether the BUILD will write an app-scope
 * override; it does not decide whether the feature runs.
 *
 * `appModuleId` may be null (no app in scope) - the app layer is then skipped and the answer is the
 * environment/default value, which is exactly what a not-yet-created app would inherit.
 *
 * Returns `{ value, scope }` where scope is 'app' | 'environment' | 'default', or `{ error }` when
 * the lookup could not be RUN. Never conflates "could not look" with "not set".
 */
async function effectiveSettingValue(read, appModuleId, setting) {
  let def;
  try {
    const defs = await recordQuery(familiesOf(read).records, 'settingdefinition', { select: ['settingdefinitionid', 'defaultvalue'], filter: `uniquename eq '${odataLit(setting)}'`, top: 1 });
    def = defs && defs[0];
  } catch (e) {
    return { error: `the setting definition could not be read: ${e && e.message}` };
  }
  if (!def || !def.settingdefinitionid) {
    // Not provisioned in this environment at all - distinct from "set to off".
    return { error: `no setting definition named '${setting}' exists in this environment`, unsupported: true };
  }

  if (appModuleId) {
    try {
      const rows = await recordQuery(familiesOf(read).records, 'appsetting', { select: ['value'], filter: `_parentappmoduleid_value eq ${odataGuid(appModuleId)} and _settingdefinitionid_value eq ${odataGuid(def.settingdefinitionid)}`, top: 1 });
      if (rows && rows.length) return { value: rows[0].value, scope: 'app' };
    } catch (e) {
      return { error: `the app-scope override row could not be read: ${e && e.message}` };
    }
  }

  try {
    const rows = await recordQuery(familiesOf(read).records, 'organizationsetting', { select: ['value'], filter: `_settingdefinitionid_value eq ${odataGuid(def.settingdefinitionid)}`, top: 1 });
    if (rows && rows.length) return { value: rows[0].value, scope: 'environment' };
  } catch (e) {
    return { error: `the environment-scope value could not be read: ${e && e.message}` };
  }

  return { value: def.defaultvalue, scope: 'default' };
}

module.exports = {
  AI_APP_SETTING,
  AI_SETTING_CODEC,
  AI_FEATURE_KEYS,
  AI_FEATURE_MAX_VALUE,
  DEFAULT_APP_FEATURES,
  specOptsIntoAi,
  resolveAiFlags,
  featureWantValue,
  encodeAiFlags,
  rebucketNonEnablingSkips,
  rebucketPendingPublish,
  sameSettingValue,
  resolveAppModuleId,
  proveAppOverride,
  AI_PROOF_BUDGET,
  proofBudget,
  effectiveSettingValue,
  settingIsOn,
  odataGuid,
};
