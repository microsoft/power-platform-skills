'use strict';
// The closed lists an operation's result may draw an *engine* text field from (engine/contract/result-schema.js). Each is the real set of
// values the producers emit - not a pattern: under safe diagnostics a value that is not a member is a broken contract, and the run
// answers the fixed failure envelope rather than hand the value on or quietly call it 'other'.
//
// The lists are kept here, beside the engine, because the producers still live in scripts/lib. scripts/tests/result-registries.test.js
// holds each list to its producers' source: every literal they emit is a member, and every member is one they emit, so a producer
// that starts to emit a new kind fails that test until it is listed here.

// The kinds of check a verification reports (scripts/host/verify-spec.js and the checkers it delegates to: chart-verify.js,
// schema-feature-contract.js, date-behavior.js, field-security.js, status-reasons-keys.js), plus one `managed-<family>` per family of
// managed binding (engine/managed/managed-bindings.js FAMILIES): verify-spec.js reports a bound group by its family.
const MANAGED_FAMILIES = Object.freeze(['form', 'dashboard', 'rule', 'bpf', 'view', 'chart', 'environmentVariable', 'connectionReference', 'customApi', 'duplicateRule']);
const VERIFY_CHECK_KINDS = Object.freeze([
  'ai-feature', 'ai-summary', 'alternate-key', 'app-ai-description', 'app-main-forms', 'app-role', 'app-table-component', 'app-theme',
  'area-icon', 'area-vectorIcon', 'bpf-roles', 'business-process-flow', 'business-rule', 'chart', 'chart-data', 'chart-description',
  'chart-title', 'chart-type', 'column', 'column-allowed', 'column-required', 'column-type', 'column-visualization', 'command', 'command-button', 'command-state', 'configuration', 'dashboard',
  'dateTimeBehavior', 'entity', 'fieldSecurityAssignment', 'fieldSecurityProfile', 'form', 'form-default', 'form-default-unique',
  'form-active', 'form-content', 'form-field-state', 'form-identities', 'form-order', 'form-order-served', 'form-roles', 'form-subgrid', 'form-timeline', 'form-topology', 'isSecured',
  'job-surface', 'page', 'page-code', 'page-extra', 'page-nav', 'page-no-pageref', 'page-subarea', 'page-verify', 'quick-create', 'quick-find',
  'relationship', 'role', 'role-grant', 'role-grant-privileges', 'role-privileges', 'status-reason', 'subarea',
  'subarea-dashboard-launcher', 'subarea-icon', 'subarea-link', 'subarea-vectorIcon', 'tableFlag', 'view', 'view-active', 'view-columns', 'view-content', 'view-filters',
  'view-sort', 'web-resource',
  ...MANAGED_FAMILIES.map((family) => `managed-${family}`),
]);
// The kinds whose check `name` is what the environment holds rather than what the spec declared: a page the app has that the spec
// does not name, and a managed binding's group (named by the bound record's key). Their names are withheld under safe diagnostics.
const ENVIRONMENT_NAMED_CHECK_KINDS = Object.freeze(['page-extra', ...MANAGED_FAMILIES.map((family) => `managed-${family}`)]);

// The build's phases, in order (engine/support/stages.js PHASES): what a dry run's plan item names as its phase.
const PLAN_PHASES = Object.freeze([
  'solution', 'data-model', 'sample-data', 'web-resources', 'views', 'charts', 'forms', 'business-rules', 'business-process-flows',
  'commands', 'dashboards', 'app-shell', 'pages', 'ai-features', 'security', 'publish',
]);
// The phases a teardown plan groups its steps in (engine/teardown/plan.js planTeardown), as its preview lists them.
const TEARDOWN_PHASES = Object.freeze([
  'ai-summaries', 'app', 'business-process-flows', 'business-rules', 'charts', 'commands', 'dashboards', 'data-model', 'forms',
  'global-choices', 'pages', 'relationships', 'security', 'solution', 'tables', 'views', 'web-resources',
]);
// What a live plan found for an item (scripts/host/sdk-build.js annotateLivePlan and the checks after it).
const PLAN_ITEM_STATES = Object.freeze(['create', 'reuse', 'unknown']);
// The operation a dry run lists beside the plan (engine/features/app/op-diff.js exactMainFormsRemovals), and what its publication names.
const PLAN_ITEM_OPS = Object.freeze(['app-main-forms-removal']);
const PLAN_PUBLICATION_KINDS = Object.freeze(['app']);
// A dry run's command-state answer (scripts/host/sdk-build.js planCommandStatesForDryRun).
const COMMAND_STATE_PLAN_STATUSES = Object.freeze(['skipped', 'unverified', 'planned']);
// The configuration create receipt guard's halts a dry run notes rather than throws (scripts/build-model-app.js runBuildCommand;
// the codes are scripts/lib/configuration-create-*.js's).
const CONFIGURATION_CREATE_CODES = Object.freeze([
  'configuration-create-approval-stale', 'configuration-create-content-conflict', 'configuration-create-context-mismatch',
  'configuration-create-graph-unreadable', 'configuration-create-identity-conflict', 'configuration-create-intent-changed',
  'configuration-create-membership-incomplete', 'configuration-create-mixed-edit', 'configuration-create-pending',
  'configuration-create-persistence-uncertain', 'configuration-create-private-review-required', 'configuration-create-publication-pending',
  'configuration-create-quarantined', 'configuration-create-reconciled', 'configuration-create-row-missing', 'configuration-create-shape-refused',
  'configuration-create-state-busy', 'configuration-create-state-invalid', 'configuration-create-workspace-in-use',
]);
// The states of the read of an app's roles that the design document is labelled with (engine/features/app/app-roles.js appRolesOf).
const APP_ACCESS_STATES = Object.freeze(['absent', 'unreadable', 'read']);
// The fixed words every push preview carries (engine/build/push-preview.js runPushPreview, which takes them from here): engine-owned
// text, so a hosted plan keeps them. Its registry is the one sentence.
const PUSH_PREVIEW_DISCLAIMER = 'A preview reads only. "ready" means the push\'s own checks passed now; it does not approve, lock or guarantee the write, and a "noChange" artifact is still written by an actual push.';
const PUSH_PREVIEW_DISCLAIMERS = Object.freeze([PUSH_PREVIEW_DISCLAIMER]);

module.exports = {
  MANAGED_FAMILIES,
  VERIFY_CHECK_KINDS,
  ENVIRONMENT_NAMED_CHECK_KINDS,
  PLAN_PHASES,
  TEARDOWN_PHASES,
  PLAN_ITEM_STATES,
  PLAN_ITEM_OPS,
  PLAN_PUBLICATION_KINDS,
  COMMAND_STATE_PLAN_STATUSES,
  CONFIGURATION_CREATE_CODES,
  APP_ACCESS_STATES,
  PUSH_PREVIEW_DISCLAIMER,
  PUSH_PREVIEW_DISCLAIMERS,
};
