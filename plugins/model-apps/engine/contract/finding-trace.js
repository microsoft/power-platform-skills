'use strict';
// Which rule each finding of the spec's gates is of, and where in the spec, for a hosted engine's answers. The gates name both where they make a message
// (spec-shape.js tag, each); this keeps them for one run, and answers them by the message when the answer is projected (safe-envelope.js). Only the
// public entry names this file (engine/index.js EMBEDDING), so the command line cannot load it.
//
// NOTHING of a message, and no name or value of the spec, comes out of here: a place is made of the spec format's own words (KEYS), indexes, and the
// POSITION of a key that is somebody's own (a table under sampleData, a column in a row, a language code), counted from 0 as the spec lists them.
//
// Two findings with one text are told apart by their order: the gates make them in the order they list them, and they are answered in it.

const { TOP_LEVEL_KEYS } = require('./spec-features.js');
const { TRACE } = require('./spec-shape.js');

const KEYS = new Set([...TOP_LEVEL_KEYS, ...`$parent $parents access accentColor action actionBindings actions activeOnly additionalPrivileges after ai aiDescription
  allowedProcessingSteps alternateKeys app appAccess appFeatures areas assignTo attr autoNumberFormat autoSubgrids before behavior binding boundEntityLogicalName
  businessUnitId buttons chart chartType childEntity children codeFile color colspan column columns componentId conditionLogic conditions connectionId
  connectorBindings connectorId content contentBase64 contentPath cornerRadius customerId darkMode dashboard dashboardId data dataSources dataType dataset
  dateFormat dateTimeBehavior deactivateOtherMainForms default defaultValue density depth description detail dir directEntry displayName duplicateDetectionEnabled
  enabled enabledForWorkflow enrichDefaultViews entity entity1 entity2 errorMessage event events excludes existing external falseLabel field fieldOptions fields
  filter filters findColumns form formId formType format formula from function genPages globalChoice groupBy groups hasNotes headerNavigationRefresh hidden icon
  iconDescription id inputData instruction integerFormat isDefault isFunction isOptional isPrimaryImage isPrivate isRequired isSecured isValidForCreate
  isValidForRead isValidForUpdate jobs key kind label layout library linkEntities linkType location lock logicalName lookup mainFormOrder mainForms
  mainFormsOnUpdate match maxLength maxSizeKb maxValue measure messageText minValue model name navigatesTo newLook note notes op operations operator options order
  overview page pageId pageInput parameterKey parameterKinds parentSchemaName passExecutionContext permissions persona pinDeclaredArtifacts placement pluralName
  precision primaryAttribute privileges prompt prune publisherName publisherPrefix purpose quickCreate quickFind quickViews read readOnly recommendationTitle
  reconcile referenced referencing relatedEntity requestParameters required responseProperties role roleId rowId rowSummaries rowspan schemaName scope
  searchEnabled section sections securityRoles showLabel sort source stages state status statusReason statusReasons steps style subAreas subgrids summaries surfaces
  tab table tables tabs targetEntity targetKey teams theme tiles title to trueLabel type uniqueName url users value valueSchema values vectorIcon version view viewId
  visible visualization visualizationId width`.split(/\s+/)]);
const MAX_PLACE = 12;
const isObject = (v) => v !== null && typeof v === 'object';
const own = (o, k) => (isObject(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

function createFindingTrace() {
  const said = new Map(); // a message -> what is known of each finding with that text, in order
  const tagged = new Map(); // a message -> what its maker said of it, until it is listed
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

  // As it may be shown. A key that is none of the format's words is its position in the object that has it, or ends the place.
  function shown(keys) {
    const out = [];
    let holder = roots[roots.length - 1];
    for (const key of keys.slice(0, MAX_PLACE)) {
      if (Array.isArray(holder)) {
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index < 0) break;
        out.push(index);
      } else if (KEYS.has(key)) out.push(key);
      else {
        const position = isObject(holder) ? Object.keys(holder).indexOf(String(key)) : -1;
        if (position < 0) break;
        out.push(position);
      }
      holder = own(holder, key);
    }
    return out;
  }
  const known = (rule, at, related) => ({ rule, path: shown(resolve(at)), related: (related || []).map((r) => shown(resolve(r))).filter((r) => r.length) });
  const keep = (map, message, value) => { if (map.has(message)) map.get(message).push(value); else map.set(message, [value]); };

  const trace = Object.freeze({
    run(spec, judge) {
      roots = [spec];
      places = null;
      here = null;
      standing = null;
      lists = [];
      try {
        return judge();
      } finally {
        for (const list of lists) { delete list.push; delete list[TRACE]; } // the lists are part of the answer, which is plain data
        roots = [];
        places = null;
        lists = [];
        tagged.clear();
      }
    },
    knows(spec) { roots.push(spec); places = null; },
    tag(rule, at, message, related) { keep(tagged, message, known(rule, at, related)); },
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
      const push = (...messages) => {
        for (const message of messages) {
          const waiting = tagged.get(message);
          keep(said, message, (waiting && waiting.shift()) || standing || known(null, null));
        }
        return Array.prototype.push.apply(list, messages);
      };
      Object.defineProperties(list, { push: { value: push, configurable: true }, [TRACE]: { value: trace, configurable: true } });
      lists.push(list);
      return list;
    },
    // What is known of the next finding with this text, or null when no gate of this run made it.
    take(message) {
      const found = said.get(message);
      return found ? (found.length > 1 ? found.shift() : found[0]) : null;
    },
  });
  return trace;
}

module.exports = { createFindingTrace, KEYS };
