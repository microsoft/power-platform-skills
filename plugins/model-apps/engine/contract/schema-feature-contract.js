'use strict';
// The pure App Spec contract half of engine/features/tables/schema-feature-contract.js, which re-exports these names.

const SCHEMA_FEATURES_MIN_VERSION = '2.21.0';

// The keys this contract adds, grouped by where they live, so the App Spec's closed-key lists can be extended from one place.
const COLUMN_FEATURE_KEYS = Object.freeze(['isSecured', 'dateTimeBehavior']);
const ENTITY_FEATURE_KEYS = Object.freeze(['searchEnabled', 'changeTrackingEnabled', 'duplicateDetectionEnabled']);
const CHOICE_OPTION_KEYS = Object.freeze(['value', 'label']);
const FIELD_SECURITY_PROFILE_KEYS = Object.freeze(['key', 'name', 'description', 'permissions', 'assignTo']);
const FIELD_PERMISSION_KEYS = Object.freeze(['table', 'column', 'read', 'create', 'update']);
const ASSIGN_TO_KEYS = Object.freeze(['users', 'teams']);

// Dataverse `DateTimeBehavior` values. See:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/behavior-format-date-time-attribute
const DATE_TIME_BEHAVIORS = Object.freeze(['UserLocal', 'DateOnly', 'TimeZoneIndependent']);

// The value the build has always given the option at position `i` when the spec does not state one. Kept as it is: every option
// set this plugin has ever created is numbered this way, so changing it would renumber deployed choices on the next rebuild.
const CHOICE_VALUE_BASE = 100000000;
// An option value is an Int32 on the wire (OptionMetadata.Value). Negative values are legal on the platform but no option this
// plugin authors needs one, and refusing them keeps a typo (`-1` for "none") from becoming a real option.
const CHOICE_VALUE_MAX = 2147483647;
const SYSTEM_ADMIN_PROFILE_NAME = 'System Administrator';
const PROFILE_NAME_MAX = 100;

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const lower = (v) => String(v == null ? '' : v).toLowerCase();

// Same rule as compareVersions in host/app-spec.js: compare the release core only, so a pre-release requirement is met by its release.
function compareVersions(a, b) {
  const core = (v) => String(v || '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const [pa, pb] = [core(a), core(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------- choice options

// Is this option entry the explicit `{ value, label }` form, as opposed to a plain label or a localized label MAP?
//
// A localized label map is ALSO a plain object - `{ "1033": "Open", "3082": "Abierto" }` - so "is it an object" cannot tell them
// apart (host/app-spec.js isLocalizedLabelMap answers true for both). The discriminator is the own keys: a map's keys are LCIDs, and
// no LCID is spelled `value` or `label`. An object that carries either name is therefore meant as the explicit form, and is held to
// it exactly: `{ label: "Open" }` alone, or `{ value: 1, label: "Open", color: "red" }`, is an error, never a map with odd keys.
function isChoiceOptionObject(entry) {
  return isPlainObject(entry) && (has(entry, 'value') || has(entry, 'label'));
}

// Every option entry as `{ value, label, explicit }`, in the author's order. `label` is what the author wrote (a string or a map);
// `value` is the explicit value, or the build's positional default. Malformed entries are passed through as best it can - the
// validator below is what rejects them, so a consumer that runs after validation never sees one.
//
// A list that is not an array at all throws the TypeError of `.map` on it, exactly as the build's own option mapping always did:
// the build relies on that to fail the one column in its own step (and to abandon a change set holding it) rather than create a
// choice column with no options. Missing (`undefined`/`null`) is an empty list.
function normalizeChoiceOptions(options) {
  return (options || []).map((entry, i) => {
    if (isChoiceOptionObject(entry)) return { value: entry.value, label: entry.label, explicit: true };
    return { value: CHOICE_VALUE_BASE + i, label: entry, explicit: false };
  });
}

function hasExplicitChoiceValues(options) {
  return (Array.isArray(options) ? options : []).some(isChoiceOptionObject);
}

// Structural errors in one option list: entry shapes, the explicit form's keys, its value range, and value uniqueness across the
// list once the positional defaults are filled in (so `[{ value: 100000001, label: 'A' }, 'B']` collides: 'B' is 100000001 too).
// Label CONTENT (blank, localized-map rules) is the existing label validator's job; this returns only what it alone can see.
function choiceOptionErrors(options, where) {
  const errors = [];
  if (options === undefined) return errors;
  if (!Array.isArray(options)) return [`${where} must be an array`];
  const seen = new Map();
  options.forEach((entry, i) => {
    const at = `${where}[${i}]`;
    if (isChoiceOptionObject(entry)) {
      const extra = Object.keys(entry).filter((k) => !CHOICE_OPTION_KEYS.includes(k));
      const missing = CHOICE_OPTION_KEYS.filter((k) => !has(entry, k));
      if (extra.length || missing.length) {
        errors.push(`${at} must have exactly 'value' and 'label'${missing.length ? ` (missing ${missing.join(', ')})` : ''}${extra.length ? ` (unknown ${extra.join(', ')})` : ''} \u2014 or be a plain label`);
        return;
      }
      if (!Number.isInteger(entry.value) || entry.value < 0 || entry.value > CHOICE_VALUE_MAX) {
        errors.push(`${at}.value must be a whole number from 0 to ${CHOICE_VALUE_MAX}, got ${JSON.stringify(entry.value)}`);
        return;
      }
      if (typeof entry.label !== 'string' && !(isPlainObject(entry.label) && !isChoiceOptionObject(entry.label))) {
        errors.push(`${at}.label must be a label (a string or a localized label map)`);
        return;
      }
    } else if (typeof entry !== 'string' && !isPlainObject(entry)) {
      errors.push(`${at} must be a label or { value, label }`);
      return;
    }
    const value = isChoiceOptionObject(entry) ? entry.value : CHOICE_VALUE_BASE + i;
    if (seen.has(value)) errors.push(`${at} has value ${value}, which option ${seen.get(value)} already uses \u2014 option values must be unique`);
    else seen.set(value, i);
  });
  return errors;
}

// One sample record with its Choice values as the build writes them (app-spec.js sampleRecordResolver), as a function of the record: `choices` is its table's
// option labels by column (choiceValueMap there), built when this is made and held by nothing but that function. `report.identity`
// is set to whether it changes no value: no Choice or MultiChoice column (each column's type read once, as before) and no option index.
function choiceRecordResolver(entity, choices, report) {
  report.identity = Object.keys(choices).length === 0;
  const multi = new Set((entity.columns || []).filter((c) => { const t = c && c.type; if (t === 'Choice' || t === 'MultiChoice') report.identity = false; return t === 'MultiChoice' && typeof c.schemaName === 'string'; }).map((c) => c.schemaName.toLowerCase()));
  return (rec) => {
    const body = {};
    for (const [k, v] of Object.entries(rec)) {
      const byLabel = choices[k.toLowerCase()];
      body[k] = byLabel ? resolveChoiceValue(byLabel, v, multi.has(k.toLowerCase())) : v;
    }
    return body;
  };
}

// Resolve one sample value against a column's { label -> int } map.
//  - single-select Choice: a known label becomes its integer value (Edm.Int32);
//  - MultiChoice (multi-select picklist): the Web API expects a COMMA-SEPARATED STRING of
//    option ints *even for a single value* - so every token is resolved and re-joined as a
//    string (a bare Int32 is rejected: "Cannot convert '100000002' (Int32) to Edm.String").
// Unknown tokens and non-strings pass through unchanged (raw ints still work for single-select).
function resolveChoiceValue(byLabel, v, isMulti) {
  if (typeof v !== 'string') return v;
  if (isMulti) {
    return v.split(',').map((t) => {
      const tok = t.trim();
      return byLabel[tok] !== undefined ? String(byLabel[tok]) : tok;
    }).join(',');
  }
  return byLabel[v] !== undefined ? byLabel[v] : v;
}

// ---------------------------------------------------------------------------------------------------------------- validation

function usesSchemaFeatures(spec) {
  if (!isPlainObject(spec)) return false;
  if (spec.fieldSecurityProfiles !== undefined) return true;
  const optionLists = [];
  for (const e of Array.isArray(spec.entities) ? spec.entities : []) {
    if (!isPlainObject(e)) continue;
    if (ENTITY_FEATURE_KEYS.some((k) => e[k] !== undefined)) return true;
    for (const c of Array.isArray(e.columns) ? e.columns : []) {
      if (!isPlainObject(c)) continue;
      if (COLUMN_FEATURE_KEYS.some((k) => c[k] !== undefined)) return true;
      optionLists.push(c.options);
    }
  }
  for (const g of Array.isArray(spec.globalChoices) ? spec.globalChoices : []) if (isPlainObject(g)) optionLists.push(g.options);
  return optionLists.some(hasExplicitChoiceValues);
}

function closedKeyErrors(obj, allowed, where) {
  return Object.keys(obj).filter((k) => !allowed.includes(k)).map((k) => `${where}: unknown property '${k}' (allowed: ${allowed.join(', ')})`);
}

function validateColumnFeatures(e, c, where, errors) {
  if (c.isSecured !== undefined) {
    if (typeof c.isSecured !== 'boolean') errors.push(`${where}.isSecured must be a boolean, got ${JSON.stringify(c.isSecured)}`);
    // createCustomerColumn takes no security option and updateColumn refuses a Customer column, so the build has no way to make
    // one secured. Refuse it here rather than build an unsecured column the spec says is secured.
    else if (c.type === 'Customer') errors.push(`${where}.isSecured is not supported on a Customer column \u2014 the build cannot secure one; secure it in the maker portal`);
  }
  if (c.dateTimeBehavior !== undefined) {
    if (!DATE_TIME_BEHAVIORS.includes(c.dateTimeBehavior)) {
      errors.push(`${where}.dateTimeBehavior must be one of ${DATE_TIME_BEHAVIORS.join('|')}, got ${JSON.stringify(c.dateTimeBehavior)}`);
    } else if (c.type !== 'DateTime') {
      errors.push(`${where}.dateTimeBehavior applies only to a DateTime column, not '${c.type || 'Text'}'`);
    } else if (c.dateTimeBehavior === 'DateOnly' && c.dateFormat === 'DateAndTime') {
      // The platform refuses DateOnly behaviour with a DateAndTime format (HTTP 400), and the SDK refuses it before sending.
      errors.push(`${where}: dateTimeBehavior 'DateOnly' cannot have dateFormat 'DateAndTime' \u2014 use dateFormat 'DateOnly' or omit it`);
    }
  }
  if (c.type === 'Choice' || c.type === 'MultiChoice') errors.push(...choiceOptionErrors(c.options, `${where}.options`));
}

function validateEntityFlags(e, where, errors) {
  for (const k of ['searchEnabled', 'duplicateDetectionEnabled']) {
    if (e[k] !== undefined && typeof e[k] !== 'boolean') errors.push(`${where}.${k} must be a boolean, got ${JSON.stringify(e[k])}`);
  }
  if (e.changeTrackingEnabled !== undefined && e.changeTrackingEnabled !== true) {
    // Change tracking is one-way on the platform: once on it stays on (a `false` write is answered 204 and changes nothing).
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/use-change-tracking-synchronize-data-external-systems
    errors.push(`${where}.changeTrackingEnabled can only be true \u2014 change tracking cannot be turned off once on; omit it to leave the table as it is`);
  }
  if (e.searchEnabled === true && e.changeTrackingEnabled !== true) {
    errors.push(`${where}: searchEnabled true also turns on change tracking, which can never be turned off \u2014 set changeTrackingEnabled: true to confirm`);
  }
}

function validateFieldSecurityProfiles(spec, errors, warnings) {
  const profiles = spec.fieldSecurityProfiles;
  if (profiles === undefined) return;
  if (!Array.isArray(profiles)) { errors.push('fieldSecurityProfiles must be an array'); return; }
  const declaredColumns = new Map(); // "table.column" -> column
  for (const e of Array.isArray(spec.entities) ? spec.entities : []) {
    if (!isPlainObject(e)) continue;
    for (const c of Array.isArray(e.columns) ? e.columns : []) {
      if (isPlainObject(c) && c.schemaName) declaredColumns.set(`${lower(e.schemaName)}.${lower(c.schemaName)}`, c);
    }
  }
  const keys = new Set();
  const names = new Set();
  profiles.forEach((p, i) => {
    const at = `fieldSecurityProfiles[${i}]`;
    if (!isPlainObject(p)) { errors.push(`${at} must be an object`); return; }
    errors.push(...closedKeyErrors(p, FIELD_SECURITY_PROFILE_KEYS, at));
    if (typeof p.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(p.key)) {
      errors.push(`${at}.key must be a stable identifier (a letter, then letters, digits, '_' or '-', at most 64), got ${JSON.stringify(p.key)}`);
    } else if (keys.has(p.key)) errors.push(`${at}.key '${p.key}' is used by another profile`);
    else keys.add(p.key);
    if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > PROFILE_NAME_MAX) {
      errors.push(`${at}.name must be a non-empty string of at most ${PROFILE_NAME_MAX} characters`);
    } else if (p.name.trim().toLowerCase() === SYSTEM_ADMIN_PROFILE_NAME.toLowerCase()) {
      errors.push(`${at}.name '${p.name}' is the platform's own profile \u2014 the build never creates or changes it`);
    } else if (names.has(p.name.trim().toLowerCase())) {
      // The platform does not keep profile names unique, but the build finds an existing profile by name, so two in one spec
      // would make the second find the first.
      errors.push(`${at}.name '${p.name}' is used by another profile`);
    } else names.add(p.name.trim().toLowerCase());
    if (p.description !== undefined && typeof p.description !== 'string') errors.push(`${at}.description must be a string`);
    if (!Array.isArray(p.permissions)) errors.push(`${at}.permissions must be an array`);
    const perms = new Set();
    (Array.isArray(p.permissions) ? p.permissions : []).forEach((perm, j) => {
      const pat = `${at}.permissions[${j}]`;
      if (!isPlainObject(perm)) { errors.push(`${pat} must be an object`); return; }
      if (has(perm, 'readUnmasked')) {
        errors.push(`${pat}.readUnmasked is not supported \u2014 unmasked read is an administrator decision; set it in the maker portal`);
      }
      errors.push(...closedKeyErrors(perm, FIELD_PERMISSION_KEYS, pat).filter((m) => !/'readUnmasked'/.test(m)));
      for (const k of ['read', 'create', 'update']) {
        if (perm[k] !== undefined && typeof perm[k] !== 'boolean') errors.push(`${pat}.${k} must be a boolean`);
      }
      if (typeof perm.table !== 'string' || !perm.table.trim() || typeof perm.column !== 'string' || !perm.column.trim()) {
        errors.push(`${pat} needs a table and a column (logical names)`);
        return;
      }
      const id = `${lower(perm.table)}.${lower(perm.column)}`;
      if (perms.has(id)) { errors.push(`${pat}: ${id} has another permission in this profile`); return; }
      perms.add(id);
      const col = declaredColumns.get(id);
      if (col && col.isSecured !== true) {
        errors.push(`${pat}: ${id} is not secured \u2014 set isSecured: true on the column (a permission on an unsecured column is refused)`);
      } else if (!col) {
        warnings.push(`${pat}: ${id} is not declared in this spec; it must already be a secured column in the environment`);
      }
    });
    if (p.assignTo !== undefined) {
      if (!isPlainObject(p.assignTo)) { errors.push(`${at}.assignTo must be an object`); return; }
      errors.push(...closedKeyErrors(p.assignTo, ASSIGN_TO_KEYS, `${at}.assignTo`));
      for (const k of ASSIGN_TO_KEYS) {
        const list = p.assignTo[k];
        if (list === undefined) continue;
        if (!Array.isArray(list)) { errors.push(`${at}.assignTo.${k} must be an array of ids`); continue; }
        const ids = new Set();
        list.forEach((g, n) => {
          if (typeof g !== 'string' || !GUID_RE.test(g)) errors.push(`${at}.assignTo.${k}[${n}] must be a GUID`);
          else if (ids.has(g.toLowerCase())) errors.push(`${at}.assignTo.${k}[${n}] repeats an id`);
          else ids.add(g.toLowerCase());
        });
      }
    }
  });
}

// What Dataverse keeps of a whole number's limits depends on its format, and it answers success whatever it keeps (measured live, asked -> stored):
//   Language, Locale   5..100 -> 0..2147483647     no limits at all: these two whatever is asked for
//   Duration           -5..100 -> 0..100           a minimum below the format's own becomes that
//                      -10..-5 -> 0..2147483647    and a maximum below that minimum becomes the format's highest
//   TimeZone           -2000..2000 -> -1500..1500, -2000..-1800 -> -1500..1500
//                      2000..3000 -> 2000..1500    a minimum above the highest stays, and no value is left
// A limit the spec leaves out is sent as the lowest or highest whole number there is (the SDK's create), so a maximum below 0 alone is replaced, too. Two limits the wrong way
// round are refused ("Min/max values are reversed"), so what is advised here always names both.
const WHOLE = [-2147483648, 2147483647];
const KEEPS_NO_LIMITS = new Set(['Language', 'Locale']);
const FORMAT_LIMITS = Object.freeze({ Duration: [0, WHOLE[1]], Language: [0, WHOLE[1]], Locale: [0, WHOLE[1]], TimeZone: [-1500, 1500] });
function limitWarnings(c, at) {
  if (c.type !== 'Integer' || typeof c.integerFormat !== 'string' || !has(FORMAT_LIMITS, c.integerFormat)) return [];
  const given = ['minValue', 'maxValue'].map((name) => (typeof c[name] === 'number' ? c[name] : undefined));
  const [least, most] = FORMAT_LIMITS[c.integerFormat];
  const [min, max] = given.map((value, end) => (value === undefined ? WHOLE[end] : value));
  if (min > max) return []; // refused, whatever the format
  const none = KEEPS_NO_LIMITS.has(c.integerFormat);
  const stored = none ? [least, most] : [Math.max(min, least), max < least ? most : Math.min(max, most)];
  const named = (values, ends = [0, 1]) => ends.map((end) => `${['minValue', 'maxValue'][end]} ${values[end]}`).join(' and ');
  const lost = [0, 1].filter((end) => given[end] !== undefined && given[end] !== stored[end]);
  const empty = stored[0] > stored[1];
  if (!lost.length && !empty) return [];
  const on = `on a column with integerFormat '${c.integerFormat}'`;
  const what = empty ? `${named(given, [0, 1].filter((end) => given[end] !== undefined))} leave${given[1] === undefined ? 's' : ''} no value to enter: Dataverse stores ${stored[0]} to ${stored[1]} ${on}`
    : `${named(given, lost)} will not be kept: Dataverse ${none ? 'keeps no limits' : `stores ${stored[0]} to ${stored[1]}`} ${on}`;
  const use = none ? 'Leave minValue and maxValue out' : `Use ${named(empty ? [least, most] : stored)}`;
  return [`${at}: ${what}. ${use}, or leave integerFormat out for a plain number with these limits. Leaving it out helps only for a column that is not created yet: one that is there keeps its format and its limits`];
}

// The second argument (`{ profile }`) is the shared helper signature; this contract applies the same rules to every spec profile.
function validateSchemaFeatures(spec) {
  const errors = [];
  const warnings = [];
  if (!isPlainObject(spec)) return { errors, warnings };
  (Array.isArray(spec.entities) ? spec.entities : []).forEach((e, i) => {
    if (!isPlainObject(e)) return;
    const at = `entities[${i}] (${e.schemaName})`;
    validateEntityFlags(e, at, errors);
    (Array.isArray(e.columns) ? e.columns : []).forEach((c, j) => {
      if (!isPlainObject(c)) return;
      validateColumnFeatures(e, c, `${at}.columns[${j}] (${c.schemaName})`, errors);
      warnings.push(...limitWarnings(c, `${at}.columns[${j}] (${c.schemaName})`));
    });
  });
  (Array.isArray(spec.globalChoices) ? spec.globalChoices : []).forEach((g, i) => {
    if (isPlainObject(g)) errors.push(...choiceOptionErrors(g.options, `globalChoices[${i}] (${g.name}).options`));
  });
  validateFieldSecurityProfiles(spec, errors, warnings);
  if (usesSchemaFeatures(spec) && compareVersions(spec.minimumPluginVersion, SCHEMA_FEATURES_MIN_VERSION) < 0) {
    warnings.push(`set minimumPluginVersion to '${SCHEMA_FEATURES_MIN_VERSION}' or newer when using explicit option values, dateTimeBehavior, isSecured, table search/tracking/duplicate-detection flags or fieldSecurityProfiles \u2014 older plugins ignore or reject these fields`);
  }
  return { errors, warnings };
}

// The table flags `entity` declares, each at its declared value. One it leaves out is absent here, never false.
function declaredTableFlags(entity) {
  const out = {};
  for (const k of ENTITY_FEATURE_KEYS) if (entity && entity[k] !== undefined) out[k] = entity[k];
  return out;
}

module.exports = {
  SCHEMA_FEATURES_MIN_VERSION,
  COLUMN_FEATURE_KEYS,
  ENTITY_FEATURE_KEYS,
  CHOICE_OPTION_KEYS,
  FIELD_SECURITY_PROFILE_KEYS,
  FIELD_PERMISSION_KEYS,
  ASSIGN_TO_KEYS,
  DATE_TIME_BEHAVIORS,
  CHOICE_VALUE_BASE,
  CHOICE_VALUE_MAX,
  SYSTEM_ADMIN_PROFILE_NAME,
  GUID_RE,
  has,
  isPlainObject,
  lower,
  compareVersions,
  isChoiceOptionObject,
  normalizeChoiceOptions,
  hasExplicitChoiceValues,
  choiceOptionErrors,
  choiceRecordResolver,
  usesSchemaFeatures,
  validateSchemaFeatures,
  declaredTableFlags,
};
