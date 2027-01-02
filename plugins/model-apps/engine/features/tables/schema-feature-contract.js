'use strict';
// Shared schema-feature contract: the App Spec fields 2.21.0 adds to the data model, and the small, dependency-free helpers every
// consumer of those fields shares.
//
//   entities[].columns[].options[] / globalChoices[].options[]   a string, a localized label map, or `{ value, label }`
//   entities[].columns[].dateTimeBehavior                       'UserLocal' | 'DateOnly' | 'TimeZoneIndependent' (DateTime only)
//   entities[].columns[].isSecured                              boolean
//   entities[].searchEnabled / changeTrackingEnabled / duplicateDetectionEnabled   table flags
//   fieldSecurityProfiles[]                                     see engine/features/tables/field-security.js
//
// This module deliberately requires nothing from host/app-spec.js: app-spec.js is the validator that will call into it, so a require
// in the other direction would be a cycle. The two small helpers it needs from there (a version compare, the label alias rule) are
// restated below with the same behaviour and a pointer to the original.
//
// Every helper here follows the shared feature-helper roles: validate -> { errors, warnings }, plan -> { operations, unknown },
// apply -> FeatureResult, verify -> Check[]. Results name operations, tables and columns, never values, tokens or raw errors.

const { odataLit } = require('../../contract/odata.js');
const { SCHEMA_FEATURES_MIN_VERSION, COLUMN_FEATURE_KEYS, ENTITY_FEATURE_KEYS, CHOICE_OPTION_KEYS, FIELD_SECURITY_PROFILE_KEYS, FIELD_PERMISSION_KEYS, ASSIGN_TO_KEYS, DATE_TIME_BEHAVIORS, CHOICE_VALUE_BASE, CHOICE_VALUE_MAX, SYSTEM_ADMIN_PROFILE_NAME, GUID_RE, has, isPlainObject, lower, compareVersions, isChoiceOptionObject, normalizeChoiceOptions, hasExplicitChoiceValues, choiceOptionErrors, usesSchemaFeatures, validateSchemaFeatures, declaredTableFlags } = require('../../contract/schema-feature-contract.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const SPEC_FEATURE_KEYS = Object.freeze(['fieldSecurityProfiles']);

// The id Dataverse gives the built-in "System Administrator" field-security profile in every organization. That profile is
// platform-managed: a spec must never create a same-named profile or try to modify it.
// See: https://learn.microsoft.com/en-us/power-platform/admin/field-level-security
const SYSTEM_ADMIN_PROFILE_ID = '572329c1-a042-4e22-be47-367c6374ea45';

function choiceOptionLabels(options) {
  return Array.isArray(options) ? normalizeChoiceOptions(options).map((o) => o.label) : [];
}

// The options as the SDK takes them (`{ value, label }`). For a spec that uses only strings and maps this is exactly what the
// build sent before the explicit form existed.
function choiceOptionsForSdk(options) {
  return normalizeChoiceOptions(options).map(({ value, label }) => ({ value, label }));
}

// Same rule as labelAliases in host/app-spec.js: a plain label is itself; a localized label is each of its non-blank strings.
function labelAliasesOf(label) {
  if (typeof label === 'string') return label.trim() ? [label] : [];
  if (!isPlainObject(label)) return [];
  return Object.values(label).filter((v) => typeof v === 'string' && v.trim());
}

// alias (lower-cased, trimmed) -> the distinct values it names. An alias that names more than one value is ambiguous: a sample
// record or view filter that uses it must use the number instead, never the first match.
function choiceLabelIndex(options) {
  const index = new Map();
  if (!Array.isArray(options)) return index;
  for (const o of normalizeChoiceOptions(options)) {
    for (const alias of labelAliasesOf(o.label)) {
      const key = alias.trim().toLowerCase();
      if (!index.has(key)) index.set(key, []);
      const values = index.get(key);
      if (!values.includes(o.value)) values.push(o.value);
    }
  }
  return index;
}

// ---------------------------------------------------------------------------------------------------------------- column types

// The spec type -> the deployed `AttributeTypeName.Value` it creates. `AttributeType` alone cannot tell File, Image and
// MultiChoice apart (all three are 'Virtual'), so the type NAME is compared when the read carries it.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/attributetypedisplayname
const DEPLOYED_TYPE_NAME = Object.freeze({
  Text: 'StringType', AutoNumber: 'StringType', Memo: 'MemoType', Integer: 'IntegerType', BigInt: 'BigIntType',
  Decimal: 'DecimalType', Double: 'DoubleType', Money: 'MoneyType', DateTime: 'DateTimeType', Boolean: 'BooleanType',
  Choice: 'PicklistType', MultiChoice: 'MultiSelectPicklistType', File: 'FileType', Image: 'ImageType',
  Customer: 'CustomerType', Lookup: 'LookupType',
});
// What a column's create sends that sets which kind of column of its type it is (the SDK's createColumn body), as [field, value] pairs its own
// cast is held to (features/tables/lost-table-read-back.js readVariant): a value, null for none, or LOCAL_SET for an option set of its own (a
// choice's, a yes / no column's). An auto-number column is held to the exact format it sends - case included, as it is the maker's own text -
// and a text format name; one declared with no format (the SDK refuses to send it) has nothing a read can prove: null.
const LOCAL_SET = Symbol('a local option set');
const CASTS = Object.freeze({ Text: 'String', AutoNumber: 'String', Integer: 'Integer', DateTime: 'DateTime', Choice: 'Picklist', MultiChoice: 'MultiSelectPicklist', Boolean: 'Boolean' });
function variantOf(c) {
  const type = c.type || 'Text';
  if (type === 'Text') return [['AutoNumberFormat', null], ['FormatName', c.format || 'Text']];
  if (type === 'AutoNumber') return typeof c.autoNumberFormat === 'string' && c.autoNumberFormat.trim() ? [['AutoNumberFormat', c.autoNumberFormat], ['FormatName', 'Text']] : null;
  if (type === 'Integer') return [['Format', c.integerFormat === undefined ? 'None' : c.integerFormat]];
  if (CASTS[type] && type !== 'DateTime') return [['OptionSet', LOCAL_SET]];
  if (type !== 'DateTime') return [];
  const behavior = c.dateTimeBehavior === undefined ? 'UserLocal' : c.dateTimeBehavior;
  return [['Format', c.dateFormat || (behavior === 'DateOnly' ? 'DateOnly' : 'DateAndTime')], ['DateTimeBehavior', behavior]];
}
const DEPLOYED_TYPE = Object.freeze({
  StringType: 'String', MemoType: 'Memo', IntegerType: 'Integer', BigIntType: 'BigInt', DecimalType: 'Decimal', DoubleType: 'Double',
  MoneyType: 'Money', DateTimeType: 'DateTime', BooleanType: 'Boolean', PicklistType: 'Picklist', CustomerType: 'Customer', LookupType: 'Lookup',
});

// The declared kinds the platform stores as AttributeType 'Virtual'. Without the type NAME a read cannot tell them apart, so a
// Virtual column declared as one of them is consistent as far as that read can say - not a mismatch, and not reported.
const VIRTUAL_KINDS = new Set(['File', 'Image', 'MultiChoice']);

// A declared column whose deployed type differs from the spec's. Column types are immutable on the platform (changing one means
// a new column and a data migration), so a rebuild never "reapplies" a type: this only lets verification SAY the spec and the
// environment disagree, instead of passing because a column of that name exists.
//
// `deployed` rows are attribute metadata in either of two shapes - the raw Web API row, or the SDK's findColumns summary (which
// verification already reads for the existence check, so the comparison costs no request):
//   { "LogicalName": "new_amount", "AttributeType": "Decimal", "AttributeTypeName": { "Value": "DecimalType" } }
//   { "LogicalName": "new_photo",  "AttributeType": "Virtual", "AttributeTypeName": { "Value": "ImageType" } }
//   { logicalName: 'new_amount', schemaName: 'new_Amount', displayName: 'Amount', attributeType: 'Money', isCustom: true }
// findColumns writes 'Unknown' when the server's row carries no AttributeType; that is `unknown`, never a match. A row with no type
// field at all comes from a reader that returns names only (as a string row does), so it is not compared and nothing is said of it.
function columnTypeMismatches(entity, deployed) {
  const byName = new Map((Array.isArray(deployed) ? deployed : []).map((r) => [lower(r && (r.LogicalName || r.logicalName)), r]));
  const mismatches = [];
  const unknown = [];
  for (const c of (entity && entity.columns) || []) {
    if (!c || !c.schemaName) continue;
    // In a table that was there before the app, a column listed without a type says nothing of it: no type means text only for a column the app makes.
    if (!c.type && entity.existing === true) continue;
    const row = byName.get(lower(c.schemaName));
    if (!row) continue; // absent is the existence check's finding, not a type mismatch
    if (typeof row !== 'object' || !('AttributeTypeName' in row || 'AttributeType' in row || 'attributeType' in row)) continue;
    const declared = c.type || 'Text';
    const want = DEPLOYED_TYPE_NAME[declared];
    if (!want) continue;
    const typeName = row.AttributeTypeName && typeof row.AttributeTypeName.Value === 'string' ? row.AttributeTypeName.Value : undefined;
    const rawType = typeof row.AttributeType === 'string' ? row.AttributeType : (typeof row.attributeType === 'string' ? row.attributeType : undefined);
    const type = rawType && rawType !== 'Unknown' ? rawType : undefined;
    const target = { table: lower(entity.schemaName), column: lower(c.schemaName), declared };
    if (typeName) {
      if (typeName !== want) mismatches.push(Object.assign(target, { deployed: typeName }));
    } else if (type === 'Virtual') {
      if (!VIRTUAL_KINDS.has(declared)) mismatches.push(Object.assign(target, { deployed: type }));
    } else if (type) {
      if (VIRTUAL_KINDS.has(declared) || type !== DEPLOYED_TYPE[want]) mismatches.push(Object.assign(target, { deployed: type }));
    } else {
      unknown.push(target);
    }
  }
  return { mismatches, unknown };
}

// The column-type checks verification adds for one table, from the rows it already read: a failed check per mismatch, named as the
// column existence check names it (`<Table>.<column>` in the spec's spelling), and an `unverified` entry per column whose deployed
// type the read did not state. A column whose type matches adds nothing, so a spec that agrees with its environment reports what it
// always did.
function columnTypeChecks(entity, deployed) {
  const { mismatches, unknown } = columnTypeMismatches(entity, deployed);
  const nameOf = (x) => {
    const c = ((entity && entity.columns) || []).find((col) => col && lower(col.schemaName) === x.column);
    return `${entity.schemaName}.${c ? c.schemaName : x.column}`;
  };
  return {
    failed: mismatches.map((m) => ({ name: nameOf(m), detail: `declared ${m.declared}, deployed ${m.deployed}: a column's type cannot be changed in place` })),
    unverified: unknown.map((u) => `column-type:${nameOf(u)} (declared ${u.declared}; the deployed type was not stated by the read)`),
  };
}

// ---------------------------------------------------------------------------------------------------------------- table flags

const TABLE_FLAGS_SELECT = 'IsDuplicateDetectionEnabled,ChangeTrackingEnabled,SyncToExternalSearchIndex,CanEnableSyncToExternalSearchIndex';

// One scalar read of a table's three flags and the managed property that gates search, e.g.
//   { "IsDuplicateDetectionEnabled": { "Value": true, "CanBeChanged": true }, "ChangeTrackingEnabled": false,
//     "SyncToExternalSearchIndex": false, "CanEnableSyncToExternalSearchIndex": { "Value": true } }
// Scalars only - no labels - so it cannot strip a localized label from a create that follows it. Any property the answer does
// not state as a boolean is `undefined` (unknown), never false: a plan must not treat "could not read" as "off".
async function readTableFlags(provision, logical) {
  const raw = provision && requestClientOf(provision);
  if (!raw || typeof raw.get !== 'function') return null;
  let res;
  try {
    res = await raw.get(`/EntityDefinitions(LogicalName='${odataLit(logical)}')?$select=${TABLE_FLAGS_SELECT}`);
  } catch (_) { return null; }
  if (!res || res.status < 200 || res.status >= 300 || !isPlainObject(res.body)) return null;
  const b = res.body;
  const bool = (v) => (typeof v === 'boolean' ? v : undefined);
  const managed = (v) => (isPlainObject(v) ? bool(v.Value) : undefined);
  return {
    duplicateDetectionEnabled: managed(b.IsDuplicateDetectionEnabled),
    changeTrackingEnabled: bool(b.ChangeTrackingEnabled),
    searchEnabled: bool(b.SyncToExternalSearchIndex),
    canEnableSearch: managed(b.CanEnableSyncToExternalSearchIndex),
  };
}

function isAuthorized(authorizedDestructive, key) {
  if (authorizedDestructive === true) return true;
  if (authorizedDestructive instanceof Set) return authorizedDestructive.has(key);
  if (Array.isArray(authorizedDestructive)) return authorizedDestructive.includes(key);
  return false;
}

// What one table's declared flags need, against what `current` (readTableFlags, or null when it could not be read) says.
// At most one operation per table - the SDK writes all three in one PUT. A flag already at its declared value is not written.
//
//   duplicateDetectionEnabled false on a table that has it on (or might)   destructive: it unpublishes every published duplicate
//                                                                         rule of the table, and turning it on again does not
//                                                                         republish them. Refused unless authorized.
//   searchEnabled true where CanEnableSyncToExternalSearchIndex is false  refused: the managed property forbids it.
//   searchEnabled true on an untracked table                              the write carries changeTrackingEnabled: true, the
//                                                                         explicit consent the SDK needs (validation already
//                                                                         required it in the spec).
//   searchEnabled false on a table that has it on                         written as declared, with no consent: it removes the
//                                                                         table from Dataverse search, which turning it on again
//                                                                         restores once the table is indexed again. No data or rule is lost.
function planTableFlags(entity, current, { authorizedDestructive } = {}) {
  const operations = [];
  const unknown = [];
  const refused = [];
  const declared = declaredTableFlags(entity);
  if (!Object.keys(declared).length) return { operations, unknown, refused };
  const logical = lower(entity.schemaName);
  const key = `tableFlags:${logical}`;
  const cur = current || {};
  const changes = {};
  let destructive = false;
  if (declared.duplicateDetectionEnabled !== undefined && cur.duplicateDetectionEnabled !== declared.duplicateDetectionEnabled) {
    if (declared.duplicateDetectionEnabled === false) {
      if (!isAuthorized(authorizedDestructive, key)) {
        refused.push({ key, kind: 'tableFlags', target: logical, code: 'DESTRUCTIVE_NOT_AUTHORIZED', reason: 'turning duplicate detection off unpublishes every duplicate rule of the table' });
      } else { changes.duplicateDetectionEnabled = false; destructive = true; }
    } else changes.duplicateDetectionEnabled = true;
  }
  if (declared.searchEnabled !== undefined && cur.searchEnabled !== declared.searchEnabled) {
    if (declared.searchEnabled === true && cur.canEnableSearch === false) {
      refused.push({ key, kind: 'tableFlags', target: logical, code: 'TABLE_SEARCH_NOT_ALLOWED', reason: 'the table does not allow Dataverse search (CanEnableSyncToExternalSearchIndex is false)' });
    } else {
      changes.searchEnabled = declared.searchEnabled;
      if (declared.searchEnabled === true && cur.changeTrackingEnabled !== true) changes.changeTrackingEnabled = true;
    }
  }
  if (declared.changeTrackingEnabled === true && cur.changeTrackingEnabled !== true) changes.changeTrackingEnabled = true;
  if (current === null || current === undefined) {
    unknown.push({ key, kind: 'tableFlags', target: logical, code: 'TABLE_FLAGS_UNREAD', reason: 'the current flags could not be read; every declared flag is written and the SDK re-checks its own rules' });
  }
  if (Object.keys(changes).length) {
    // Duplicate detection is entity metadata the platform applies on publish of the table; search and change tracking are
    // metadata-only (the SDK documents no publish for search).
    const publicationScopes = changes.duplicateDetectionEnabled !== undefined ? [`table:${logical}`] : [];
    operations.push({ key, kind: 'tableFlags', target: logical, action: 'update', destructive, publicationScopes, preconditions: [], changes });
  }
  return { operations, unknown, refused };
}

function emptyFeatureResult() {
  return { saved: [], unchanged: [], pendingPublish: [], refused: [], unknown: [], managedBindings: [] };
}

// Write each planned table-flag operation through the SDK's updateTable (which re-reads the table and enforces its own one-way
// rules before its PUT). A TableSearchNotAllowedError - the managed property changed between the plan's read and the write - is
// a refusal, not a crash; any other error propagates so the runner turns it into the build's own halt.
async function applyTableFlags(plan, ctx) {
  const result = emptyFeatureResult();
  for (const r of plan.refused || []) result.refused.push(r);
  for (const op of plan.operations || []) {
    try {
      await ctx.sdk.updateTable(op.target, Object.assign({}, op.changes));
    } catch (e) {
      if (e && (e.name === 'TableSearchNotAllowedError' || e.code === 'TABLE_SEARCH_NOT_ALLOWED')) {
        result.refused.push({ key: op.key, kind: op.kind, target: op.target, code: 'TABLE_SEARCH_NOT_ALLOWED', reason: 'the table does not allow Dataverse search' });
        continue;
      }
      throw e;
    }
    result.saved.push(op.key);
    for (const scope of op.publicationScopes || []) {
      if (ctx.publication && typeof ctx.publication.queue === 'function') ctx.publication.queue(scope);
      if (!result.pendingPublish.includes(op.key)) result.pendingPublish.push(op.key);
    }
  }
  return result;
}

// One check per declared flag against a fresh read. `undefined` in the read is `unknown`, never a pass.
function verifyTableFlags(entity, current) {
  const logical = lower(entity && entity.schemaName);
  return Object.entries(declaredTableFlags(entity)).map(([flag, want]) => {
    const got = current ? current[flag] : undefined;
    const status = got === undefined ? 'unknown' : (got === want ? 'pass' : 'fail');
    return { key: `tableFlags:${logical}.${flag}`, kind: 'tableFlag', target: logical, status, detail: `${flag} declared ${want}, deployed ${got === undefined ? 'unreadable' : got}` };
  });
}

// ------------------------------------------------------------------------------------------------- download (spec from metadata)

// The spec form of a set's options, from the labels the download resolved (in display order) and the values Dataverse returned
// beside them in the same OptionSet read, e.g.
//   "Options": [ { "Value": 1, "Label": { ... } }, { "Value": 100000001, "Label": { ... } } ]
// When every value is its position's default (100000000 + index) the plain labels come back unchanged - the spec a download has
// always written, which a rebuild numbers the same way. Otherwise every option is written `{ value, label }`, so a rebuild keeps
// each value instead of renumbering the set. null when a value cannot be authored (missing, not an integer, outside 0..2147483647):
// dropping it would renumber the options after it, so the caller leaves the column untyped and reports it, as it does for an
// unreadable label.
function downloadedChoiceOptions(labels, values) {
  if (!Array.isArray(labels) || !Array.isArray(values) || labels.length !== values.length) return null;
  if (values.some((v) => !Number.isInteger(v) || v < 0 || v > CHOICE_VALUE_MAX)) return null;
  if (values.every((v, i) => v === CHOICE_VALUE_BASE + i)) return labels.slice();
  return labels.map((label, i) => ({ value: values[i], label }));
}

// The 2.21.0 column fields a downloaded column carries, only from facts that were read:
//   isSecured: true    from the attribute row's IsSecured (the SDK's fetchEntityMetadata selects it). false is left out: it is the
//                      create default, and an explicit false on a rebuild would ask to unsecure.
//   dateTimeBehavior   DateOnly or TimeZoneIndependent, from the typed Date and Time read (date-behavior.js parseDateBehaviors:
//                      `{ behavior, canChange }`). UserLocal is the create default and is left out, so a rebuild into the same
//                      environment makes no extra read for it; a null behaviour is unknown, never written.
function downloadedColumnFeatures(attr, dateEvidence) {
  const out = {};
  const secured = attr && (attr.isSecured !== undefined ? attr.isSecured : attr.IsSecured);
  if (secured === true) out.isSecured = true;
  const behavior = dateEvidence && dateEvidence.behavior;
  if (behavior === 'DateOnly' || behavior === 'TimeZoneIndependent') out.dateTimeBehavior = behavior;
  return out;
}

// The table flags a downloaded table carries (from readTableFlags): only those read as on. An off flag is left out, because turning
// one off on a rebuild is a change the build makes only with consent (duplicate detection) and none is asked for here; unread is
// unknown and left out too. Search on carries change tracking on, which validation requires beside it.
function downloadedTableFlags(flags) {
  const out = {};
  if (!flags) return out;
  if (flags.searchEnabled === true) { out.searchEnabled = true; out.changeTrackingEnabled = true; }
  if (flags.changeTrackingEnabled === true) out.changeTrackingEnabled = true;
  if (flags.duplicateDetectionEnabled === true) out.duplicateDetectionEnabled = true;
  return out;
}

// The plugin version a downloaded spec asks for when it carries any 2.21.0 field (usesSchemaFeatures): a build older than that ignores
// or refuses them, so a valued option set would be renumbered and a secured column made open. It never lowers a floor the spec, or the
// spec on disk it replaces (`priorFloor`), already asks for, and a spec that uses none of the fields is left as it was. The version
// shape is checked here rather than through host/app-spec.js, which requires this module.
function setSchemaFeaturesFloor(spec, priorFloor) {
  if (!isPlainObject(spec) || !usesSchemaFeatures(spec)) return spec;
  const isVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:[-+].*)?$/.test(v.trim());
  let floor = SCHEMA_FEATURES_MIN_VERSION;
  for (const candidate of [spec.minimumPluginVersion, priorFloor]) {
    if (isVersion(candidate) && compareVersions(candidate, floor) > 0) floor = candidate.trim();
  }
  spec.minimumPluginVersion = floor;
  return spec;
}

module.exports = {
  SCHEMA_FEATURES_MIN_VERSION,
  COLUMN_FEATURE_KEYS,
  ENTITY_FEATURE_KEYS,
  SPEC_FEATURE_KEYS,
  CHOICE_OPTION_KEYS,
  FIELD_SECURITY_PROFILE_KEYS,
  FIELD_PERMISSION_KEYS,
  ASSIGN_TO_KEYS,
  DATE_TIME_BEHAVIORS,
  CHOICE_VALUE_BASE,
  CHOICE_VALUE_MAX,
  SYSTEM_ADMIN_PROFILE_ID,
  SYSTEM_ADMIN_PROFILE_NAME,
  GUID_RE,
  DEPLOYED_TYPE_NAME,
  LOCAL_SET,
  CASTS,
  variantOf,
  isChoiceOptionObject,
  normalizeChoiceOptions,
  choiceOptionLabels,
  choiceOptionsForSdk,
  hasExplicitChoiceValues,
  choiceLabelIndex,
  choiceOptionErrors,
  usesSchemaFeatures,
  validateSchemaFeatures,
  columnTypeMismatches,
  columnTypeChecks,
  declaredTableFlags,
  readTableFlags,
  planTableFlags,
  applyTableFlags,
  verifyTableFlags,
  isAuthorized,
  emptyFeatureResult,
  downloadedChoiceOptions,
  downloadedColumnFeatures,
  downloadedTableFlags,
  setSchemaFeaturesFloor,
};
