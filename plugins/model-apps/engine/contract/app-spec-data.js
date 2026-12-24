'use strict';
// Constants of the App Spec contract (app-spec.js) that are read without it: an operation's descriptor (its input schema, the checks
// admission runs) and the engine's services read them when an engine is built, and an engine that runs no spec operation must not
// load the whole contract for them. app-spec.js takes each from here, so there is one definition.

// Valid validation profiles. `deploy` (default) is the strictest - every page must be implemented
// (a real .tsx). `design`/`plan` allow intent-only pages (author designs pages before generate-pages
// writes their .tsx). `structural` ignores page implementation (teardown/cleanup only cares about refs).
// See docs/app-builder-design.md section 7.1.
const VALIDATION_PROFILES = Object.freeze(['design', 'plan', 'deploy', 'structural']);

// A canonical GUID (used to validate an author-pinned forms[].formId, which is interpolated UNQUOTED into
// an Edm.Guid OData filter). Anchored so it can neither over-match nor be an injection seam.
const FORM_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A plugin version: digits and dots, an optional -/+ suffix. A spec's `minimumPluginVersion` is judged by it, and the engine checks
// the version a host hands it by the same rule (services.js).
const isPluginVersion = (value) => typeof value === 'string' && /^\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/.test(value);

module.exports = { VALIDATION_PROFILES, FORM_GUID_RE, isPluginVersion };
