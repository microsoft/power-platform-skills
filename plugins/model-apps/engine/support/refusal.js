'use strict';
// The build's deterministic refusal, moved unchanged out of host/retry-policy.js (which re-exports both): a module that only refuses -
// the phase list (support/stages.js), read by every entry script - takes it from here without loading the retry policy and the HTTP
// client the policy reads answers through.

// THE CODES A FAILURE KEEPS for a host that embeds the engine. Such a host is not handed what was thrown - the engine does not look
// into a thrown value it did not always read (engine/redaction.js) - so a failure's machine-readable code would be lost with it.
// A code is carried when it is one of the codes on THIS list: each a fixed word of this repository's, given a failure at a site of
// the engine's that names it - `refusal` below; a data fix's refusal (data/fix-runner.js); a build halt (transport/halt.js); a
// create stop (contract/creates-identity.js); the Power Apps client's refusals (transport/power-apps-service-client.js); a
// promotion plan's input (read/promotion-plan.js); a missing port's refusal (support/required-ports.js PORT_MISSING, read from
// that module's source by the generator, as another plugin ships the module byte for byte). The list is generated from those
// sites (evals/model-apps/suite/scripts/tests/helpers/failure-codes.js prints it) and redaction-engine-rule.test.js holds it to them.
// It is MEMBERSHIP that makes a code eligible, found by ONE look at the failure (`listedCode`), not who made the failure: a host's
// own error whose code is listed carries it too, and a code deleted or replaced on the failure before it is handed over changes
// what is carried. What is carried is the list's own string, and it is read like any text the run hands over.
// A code a failure has any other way is not carried: docs/architecture/hosted-operations.md, "What an answer is read for".
const FAILURE_CODES = Object.freeze([
  // a data fix (data/fix-runner.js)
  'DATA_FIX_ALREADY_APPLIED', 'DATA_FIX_ALREADY_REVERTED', 'DATA_FIX_APPROVAL_MISMATCH', 'DATA_FIX_BUSY',
  'DATA_FIX_IDENTITY_UNREADABLE', 'DATA_FIX_JOURNAL_UNREADABLE', 'DATA_FIX_LEASE_MISMATCH', 'DATA_FIX_MAX_ROWS_REQUIRED',
  'DATA_FIX_NOT_APPLIED', 'DATA_FIX_OUTCOME_UNKNOWN', 'DATA_FIX_PLAN_ID_INVALID', 'DATA_FIX_PLAN_INVALID',
  'DATA_FIX_PLAN_NOT_READ_ONLY', 'DATA_FIX_PLAN_TAMPERED', 'DATA_FIX_REMAINING_INVALID', 'DATA_FIX_REQUEST_INVALID',
  'DATA_FIX_REVERTED',
  // the build's refusals (`refusal`)
  'COLUMN_NOT_SECURED', 'COLUMN_SECURITY_UNREAD', 'DATETIME_BEHAVIOR_UNCONFIRMED', 'DATETIME_BEHAVIOR_UNVERIFIED',
  'FIELD_SECURITY_PROFILE_UNKNOWN', 'FIELD_SECURITY_PROFILE_UNRESOLVED', 'LANGUAGE_UNRESOLVED', 'PATH_NOT_FOUND',
  'PUSH_OUTCOME_UNKNOWN', 'PUSH_SAVED_NOT_RECORDED', 'SAMPLE_DATA_MATCH_AMBIGUOUS', 'SAMPLE_DATA_OUTCOME_UNKNOWN',
  'SAMPLE_DATA_ROWS_NOT_THERE', 'SAMPLE_DATA_VIEW_UNAVAILABLE', 'bpf-backing-unproved', 'business-rule-unavailable-after-create', 'managed-dashboard-unsettled',
  'managed-form-unsettled', 'managed-not-settled', 'managed-publication-unconfirmed', 'metadata-not-ready',
  'workflow-state-path-unavailable', 'workspace-copy-unsent-edits',
  // a build halt made with a literal code (transport/halt.js)
  'APP_MAIN_FORMS_EXACT_UNAUTHORIZED', 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', 'SAMPLE_DATA_INACTIVE_STATUS', 'SAMPLE_DATA_KEY_REPEATED', 'SAMPLE_DATA_PARENT_NOT_ADDED',
  'SAMPLE_DATA_STATE_UNREAD', 'already-exists', 'alt-key-name-length-not-set', 'app-copy-unpushed-edits', 'app-header-unpublished',
  'app-name-taken', 'app-role-link-unproved', 'bpf-role-grant-failed', 'bpf-role-unresolved', 'bpf-unique-name-conflict', 'configuration-intent-invalid',
  'configuration-prerequisite-not-applied', 'form-page-embeds-incomplete', 'grant-view-unavailable', 'language-not-provisioned',
  'localized-label-language-not-provisioned', 'managed-binding-store-unreadable', 'pages-binding-reference-conflict',
  'pages-blank-provenance', 'pages-creation-receipt-failed', 'pages-dangling-navref', 'pages-duplicate-name-create',
  'pages-existence-failed', 'pages-griffel-shorthand', 'pages-identity-conflict', 'pages-malformed-navref',
  'pages-manifest-corrupt', 'pages-nav-parity', 'pages-parser-unavailable', 'pages-publish-failed', 'pages-read-throttled',
  'pages-removed', 'pages-requires-app', 'pages-shared-across-apps', 'pages-shared-check-failed', 'pages-sitemap-read-failed',
  'pages-solution-type-unreadable', 'pages-source-not-utf8', 'pages-source-unreadable', 'pages-stray-pageref',
  'pages-update-identity-mismatch', 'publication-risk-accepted', 'publication-risk-record-unconfirmed', 'publication-withheld',
  'publish-owed', 'reconciled-publish-failed', 'relationship-name-taken', 'role-grant-duplicate-target', 'role-grant-failed',
  'role-grant-persona-overlap', 'role-grant-unresolved', 'sample-rows-refused', 'save-conflict', 'save-conflict-unreadable', 'security-role-failed', 'sitemap-removal-unapproved',
  'table-list-unreadable', 'table-probe-inconclusive', 'throttle-budget-exhausted', 'version-conflict', 'view-continuation-refused',
  'view-filter-label-unresolved', 'workspace-copy-unreadable',
  // a create stop (contract/creates-identity.js)
  'create-completion-required', 'create-identity-conflict', 'create-identity-invalid', 'create-identity-unsupported',
  'create-identity-unverified', 'create-outcome-unknown', 'create-ownership-required',
  // the Power Apps client (transport/power-apps-service-client.js)
  'POWER_APPS_METHOD_REFUSED', 'POWER_APPS_REQUEST_FAILED', 'POWER_APPS_TOKEN_UNAVAILABLE', 'POWER_APPS_URL_REFUSED',
  // a promotion plan's input (read/promotion-plan.js)
  'PROMOTION_PLAN_INPUT_INVALID',
  // a missing port (support/required-ports.js)
  'PORT_MISSING',
]);
const LISTED = new Map(FAILURE_CODES.map((code) => [code, code]));

/**
 * The listed code `failure` carries, or undefined: ONE look at the failure's OWN DATA descriptor `code`. No getter is run, nothing
 * inherited is read, nothing is coerced, and the member is not read again: a code that is a getter, sits on a prototype, is not a
 * primitive string or is not on the list is none, and so is the code of a value whose descriptor cannot be looked at (a Proxy
 * whose trap throws). The answer is the list's own string, never the failure's.
 * See https://tc39.es/ecma262/#sec-reflect.getownpropertydescriptor
 */
function listedCode(failure) {
  if (failure === null || (typeof failure !== 'object' && typeof failure !== 'function')) return undefined;
  let descriptor;
  try {
    descriptor = Reflect.getOwnPropertyDescriptor(failure, 'code');
  } catch {
    return undefined;
  }
  if (descriptor === undefined || !('value' in descriptor) || typeof descriptor.value !== 'string') return undefined;
  return LISTED.get(descriptor.value);
}

// An error that says a run again cannot change it. `refusal` makes one; `neverRetry` marks one that exists. The message is the maker's to read and nobody's to judge.
function refusal(message, props = {}) {
  const { cause, ...rest } = props;
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { transient: false }, rest);
}
function neverRetry(error) {
  if (error && typeof error === 'object') error.transient = false;
  return error;
}

module.exports = { refusal, neverRetry, listedCode, FAILURE_CODES };
