'use strict';
// The one detector of the App Spec features a request uses. The engine's admission (engine/create-with-profile.js, through
// engine/policy.js gate()) and the pure request policy (request-policy.js decideRequest) both call `detectFeatures`, so the two can
// never answer the same spec differently.
//
// Every App Spec feature a mode profile must classify: each top-level key the validators know (app-spec.js, spec-lint.js, every
// engine/contract file they delegate to, and the collections in spec-shape.js), plus the managed facets of eight collections, which are switched separately because they need
// durable ownership records: the seven `reconcile: "declared"` facets, and keyed commands (`commands.managed`). Four of the declared
// facets ship behind a rollout flag (declared-features.js); the others have none - the build always takes the managed path for
// them - so only a profile cell switches those.
//
// A test re-derives the validators' top-level keys from their source, following every engine/contract file they delegate to
// (scripts/tests/helpers/capability-ledger.config.js), and fails when one is missing here, so a key added to any validator cannot
// reach a build without a classification in every profile.
//
// What counts as a USE of a section is the predicate that matches how the build activates it - not mere presence and not
// non-emptiness everywhere. Each section is one of these kinds:
//   list     - absent or [] is nothing to build (unused); a non-empty array is used; any other present value (null, an object, a
//              string) is MALFORMED - the build would refuse or crash on it, and admission must not have to guess;
//   object   - absent is unused; a plain object is used even when empty (the build reads `solution`, `app`, `appShell` and `design`
//              as soon as they exist); any other present value is MALFORMED;
//   ai       - absent or null is unused (the build reads `spec.ai` only when it is neither); any object, `{}` included, is used,
//              because a present `ai` object turns the app's AI settings on (scripts/host/ai-app-settings.js); any other value is
//              MALFORMED;
//   rows     - `sampleData`, an object of row lists keyed by table: used when some table has a row; absent or no rows is unused; a
//              value that is not an object, or a table whose value is not a list, is MALFORMED;
//   scalar   - absent is unused; any present value is used (the validator judges its type; a profile that cannot build the
//              feature refuses it by name whatever the value is).
// `detectFeatures` never throws and never coerces: it runs before validation, on whatever the caller sent.

// The three reconcile contracts are asked only when a spec is looked at (detectFeatures). Every engine loads this module for the
// feature list, so they load at that first look: an engine that runs only no-spec operations never loads them (~70 KiB of code).
const { lazyFunctions } = require('../support/lazy-functions.js');
const { isDeclaredView } = lazyFunctions(() => require('./view-reconcile.js'));
const { isDeclaredChart } = lazyFunctions(() => require('./chart-reconcile.js'));
const { isManagedEntity } = lazyFunctions(() => require('./command-reconcile.js'));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const UNUSED = 'unused';
const USED = 'used';
const MALFORMED = 'malformed';

const KIND_TESTS = Object.freeze({
  list: (v) => (v === undefined ? UNUSED : Array.isArray(v) ? (v.length ? USED : UNUSED) : MALFORMED),
  object: (v) => (v === undefined ? UNUSED : isObject(v) ? USED : MALFORMED),
  ai: (v) => (v === undefined || v === null ? UNUSED : isObject(v) ? USED : MALFORMED),
  rows: (v) => {
    if (v === undefined) return UNUSED;
    if (!isObject(v)) return MALFORMED;
    let any = false;
    for (const key of Object.keys(v)) {
      if (!Array.isArray(v[key])) return MALFORMED;
      if (v[key].length) any = true;
    }
    return any ? USED : UNUSED;
  },
  scalar: (v) => (v === undefined ? UNUSED : USED),
});

// The three facets without a rollout flag are detected with the very predicate the build uses to choose the declared path for an
// entry of the collection (sdk-build.js walks `spec.views`, `spec.charts` and `spec.webResources` and asks each entry).
// engine/features/web-resources/web-resource-reconcile.js isDeclaredWebResource sits in a higher tier (features) than contract/, which may not require it, so its one line is repeated here; a test in
// scripts/tests/engine-profiles.test.js holds the two to the same answers.
const isDeclaredWebResource = (wr) => !!wr && wr.reconcile === 'declared';
const isDeclaredEntry = (entry) => isObject(entry) && entry.reconcile === 'declared';
// A facet is read only from a well-formed list: a malformed one is reported once, as its section.
const someEntry = (key, test) => (spec) => Array.isArray(spec[key]) && spec[key].some((entry) => !!test(entry));

// WHERE a use is, as App Spec paths, for the list an author is given of what a host cannot build (unsupported-items.js). A list's use
// is each of its entries and sampleData's each table with rows; any other section is one place. A facet's use is each entry its own
// test holds for, at the property that makes it one (`leaf`) when that property is the entry's own. A hole in a list is an entry.
const sectionPlaces = (spec, key) => {
  const kind = SECTION_KINDS[key];
  if (kind === 'list') return Array.from(spec[key], (_, index) => [key, index]);
  if (kind === 'rows') return Object.keys(spec[key]).filter((table) => spec[key][table].length).map((table) => [key, table]);
  return [[key]];
};
const entryPlaces = (key, test, leaf) => (spec) => spec[key]
  .flatMap((entry, index) => (test(entry) ? [leaf !== undefined && own(entry, leaf) ? [key, index, leaf] : [key, index]] : []));

/**
 * @typedef {object} SpecFeature
 * @property {string} key
 * @property {string} summary
 * @property {(spec: unknown) => boolean} present whether a spec uses it (a malformed section is not a use)
 * @property {(spec: object) => Array<Array<string|number>>} places where a spec that uses it does, as App Spec paths; asked only of
 *   a spec it is present in
 * @property {string} [rollout] the rollout flag that must be on for the feature to be used
 */

const TOP_LEVEL_ROWS = [
  ['schemaVersion', 'scalar', 'App Spec schema version'],
  ['minimumPluginVersion', 'scalar', 'lowest plugin release the spec needs'],
  ['languageCode', 'scalar', 'authoring language of the labels'],
  // `solution.version` is a configuration write (configuration-artifacts.js usesConfiguration), but it sets the version of the solution
  // the build creates or reuses and keeps no ownership record, so it is part of `solution`, which `hosting` allows; the protected
  // configuration sections that do need records are features of their own, which `hosting` has as `later`.
  ['solution', 'object', 'the solution and publisher the app lives in'],
  ['app', 'object', 'the model-driven app record'],
  ['appShell', 'object', 'navigation (site map) and app shell'],
  ['design', 'object', 'design contract (theme, branding)'],
  ['personas', 'list', 'personas, their jobs and security roles'],
  ['roleGrants', 'list', 'privileges granted to existing security roles'],
  ['entities', 'list', 'tables and columns'],
  // Checked by a validator the main one delegates to (schema-feature-contract.js). The writer keeps an ownership record of each
  // profile it created or adopted (sdk-build.js provisionFieldSecurityProfiles), which is why `hosting` has it as `later`.
  ['fieldSecurityProfiles', 'list', 'field security profiles (who may read or change secured columns)'],
  ['globalChoices', 'list', 'global choices'],
  ['relationships', 'list', 'table relationships'],
  ['forms', 'list', 'main and quick-create forms'],
  ['views', 'list', 'views'],
  ['charts', 'list', 'charts'],
  ['dashboards', 'list', 'dashboards'],
  ['businessRules', 'list', 'business rules'],
  ['businessProcessFlows', 'list', 'business process flows'],
  ['duplicateDetectionRules', 'list', 'duplicate detection rules'],
  ['commands', 'list', 'command bar buttons'],
  ['commandStates', 'list', 'command visibility and enable rules'],
  ['webResources', 'list', 'web resources'],
  ['pages', 'list', 'generative pages'],
  ['sampleData', 'rows', 'sample records'],
  ['ai', 'ai', 'AI features (Copilot, prompts)'],
  ['environmentVariables', 'list', 'environment variables (protected configuration)'],
  ['connectionReferences', 'list', 'connection references (protected configuration)'],
  ['customApis', 'list', 'Custom APIs (protected configuration)'],
  ['configurationIdentity', 'scalar', 'identity of protected configuration items'],
  ['createIdentity', 'scalar', 'deterministic ids for created components'],
];

// How each top-level key is activated, for the report and the tests (the table in the module comment, as data).
const SECTION_KINDS = Object.freeze(Object.fromEntries(TOP_LEVEL_ROWS.map(([key, kind]) => [key, kind])));

const sectionState = (spec, key) => KIND_TESTS[SECTION_KINDS[key]](own(spec, key) ? spec[key] : undefined);

/** @type {readonly SpecFeature[]} */
const TOP_LEVEL = Object.freeze(TOP_LEVEL_ROWS.map(([key, , summary]) => Object.freeze({
  key, summary, present: (spec) => isObject(spec) && sectionState(spec, key) === USED, places: (spec) => sectionPlaces(spec, key),
})));

/** @type {readonly SpecFeature[]} */
const MANAGED_FACETS = Object.freeze([
  ...[
    ['forms', 'forms', 'managed form layouts (reconcile: declared)'],
    ['dashboards', 'dashboards', 'managed dashboards (reconcile: declared)'],
    ['businessRules', 'rules', 'managed business rules (reconcile: declared)'],
    ['businessProcessFlows', 'bpf', 'managed business process flows (reconcile: declared)'],
  ].map(([key, flag, summary]) => ({ key: `${key}.declared`, section: key, summary, test: someEntry(key, isDeclaredEntry), places: entryPlaces(key, isDeclaredEntry, 'reconcile'), rollout: `declared:${flag}` })),
  ...[
    ['views', isDeclaredView, 'managed views (reconcile: declared)'],
    ['charts', isDeclaredChart, 'managed charts (reconcile: declared)'],
    ['webResources', isDeclaredWebResource, 'managed web resource content (reconcile: declared)'],
  ].map(([key, isDeclared, summary]) => ({ key: `${key}.declared`, section: key, summary, test: someEntry(key, isDeclared), places: entryPlaces(key, isDeclared, 'reconcile') })),
  // A command bar with a keyed command (commands[].key, or a key on a nested child) takes the managed path: the build asks
  // isManagedEntity of each table's commands (scripts/host/sdk-build.js, its commands phase) and plans the bar against the binding
  // store (engine/features/commands/reconcile.js), which refuses without one. A keyed command anywhere in the list makes its table's
  // group keyed, so asking the whole list is the build's question asked once. Unkeyed commands stay the plain `commands` feature.
  { key: 'commands.managed', section: 'commands', summary: 'managed command bars (keyed commands)', test: (spec) => Array.isArray(spec.commands) && isManagedEntity(spec.commands),
    places: entryPlaces('commands', (command) => isManagedEntity([command]), 'key') },
].map(({ key, section, summary, test, places, rollout }) => Object.freeze({
  key, summary, places, ...(rollout ? { rollout } : {}),
  present: (spec) => isObject(spec) && sectionState(spec, section) === USED && test(spec),
})));

// The facets that put the maker's own code into the app, switched apart from their section so a profile can allow web resources
// and forms while it holds back the code they would run. Each is detected the way the build reads it:
//   webResources.script - a web resource whose content a browser can run as code in the app's session. Read conservatively, as an
//                         allow-list of the types that are certainly inert: a style sheet (css) and the raster images (png, jpg,
//                         gif, ico). Every other entry counts - a script (js), a page (html), a transform (xsl, xslt), an svg (it
//                         can hold script), xml and resx (served as XML, which can carry an XHTML script), and a type that is absent,
//                         empty, unknown or not text: the build and the validators read `String(wr.type || 'js').toLowerCase()`
//                         (web-resource-content.js, app-spec.js), so an entry with no type is a script, and `["js"]` reads as one;
//   forms.events        - a form with event handlers: the build wires `f.events || []` (build/writer/plan.js, forms.js), so any
//                         present value that is not an empty list counts; a malformed one is the validator's to refuse, and a
//                         profile that does not allow handlers refuses it by name rather than letting it reach that check.
// Neither converts a value (no String() of a caller's object), so detection still never throws.
const INERT_WEB_RESOURCE_TYPES = Object.freeze(['css', 'png', 'jpg', 'gif', 'ico']);
const isScriptWebResource = (wr) => isObject(wr) && !(typeof wr.type === 'string' && INERT_WEB_RESOURCE_TYPES.includes(wr.type.toLowerCase()));
const hasFormEvents = (form) => isObject(form) && (Array.isArray(form.events) ? form.events.length > 0 : !!form.events);

/** @type {readonly SpecFeature[]} */
const SCRIPT_FACETS = Object.freeze([
  ['webResources.script', 'webResources', 'web resources a browser can run as code (script, HTML, XSL, SVG, XML)', isScriptWebResource], // the whole entry: no value of `type` alone makes its content inert
  ['forms.events', 'forms', 'form event handlers', hasFormEvents, 'events'],
].map(([key, section, summary, test, leaf]) => Object.freeze({
  key, summary, places: entryPlaces(section, test, leaf),
  present: (spec) => isObject(spec) && sectionState(spec, section) === USED && someEntry(section, test)(spec),
})));

const SPEC_FEATURES = Object.freeze([...TOP_LEVEL, ...MANAGED_FACETS, ...SCRIPT_FACETS]);
const TOP_LEVEL_KEYS = Object.freeze(TOP_LEVEL.map((f) => f.key));

/**
 * The features a spec uses, in catalogue order, and the top-level sections whose value is of a type the build cannot read. A spec
 * that is not an object uses nothing and has nothing malformed: what it is is the caller's to report (request-policy.js).
 * @param {unknown} spec
 * @returns {{ used: SpecFeature[], malformed: Array<{ code: 'section-malformed', path: string[] }> }}
 */
function detectFeatures(spec) {
  if (!isObject(spec)) return { used: [], malformed: [] };
  const malformed = TOP_LEVEL_KEYS.filter((key) => sectionState(spec, key) === MALFORMED).map((key) => ({ code: 'section-malformed', path: [key] }));
  return { used: SPEC_FEATURES.filter((feature) => feature.present(spec)), malformed };
}

/** @param {unknown} spec @returns {SpecFeature[]} the features this spec uses, in catalogue order */
function featuresUsedBy(spec) {
  return detectFeatures(spec).used;
}

module.exports = { SPEC_FEATURES, TOP_LEVEL_KEYS, SECTION_KINDS, detectFeatures, featuresUsedBy };
