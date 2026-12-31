'use strict';
// The early check: everything in an App Spec that a build under this profile would be refused for, in one list, for the answer of the
// operations a spec is checked with while it is written (spec.validate, spec.lint, spec.render) - so its author hears it before a plan
// or a build is made. Pure. Only the public entry names this file (engine/index.js EMBEDDING), and an engine it makes loads it at the
// first such run under a profile that refuses something: the command line, which makes its engine elsewhere, cannot load it.
//
// It decides nothing. The list is request-policy.js judgeSpec's own refusals - the judgement a plan or a build is refused by - with
// WHERE each one is and WHAT the author can do added. So an item is here exactly when a build would be refused for it, a new feature
// or rule is listed without a change to this file (with the general options below), and an empty list means the spec would be
// admitted. Nothing is ever taken out of the spec: each option is the author's to choose.

const { judgeSpec, KINDS_RULE, RULES, RULE_CODES, KIND_CODE, MAX_SAMPLE_ROWS_PER_TABLE } = require('./request-policy.js');
const { ID_MEASURES, isDeclaredChart } = require('./chart-reconcile.js');
const { SPEC_FEATURES } = require('./spec-features.js');
const { R } = require('./result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('./app-spec.js'));
const { lintAppSpec } = lazyFunctions(() => require('./spec-lint.js'));

// The list as an answer declares it (bindings.js answerSchema). `code` is the code a build is refused with; `id` the feature, the rule or,
// for a part of the wrong shape, what is wrong with it; `path` where it is in the App Spec as it was given, and `item` the name the spec
// gives that entry - both the caller's own words; `message` and each option's `text` the engine's fixed ones. `count` is how many places
// the item stands for: 1, unless there are more than MAX_PLACES of one kind in one section, which one item then names together by that
// section, so the list is whole however large the spec is.
const MAX_PLACES = 100;
const SHAPE_CODES = Object.freeze(['not-an-object', 'section-malformed', 'entry-malformed', 'wrong-type', 'unencodable']);
const UNSUPPORTED_RESULT = R.list(R.object({
  code: R.engine(['NOT_ENABLED_IN_PROFILE', 'FEATURE_DISABLED', ...Object.values(RULE_CODES), KIND_CODE, 'SPEC_NOT_OBJECT', 'SPEC_MALFORMED']),
  kind: R.engine(['feature', 'rule', 'shape']),
  id: R.engine([...SPEC_FEATURES.map((f) => f.key), ...RULES, KINDS_RULE, ...SHAPE_CODES]),
  path: R.list(R.scalar),
  item: R.authored,
  count: R.count,
  message: R.authored,
  options: R.list(R.object({ action: R.engine(['remove', 'change', 'local']), text: R.authored }, { always: ['action', 'text'] })),
}, { always: ['code', 'kind', 'id', 'path', 'count', 'message', 'options'] })); // `item` where the spec names the entry

const FEATURES = new Map(SPEC_FEATURES.map((f) => [f.key, f]));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

const REMOVE = 'Take it out of the App Spec.';
// The local command line's profile refuses no part of a spec, so this option is offered unless its own validation or its build would stop
// at the same part (each rule's `local`, below), a rollout flag is off, or the part is simply to be given (a missing solution name).
const LOCAL = 'Keep it, and build this app with the local skill, which supports it.';
// How to give up managed reconciliation: what to take out - `reconcile`, and whatever only a managed component may hold - so that what is
// left is a valid component without it. Whether that component is built here is the rest of the list's to say.
const MANAGED = Object.freeze({
  forms: 'Take out "reconcile", and every field option that is set to false.',
  dashboards: 'Take out "reconcile", and a "description" that is blank.',
  businessRules: 'Take out "reconcile", and what only a managed rule can have: "conditionLogic", the AllForms scope, and any SetDefaultValue, ShowErrorMessage or Recommendation action; give the rule another action if none is left.',
  businessProcessFlows: 'Take out "reconcile", and the "key" of every stage and step; give the flow its stages if it lists none.',
  views: 'Take out "reconcile", "viewId", "linkEntities" and every column, filter and sort with a "relatedEntity"; write each other column as its name alone.',
  charts: 'Take out "reconcile" and "title".',
  webResources: 'Take out "reconcile".',
});

// What else an author can do about a feature, where there is more to say than REMOVE. `change` is another way to much the same result
// that the App Spec has; it is offered only when the profile has every feature it `needs` on and the server has it enabled, so it
// never leads to another refusal.
const FEATURE_OPTIONS = Object.freeze({
  dashboards: { change: 'In its place, show the same figures with views and charts on the tables.', needs: ['views', 'charts'] },
  businessRules: { change: 'In its place, where that is enough, mark the column required, or the form field read-only or hidden.', needs: ['entities', 'forms'] },
  businessProcessFlows: { change: 'In its place, track the stage in a Choice column, with views and charts over it.', needs: ['entities', 'views', 'charts'] },
  pages: { change: 'In its place, use forms, views and charts for the same information.', needs: ['forms', 'views', 'charts'] },
  fieldSecurityProfiles: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the profile up.' },
  duplicateDetectionRules: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the rule up.' },
  environmentVariables: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the variable up.' },
  connectionReferences: { remove: 'Take it out of the App Spec, and have an administrator of the environment set the connection reference up.' },
  customApis: { remove: 'Take it out of the App Spec, and have a developer register the Custom API.' },
  ...Object.fromEntries(Object.entries(MANAGED).map(([key, remove]) => [`${key}.declared`, { remove }])),
  'commands.managed': { remove: 'Take out the "key" and the "rowId" of every command and menu button of the table.' },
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
// What to do about sample rows is the same whatever is wrong with them: a refusal names only the first thing that is, so an advice for that
// alone could lead to the next refusal.
const FEWER = `Send at most ${MAX_SAMPLE_ROWS_PER_TABLE} rows at a time; if their names or key values are long, send fewer, and shorten a value that is too long by itself.`;
const KEYED = 'Give every row its own primary name, under the column the table\'s "primaryAttribute" names (add that if the table has none), with the column\'s name in lower case. '
  + `Let no two rows share an alternate key's value. Values that differ only in letter case, accents or trailing spaces count as the same. ${FEWER}`;
const NO_ROWS = 'Leave this table\'s sample rows out.';
// A chart's series is its table's primary id, of which only a count has a meaning. The command line refuses any other measure of a managed
// chart (chart-reconcile.js, in any letter case); one of a chart that is not managed it sends unchecked, so it is not offered as a way to build that either.
function localTakesChart(chart) {
  if (!isDeclaredChart(chart)) return ID_MEASURES.includes((chart && chart.measure) || 'count');
  return chart.measure === undefined || (typeof chart.measure === 'string' && ID_MEASURES.includes(chart.measure.toLowerCase()));
}
// The tables whose sample rows the command line refuses, by its own words for them: the validator's a build is held to, and the lint's, which also finds
// what stops the step that adds the rows (a status reason no build makes). Every line about a table's rows starts with the key sampleData has them under:
//   sampleData['contoso_task']: value 'Hihg' for choice column 'contoso_level' is not a declared option label
//   sampleData['contoso_task'][0]: contoso_number is a whole number column (Integer), and 'lots' is not a number. ...
//   sampleData references unknown entity 'contoso_gone'
// Asked of what those lines are made from and no more: the rest of the spec has its own findings. A table with no primary name is one it does not make.
const ROWS_READ = Object.freeze(['schemaVersion', 'languageCode', 'solution', 'app', 'entities', 'relationships', 'globalChoices', 'sampleData']);
function tablesLocalRefuses(given) {
  const all = Object.keys(isObject(given.sampleData) ? given.sampleData : {});
  try {
    const whole = migrateAppSpec(given);
    const spec = Object.fromEntries(ROWS_READ.filter((key) => own(whole, key) !== undefined).map((key) => [key, whole[key]]));
    const said = [...validateAppSpec(spec, { profile: 'plan' }).errors, ...lintAppSpec(spec).errors];
    const unnamed = new Set(spec.entities.filter((e) => !(e.primaryAttribute && e.primaryAttribute.schemaName)).map((e) => e.schemaName.toLowerCase()));
    return new Set(all.filter((t) => unnamed.has(t.toLowerCase()) || said.some((line) => line.startsWith(`sampleData['${t}']`) || line === `sampleData references unknown entity '${t}'`)));
  } catch {
    return new Set(all); // a part these checks cannot read (a column's type that is no text), which the command line refuses as well
  }
}
// What the command line refuses in an entry it refuses whatever the item about it is: its section, a managed part of it, or a rule.
const LOCAL_TAKES = Object.freeze({
  charts: ({ spec }, index) => localTakesChart(spec.charts[index]),
  sampleData: ({ refusedRows }, table) => !refusedRows().has(table),
});
const entryAt = (leaf) => (spec, d) => [d.section, d.index, leaf];
const tableAt = (spec, d) => ['sampleData', Object.keys(spec.sampleData)[d.index]];
const RULE_ITEMS = Object.freeze({
  solutionRequired: { at: () => ['solution', 'uniqueName'], options: () => ({ change: 'Name the solution the app is built into (solution.uniqueName).', local: false }) },
  existingTableUnchanged: {
    at: (spec, d) => ['entities', d.index, ...TABLE_ASPECTS[d.aspect].at(spec.entities[d.index], d)],
    options: (d) => ({ remove: TABLE_ASPECTS[d.aspect].remove }),
  },
  inlineContent: { at: entryAt('contentPath'), options: () => ({ change: 'Give the file\'s content in the App Spec in place of "contentPath": as content (text) or contentBase64 (binary).' }) },
  sampleDataKeyed: { at: tableAt, options: (d, { spec, refusedRows }) => ({ change: KEYED, remove: NO_ROWS, local: !refusedRows().has(Object.keys(spec.sampleData)[d.index]) }) },
  sampleDataBounded: { at: tableAt, options: () => ({ change: FEWER, remove: NO_ROWS, local: false }) },
  noAssignment: { at: entryAt('assignTo'), options: () => ({ remove: 'Take out "assignTo", and have an administrator of the environment assign it.' }) },
  chartMeasurePrimaryCount: { at: entryAt('measure'), options: (d, { spec }) => ({ change: 'Take out "measure", or set it to "count".', local: localTakesChart(spec.charts[d.index]) }) },
});
const SHAPE_OPTIONS = Object.freeze({ change: 'Correct this part of the App Spec first; what else it holds is then checked in full.', local: false });

const optionsOf = ({ change, remove, local = true }) => [
  ...(remove ? [{ action: 'remove', text: remove }] : []),
  ...(change ? [{ action: 'change', text: change }] : []),
  ...(local ? [{ action: 'local', text: LOCAL }] : []),
];

// Where a feature is used and what can be done about it at each place: for one the profile or a flag refuses, and for a kind the server has not
// enabled. A kind is judged only of a spec whose parts all have their shape; sample rows are read by that shape, so they are looked at only then.
function featureUse(key, { code, rule }, profile, request) {
  const { spec, enabledKinds } = request;
  const { change, needs = [], remove = REMOVE } = own(FEATURE_OPTIONS, key) || {};
  const offered = needs.every((need) => profile.features[need] === 'on' && (enabledKinds === undefined || enabledKinds.includes(need)));
  const optionsAt = ([section, at]) => optionsOf({
    remove, change: offered ? change : undefined,
    local: code !== 'FEATURE_DISABLED' && (section === 'charts' || (section === 'sampleData' && rule === KINDS_RULE) ? LOCAL_TAKES[section](request, at) : true),
  });
  return { places: FEATURES.get(key).places(spec).map((path) => ({ path, options: optionsAt(path) })) };
}

function itemOf(refusal, profile, request) {
  const d = refusal.details;
  if (!refusal.rule) return { kind: 'feature', id: d.feature, ...featureUse(d.feature, refusal, profile, request) };
  if (refusal.rule === KINDS_RULE) return { kind: 'rule', id: KINDS_RULE, ...featureUse(d.kind, refusal, profile, request) };
  // A rule this file has no row for is still listed, at the entry its refusal names.
  const { at = () => (d.section === undefined ? [] : [d.section, d.index]), options = () => ({ remove: REMOVE }) } = own(RULE_ITEMS, refusal.rule) || {};
  return { kind: 'rule', id: refusal.rule, places: [{ path: at(request.spec, d), options: optionsOf(options(d, request)) }] };
}

const shapeItems = ({ details }) => (details.findings || [{ code: 'not-an-object', path: [] }])
  .map((f) => ({ kind: 'shape', id: f.code, places: [{ path: f.path, options: optionsOf(SHAPE_OPTIONS) }] }));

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

/**
 * What a build of `spec` would be refused for, whole: every feature the profile does not have on (or whose rollout flag is off), every
 * rule the spec breaks, every kind the server has not enabled, and every part whose shape the rules cannot read. Each item is
 * { code, kind, id, path, item?, count, message, options: [{ action, text }] } (UNSUPPORTED_RESULT).
 * @param {object} profile
 * @param {{ operation: string, spec: unknown, rollout?: Record<string, boolean>, enabledKinds?: string[] }} request the spec AS GIVEN,
 *   which is what a build's admission reads: a legacy spec is migrated only after it
 * @returns {object[]} [] when a build would be admitted
 */
function unsupportedIn(profile, asked) {
  const { spec } = asked;
  let refused = null;
  const request = { ...asked, refusedRows: () => (refused = refused || tablesLocalRefuses(spec)) }; // asked once a check, and only where rows are listed
  const { malformed, refusals } = judgeSpec(profile, asked);
  const judged = [
    ...(malformed ? shapeItems(malformed).map((item) => ({ code: malformed.code, message: malformed.message, ...item })) : []),
    ...refusals.map((r) => ({ code: r.code, message: r.message, ...itemOf(r, profile, request) })),
  ];
  // A rule is refused once per place and a feature once per spec, so the places of one kind of item are brought together before they
  // are counted: those in one section of the spec, which one item can name. That item offers what can be done about every one of them.
  const groups = new Map();
  for (const { places, ...item } of judged) {
    for (const place of places) {
      const key = JSON.stringify([item.id, item.message, place.path[0]]);
      if (!groups.has(key)) groups.set(key, { item, places: [] });
      groups.get(key).places.push(place);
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

module.exports = { unsupportedIn, UNSUPPORTED_RESULT, MAX_PLACES, FEATURE_OPTIONS, RULE_ITEMS };
