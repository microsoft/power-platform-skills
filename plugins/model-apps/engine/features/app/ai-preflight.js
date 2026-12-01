'use strict';
// The AI readiness report of an environment (the ai.preflight operation, printed by scripts/ai-preflight.js): each AI feature's
// readiness gate as the SDK reads it, beside the feature's ACTUAL per-app setting, and the admin action for each feature that is
// neither enabled nor already in effect. Read-only; moved here verbatim from the script, which now prints what this answers.
//
// The reads go through one injected environment reader: `getAiReadiness` (the SDK's readiness gates) and `queryRecords` (the setting
// rows, through ai-app-settings.js). Nothing else is reached, so a host that binds those two methods runs it as the command line does.

const { AI_APP_SETTING, AI_SETTING_CODEC, resolveAppModuleId, effectiveSettingValue, settingIsOn } = require('./ai-app-settings.js');

// Human-readable label + admin-action hint for each feature key returned by getAiReadiness.
const FEATURE_META = Object.freeze({
  formFill: {
    // `FormFillBarUXEnabled` is the assist TOOLBAR only. The SDK now models the whole AI form-fill
    // family, so each capability is reported separately rather than one label implying all four.
    label: 'Form fill assist toolbar',
    action: (f) => `Enable "Form fill assist toolbar" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  formFillSuggestions: {
    label: 'Form fill predictions (edit forms)',
    action: (f) => `Enable "AI form fill predictions" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  formFillSmartPaste: {
    label: 'Form fill smart paste',
    action: (f) => `Enable "Smart paste" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  formFillFiles: {
    label: 'Form fill from files',
    action: (f) => `Enable "Form fill from files" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  nlSearch: {
    label: 'Natural language search',
    action: (f) => `Enable "Natural language search" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  nlChart: {
    label: 'Natural language charts',
    action: (f) => `Enable "Natural language charts" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  summaries: {
    label: 'AI row summaries',
    action: (f) => `Enable "AI row summaries" via the "AI insight cards" setting (${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
  m365: {
    label: 'M365 Copilot integration',
    action: (f) => `Enable "M365 Copilot integration" (setting: ${f.setting}) in Power Platform Admin Center → Environments → Settings → Product → Features.`,
  },
});

/**
 * Pure: given the getAiReadiness result, produce a structured preflight report.
 *
 * `effective` (optional) maps a feature key to `{ value, scope, on }` for that feature's PER-APP
 * setting, as resolved by `effectiveSettingValue`. It exists because the readiness gate and the
 * feature's actual setting are different rows: a gate can read false while the feature is switched
 * on at environment scope and therefore running in every app. Without this, the report tells an
 * operator to go and enable something that is already on.
 *
 * A feature that is IN EFFECT gets no admin action, because there is nothing for an admin to do.
 *
 * @param {{ formFill, nlSearch, nlChart, summaries, m365 }} readiness
 * @param {Record<string, {value?: string, scope?: string, on?: boolean, error?: string}>} [effective]
 * @returns {{ features: Array<{feature, enabled, setting, inEffect?, effectiveValue?, effectiveScope?}>, adminActions: string[] }}
 */
function runPreflight(readiness, effective = {}) {
  const features = [];
  const adminActions = [];

  for (const [key, meta] of Object.entries(FEATURE_META)) {
    const f = readiness[key];
    if (!f) continue;
    // Where a feature's readiness gate IS its own per-app setting (the form-fill toolbar,
    // predictions, files, and M365), the SDK decides `enabled` with its own codec, which — as
    // vendored — knows only the form-fill family's scale, so M365's Off (`1`) reads as enabled.
    // Read that value through this plugin's codec instead. A gate that is a different row (NL search,
    // NL charts, smart paste, summaries) is a boolean the SDK already reads correctly, so it keeps
    // the SDK's answer.
    const enabled = f.setting === AI_APP_SETTING[key] && f.value !== undefined && f.value !== null
      ? settingIsOn(f.value, key) === true
      : f.enabled;
    const eff = effective[key] || {};
    // Only a POSITIVE reading counts. `eff.error` (could not look, or the setting is not
    // provisioned here) must never be read as "in effect" — that would suppress a real admin action.
    const inEffect = eff.on === true;
    // "Platform default" is a SPECIFIC state, not a synonym for "we could not decide". Only a
    // codec-governed feature sitting at its own platform-default value ('0' for most, '1' — Auto —
    // for charts) defers to the platform; an unrecognised value like '3' or 'yes' is simply
    // indeterminate, and calling that "the platform decides" would invent a fact. Both suppress the
    // ✓/✗ claim, but only one earns the explanation.
    const codec = AI_SETTING_CODEC[key];
    const effectiveDefault = eff.on === undefined && !eff.error && codec
      && eff.value !== undefined && String(eff.value).trim() === codec.platformDefault;
    const effectiveIndeterminate = eff.on === undefined && !eff.error && eff.value !== undefined && !effectiveDefault;
    features.push({
      feature: key,
      enabled,
      setting: f.setting,
      ...(eff.value !== undefined ? { effectiveValue: eff.value, effectiveScope: eff.scope } : {}),
      ...(inEffect ? { inEffect: true } : {}),
      ...(effectiveDefault ? { effectiveDefault: true } : {}),
      ...(effectiveIndeterminate ? { effectiveIndeterminate: true } : {}),
    });
    if (!enabled && !inEffect) {
      adminActions.push(meta.action(f));
    }
  }

  return { features, adminActions };
}

/**
 * One feature's line of the readiness report. "Not enabled" is not one state, so there are four:
 * ✓ in effect through a setting the readiness gate does not read; ? at the platform default (the
 * platform decides); ? a value this plugin does not recognise; otherwise ✓ or ✗ from the gate.
 */
function featureLine(f) {
  const label = FEATURE_META[f.feature]?.label || f.feature;
  if (f.inEffect && !f.enabled) {
    // The distinction that matters: running, but not because of anything this app declares.
    return `  ✓ ${label} (${f.setting}) — in effect via the ${f.effectiveScope} setting (value "${f.effectiveValue}"), though the readiness gate reads off\n`;
  }
  if (f.effectiveDefault) {
    // "Platform default" is not off. `0` (Default) for most of these settings and `1` (Auto) for
    // charts defer to the platform, so the feature may well be running; printing ✗ would assert
    // something we cannot see.
    return `  ? ${label} (${f.setting}) — set to the platform default ("${f.effectiveValue}"), so whether it runs is decided by the platform, not by this environment\n`;
  }
  if (f.effectiveIndeterminate) {
    return `  ? ${label} (${f.setting}) — holds an unrecognised value ("${f.effectiveValue}"), so its state cannot be determined from here\n`;
  }
  return `  ${f.enabled ? '✓' : '✗'} ${label} (${f.setting})\n`;
}

/**
 * Reads the readiness gates and each feature's effective setting, and reports them: { features, adminActions, appError? }.
 * `appError` is there only when `app` was named and could not be resolved (the caller warns that only the gates are reported).
 * A failed readiness read is thrown, as the script let it throw; a failed setting read leaves that feature to its gate.
 * @param {{ getAiReadiness: Function, queryRecords: Function }} environment
 * @param {{ app?: string }} input
 */
async function readAiPreflight(environment, { app }) {
  const readiness = await environment.getAiReadiness(app ? { appUniqueName: app } : {});

  // Resolve each feature's ACTUAL setting alongside the gate. The gate only decides whether a
  // build would write an app-scope override; the feature can already be switched on at
  // environment scope (or on by default), in which case reporting it as disabled — and telling an
  // admin to go enable it — is simply wrong. Best-effort: any lookup failure leaves the feature
  // reported from the gate alone, which is the previous behaviour.
  const read = { queryRecords: (entity, opts) => environment.queryRecords(entity, opts) };
  // If `app` was supplied but the app cannot be resolved, the app-scope layer is UNKNOWN, not
  // absent. Falling through to the environment value would be actively harmful: an app that
  // overrides a feature to "0" while the environment holds "2" would be reported as in effect,
  // and the admin action for a genuinely disabled feature would be suppressed. So a failed
  // resolution makes every effective value indeterminate instead.
  const appLookup = app ? await resolveAppModuleId(read, app) : { appModuleId: null };
  const appModuleId = appLookup.appModuleId || null;
  const effective = {};
  for (const key of Object.keys(FEATURE_META)) {
    const setting = AI_APP_SETTING[key];
    if (!setting) continue; // `summaries` is not a per-app on/off setting
    if (appLookup.error) { effective[key] = { error: `app scope unknown: ${appLookup.error}` }; continue; }
    const res = await effectiveSettingValue(read, appModuleId, setting);
    effective[key] = res.error ? { error: res.error } : { value: res.value, scope: res.scope, on: settingIsOn(res.value, key) };
  }
  return { ...runPreflight(readiness, effective), ...(appLookup.error ? { appError: appLookup.error } : {}) };
}

module.exports = { FEATURE_META, runPreflight, featureLine, readAiPreflight };
