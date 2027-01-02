'use strict';
// Constants of the App Spec contract (app-spec.js), and its rule on how long a name can be, that are read without it: an operation's descriptor (its input schema, the checks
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

// The longest unique names a build can make or use, all live-verified, because the definitions promise more than the service takes. Of an app, publisher
// prefix included, 40: its column says 100 (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule), and 41 are
// refused with HTTP 400, code 0x80050135 and no words. Of a solution 50: its column says 65. Of a choice list 225: one can be made with 256, but it is
// read by its name in the address of a request, and from 226 on that is an HTTP 400 with an HTML page.
const APP_UNIQUE_NAME_MAX = 40;
const SOLUTION_UNIQUE_NAME_MAX = 50;
const CHOICE_LIST_NAME_MAX = 225;

/**
 * The names of `spec` that are too long for Dataverse, each in one text with the name, its length, the limit and the way on. Dataverse refuses such
 * a name only when it is sent: of the app, after its tables are made. A name is never shortened here: a later build finds the app by it.
 */
function nameLengthProblems(spec) {
  const { solution, app, globalChoices } = spec;
  const problems = [];
  const tooLong = (what, name, max) => `${what} '${name}' is ${name.length} characters long, and Dataverse takes at most ${max}`;
  if (solution && typeof solution.uniqueName === 'string' && solution.uniqueName.length > SOLUTION_UNIQUE_NAME_MAX) {
    problems.push(`${tooLong('solution.uniqueName', solution.uniqueName, SOLUTION_UNIQUE_NAME_MAX)}. State a shorter one; solution.displayName can stay as it is.`);
  }
  // A derived name only leaves characters out of the prefix and the display name, so the rule that makes it is loaded only where the two are long enough.
  const isNamed = app && (app.uniqueName || (app.name && solution && solution.publisherPrefix));
  if (isNamed && String(app.uniqueName || `${solution.publisherPrefix}_${app.name}`).length > APP_UNIQUE_NAME_MAX) {
    const unique = require('./app-unique-name.js').appUniqueName(spec);
    if (unique.length > APP_UNIQUE_NAME_MAX) {
      problems.push(app.uniqueName
        ? `${tooLong('app.uniqueName', unique, APP_UNIQUE_NAME_MAX)}. State a shorter one; app.name can stay as it is.`
        : `${tooLong("the app's unique name", unique, APP_UNIQUE_NAME_MAX)}. It is made from solution.publisherPrefix and app.name. State a shorter app.uniqueName; `
          + 'app.name can stay as it is. If this app is already there and you renamed it, state the unique name it has.');
    }
  }
  for (const list of Array.isArray(globalChoices) ? globalChoices : []) {
    if (list && typeof list.name === 'string' && list.name.length > CHOICE_LIST_NAME_MAX) {
      problems.push(`${tooLong('globalChoices[]: name', list.name, CHOICE_LIST_NAME_MAX)} where it is read by name, as a build does. State a shorter one; its displayName can stay as it is.`);
    }
  }
  return problems;
}

module.exports = { VALIDATION_PROFILES, FORM_GUID_RE, isPluginVersion, APP_UNIQUE_NAME_MAX, nameLengthProblems };
