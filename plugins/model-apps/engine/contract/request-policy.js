'use strict';
// The request policy: for a mode profile and a request, whether the request may run here, or the named refusal it gets.
// Pure and data-driven: the profile JSON carries every switch. What the spec itself decides - which tables an AI row summary
// selects - is computed here from the spec, by the build's own selector (ai-candidates.js), never taken from a caller; only what
// the spec cannot say (which kinds the server answering this call enabled) is a fact the caller supplies.
//
// Every switch is in the profile's one schema (engine/policy.js checks it): `operations`, `features`, `rules`, `reasons`.
//   * coarse: the operation's cell, each App Spec feature's cell, and a feature's rollout flag;
//   * finer: rules a hosted builder keeps even for a feature that is on, each switched by `profile.rules`. The first five codes are
//     the codes a hosted builder answers with today, so a host that adopts this module keeps its answers; `noAssignment` (no role
//     or field security profile assigned to users or teams) and `chartMeasurePrimaryCount` (a chart counts its primary key, the
//     one aggregate its writer sends over it) are the engine's own;
//   * per call: the kinds a server enabled (`enabledKinds`) are checked whenever the caller supplies them. They are a fact
//     about the server answering this call, not about the profile, so no profile switches them. The filter covers exactly the
//     fourteen artifact kinds of KINDS below. Every other top-level section is outside it - `commandStates`,
//     `duplicateDetectionRules`, `fieldSecurityProfiles`, `pages`, `ai`, `environmentVariables`, `connectionReferences`, `customApis`, `design`,
//     `configurationIdentity` and `createIdentity` - and is decided by its feature cell (and rules) alone; `solution`, `app` and
//     `appShell` are always on, and `schemaVersion`, `minimumPluginVersion` and `languageCode` describe the spec itself.
// Validating, linting and rendering a spec never refuse on features or rules: an author is answered whatever the spec holds. Under a
// profile that refuses part of an App Spec (`refusesPart`) that answer also lists everything a build would be refused for
// (unsupported-items.js): the list is made from judgeSpec below, the very judgement decideRequest makes, so the two cannot disagree.

const { SPEC_FEATURES, detectFeatures } = require('./spec-features.js');
const { selectSummaryTables } = require('./ai-candidates.js');

// Every operation id the policy knows, and so the one list every profile classifies: the operations the engine registers
// today (engine/operations/registry.js) and the requests a hosted builder makes that are not registered yet. An id here that
// the registry does not have is policy only (POLICY_ONLY_OPERATIONS below): the engine refuses a call to it as not callable; a
// profile still decides it, so registering it later changes no profile. `app.read` reads an app back from the environment, so it has no spec to refuse.
// The list is generated (./request-operations.js) from engine/operations/catalog/<id>.json, one file per operation.
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE } = require('./request-operations.js');
// The key sample rows are found by is the contract's one decision (sampleRowKeyResolved), so the policy's sampleDataKeyed and
// sampleDataBounded rules refuse and measure exactly what the build would look up. app-spec.js is loaded at the first call, as
// spec-features.js loads it.
const { lazyFunctions } = require('../support/lazy-functions.js');
const { sampleRowKeyResolved } = lazyFunctions(() => require('./app-spec.js'));
const { sampleRecordValue, refusesSampleRows } = require('./sample-row-key.js');
const { R } = require('./result-schema.js');
// The request operations the engine does NOT run: names the policy decides for a host's own writer, and that no host can call
// through the engine. A call to one is refused OPERATION_NOT_CALLABLE (not UNKNOWN_OPERATION: the name is known, it is just not callable here),
// describe() lists them apart (`policyOnly`), and every profile must say why each is not callable even where its cell is on
// (policy.js), so an 'on' cell is never read as a promise the engine runs it. Registering one later removes it from here.
// engine/operations/registry.js is the list of what is callable; scripts/tests/engine-profiles.test.js holds the two lists apart.
// Generated beside REQUEST_OPERATIONS above: POLICY_ONLY_OPERATIONS, the operations whose catalogue file has no module
// (`policyOnly: true`), are policy only under every profile; POLICY_ONLY_IN_PROFILE, by profile name, the registered operations a
// profile still decides as policy only (`policyOnly: [<profile>, ...]`). app.build is one: the command line's build runs it in the
// engine under 'local', and under 'hosting' it stays what it was before it was registered, a decision for a host's own writer.
// A profile is known by its name only once createEngine has accepted it (engine/profiles/index.js lists the names), so a name is a key here.
const policyOnlyIn = (profileName) => {
  const own = Object.prototype.hasOwnProperty.call(POLICY_ONLY_IN_PROFILE, profileName) ? POLICY_ONLY_IN_PROFILE[profileName] : [];
  return Object.freeze(REQUEST_OPERATIONS.filter((id) => POLICY_ONLY_OPERATIONS.includes(id) || own.includes(id)));
};
// The words of that refusal, one sentence for the full and the safe answer alike: `id` is one of the profile's policy-only names and
// `callable` the ids the profile can call, both closed lists, so the safe answer may carry them.
const notCallableMessage = (id, callable) => `'${id}' is decided by the request policy but is not an operation this engine runs: a host runs it through a writer of its own, and a call here does nothing (callable: ${callable.join(', ')})`;
// A variant of an operation that a profile decides on its own: the same operation, taking a path the base operation does not. Each has a
// cell in a profile's `operations` beside the operation's (`app.plan.changedOnly` is `app.plan` with `changedOnly: true`, which
// plans only what changed since the workspace's last build). Not a request operation: nothing runs it by that id.
// `spec.lint.appDir` (lint checks page source files in a folder the caller names) and `spec.render.envUrl` (the document reads
// app roles from an environment the caller names) are the authoring operations' two local seams. They are profile cells, not just
// capabilities, so a profile that must never follow a caller-chosen folder or environment refuses them even when its host does
// supply `files` or `environment` for other operations.
const OPERATION_VARIANTS = Object.freeze(['app.plan.changedOnly', 'app.build.changedOnly', 'spec.lint.appDir', 'spec.render.envUrl']);
const AUTHORING_ONLY = Object.freeze(['spec.validate', 'spec.lint', 'spec.render']);
// Operations whose request carries no App Spec: the policy decides them on their operation and variant cells alone. Those that also
// read no spec feature declare `features: 'none'` (create-with-profile.js admits that for this list and the authors only).
const NO_SPEC = Object.freeze(['app.read', 'solution.provision', 'app.list', 'solution.addPage', 'dataverse.request', 'dataverse.read', 'ai.preflight', 'page.sharedCheck', 'page.baseCheck', 'table.lookupMetadata', 'app.commandStates', 'connector.describe', 'connection.list', 'customApi.list', 'language.list', 'table.list', 'solution.inspect', 'spec.writeDoc', 'promotion.plan', 'data.fix', 'solution.settings', 'dataverseOperation.list', 'connectionReference.create', 'entities.provision', 'app.create', 'page.upload', 'page.command', 'configuration.recover']);

// Each finer rule a profile switches, and the code it refuses with. Generative pages are not a rule: a profile that cannot build
// them has the `pages` feature not on, and that cell refuses them by name.
const RULE_CODES = Object.freeze({
  solutionRequired: 'HOSTED_SOLUTION_REQUIRED',
  existingTableUnchanged: 'HOSTED_EXISTING_TABLE_MUTATION',
  inlineContent: 'HOSTED_INLINE_CONTENT_REQUIRED',
  sampleDataKeyed: 'HOSTED_SAMPLE_DATA_UNKEYED',
  sampleDataBounded: 'HOSTED_SAMPLE_DATA_TOO_LARGE',
  noAssignment: 'HOSTED_ASSIGNMENT_UNSUPPORTED',
  chartMeasurePrimaryCount: 'HOSTED_CHART_MEASURE_UNSUPPORTED',
});
const RULES = Object.freeze(Object.keys(RULE_CODES));
// The per-call check of the kinds a server enabled: not a profile rule, but its refusals are listed with the rules'.
const KINDS_RULE = 'enabledKinds';
const KIND_CODE = 'HOSTED_KIND_NOT_ENABLED';

// Top-level App Spec sections that author artifacts, in the order a server's enabled-kinds list is checked. `appShell`,
// `solution` and `app` are always on.
const KINDS = Object.freeze([
  'entities', 'relationships', 'globalChoices', 'forms', 'views', 'charts', 'dashboards', 'businessRules',
  'businessProcessFlows', 'commands', 'webResources', 'personas', 'roleGrants', 'sampleData',
]);

// Rows one call may carry for one table.
const MAX_SAMPLE_ROWS_PER_TABLE = 200;
// The sections whose entries can assign what they define to users or teams (`assignTo`): a persona its security role, a field
// security profile itself (contract/app-spec.js and contract/schema-feature-contract.js validate the lists).
const ASSIGNING_SECTIONS = Object.freeze(['personas', 'fieldSecurityProfiles']);
// Existing sample rows are found with ONE GET whose $filter names every row's key. Dataverse answers 414 for a URL near
// 32 KB, so the filter's encoded length is held under this, which leaves room for the rest of the URL.
const MAX_SEED_FILTER_LENGTH = 24000;

// Kinds and facts a check reads, held to the shape the build reads them in before the check traverses them. A wrong shape is a
// finding (code and path, engine-owned tokens apart from a caller's keys), never a crash or a coercion.
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// What the seed query may turn into text: String() of one of these runs no caller code and cannot throw.
const isScalar = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

function lower(value) {
  return String(value).toLowerCase();
}

function entityIndex(spec, logical) {
  const want = lower(logical);
  return (Array.isArray(spec.entities) ? spec.entities : []).findIndex((e) => isObject(e) && lower(e.schemaName) === want);
}
function entityByLogical(spec, logical) {
  const index = entityIndex(spec, logical);
  return index === -1 ? null : spec.entities[index];
}

// The encoded length of the seed filter, built as the SDK builds it: one clause per distinct value, single quotes doubled,
// the whole filter through encodeURIComponent, e.g. `contoso_name eq 'Task 1' or contoso_name eq 'O''Brien'`.
function seedQueryLength(column, values) {
  const { odataLit } = require('./odata.js');
  const distinct = [...new Set(values.filter((v) => v !== undefined && v !== null && v !== '').map(String))];
  return encodeURIComponent(distinct.map((v) => `${column} eq '${odataLit(v)}'`).join(' or ')).length;
}

// The column sample rows are matched on (sampleRowKeyResolved, app-spec.js - a single-column alternate key on a text column, else the
// primary name, and only one every row fills; null when there is none, so a rebuild or a retried insert would add the rows again), the
// problem that same decision found with the rows (null when none: a key with a problem, e.g. two rows with one name, is refused by
// validation and the writer, so the keyed rule refuses it too), and the engine-owned path of the name it came from, so a name the query
// cannot encode is reported where it is. The rows are resolved as the writer resolves them, so a Choice label and its option value
// are one key here as well.
function sampleKey(spec, entity, rows) {
  const { column, problem, ask = [] } = sampleRowKeyResolved(entity, rows, spec);
  if (!column) return { column: null, problem, at: null, ask };
  const j = (Array.isArray(entity.alternateKeys) ? entity.alternateKeys : [])
    .findIndex((k) => isObject(k) && Array.isArray(k.columns) && k.columns.length === 1 && lower(k.columns[0]) === column);
  return { column, problem, ask, at: j === -1 ? ['primaryAttribute'] : ['alternateKeys', j] };
}

/**
 * The parts of a spec the rules traverse, checked for the shape they are read in, in spec order. Each finding is
 * { code: 'section-malformed' | 'entry-malformed' | 'wrong-type' | 'unencodable', path } - the section's own type comes from the
 * detector (spec-features.js), the entries' here.
 */
function specFindings(spec, malformedSections, rules) {
  const findings = [...malformedSections];
  const bad = new Set(malformedSections.map((f) => f.path[0]));
  const add = (code, path) => findings.push({ code, path });
  if (isObject(spec.solution) && spec.solution.uniqueName !== undefined && typeof spec.solution.uniqueName !== 'string') add('wrong-type', ['solution', 'uniqueName']);
  if (!bad.has('entities') && Array.isArray(spec.entities)) {
    spec.entities.forEach((e, i) => {
      if (!isObject(e) || typeof e.schemaName !== 'string') return add('entry-malformed', ['entities', i]);
      if (e.columns !== undefined) {
        if (!Array.isArray(e.columns)) return add('wrong-type', ['entities', i, 'columns']);
        e.columns.forEach((c, j) => { if (!isObject(c) || typeof c.schemaName !== 'string') add('entry-malformed', ['entities', i, 'columns', j]); });
      }
      if (e.alternateKeys !== undefined) {
        if (!Array.isArray(e.alternateKeys)) return add('wrong-type', ['entities', i, 'alternateKeys']);
        e.alternateKeys.forEach((k, j) => { if (!isObject(k) || !isStringList(k.columns)) add('entry-malformed', ['entities', i, 'alternateKeys', j]); });
      }
      if (e.primaryAttribute !== undefined && !(isObject(e.primaryAttribute) && (e.primaryAttribute.schemaName === undefined || typeof e.primaryAttribute.schemaName === 'string'))) {
        add('entry-malformed', ['entities', i, 'primaryAttribute']);
      }
      return undefined;
    });
  }
  if (!bad.has('webResources') && Array.isArray(spec.webResources)) {
    spec.webResources.forEach((wr, i) => { if (!isObject(wr) || typeof wr.name !== 'string') add('entry-malformed', ['webResources', i]); });
  }
  // The two hosted rules below read one property of each entry, so each entry is held to being an object only when its rule is on.
  if (rules.noAssignment === 'on') {
    for (const section of ASSIGNING_SECTIONS) {
      if (!bad.has(section) && Array.isArray(spec[section])) spec[section].forEach((entry, i) => { if (!isObject(entry)) add('entry-malformed', [section, i]); });
    }
  }
  if (rules.chartMeasurePrimaryCount === 'on' && !bad.has('charts') && Array.isArray(spec.charts)) {
    spec.charts.forEach((ch, i) => { if (!isObject(ch)) add('entry-malformed', ['charts', i]); });
  }
  if (!bad.has('sampleData') && isObject(spec.sampleData)) {
    for (const [table, rows] of Object.entries(spec.sampleData)) rows.forEach((row, i) => { if (!isObject(row)) add('entry-malformed', ['sampleData', table, i]); });
  }
  // The seed query (seedQueryLength) is the one place the policy encodes or coerces a caller's text: it puts the key column's name
  // and each row's value in that column through String() and encodeURIComponent. encodeURIComponent throws a URIError on a string
  // that is not well-formed UTF-16 - a lone surrogate, which JSON.parse accepts ("\ud800") - and String() of an object is either
  // "[object Object]" or whatever its own toString does. So both are held to their shape first, before anything coerces them: the
  // column's name must be well formed (else 'unencodable' at the name, ['entities', i, 'primaryAttribute' | 'alternateKeys', j]), and
  // each value in a column that could be the key must be a scalar (a string, a finite number or a Boolean; else 'wrong-type') and, if a string, well formed (else
  // 'unencodable' at the row). It is read only once every entry above has its shape (sampleKey reads the entity's keys and primary
  // name), and only for a table the bounded rule would encode: one over the row limit is refused on its count, without encoding.
  if (rules.sampleDataBounded === 'on' && findings.length === 0 && isObject(spec.sampleData)) {
    for (const [table, rows] of Object.entries(spec.sampleData)) {
      const index = entityIndex(spec, table);
      if (index === -1 || rows.length === 0 || rows.length > MAX_SAMPLE_ROWS_PER_TABLE) continue;
      const entity = spec.entities[index];
      const { column, at } = sampleKey(spec, entity, rows);
      if (column && !column.isWellFormed()) {
        add('unencodable', ['entities', index, ...at]);
        continue;
      }
      // Every column that could be the key, not only the one chosen: an object is no key value (sampleRowKey passes it over and
      // decides by the next column), so a row that puts one in its alternate key is malformed, not merely keyed by its name.
      const candidates = [...new Set([
        ...(Array.isArray(entity.alternateKeys) ? entity.alternateKeys : []).filter((k) => k.columns.length === 1).map((k) => lower(k.columns[0])),
        ...(isObject(entity.primaryAttribute) && typeof entity.primaryAttribute.schemaName === 'string' ? [lower(entity.primaryAttribute.schemaName)] : []),
      ])].filter((c) => c === column || c.isWellFormed());
      rows.forEach((row, i) => {
        for (const c of candidates) {
          const value = sampleRecordValue(row, c);
          if (value === undefined || value === null) continue;
          if (!isScalar(value)) return add('wrong-type', ['sampleData', table, i]);
          if (typeof value === 'string' && !value.isWellFormed()) return add('unencodable', ['sampleData', table, i]);
        }
        return undefined;
      });
    }
  }
  return findings;
}

// The per-call fact, held to its shape.
function perCallFindings({ enabledKinds }) {
  return enabledKinds !== undefined && !isStringList(enabledKinds) ? [{ code: 'wrong-type', path: ['enabledKinds'] }] : [];
}

// The fixed message of every refusal a rule makes. A refusal names what it refused only by position, in its typed details: the
// section from the closed list of top-level keys, the entry's index in it (for sampleData, the table's position among its keys), a
// column's index, a count. A caller's value (a table, a column, a web resource's name) is in neither the message nor the details, so
// an answer holds nothing the caller wrote and is the same whoever's request it answers.
const REFUSAL_MESSAGES = Object.freeze({
  HOSTED_SOLUTION_REQUIRED: 'solution.uniqueName is required: the solution is the boundary of what this host owns and may later delete.',
  HOSTED_EXISTING_TABLE_MUTATION: Object.freeze({
    'ai-summary': 'an existing table cannot have its AI row summary configured, because a row summary applies to the table in every app: turn the table\'s summary off (ai.summaries.tables.<table>.enabled: false), or set ai.summaries.default to "off".',
    icon: 'an existing table cannot have its icon changed.',
    'default-views': 'an existing table cannot have its default views rewritten.',
    'column-visualization': 'a column of an existing table cannot get a visualization.',
  }),
  HOSTED_INLINE_CONTENT_REQUIRED: 'a web resource\'s contentPath cannot be read here: inline the file as content (text) or contentBase64 (binary).',
  HOSTED_SAMPLE_DATA_UNKEYED: 'a rebuild, or the engine\'s retry of an insert, would add these sample rows again, because not every row has a primary name value and the table has no single-column alternate key to match them on: give every row a unique primary name, or leave this table\'s sample rows out.',
  HOSTED_SAMPLE_DATA_TOO_LARGE: `these sample rows are more than one call can match against the table (at most ${MAX_SAMPLE_ROWS_PER_TABLE} rows, in a query Dataverse accepts): send fewer rows per call; rows already added are matched and skipped, so the rest can follow in later calls.`,
  HOSTED_ASSIGNMENT_UNSUPPORTED: 'this host does not assign security roles or field security profiles to users or teams: remove assignTo, and have an administrator of the environment assign them.',
  HOSTED_CHART_MEASURE_UNSUPPORTED: 'a chart\'s series is its table\'s primary key, and this host builds only a count of it: remove the chart\'s measure, or set it to "count".',
});
/** The message of a rule's refusal, from its code and its details (the kind, or the aspect of a table refused). */
function refusalMessage(code, details) {
  if (code === KIND_CODE) return `${details.kind} is not enabled on this server yet.`;
  const text = REFUSAL_MESSAGES[code];
  return typeof text === 'string' ? text : text[details.aspect];
}

// The finer rules, in the order a hosted builder checks them, so the first refusal is the one it reports first. The spec and the
// per-call facts have been held to their shape (specFindings, perCallFindings), so nothing here meets a value it cannot read.
function ruleRefusals(spec, rules, { enabledKinds }, used) {
  const refusals = [];
  const on = (rule) => rules[rule] === 'on';
  const refuse = (rule, details = {}) => {
    const code = rule === KINDS_RULE ? KIND_CODE : RULE_CODES[rule];
    refusals.push({ code, rule, message: refusalMessage(code, details), details });
  };

  if (on('solutionRequired') && !(isObject(spec.solution) && typeof spec.solution.uniqueName === 'string' && spec.solution.uniqueName.trim())) {
    refuse('solutionRequired');
  }
  // The build selects summary tables only for a spec that opts into AI (`ai` present and not null: host/ai-app-settings.js
  // specOptsIntoAi), and then with this selector. It runs on the shape-checked spec (specFindings: every entity an object with a
  // string schemaName, every column an object), so it cannot meet a value it cannot read.
  if (on('existingTableUnchanged') && spec.ai !== undefined && spec.ai !== null) {
    for (const schema of selectSummaryTables(spec)) {
      const index = entityIndex(spec, schema);
      if (index === -1 || spec.entities[index].existing !== true) continue;
      refuse('existingTableUnchanged', { section: 'entities', index, aspect: 'ai-summary' });
    }
  }
  if (Array.isArray(enabledKinds)) {
    for (const kind of KINDS) {
      if (used.has(kind) && !enabledKinds.includes(kind)) refuse(KINDS_RULE, { kind });
    }
  }
  if (on('inlineContent')) {
    (spec.webResources || []).forEach((wr, index) => {
      if (wr.contentPath && wr.content === undefined && wr.contentBase64 === undefined) refuse('inlineContent', { section: 'webResources', index });
    });
  }
  // An existing table belongs to someone else: this host may add to it, never restyle it.
  if (on('existingTableUnchanged')) {
    (spec.entities || []).forEach((e, index) => {
      if (e.existing !== true) return;
      const at = { section: 'entities', index };
      if (e.icon || e.vectorIcon) refuse('existingTableUnchanged', { ...at, aspect: 'icon' });
      if (e.enrichDefaultViews === true) refuse('existingTableUnchanged', { ...at, aspect: 'default-views' });
      (e.columns || []).forEach((c, columnIndex) => {
        if (c.visualization !== undefined && c.visualization !== 'None') refuse('existingTableUnchanged', { ...at, aspect: 'column-visualization', columnIndex });
      });
    });
  }
  if (on('sampleDataKeyed') || on('sampleDataBounded')) {
    Object.entries(spec.sampleData || {}).forEach(([table, rows], index) => {
      const e = entityByLogical(spec, table);
      if (!e || rows.length === 0) return;
      const at = { section: 'sampleData', index };
      const key = sampleKey(spec, e, rows);
      if (!key.column || refusesSampleRows(key.problem)) {
        if (on('sampleDataKeyed')) refuse('sampleDataKeyed', at);
        if (!key.column || on('sampleDataKeyed')) return;
      }
      if (!on('sampleDataBounded')) return;
      // Too many rows is decided on the count alone, before the filter for all of them is built.
      if (rows.length > MAX_SAMPLE_ROWS_PER_TABLE) {
        refuse('sampleDataBounded', { ...at, rows: rows.length, maxRows: MAX_SAMPLE_ROWS_PER_TABLE });
        return;
      }
      // The rows may be looked up by an undeclared key instead, once the run has read its type (`ask`): the longest lookup it can send is bounded.
      const length = Math.max(...[key.column, ...key.ask].map((column) => seedQueryLength(column, rows.map((row) => sampleRecordValue(row, column)))));
      if (length > MAX_SEED_FILTER_LENGTH) {
        refuse('sampleDataBounded', { ...at, rows: rows.length, filterLength: length, maxRows: MAX_SAMPLE_ROWS_PER_TABLE });
      }
    });
  }
  // Who holds a role or a field security profile is the environment administrator's decision: a persona's or a profile's
  // `assignTo` ({ teams: [<guid>], users: [<guid>] }) would make it, so it is refused, whatever the lists hold.
  if (on('noAssignment')) {
    for (const section of ASSIGNING_SECTIONS) {
      (Array.isArray(spec[section]) ? spec[section] : []).forEach((entry, index) => {
        if (entry.assignTo !== undefined) refuse('noAssignment', { section, index });
      });
    }
  }
  // The chart writer sends `{ attribute: '<table>id', aggregate: ch.measure || 'count' }` as the series (build/writer/view-defs.js
  // chartDef): the series is always the primary key, so the aggregate it would send is decided the same way here.
  if (on('chartMeasurePrimaryCount')) {
    (Array.isArray(spec.charts) ? spec.charts : []).forEach((ch, index) => {
      if ((ch.measure || 'count') !== 'count') refuse('chartMeasurePrimaryCount', { section: 'charts', index });
    });
  }
  return refusals;
}

const TEARDOWN_NOTICE = 'TEARDOWN_LEAVES_ROWS';
const NOTICE_MESSAGES = Object.freeze({
  [TEARDOWN_NOTICE]: 'these sample rows go into a table this app does not create, so tearing the app down leaves them in place.',
});

// A teardown deletes the tables the app created, and their rows, but never rows in a table it did not create. A notice is engine-owned:
// a fixed message per code, with the table's position among the sampleData keys and the row count as typed details (never its name).
function requestNotices(spec) {
  const notices = [];
  if (!isObject(spec.sampleData)) return notices;
  Object.entries(spec.sampleData).forEach(([table, rows], index) => {
    const e = entityByLogical(spec, table);
    if (e && e.existing === true && rows.length) {
      notices.push({ code: TEARDOWN_NOTICE, message: NOTICE_MESSAGES[TEARDOWN_NOTICE], details: { section: 'sampleData', index, rows: rows.length } });
    }
  });
  return notices;
}

/**
 * What the two sample-data rules read of the table at `index` of sampleData, for what its author can do about a refusal (unsupported-items.js):
 * the table's entity and rows, `refusedKey(rows, entity)` - whether the keyed rule refuses these rows (by default the spec's own) - with the
 * problem it found, and `longLookup()`, whether the one query that finds the rows is longer than Dataverse is sure to accept.
 */
function sampleTableAt(spec, index) {
  const [table, rows] = Object.entries(spec.sampleData)[index];
  const entity = entityByLogical(spec, table);
  const refusedKey = (asked = rows, of = entity) => {
    const { column, problem } = sampleKey(spec, of, asked);
    return { refused: !column || refusesSampleRows(problem), stops: refusesSampleRows(problem), problem };
  };
  const longLookup = () => {
    const { column, ask } = sampleKey(spec, entity, rows);
    // Each clause takes more than ten characters, so the first rows decide it; a value that cannot be encoded cannot be looked up either.
    const first = rows.slice(0, MAX_SEED_FILTER_LENGTH / 10);
    try {
      return [column, ...ask].some((c) => seedQueryLength(c, first.map((row) => sampleRecordValue(row, c))) > MAX_SEED_FILTER_LENGTH);
    } catch {
      return true;
    }
  };
  return { entity, rows, refusedKey, longLookup };
}

// One item of the list of what a host cannot build (unsupported-items.js unsupportedIn), as an authoring operation's answer declares it.
// `code` is the code a build is refused with; `id` the feature, the rule or, for a part of the wrong shape, what is wrong with it;
// `path` where it is in the App Spec as it was given, and `item` the name the spec gives that entry - both the caller's own words;
// `message` and each option's `text` the engine's fixed ones. `count` is how many places the item stands for: 1, unless there are more
// than MAX_PLACES of one kind in one section, which one item then names together by that section, so the list is whole however large the spec is.
const MAX_PLACES = 100;
const UNSUPPORTED_KINDS = Object.freeze(['feature', 'rule', 'shape']);
const UNSUPPORTED_ACTIONS = Object.freeze(['remove', 'change', 'local']);
const SHAPE_CODES = Object.freeze(['not-an-object', 'section-malformed', 'entry-malformed', 'wrong-type', 'unencodable']);
const UNSUPPORTED_RESULT = R.list(R.object({
  code: R.engine(['NOT_ENABLED_IN_PROFILE', 'FEATURE_DISABLED', ...Object.values(RULE_CODES), KIND_CODE, 'SPEC_NOT_OBJECT', 'SPEC_MALFORMED']),
  kind: R.engine(UNSUPPORTED_KINDS),
  id: R.engine([...SPEC_FEATURES.map((f) => f.key), ...RULES, KINDS_RULE, ...SHAPE_CODES]),
  path: R.list(R.scalar),
  item: R.authored,
  count: R.count,
  message: R.authored,
  options: R.list(R.object({ action: R.engine(UNSUPPORTED_ACTIONS), text: R.authored })),
}));

const summaryOf = (key) => {
  const feature = SPEC_FEATURES.find((f) => f.key === key);
  return feature ? feature.summary : undefined;
};

// The messages of the profile's own refusals, from engine-owned identifiers only: an operation, variant or feature id from the closed
// lists, a cell, the profile's name and its reason. safe-envelope.js rebuilds a safe answer's message with these same functions.
function notEnabledMessage({ operation, variant, feature, profile, cell, reason }, summary = feature && summaryOf(feature)) {
  if (feature !== undefined) return `the App Spec uses '${feature}'${summary ? ` (${summary})` : ''}, which is '${cell}' in the '${profile}' profile: ${reason}`;
  if (variant !== undefined) return `'${variant}' is '${cell}' in the '${profile}' profile: ${reason}`;
  return `operation '${operation}' is '${cell}' in the '${profile}' profile: ${reason}`;
}
function featureDisabledMessage({ feature, flag }, summary = summaryOf(feature)) {
  return `the App Spec uses '${feature}'${summary ? ` (${summary})` : ''}, whose rollout flag '${flag}' is off`;
}

function refused(refusals, notices = []) {
  return { allowed: false, code: refusals[0].code, message: refusals.map((r) => r.message).join(' '), refusals, notices, warnings: notices.map((n) => n.message) };
}
const allowed = (notices = []) => ({ allowed: true, notices, warnings: notices.map((n) => n.message) });

function checkProfile(profile) {
  const sections = ['operations', 'features', 'rules', 'reasons'];
  const missing = sections.filter((s) => !profile || !profile[s] || typeof profile[s] !== 'object');
  if (missing.length) {
    throw new TypeError(`decideRequest: profile '${profile && profile.name}' has no ${missing.join(', ')} section; a profile carries operations, features, rules and reasons at its top level`);
  }
}

/**
 * The profile's cell for one operation: the first thing decided about any request, before anything reads its spec.
 * @returns {null | object} null when the operation is on, else the refusal
 */
function decideOperation(profile, operation) {
  checkProfile(profile);
  if (!REQUEST_OPERATIONS.includes(operation)) {
    return { code: 'UNKNOWN_OPERATION', message: 'not a request operation', details: {} };
  }
  const cell = profile.operations[operation];
  if (cell === 'on') return null;
  const details = { operation, profile: profile.name, cell, reason: profile.reasons[operation] };
  return { code: 'NOT_ENABLED_IN_PROFILE', message: notEnabledMessage(details), details };
}

/**
 * The profile's cells for the variants a request takes (OPERATION_VARIANTS), decided like the operation's own cell: on the profile
 * alone, so the engine can refuse a variant before it reads any hook the host passed with the request.
 * @returns {null | object} null when every variant is on, else the refusal for the first that is not
 */
function decideVariants(profile, operation, variants) {
  for (const variant of variants) {
    const cell = profile.operations[variant];
    if (cell !== 'on') {
      const details = { operation, variant, profile: profile.name, cell, reason: profile.reasons[variant] };
      return { code: 'NOT_ENABLED_IN_PROFILE', message: notEnabledMessage(details), details };
    }
  }
  return null;
}

/** Whether a profile refuses any part of an App Spec: a feature it does not have on, or a rule it does. `local` refuses none. */
const refusesPart = (profile) => RULES.some((r) => profile.rules[r] === 'on') || Object.values(profile.features).some((cell) => cell !== 'on');

const malformedCall = (operation, findings) => ({ code: 'REQUEST_MALFORMED', message: 'the facts supplied with this call are not of the shape they are read in', details: { operation, findings } });

/**
 * What the profile, the rollout flags and the server's enabled kinds say of a spec, whatever operation carries it: the one judgement
 * behind a build's refusal (decideRequest) and an author's list (unsupported-items.js).
 * @returns {{ malformed: object|null, refusals: object[], notices: object[] }} `malformed` is the refusal of a spec, or of the call's
 *   facts, whose shape the rules cannot read; the rules are then not judged, and `refusals` holds the features' alone
 */
function judgeSpec(profile, request) {
  const { operation, spec } = request;
  const constrained = RULES.some((r) => profile.rules[r] === 'on') || request.enabledKinds !== undefined;
  const detected = detectFeatures(spec);
  const rollout = request.rollout || {};
  const cells = [];
  for (const feature of detected.used) {
    const featureCell = profile.features[feature.key];
    if (featureCell !== 'on') {
      const details = { operation, feature: feature.key, profile: profile.name, cell: featureCell, reason: profile.reasons[feature.key] };
      cells.push({ code: 'NOT_ENABLED_IN_PROFILE', message: notEnabledMessage(details, feature.summary), details });
    } else if (feature.rollout && rollout[feature.rollout] !== true) {
      const details = { operation, feature: feature.key, flag: feature.rollout };
      cells.push({ code: 'FEATURE_DISABLED', message: featureDisabledMessage(details, feature.summary), details });
    }
  }
  if (!constrained) return { malformed: null, refusals: cells, notices: [] };
  const unread = (malformed) => ({ malformed, refusals: cells, notices: [] });
  if (!isObject(spec)) return unread({ code: 'SPEC_NOT_OBJECT', message: 'the App Spec must be a JSON object', details: { operation } });
  const callFindings = perCallFindings(request);
  if (callFindings.length) return unread(malformedCall(operation, callFindings));
  const findings = specFindings(spec, detected.malformed, profile.rules);
  if (findings.length) return unread({ code: 'SPEC_MALFORMED', message: 'the App Spec has sections or entries that are not of the shape the build reads', details: { operation, findings } });
  return { malformed: null, refusals: [...ruleRefusals(spec, profile.rules, request, new Set(detected.used.map((f) => f.key))), ...cells], notices: requestNotices(spec) };
}

/**
 * @param {object} profile a mode profile (engine/profiles/*.json), in the one schema engine/policy.js checks
 * @param {{operation: string, spec?: unknown, variants?: string[], rollout?: Record<string, boolean>, enabledKinds?: string[]}} request
 *   variants are the operation variants this request takes (OPERATION_VARIANTS); enabledKinds is checked only when a server supplies
 *   it. The features a request uses are always what the one detector (spec-features.js detectFeatures) finds in the spec - the same
 *   call run() makes - so no caller can narrow them (there is no parameter for it: a list passed beside the spec is not read).
 * @returns {{allowed: true, notices: object[], warnings: string[]}
 *   | {allowed: false, code: string, message: string, refusals: object[], notices: object[], warnings: string[]}}
 *
 * A request is CONSTRAINED when the profile has a rule on or the server supplied its enabled kinds. Only a constrained request has its
 * spec held to the shapes the rules read (a wrong shape is SPEC_MALFORMED or REQUEST_MALFORMED, with findings), its rules checked and
 * its notices computed. An unconstrained request (every request under `local`) is decided on its operation, variant and feature cells
 * and rollout flags alone, so the operation's own validation answers a malformed spec exactly as it does with no policy at all.
 */
function decideRequest(profile, request) {
  const { operation } = request;
  const cellRefusal = decideOperation(profile, operation) || decideVariants(profile, operation, request.variants || []);
  if (cellRefusal) return refused([cellRefusal]);
  // An author is answered for any spec, even one that is not an object: the validator says what is wrong with it. The kinds a server
  // enabled reach an author only for its list of what a build would be refused for, and are held to their shape there as a build's are.
  if (AUTHORING_ONLY.includes(operation) && refusesPart(profile)) {
    const callFindings = perCallFindings(request);
    return callFindings.length ? refused([malformedCall(operation, callFindings)]) : allowed();
  }
  if (NO_SPEC.includes(operation) || AUTHORING_ONLY.includes(operation)) return allowed();

  const { malformed, refusals, notices } = judgeSpec(profile, request);
  if (malformed) return refused([malformed]);
  return refusals.length ? refused(refusals, notices) : allowed(notices);
}

module.exports = {
  REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE, policyOnlyIn, notCallableMessage, OPERATION_VARIANTS, AUTHORING_ONLY, NO_SPEC, RULES, RULE_CODES, KIND_CODE, KINDS, REFUSAL_MESSAGES, NOTICE_MESSAGES,
  MAX_SAMPLE_ROWS_PER_TABLE, decideRequest, decideOperation, decideVariants, refusalMessage, notEnabledMessage, featureDisabledMessage,
  judgeSpec, refusesPart, sampleTableAt, UNSUPPORTED_RESULT, UNSUPPORTED_KINDS, UNSUPPORTED_ACTIONS, MAX_PLACES, KINDS_RULE,
};
