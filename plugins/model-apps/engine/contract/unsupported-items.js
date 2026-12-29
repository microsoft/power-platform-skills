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

const { judgeSpec, sampleTableAt, KINDS_RULE, MAX_PLACES, MAX_SAMPLE_ROWS_PER_TABLE } = require('./request-policy.js');
const { ID_MEASURES, isDeclaredChart } = require('./chart-reconcile.js');
const { SPEC_FEATURES } = require('./spec-features.js');

const FEATURES = new Map(SPEC_FEATURES.map((f) => [f.key, f]));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const REMOVE = 'Take it out of the App Spec.';
// The local command line's profile refuses no part of a spec, so this option is offered unless its own validation or its build would stop
// at the same part (each rule's `local`, below), a rollout flag is off, or the part is simply to be given (a missing solution name).
const LOCAL = 'Keep it, and build this app with the local skill, which supports it.';
// How to give up managed reconciliation (`managed` options): what to take out, `reconcile` and whatever only a managed component may hold,
// so that what is left is a valid component without it. What that leads to is said only where nothing else refuses the entry (withResult).
const MANAGED = Object.freeze({
  forms: 'Take out "reconcile", and every field option that is set to false.',
  dashboards: 'Take out "reconcile", and "description" if it is empty.',
  businessRules: 'Take out "reconcile", and what only a managed rule can have: "conditionLogic", the AllForms scope, and any SetDefaultValue, ShowErrorMessage or Recommendation action.',
  businessProcessFlows: 'Take out "reconcile", and the "key" of every stage and step; give the flow its stages if it lists none.',
  views: 'Take out "reconcile", "viewId" and "linkEntities", and write each column as its name alone.',
  charts: 'Take out "reconcile" and "title".',
  webResources: 'Take out "reconcile".',
});
const BUILT_PLAIN = ' What it describes is then built without managed reconciliation.';
const STILL_APPLIES = ' What else this list says of it still applies.';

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
  ...Object.fromEntries(Object.entries(MANAGED).map(([key, remove]) => [`${key}.declared`, { remove, managed: true }])),
  'commands.managed': { remove: 'Take out the "key" and the "rowId" of every command and menu button of the table.', managed: true },
  'webResources.script': { remove: 'Take the web resource out of the App Spec.' },
  'forms.events': { remove: 'Take the event handlers out of the form.' },
});

// For each rule: where its refusal is, from the details it carries (request-policy.js ruleRefusals), and what the author can do.
const TABLE_ASPECTS = Object.freeze({
  'ai-summary': { at: () => [], remove: 'Turn the table\'s summary off in the App Spec (ai.summaries).' },
  icon: { at: (table) => [own(table, 'icon') ? 'icon' : 'vectorIcon'], remove: 'Take "icon" and "vectorIcon" out of the table.' },
  'default-views': { at: () => ['enrichDefaultViews'], remove: 'Take out "enrichDefaultViews".' },
  'column-visualization': { at: (table, d) => ['columns', d.columnIndex, 'visualization'], remove: 'Take the visualization out of the column.' },
});
// What to do about rows the keyed rule refuses. Two things can be wrong, and the refusal names the first only: rows that share an alternate
// key, which Dataverse refuses, and names that find no row. Each is asked for by itself, so the advice is whole: following it is enough.
function keyedOptions(spec, index) {
  const { entity, rows, refusedKey } = sampleTableAt(spec, index);
  const { problem, stops } = refusedKey();
  const primary = isObject(entity.primaryAttribute) && typeof entity.primaryAttribute.schemaName === 'string' ? entity.primaryAttribute.schemaName.toLowerCase() : null;
  const steps = [];
  if (primary && refusedKey(rows.map((row, i) => ({ ...row, [primary]: `row ${i}` }))).refused) steps.push('Let no two rows have the same value in an alternate key.');
  if (!steps.length || refusedKey(rows, { ...entity, alternateKeys: [] }).refused) {
    if (!primary) steps.push('Name the table\'s primary name column (primaryAttribute), and give every row its own value in it.');
    else if (problem && problem.miscased && problem.miscased.column === primary) steps.push('Write the primary name column by its logical name, in lower case, in every row, and give every row its own value in it.');
    else steps.push('Give every row its own primary name.');
  }
  if (problem && [problem.kind, problem.names].some((kind) => kind === 'same-text' || kind === 'key-duplicate')) steps.push('Values that differ only in letter case, accents or trailing spaces are the same to Dataverse.');
  if (rows.length > MAX_SAMPLE_ROWS_PER_TABLE) steps.push(`Send at most ${MAX_SAMPLE_ROWS_PER_TABLE} rows at a time.`);
  // Rows without a key are a warning on the command line, which adds them to an empty table; rows that share one stop it too.
  return { change: steps.join(' '), remove: 'Leave this table\'s sample rows out.', local: !stops };
}
// The command line sends the same one lookup, whole, so it is no way out for a lookup too long for Dataverse.
const boundedOptions = (spec, { index, filterLength }) => ({
  change: filterLength === undefined ? 'Send fewer rows at a time.' : 'Send fewer rows at a time, or give them shorter key values.',
  remove: 'Leave this table\'s sample rows out.', local: !sampleTableAt(spec, index).longLookup(),
});
// A chart's series is its table's primary id, of which only a count has a meaning. The command line refuses any other measure of a managed
// chart; one of a chart that is not managed it sends unchecked, so it is not offered as a way to build that either.
const localTakes = (chart) => ID_MEASURES.includes(isDeclaredChart(chart) && typeof chart.measure === 'string' ? chart.measure.toLowerCase() : chart.measure);
const entryAt = (leaf) => (spec, d) => [d.section, d.index, leaf];
const tableAt = (spec, d) => ['sampleData', Object.keys(spec.sampleData)[d.index]];
const RULE_ITEMS = Object.freeze({
  solutionRequired: { at: () => ['solution', 'uniqueName'], options: () => ({ change: 'Name the solution the app is built into (solution.uniqueName).', local: false }) },
  existingTableUnchanged: {
    at: (spec, d) => ['entities', d.index, ...TABLE_ASPECTS[d.aspect].at(spec.entities[d.index], d)],
    options: (d) => ({ remove: TABLE_ASPECTS[d.aspect].remove }),
  },
  inlineContent: { at: entryAt('contentPath'), options: () => ({ change: 'Give the file\'s content in the App Spec: content (text) or contentBase64 (binary).' }) },
  sampleDataKeyed: { at: tableAt, options: (d, spec) => keyedOptions(spec, d.index) },
  sampleDataBounded: { at: tableAt, options: (d, spec) => boundedOptions(spec, d) },
  noAssignment: { at: entryAt('assignTo'), options: () => ({ remove: 'Take out "assignTo", and have an administrator of the environment assign it.' }) },
  chartMeasurePrimaryCount: { at: entryAt('measure'), options: (d, spec) => ({ change: 'Take out "measure", or set it to "count".', local: localTakes(spec.charts[d.index]) }) },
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
  return { kind: 'rule', id: refusal.rule, places: [at(request.spec, d)], options: optionsOf(options(d, request.spec)) };
}

const shapeItems = ({ details }) => (details.findings || [{ code: 'not-an-object', path: [] }])
  .map((f) => ({ kind: 'shape', id: f.code, places: [f.path], options: optionsOf(SHAPE_OPTIONS) }));

// The name the spec gives what is at a path: that of the innermost thing on the way to it that has one. Labels may be maps by language,
// so only text counts.
const NAME_KEYS = Object.freeze(['name', 'persona', 'label', 'displayName', 'schemaName', 'uniqueName', 'logicalName', 'role', 'roleId', 'rowId']);
function nameAt(spec, path) {
  if (path[0] === 'sampleData') return path.length > 1 && path[1].trim() ? path[1] : undefined;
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

// Each place of a managed facet with its options whole: that the component is then built is said only where nothing else in the list is about
// that entry or its whole section, and every rule was judged (a part of the wrong shape leaves them unjudged).
function withResult(judged, malformed) {
  const about = new Map(); // the start of a path, a section or an entry of one -> the ids of what is refused there
  for (const { id, places } of judged) {
    for (const place of places) {
      const start = JSON.stringify(place.slice(0, 2));
      if (!about.has(start)) about.set(start, new Set());
      about.get(start).add(id);
    }
  }
  return judged.flatMap(({ places, options, ...item }) => {
    if (item.kind !== 'feature' || !(own(FEATURE_OPTIONS, item.id) || {}).managed) return [{ ...item, places, options }];
    const alone = (place) => !malformed && [place.slice(0, 1), place.slice(0, 2)].every((start) => [...(about.get(JSON.stringify(start)) || [])].every((id) => id === item.id));
    const all = places.length > MAX_PLACES ? places.every(alone) : null; // one item will stand for them all
    return places.map((place) => ({ ...item, places: [place], options: options.map((o) => (o.action === 'remove' ? { ...o, text: `${o.text}${(all === null ? alone(place) : all) ? BUILT_PLAIN : STILL_APPLIES}` } : o)) }));
  });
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
  // are counted: those in one section of the spec, which one item can name. That item offers what can be done about every one of them.
  const groups = new Map();
  for (const { places, options, ...item } of withResult(judged, malformed)) {
    for (const path of places) {
      const key = JSON.stringify([item.id, item.message, path[0]]);
      if (!groups.has(key)) groups.set(key, { item, places: [] });
      groups.get(key).places.push({ path, options });
    }
  }
  return [...groups.values()].flatMap(({ item: { code, kind, id, message }, places }) => {
    const each = (path, options, count) => {
      const item = nameAt(spec, path);
      return { code, kind, id, path, ...(item === undefined ? {} : { item }), count, message, options };
    };
    if (places.length <= MAX_PLACES) return places.map(({ path, options }) => each(path, options, 1));
    const shared = places[0].options.filter((o) => places.every(({ options }) => options.some((other) => other.action === o.action && other.text === o.text)));
    return [each(places[0].path.slice(0, 1), shared, places.length)];
  });
}

module.exports = { unsupportedIn, FEATURE_OPTIONS, RULE_ITEMS };
