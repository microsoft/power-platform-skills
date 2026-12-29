'use strict';
// The early check: everything in an App Spec that a build under this profile would be refused for, in one list, for the answer of the
// operations a spec is checked with while it is written (spec.validate, spec.lint, spec.render) - so its author hears it before a plan
// or a build is made. Pure, and loaded only by an engine whose profile refuses something (create-with-profile.js): under `local` there
// is nothing to list and nothing of this runs.
//
// It decides nothing. The list is request-policy.js judgeSpec's own refusals - the judgement a plan or a build is refused by - with
// WHERE each one is and WHAT the author can do added. So an item is here exactly when a build would be refused for it, a new feature
// or rule is listed without a change to this file (with the general options below), and an empty list means the spec would be
// admitted. Nothing is ever taken out of the spec: each option is the author's to choose.

const { judgeSpec, KINDS_RULE, MAX_PLACES } = require('./request-policy.js');
const { SPEC_FEATURES } = require('./spec-features.js');

const FEATURES = new Map(SPEC_FEATURES.map((f) => [f.key, f]));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const REMOVE = 'Take it out of the App Spec.';
// The local command line's profile refuses no part of a spec, so this option is always a true one - except for a feature whose rollout
// flag is off, which is off there too, and a missing solution name, which is simply to be given.
const LOCAL = 'Keep it, and build this app with the local skill, which supports it.';
const PLAIN = 'Take out "reconcile": the component is then built without managed reconciliation.';

// What else an author can do about a feature, where there is more to say than REMOVE. `change` is another way to much the same result
// that the App Spec has; it is offered only when the profile has every feature it `needs` on and the server has it enabled, so it
// never leads to another refusal.
const FEATURE_OPTIONS = Object.freeze({
  dashboards: { change: 'Show the same figures with views and charts on the tables.', needs: ['views', 'charts'] },
  businessRules: { change: 'Where it is enough, mark the column required, or the form field read-only or hidden.', needs: ['entities', 'forms'] },
  businessProcessFlows: { change: 'Track the stage in a Choice column, with views and charts over it.', needs: ['entities', 'views', 'charts'] },
  pages: { change: 'Use forms, views and charts for the same information.', needs: ['forms', 'views', 'charts'] },
  fieldSecurityProfiles: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the profile up.' },
  duplicateDetectionRules: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the rule up.' },
  environmentVariables: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the variable up.' },
  connectionReferences: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the connection reference up.' },
  customApis: { remove: 'Take it out of the App Spec, and have a developer register the Custom API.' },
  ...Object.fromEntries(['forms', 'dashboards', 'businessRules', 'businessProcessFlows', 'views', 'charts', 'webResources'].map((key) => [`${key}.declared`, { remove: PLAIN }])),
  'commands.managed': { remove: 'Take out the keys of the commands: the command bar is then built without managed reconciliation.' },
  'forms.events': { remove: 'Take the event handlers out of the form.' },
});

// For each rule: where its refusal is, from the details it carries (request-policy.js ruleRefusals), and what the author can do.
const TABLE_ASPECTS = Object.freeze({
  'ai-summary': { at: () => [], remove: 'Turn the table\'s summary off in the App Spec (ai.summaries).' },
  icon: { at: (table) => [own(table, 'icon') ? 'icon' : 'vectorIcon'], remove: 'Take the icon out of the table.' },
  'default-views': { at: () => ['enrichDefaultViews'], remove: 'Take out "enrichDefaultViews".' },
  'column-visualization': { at: (table, d) => ['columns', d.columnIndex, 'visualization'], remove: 'Take the visualization out of the column.' },
});
const entryAt = (leaf) => (spec, d) => [d.section, d.index, leaf];
const tableAt = (spec, d) => ['sampleData', Object.keys(spec.sampleData)[d.index]];
const RULE_ITEMS = Object.freeze({
  solutionRequired: { at: () => ['solution', 'uniqueName'], options: () => ({ change: 'Name the solution the app is built into (solution.uniqueName).', local: false }) },
  existingTableUnchanged: {
    at: (spec, d) => ['entities', d.index, ...TABLE_ASPECTS[d.aspect].at(spec.entities[d.index], d)],
    options: (d) => ({ remove: TABLE_ASPECTS[d.aspect].remove }),
  },
  inlineContent: { at: entryAt('contentPath'), options: () => ({ change: 'Give the file\'s content in the App Spec: content (text) or contentBase64 (binary).' }) },
  sampleDataKeyed: { at: tableAt, options: () => ({ change: 'Give every row its own primary name.', remove: 'Leave this table\'s sample rows out.' }) },
  sampleDataBounded: { at: tableAt, options: () => ({ change: 'Send fewer rows at a time.', remove: 'Leave this table\'s sample rows out.' }) },
  noAssignment: { at: entryAt('assignTo'), options: () => ({ remove: 'Take out "assignTo", and have an administrator of the environment assign it.' }) },
  chartMeasurePrimaryCount: { at: entryAt('measure'), options: () => ({ change: 'Take out "measure", or set it to "count".' }) },
});
const SHAPE_OPTIONS = Object.freeze({ change: 'Correct this part of the App Spec first; what else it holds is then checked in full.', local: false });

const optionsOf = ({ change, remove, local = true }) => [
  ...(remove ? [{ action: 'remove', text: remove }] : []),
  ...(change ? [{ action: 'change', text: change }] : []),
  ...(local ? [{ action: 'local', text: LOCAL }] : []),
];

// Where a feature is used and what can be done about it: for one the profile or a flag refuses, and for a kind the server has not enabled.
function featureUse(key, { code }, profile, { spec, enabledKinds }) {
  const { change, needs = [], remove = REMOVE } = own(FEATURE_OPTIONS, key) || {};
  const offered = needs.every((need) => profile.features[need] === 'on' && (enabledKinds === undefined || enabledKinds.includes(need)));
  return { places: FEATURES.get(key).places(spec), options: optionsOf({ remove, change: offered ? change : undefined, local: code !== 'FEATURE_DISABLED' }) };
}

function itemOf(refusal, profile, request) {
  const d = refusal.details;
  if (!refusal.rule) return { kind: 'feature', id: d.feature, ...featureUse(d.feature, refusal, profile, request) };
  if (refusal.rule === KINDS_RULE) return { kind: 'rule', id: KINDS_RULE, ...featureUse(d.kind, refusal, profile, request) };
  // A rule this file has no row for is still listed, at the entry its refusal names.
  const { at = () => (d.section === undefined ? [] : [d.section, d.index]), options = () => ({ remove: REMOVE }) } = own(RULE_ITEMS, refusal.rule) || {};
  return { kind: 'rule', id: refusal.rule, places: [at(request.spec, d)], options: optionsOf(options(d)) };
}

const shapeItems = ({ details }) => (details.findings || [{ code: 'not-an-object', path: [] }])
  .map((f) => ({ kind: 'shape', id: f.code, places: [f.path], options: optionsOf(SHAPE_OPTIONS) }));

// The name the spec gives what is at a path: that of the innermost thing on the way to it that has one. Labels may be maps by language,
// so only text counts.
const NAME_KEYS = Object.freeze(['name', 'persona', 'label', 'displayName', 'schemaName', 'uniqueName', 'role']);
function nameAt(spec, path) {
  if (path[0] === 'sampleData') return path[1];
  let name;
  let holder = spec;
  for (const key of path) {
    holder = holder !== null && typeof holder === 'object' ? own(holder, key) : undefined;
    if (!isObject(holder)) continue;
    const named = NAME_KEYS.map((k) => own(holder, k)).find((v) => typeof v === 'string' && v.trim());
    if (named !== undefined) name = named;
  }
  return name;
}

/**
 * What a build of `spec` would be refused for, whole: every feature the profile does not have on (or whose rollout flag is off), every
 * rule the spec breaks, every kind the server has not enabled, and every part whose shape the rules cannot read. Each item is
 * { code, kind, id, path, item?, count, message, options: [{ action, text }] } (request-policy.js UNSUPPORTED_RESULT).
 * @param {object} profile
 * @param {{ operation: string, spec: unknown, rollout?: Record<string, boolean>, enabledKinds?: string[] }} request the spec AS GIVEN,
 *   which is what a build's admission reads: a legacy spec is migrated only after it
 * @returns {object[]} [] when a build would be admitted
 */
function unsupportedIn(profile, request) {
  const { spec } = request;
  const { malformed, refusals } = judgeSpec(profile, request);
  const judged = [
    ...(malformed ? shapeItems(malformed).map((item) => ({ code: malformed.code, message: malformed.message, ...item })) : []),
    ...refusals.map((r) => ({ code: r.code, message: r.message, ...itemOf(r, profile, request) })),
  ];
  // A rule is refused once per place and a feature once per spec, so the places of one kind of item are brought together before they
  // are counted.
  const groups = new Map();
  for (const { places, ...item } of judged) {
    const key = JSON.stringify([item.id, item.message]);
    const group = groups.get(key);
    if (!group) groups.set(key, { item, places: [...places] });
    else for (const place of places) group.places.push(place);
  }
  return [...groups.values()].flatMap(({ item: { code, kind, id, message, options }, places }) => {
    const each = (path, count) => {
      const item = nameAt(spec, path);
      return { code, kind, id, path, ...(item === undefined ? {} : { item }), count, message, options };
    };
    return places.length > MAX_PLACES ? [each(places[0].slice(0, 1), places.length)] : places.map((path) => each(path, 1));
  });
}

module.exports = { unsupportedIn, FEATURE_OPTIONS, RULE_ITEMS };
