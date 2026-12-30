'use strict';
// What the AI readiness report (features/app/ai-preflight.js) says of each feature: data only, so the ai.preflight descriptor
// (operations/ai-preflight.js) can name the features in its result schema without loading the report that reads them.

// Human-readable label + admin-action hint for each feature key returned by getAiReadiness.
const FEATURE_META = Object.freeze({
  formFill: {
    // `FormFillBarUXEnabled` is the assist TOOLBAR only. The SDK now models the whole AI form-fill
    // family, so each capability is reported separately rather than one label implying all four.
    label: 'Form fill assist toolbar',
    action: (f) => `Enable "Form fill assist toolbar" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  formFillSuggestions: {
    label: 'Form fill predictions (edit forms)',
    action: (f) => `Enable "AI form fill predictions" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  formFillSmartPaste: {
    label: 'Form fill smart paste',
    action: (f) => `Enable "Smart paste" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  formFillFiles: {
    label: 'Form fill from files',
    action: (f) => `Enable "Form fill from files" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  nlSearch: {
    label: 'Natural language search',
    action: (f) => `Enable "Natural language search" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  nlChart: {
    label: 'Natural language charts',
    action: (f) => `Enable "Natural language charts" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  summaries: {
    label: 'AI row summaries',
    action: (f) => `Enable "AI row summaries" via the "AI insight cards" setting (${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
  m365: {
    label: 'M365 Copilot integration',
    action: (f) => `Enable "M365 Copilot integration" (setting: ${f.setting}) in Power Platform Admin Center \u2192 Environments \u2192 Settings \u2192 Product \u2192 Features.`,
  },
});

module.exports = { FEATURE_META };
