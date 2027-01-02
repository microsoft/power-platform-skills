'use strict';
// Which rule each finding of the spec's gates is of, and where in the spec, for a hosted engine's answers. The gates name both where they make a message
// (spec-shape.js tag, each), and what they name TRAVELS BESIDE the message: every list of messages has a second list, of what is known of each, at the same
// index (`of`). The answer is projected from the two side by side (safe-envelope.js). No text is ever looked up, so a message somebody else wrote - a build's,
// a service's - that is letter for letter one of the gates' has nothing beside it. Only the public entry names this file (engine/index.js EMBEDDING), so the
// command line cannot load it.
//
// NOTHING of a message, and no name or value of the spec, comes out of here: a place is made of the spec format's own words, where the FORMAT has them
// (FORMAT), of indexes, and of the POSITION of every key that is somebody's own (a table under sampleData, a column in a row, a language code, a property the
// format does not have there), counted from 0 as the spec lists them.

const { TOP_LEVEL_KEYS } = require('./spec-features.js');
const { TRACE } = require('./spec-shape.js');

// Which keys are the format's own, by where they are: { its words: what each holds }. A list is what each of its entries is. What is not here has no words of its
// own, so a key left out is told by its position: too little is said of a place, and never somebody's own key, though it be spelled as a word the format has elsewhere
// ({ "sampleData": { "users": [...] } } is a table's rows). `any`: what somebody's own key holds.
const words = (names, holds = {}) => ({ ...Object.fromEntries(names.split(/\s+/).filter(Boolean).map((name) => [name, null])), ...holds });
const any = Symbol('what somebody\'s own key holds');
const COLUMN = words('schemaName displayName description type required maxLength minValue maxValue precision format dateFormat dateTimeBehavior defaultValue default trueLabel falseLabel globalChoice source formula autoNumberFormat isSecured isValidForCreate isValidForRead isValidForUpdate isPrimaryImage maxSizeKb targets external visualization externalType dataType', { options: words('value label color') });
const PRIVILEGES = words('entity access scope');
const PARENT = words('entity lookup', { match: {} });
const FIELD = words('name readOnly hidden after colspan rowspan');
const SECTIONS = { sections: words('name label columns showLabel visible expanded', { fields: FIELD }) };
const BUTTON = words('key name label entity location library function icon vectorIcon iconDescription tooltip order hidden disabled rowId reconcile scope url type passExecutionContext parameters');
const FILTER = words('attr op value values relatedEntity');
const APPLY = words('key field value dataType');
const ASSIGN = words('users teams');
const PARAMETER = words('uniqueName type isOptional entityLogicalName name displayName description');
const BINDING = words('name displayName key logicalName connectorId connectionId tableName dataset table operations operation isFunction boundEntityLogicalName parameterKinds bindingType parameters requiresExplicitSelection excludes');
const FORMAT = words(TOP_LEVEL_KEYS.join(' '), {
  solution: words('uniqueName displayName publisherPrefix publisherName description version'),
  app: words('name uniqueName description icon aiDescription tables mainFormsOnUpdate pinDeclaredArtifacts newLook headerNavigationRefresh', {
    mainForms: {}, theme: words('basePaletteColor accentColor darkMode', { appHeader: words('background foreground'), logo: words('webResourceName tooltip') }),
  }),
  entities: words('schemaName displayName pluralName description hasNotes quickCreate existing enrichDefaultViews vectorIcon iconDescription icon mainFormOrder searchEnabled changeTrackingEnabled duplicateDetectionEnabled', {
    primaryAttribute: words('schemaName displayName autoNumberFormat required maxLength'), columns: COLUMN, statusReasons: words('label state value color'),
    alternateKeys: words('schemaName displayName columns'), quickFind: words('reconcile viewId columns findColumns sort', { filters: FILTER }),
  }),
  relationships: words('type schemaName referenced referencing entity1 entity2 existing displayName description behavior', { lookup: words('schemaName displayName description required') }),
  globalChoices: words('name displayName description external', { options: words('value label color') }),
  webResources: words('name displayName description type content contentBase64 contentPath'),
  views: words('entity name description columns activeOnly reconcile key viewId', {
    columns: words('name width relatedEntity'), sort: words('attr dir relatedEntity'), filters: FILTER, linkEntities: words('name from to alias linkType', { filters: FILTER }),
  }),
  charts: words('entity name title description chartType type groupBy measure reconcile key visualizationId'),
  forms: words('entity name description formType layout notes prune autoSubgrids deactivateOtherMainForms isDefault formId reconcile style', {
    fields: FIELD, fieldOptions: { [any]: FIELD }, tabs: words('name label expanded visible', { ...SECTIONS, columns: words('width', SECTIONS) }),
    subgrids: words('childEntity view label tab column after before'), events: words('event library function attr field passExecutionContext parameters'),
    quickViews: words('lookup targetEntity form label section tab after'), genPages: words('key page tab section after', { inputData: {} }), securityRoles: words('personas fallbackForm order'),
  }),
  commands: { ...BUTTON, children: BUTTON, buttons: { ...BUTTON, children: BUTTON } },
  commandStates: words('entity location scope rowId hidden disabled'),
  businessRules: words('name entity description scope status conditionLogic reconcile key', {
    conditions: words('key field operator value dataType'), actions: words('key type field value dataType messageText level title required visible locked recommendationTitle', { applyActions: APPLY, fields: null }),
  }),
  businessProcessFlows: words('name entity reconcile description status order key', { stages: words('key name entity', { steps: words('key name field required') }), securityRoles: words('personas') }),
  dashboards: words('name description dashboardId reconcile key', { tiles: words('type name title key chart view entity viewId visualizationId url webResource rowspan colspan height width') }),
  pages: words('key name purpose prompt pageId model placement codeFile description', {
    dataSources: null, source: words('kind codeFile'), navigatesTo: words('targetKey page name', { data: {} }), pageInput: words('name', { data: {} }), directEntry: words('behavior message'), connectorBindings: BINDING, actionBindings: BINDING,
  }),
  appShell: { areas: words('label icon vectorIcon iconDescription', { groups: words('label iconDescription', { subAreas: words('title entity dashboard url page icon vectorIcon iconDescription') }) }) },
  sampleData: { [any]: { ...words('statusReason _seedKey'), $parent: PARENT, $parents: PARENT } },
  ai: { appFeatures: {}, summaries: { default: null, tables: { [any]: words('enabled instruction columns') } } },
  personas: words('persona appAccess businessUnitId', { jobs: words('name description surfaces', { privileges: PRIVILEGES }), additionalPrivileges: PRIVILEGES, assignTo: ASSIGN, excludes: PRIVILEGES }),
  roleGrants: words('role roleId businessUnitId description', { privileges: PRIVILEGES }),
  fieldSecurityProfiles: words('key name description', { permissions: words('table column read create update'), assignTo: ASSIGN }),
  environmentVariables: words('schemaName type name description defaultValue isRequired valueSchema connectorId parameterKey parentSchemaName'),
  connectionReferences: words('logicalName connectorId name description customConnectorId'),
  customApis: words('uniqueName name displayName description binding boundEntityLogicalName isFunction isPrivate allowedProcessingSteps enabledForWorkflow executePrivilegeName', { requestParameters: PARAMETER, responseProperties: PARAMETER }),
  duplicateDetectionRules: words('key name entity matchingEntity description caseSensitive excludeInactiveRecords status', { conditions: words('key column matchingColumn match characters ignoreBlankValues') }),
  design: words('style darkMode layout density accentColor cornerRadius theme navigation note notes overview'),
});
const holds = (format, key) => (format !== null && typeof format === 'object' && typeof key === 'string' && Object.prototype.hasOwnProperty.call(format, key));

const MAX_PLACE = 12;
const isObject = (v) => v !== null && typeof v === 'object';
const own = (o, k) => (isObject(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

function createFindingTrace() {
  const beside = new WeakMap(); // a list of messages -> what is known of each, at its index: { rule, path, related }, or null
  let tagged = []; // what the makers of the messages being listed now said of them, in order: a message is listed as soon as it is made
  let roots = [];
  let places = null; // object -> its keys from the root
  let here = null; // the entry being checked: { outer, list, i, object }, placed only when a finding asks
  let standing = null; // during()'s
  let lists = [];

  // Every object of the spec by its place. A spec a gate had to mend is walked as well (spec-shape.js): what it kept has the place it had. An object that
  // is in the spec at two places has only what the two have in common.
  function placeOf(object) {
    if (!isObject(object)) return null;
    if (places === null) {
      places = new Map();
      for (const root of roots) {
        const seen = new Set();
        const left = [[root, []]];
        while (left.length) {
          const [value, at] = left.pop();
          const before = places.get(value);
          places.set(value, before ? at.slice(0, [...at, null].findIndex((key, i) => key !== before[i])) : at);
          if (seen.has(value)) continue;
          seen.add(value);
          for (const key of Object.keys(value)) if (isObject(value[key])) left.push([value[key], [...at, Array.isArray(value) ? Number(key) : key]]);
        }
      }
    }
    return places.get(object) || null;
  }

  const entry = () => (here === null ? [] : placed(here));
  function placed({ outer, list, i, object }) {
    const own = placeOf(object);
    if (own) return own;
    const at = placeOf(list);
    return at ? [...at, i] : outer === null ? [] : placed(outer);
  }

  // The place `at` names (spec-shape.js tag), as far as it is known: it never says more than was proven.
  function resolve(at) {
    if (at === null || at === undefined) return entry();
    const [first, ...keys] = at;
    if (first === '/') return keys;
    if (isObject(first)) {
      const base = placeOf(first);
      return base ? [...base, ...keys] : entry();
    }
    // Outside every entry a key is the root's, and one the root does not have is of a thing nobody named.
    const from = entry();
    return from.length || TOP_LEVEL_KEYS.includes(first) ? [...from, ...at] : from;
  }

  // As it may be shown: a key that is none of the format's words THERE is its position in the object that has it, or ends the place. So does a word of something
  // that is not in the spec, but as the last of the place: a property that is missing is named, and nothing is said to be inside it.
  function shown(keys) {
    const out = [];
    let holder = roots[0];
    let format = FORMAT;
    for (const key of keys.slice(0, MAX_PLACE)) {
      if (!isObject(holder)) break;
      if (Array.isArray(holder)) {
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index < 0) break;
        out.push(index);
      } else if (holds(format, key)) {
        out.push(key);
        format = format[key];
      } else {
        const position = Object.keys(holder).indexOf(String(key));
        if (position < 0) break;
        out.push(position);
        format = (format && format[any]) || null;
      }
      holder = own(holder, key);
    }
    return out;
  }
  const known = (rule, at, related) => Object.freeze({ rule, path: shown(resolve(at)), related: (related || []).map((r) => shown(resolve(r))).filter((r) => r.length) });

  const trace = Object.freeze({
    run(spec, judge) {
      roots = [spec];
      places = null;
      here = null;
      standing = null;
      lists = [];
      tagged = [];
      try {
        return judge();
      } finally {
        for (const list of lists) { delete list.push; delete list.checkEach; delete list[TRACE]; } // the lists are part of the answer, which is plain data
        roots = [];
        places = null;
        lists = [];
        tagged = [];
      }
    },
    knows(spec) { roots.push(spec); places = null; },
    tag(rule, at, message, related) { tagged.push({ message, said: known(rule, at, related) }); },
    * each(list, objectOf) {
      const outer = here;
      let i = 0;
      try {
        for (const value of list) {
          here = { outer, list, i, object: objectOf ? objectOf(value) : value };
          i += 1;
          yield value;
        }
      } finally { here = outer; }
    },
    during(rule, at, related, body) {
      const outer = standing;
      standing = known(rule, at, related);
      try { return body(); } finally { standing = outer; }
    },
    list() {
      const list = [];
      const facts = [];
      beside.set(list, facts);
      const push = (...messages) => {
        for (const message of messages) {
          const mine = tagged.length && tagged[0].message === message ? tagged.shift().said : standing || known(null, null);
          facts[list.length] = mine;
          Array.prototype.push.call(list, message);
        }
        tagged = [];
        return list.length;
      };
      // The same as trace.each, for a check that is made with forEach, also in a file that does not load spec-shape.js.
      const checkEach = (entries, body) => entries.forEach((object, i) => {
        const outer = here;
        here = { outer, list: entries, i, object };
        try { body(object, i); } finally { here = outer; }
      });
      Object.defineProperties(list, { push: { value: push, configurable: true }, checkEach: { value: checkEach, configurable: true }, [TRACE]: { value: trace, configurable: true } });
      lists.push(list);
      return list;
    },
    // `list` takes over the messages of `from`, each with what is known of it.
    add(list, from) {
      const [facts, theirs] = [beside.get(list), beside.get(from) || []];
      from.forEach((message, i) => { facts[list.length] = theirs[i] || null; Array.prototype.push.call(list, message); });
    },
    // The messages of several lists as one new list, each written anew by `write`: [[list, write], ...].
    joined(parts) {
      const list = [];
      const facts = [];
      for (const [from, write] of parts) from.forEach((message, i) => { facts[list.length] = (beside.get(from) || [])[i] || null; list.push(write(message)); });
      beside.set(list, facts);
      return list;
    },
    // What is known of each message of a list, at its index; null for a list no gate of this run made.
    of: (list) => (isObject(list) && beside.get(list)) || null,
  });
  return trace;
}

// Every word a place may hold, wherever the format has it.
const wordsOf = (format) => [...Object.entries(format).flatMap(([key, inner]) => [key, ...(inner ? wordsOf(inner) : [])]), ...(format[any] ? wordsOf(format[any]) : [])];
const KEYS = new Set(wordsOf(FORMAT));

module.exports = { createFindingTrace, KEYS };
