'use strict';
// The pure App Spec contract half of scripts/host/configuration-artifacts.js, which re-exports these names.
// app-spec.js requires this module, so its exports are read when a spec is checked, not while the two load.
const appSpec = () => require('./app-spec.js');

const CONFIGURATION_MIN_VERSION = '2.21.0';

const FIELDS = Object.freeze({
  environmentVariables: 'environmentVariable',
  connectionReferences: 'connectionReference',
  customApis: 'customApi',
  duplicateDetectionRules: 'duplicateRule',
});

const EV_TYPES = new Set(['string', 'number', 'boolean', 'json', 'dataSource', 'secret']);
const EV_KEYS = new Set(['schemaName', 'type', 'name', 'description', 'defaultValue', 'isRequired', 'valueSchema', 'connectorId', 'parameterKey', 'parentSchemaName']);
const CR_KEYS = new Set(['logicalName', 'connectorId', 'name', 'description', 'customConnectorId']);
const API_KEYS = new Set(['uniqueName', 'name', 'displayName', 'description', 'binding', 'boundEntityLogicalName', 'isFunction', 'isPrivate', 'allowedProcessingSteps', 'enabledForWorkflow', 'executePrivilegeName', 'requestParameters', 'responseProperties']);
const PARAM_KEYS = new Set(['uniqueName', 'type', 'isOptional', 'entityLogicalName', 'name', 'displayName', 'description']);
const RESPONSE_KEYS = new Set(['uniqueName', 'type', 'entityLogicalName', 'name', 'displayName', 'description']);
const RULE_KEYS = new Set(['key', 'name', 'entity', 'matchingEntity', 'description', 'caseSensitive', 'excludeInactiveRecords', 'status', 'conditions']);
const CONDITION_KEYS = new Set(['key', 'column', 'matchingColumn', 'match', 'characters', 'ignoreBlankValues']);

const API_BINDINGS = new Set(['global', 'entity', 'entityCollection']);
const API_STEPS = new Set(['none', 'asyncOnly', 'syncAndAsync']);
const API_TYPES = new Set(['boolean', 'dateTime', 'decimal', 'entity', 'entityCollection', 'entityReference', 'float', 'integer', 'money', 'picklist', 'string', 'stringArray', 'guid']);
// Dataverse reads `logicalentityname` only for these parameter types; on any other type it is meaningless.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/custom-api-tables#customapirequestparameter-table-columns
const API_ENTITY_TYPES = new Set(['entity', 'entityReference']);
const RULE_MATCHES = new Set(['exact', 'firstCharacters', 'lastCharacters', 'sameDate', 'sameDateAndTime', 'exactChoiceLabel', 'exactChoiceValue']);
const RULE_STATUSES = new Set(['published', 'unpublished']);
// Dataverse publishes at most five duplicate-detection rules per table.
// See: https://learn.microsoft.com/power-platform/admin/set-up-duplicate-detection-rules-keep-data-clean
const MAX_PUBLISHED_RULES_PER_TABLE = 5;

// Which App Spec column types each duplicate-detection match type can compare. A column the spec does
// not declare (a system column such as emailaddress1 on contact) is not checked here: its type is the
// platform's to judge, and the platform answers a mismatch with a 4xx before anything is saved.
const MATCH_COLUMN_TYPES = Object.freeze({
  exact: null,
  firstCharacters: new Set(['Text', 'Memo', 'AutoNumber']),
  lastCharacters: new Set(['Text', 'Memo', 'AutoNumber']),
  sameDate: new Set(['DateTime']),
  sameDateAndTime: new Set(['DateTime']),
  exactChoiceLabel: new Set(['Choice']),
  exactChoiceValue: new Set(['Choice']),
});

// Connector ids as Power Apps reports them, e.g. `/providers/Microsoft.PowerApps/apis/shared_sharepointonline`.
const CONNECTOR_ID = /^\/providers\/Microsoft\.PowerApps\/apis\/[A-Za-z0-9_.-]+$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_TOKEN = /^[A-Za-z][A-Za-z0-9_]*$/;
// A Key Vault secret reference, the only value a `secret` environment variable may hold:
//   /subscriptions/<guid>/resourceGroups/<group>/providers/Microsoft.KeyVault/vaults/<vault>/secrets/<name>[/<version>]
// See: https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets
const KEY_VAULT_REFERENCE = /^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/resourceGroups\/[A-Za-z0-9._()-]+\/providers\/Microsoft\.KeyVault\/vaults\/[A-Za-z0-9-]+\/secrets\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9]+)?$/i;
// A solution version is four dot-separated whole numbers, each stored as a 32-bit signed integer.
// See: https://learn.microsoft.com/power-platform/alm/solution-concepts-alm#solution-version
const SOLUTION_VERSION = /^\d{1,10}\.\d{1,10}\.\d{1,10}\.\d{1,10}$/;
const INT32_MAX = 2147483647;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lower = (v) => String(v).toLowerCase();
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

// Three questions with three different answers, so each caller asks the one it means:
//   hasConfigurationFields      any configuration field is AUTHORED (even null or malformed): validate it
//   hasConfigurationDefinitions at least one list is a non-empty array: there is something to plan/apply
//   usesConfiguration           definitions, or an authored solution.version: the build has work to do
// An absent field costs nothing; an empty list is validated but costs no request.
function hasConfigurationFields(spec) {
  if (!isObject(spec)) return false;
  if (Object.keys(FIELDS).some((field) => has(spec, field) && spec[field] !== undefined)) return true;
  return isObject(spec.solution) && has(spec.solution, 'version') && spec.solution.version !== undefined;
}

// Properties whose explicit null has no meaning (a name is never "cleared"): refused before any read.
function notNull(entry, keys, where, errors) {
  for (const key of keys) if (has(entry, key) && entry[key] === null) errors.push(`${where}.${key} must not be null (omit it to leave it unchanged)`);
}

// `errors` of a hosted engine's run knows which entry is being checked (spec-shape.js eachOf); this file is loaded without that one as well.
const eachOf = (errors, entries, check) => (errors.checkEach ? errors.checkEach(entries, check) : entries.forEach(check));

function closedKeys(entry, allowed, where, errors) {
  for (const key of Object.keys(entry)) {
    if (!allowed.has(key)) errors.push(`${where}: '${key}' is not a supported property`);
  }
}

function optionalString(entry, key, where, errors, max) {
  if (entry[key] === undefined || entry[key] === null) return;
  if (typeof entry[key] !== 'string') errors.push(`${where}.${key} must be a string`);
  else if (max && entry[key].length > max) errors.push(`${where}.${key} must be at most ${max} characters`);
}

function optionalBoolean(entry, key, where, errors) {
  if (entry[key] !== undefined && typeof entry[key] !== 'boolean') errors.push(`${where}.${key} must be true or false`);
}

function prefixedName(value, prefix, where, field, errors) {
  if (!nonEmptyString(value)) { errors.push(`${where}.${field} is required`); return false; }
  if (!NAME_TOKEN.test(value) || value.length > 100) {
    errors.push(`${where}.${field} must start with a letter and use only letters, digits and '_' (at most 100 characters)`);
    return false;
  }
  if (prefix && !lower(value).startsWith(`${lower(prefix)}_`)) {
    errors.push(`${where}.${field} must start with the solution publisher prefix '${prefix}_'`);
    return false;
  }
  return true;
}

// The SDK stores every environment-variable value as text, so a typed value is checked as the text
// Dataverse will hold: a decimal number, "yes"/"no" for a boolean, parseable JSON for json.
// Messages name the problem, never the value: a value can be a credential someone pasted by mistake.
// See: https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables#data-types
function typedValueProblem(type, value, profile) {
  if (typeof value !== 'string') return 'must be a string';
  if (value === '') return 'must not be empty (omit it instead)';
  if (value.length > 2000) return 'must be at most 2000 characters';
  if (type === 'number' && !/^-?\d+(?:\.\d+)?$/.test(value)) return 'must be a decimal number';
  if (type === 'boolean' && value !== 'yes' && value !== 'no') return "must be 'yes' or 'no'";
  if (type === 'json') {
    try { JSON.parse(value); } catch { return 'must be valid JSON text'; }
  }
  if (type === 'secret') {
    if (profile !== 'environment') return 'is not allowed for a secret variable in a portable App Spec (supply a Key Vault reference through deployment settings)';
    if (!KEY_VAULT_REFERENCE.test(value)) return 'must be a Key Vault secret reference (/subscriptions/<id>/resourceGroups/<group>/providers/Microsoft.KeyVault/vaults/<vault>/secrets/<name>)';
  }
  return null;
}

function validateEnvironmentVariables(spec, profile, errors) {
  const list = spec.environmentVariables;
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push('environmentVariables must be an array'); return; }
  const prefix = spec.solution && spec.solution.publisherPrefix;
  const byName = new Map();
  eachOf(errors, list, (entry, i) => {
    const where = `environmentVariables[${i}]`;
    if (!isObject(entry)) { errors.push(`${where} must be an object`); return; }
    if (has(entry, 'value') || has(entry, 'currentValue')) {
      errors.push(`${where}: an App Spec does not carry a current value; supply it per environment in deployment settings (EnvironmentVariables)`);
    }
    closedKeys(entry, new Set([...EV_KEYS, 'value', 'currentValue']), where, errors);
    if (prefixedName(entry.schemaName, prefix, where, 'schemaName', errors)) {
      if (byName.has(lower(entry.schemaName))) errors.push(`${where}.schemaName '${entry.schemaName}' is declared more than once`);
      else byName.set(lower(entry.schemaName), entry);
    }
    if (!EV_TYPES.has(entry.type)) errors.push(`${where}.type must be one of ${[...EV_TYPES].join(', ')}`);
    notNull(entry, ['name', 'isRequired'], where, errors);
    optionalString(entry, 'name', where, errors, 100);
    optionalString(entry, 'description', where, errors, 2000);
    optionalBoolean(entry, 'isRequired', where, errors);
    // A secret's default would be stored in the definition row, readable by anyone who can read it, so
    // no profile accepts one: a Key Vault reference goes in as the current value, through deployment settings.
    if (entry.type === 'secret' && entry.defaultValue !== undefined && entry.defaultValue !== null) {
      errors.push(`${where}.defaultValue is not allowed for a secret variable (supply a Key Vault reference through deployment settings)`);
    } else if (entry.defaultValue !== undefined && entry.defaultValue !== null && EV_TYPES.has(entry.type)) {
      const problem = typedValueProblem(entry.type, entry.defaultValue, profile);
      if (problem) errors.push(`${where}.defaultValue ${problem}`);
    }
    if (entry.valueSchema !== undefined && entry.valueSchema !== null) {
      if (entry.type !== 'json') errors.push(`${where}.valueSchema applies only to a json variable`);
      else if (typeof entry.valueSchema !== 'string') errors.push(`${where}.valueSchema must be JSON schema text`);
      else { try { JSON.parse(entry.valueSchema); } catch { errors.push(`${where}.valueSchema must be valid JSON text`); } }
    }
    for (const key of ['connectorId', 'parameterKey', 'parentSchemaName']) {
      if (entry[key] === undefined || entry[key] === null) continue;
      if (entry.type !== 'dataSource') errors.push(`${where}.${key} applies only to a dataSource variable`);
      else if (!nonEmptyString(entry[key])) errors.push(`${where}.${key} must be a non-empty string`);
    }
    if (entry.type === 'dataSource' && typeof entry.connectorId === 'string' && !CONNECTOR_ID.test(entry.connectorId)) {
      errors.push(`${where}.connectorId must look like /providers/Microsoft.PowerApps/apis/<connector>`);
    }
  });
  // A data-source variable's parent is another data-source variable (a SharePoint list's parent is its
  // site). The parent must be declared here so its type is known, and the chain must end, because the
  // definitions are created parent-first.
  eachOf(errors, list, (entry, i) => {
    if (!isObject(entry) || typeof entry.parentSchemaName !== 'string' || entry.type !== 'dataSource') return;
    const parent = byName.get(lower(entry.parentSchemaName));
    if (!parent) errors.push(`environmentVariables[${i}].parentSchemaName '${entry.parentSchemaName}' is not declared in environmentVariables`);
    else if (parent.type !== 'dataSource') errors.push(`environmentVariables[${i}].parentSchemaName '${entry.parentSchemaName}' must be a dataSource variable`);
  });
  for (const entry of byName.values()) {
    const seen = new Set();
    let at = entry;
    while (at && typeof at.parentSchemaName === 'string' && at.type === 'dataSource') {
      if (seen.has(lower(at.schemaName))) { errors.push(`environmentVariables: '${entry.schemaName}' is part of a parentSchemaName cycle`); break; }
      seen.add(lower(at.schemaName));
      at = byName.get(lower(at.parentSchemaName));
    }
  }
}

function validateConnectionReferences(spec, errors) {
  const list = spec.connectionReferences;
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push('connectionReferences must be an array'); return; }
  const prefix = spec.solution && spec.solution.publisherPrefix;
  const seen = new Set();
  eachOf(errors, list, (entry, i) => {
    const where = `connectionReferences[${i}]`;
    if (!isObject(entry)) { errors.push(`${where} must be an object`); return; }
    if (has(entry, 'connectionId')) errors.push(`${where}: an App Spec does not carry a connection; bind it per environment in deployment settings (ConnectionReferences)`);
    closedKeys(entry, new Set([...CR_KEYS, 'connectionId']), where, errors);
    if (prefixedName(entry.logicalName, prefix, where, 'logicalName', errors)) {
      if (seen.has(lower(entry.logicalName))) errors.push(`${where}.logicalName '${entry.logicalName}' is declared more than once`);
      seen.add(lower(entry.logicalName));
    }
    if (typeof entry.connectorId !== 'string' || !CONNECTOR_ID.test(entry.connectorId)) {
      errors.push(`${where}.connectorId must look like /providers/Microsoft.PowerApps/apis/<connector>`);
    }
    notNull(entry, ['name'], where, errors);
    optionalString(entry, 'name', where, errors, 100);
    optionalString(entry, 'description', where, errors, 2000);
    if (entry.customConnectorId !== undefined && entry.customConnectorId !== null && !(typeof entry.customConnectorId === 'string' && GUID.test(entry.customConnectorId))) {
      errors.push(`${where}.customConnectorId must be a GUID`);
    }
  });
}

function validateApiChildren(list, allowed, where, isRequest, errors) {
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push(`${where} must be an array`); return; }
  const seen = new Set();
  eachOf(errors, list, (child, j) => {
    const at = `${where}[${j}]`;
    if (!isObject(child)) { errors.push(`${at} must be an object`); return; }
    closedKeys(child, allowed, at, errors);
    if (!nonEmptyString(child.uniqueName) || !NAME_TOKEN.test(child.uniqueName)) errors.push(`${at}.uniqueName must start with a letter and use only letters, digits and '_'`);
    else if (seen.has(lower(child.uniqueName))) errors.push(`${at}.uniqueName '${child.uniqueName}' is declared more than once`);
    else seen.add(lower(child.uniqueName));
    if (!API_TYPES.has(child.type)) errors.push(`${at}.type is required and must be one of ${[...API_TYPES].join(', ')}`);
    if (isRequest) optionalBoolean(child, 'isOptional', at, errors);
    if (child.entityLogicalName !== undefined && child.entityLogicalName !== null) {
      if (!API_ENTITY_TYPES.has(child.type)) errors.push(`${at}.entityLogicalName applies only to entity or entityReference`);
      else if (!nonEmptyString(child.entityLogicalName)) errors.push(`${at}.entityLogicalName must be a table logical name`);
    }
    optionalString(child, 'name', at, errors, 100);
    optionalString(child, 'displayName', at, errors, 100);
    optionalString(child, 'description', at, errors, 300);
  });
}

function validateCustomApis(spec, errors) {
  const list = spec.customApis;
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push('customApis must be an array'); return; }
  const prefix = spec.solution && spec.solution.publisherPrefix;
  const seen = new Set();
  eachOf(errors, list, (entry, i) => {
    const where = `customApis[${i}]`;
    if (!isObject(entry)) { errors.push(`${where} must be an object`); return; }
    // The implementation (a plug-in type) is deployed separately; the App Spec declares the contract only.
    if (has(entry, 'pluginTypeId')) errors.push(`${where}.pluginTypeId is not supported: an App Spec declares the API contract; register its implementation separately`);
    closedKeys(entry, new Set([...API_KEYS, 'pluginTypeId']), where, errors);
    if (prefixedName(entry.uniqueName, prefix, where, 'uniqueName', errors)) {
      if (seen.has(lower(entry.uniqueName))) errors.push(`${where}.uniqueName '${entry.uniqueName}' is declared more than once`);
      seen.add(lower(entry.uniqueName));
    }
    notNull(entry, ['name', 'displayName', 'description', 'binding', 'boundEntityLogicalName', 'allowedProcessingSteps', 'requestParameters', 'responseProperties'], where, errors);
    optionalString(entry, 'name', where, errors, 100);
    optionalString(entry, 'displayName', where, errors, 100);
    optionalString(entry, 'description', where, errors, 300);
    // The binding is checked only as authored: an omitted binding of an EXISTING API is the API's own
    // (an entity-bound API declared without its binding keeps it), and is checked against the row at plan time.
    if (entry.binding !== undefined) {
      if (!API_BINDINGS.has(entry.binding)) errors.push(`${where}.binding must be one of ${[...API_BINDINGS].join(', ')}`);
      if (entry.binding === 'global' && entry.boundEntityLogicalName !== undefined && entry.boundEntityLogicalName !== null) {
        errors.push(`${where}.boundEntityLogicalName applies only to an entity or entityCollection binding`);
      }
      if ((entry.binding === 'entity' || entry.binding === 'entityCollection') && !nonEmptyString(entry.boundEntityLogicalName)) {
        errors.push(`${where}.boundEntityLogicalName is required for a ${entry.binding} binding`);
      }
    } else if (entry.boundEntityLogicalName !== undefined && !nonEmptyString(entry.boundEntityLogicalName)) {
      errors.push(`${where}.boundEntityLogicalName must be a table logical name`);
    }
    if (entry.allowedProcessingSteps !== undefined && !API_STEPS.has(entry.allowedProcessingSteps)) {
      errors.push(`${where}.allowedProcessingSteps must be one of ${[...API_STEPS].join(', ')}`);
    }
    for (const key of ['isFunction', 'isPrivate', 'enabledForWorkflow']) optionalBoolean(entry, key, where, errors);
    optionalString(entry, 'executePrivilegeName', where, errors, 100);
    if (typeof entry.executePrivilegeName === 'string' && entry.executePrivilegeName.trim() === '') errors.push(`${where}.executePrivilegeName must not be empty (null removes it)`);
    validateApiChildren(entry.requestParameters, PARAM_KEYS, `${where}.requestParameters`, true, errors);
    validateApiChildren(entry.responseProperties, RESPONSE_KEYS, `${where}.responseProperties`, false, errors);
    // A function is called with GET and must return something. Only an EXPLICIT empty list is refused here:
    // an omitted list leaves an existing API's properties as they are, so it is checked against the row at plan time.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/custom-api#select-a-custom-api-type
    if (entry.isFunction === true && Array.isArray(entry.responseProperties) && entry.responseProperties.length === 0) {
      errors.push(`${where}: a function (isFunction: true) needs at least one responseProperties entry`);
    }
  });
}

function specColumnType(spec, table, column) {
  const entity = (spec.entities || []).find((e) => isObject(e) && typeof e.schemaName === 'string' && lower(e.schemaName) === lower(table));
  if (!entity) return null;
  if (entity.primaryAttribute && typeof entity.primaryAttribute.schemaName === 'string' && lower(entity.primaryAttribute.schemaName) === lower(column)) return 'Text';
  const declared = (entity.columns || []).find((c) => isObject(c) && typeof c.schemaName === 'string' && lower(c.schemaName) === lower(column));
  return declared ? (declared.type || 'Text') : null;
}

function specTableFlag(spec, table) {
  const entity = (spec.entities || []).find((e) => isObject(e) && typeof e.schemaName === 'string' && lower(e.schemaName) === lower(table));
  return entity && typeof entity.duplicateDetectionEnabled === 'boolean' ? entity.duplicateDetectionEnabled : undefined;
}

function validateDuplicateRules(spec, errors) {
  const list = spec.duplicateDetectionRules;
  if (list === undefined) return;
  if (!Array.isArray(list)) { errors.push('duplicateDetectionRules must be an array'); return; }
  const keys = new Set();
  const names = new Set();
  const publishedPerTable = new Map();
  eachOf(errors, list, (rule, i) => {
    const where = `duplicateDetectionRules[${i}]`;
    if (!isObject(rule)) { errors.push(`${where} must be an object`); return; }
    closedKeys(rule, RULE_KEYS, where, errors);
    // Rule and condition keys are compared byte for byte: they are identities, and a create derives its id from them.
    if (!nonEmptyString(rule.key)) errors.push(`${where}.key is required`);
    else if (keys.has(rule.key)) errors.push(`${where}.key '${rule.key}' is declared more than once`);
    else keys.add(rule.key);
    notNull(rule, ['matchingEntity', 'status', 'conditions', 'caseSensitive', 'excludeInactiveRecords'], where, errors);
    // Dataverse does not keep rule names unique, but the build finds an existing rule by name, so two
    // declared rules with one name would be indistinguishable.
    if (!nonEmptyString(rule.name) || rule.name.length > 100) errors.push(`${where}.name is required (at most 100 characters)`);
    else if (names.has(lower(rule.name))) errors.push(`${where}.name '${rule.name}' is declared more than once`);
    else names.add(lower(rule.name));
    if (!nonEmptyString(rule.entity)) errors.push(`${where}.entity is required (a table logical name)`);
    if (rule.matchingEntity !== undefined && !nonEmptyString(rule.matchingEntity)) errors.push(`${where}.matchingEntity must be a table logical name`);
    optionalString(rule, 'description', where, errors, 2000);
    optionalBoolean(rule, 'caseSensitive', where, errors);
    optionalBoolean(rule, 'excludeInactiveRecords', where, errors);
    // Only an EXPLICIT status is counted here. An omitted status leaves an existing rule's status as it is, and
    // a new rule's default (published) is checked against the environment at plan time.
    if (rule.status !== undefined && !RULE_STATUSES.has(rule.status)) errors.push(`${where}.status must be 'published' or 'unpublished'`);
    if (rule.status === 'published' && nonEmptyString(rule.entity)) {
      const table = lower(rule.entity);
      publishedPerTable.set(table, (publishedPerTable.get(table) || 0) + 1);
      if (specTableFlag(spec, rule.entity) === false) {
        errors.push(`${where}: table '${rule.entity}' declares duplicateDetectionEnabled: false, so the rule cannot be published (set status: 'unpublished' or enable detection on the table)`);
      }
    }
    // Omitted conditions leave an existing rule's criteria as they are (a NEW rule needs at least one, checked at
    // plan time); [] removes every criterion, which only an unpublished rule can hold (also checked at plan time).
    if (rule.conditions === undefined || rule.conditions === null) return;
    if (!Array.isArray(rule.conditions)) { errors.push(`${where}.conditions must be an array`); return; }
    if (rule.conditions.length === 0 && rule.status === 'published') errors.push(`${where}.conditions: a published rule needs at least one condition`);
    const conditionKeys = new Set();
    eachOf(errors, rule.conditions, (condition, j) => {
      const at = `${where}.conditions[${j}]`;
      if (!isObject(condition)) { errors.push(`${at} must be an object`); return; }
      closedKeys(condition, CONDITION_KEYS, at, errors);
      if (!nonEmptyString(condition.key)) errors.push(`${at}.key is required`);
      else if (conditionKeys.has(condition.key)) errors.push(`${at}.key '${condition.key}' is declared more than once`);
      else conditionKeys.add(condition.key);
      notNull(condition, ['matchingColumn', 'ignoreBlankValues'], at, errors);
      if (!nonEmptyString(condition.column)) errors.push(`${at}.column is required`);
      if (condition.matchingColumn !== undefined && !nonEmptyString(condition.matchingColumn)) errors.push(`${at}.matchingColumn must be a column logical name`);
      if (!RULE_MATCHES.has(condition.match)) { errors.push(`${at}.match must be one of ${[...RULE_MATCHES].join(', ')}`); return; }
      const counted = condition.match === 'firstCharacters' || condition.match === 'lastCharacters';
      if (counted && !(Number.isInteger(condition.characters) && condition.characters > 0)) errors.push(`${at}.characters must be a positive whole number for ${condition.match}`);
      if (!counted && condition.characters !== undefined && condition.characters !== null) errors.push(`${at}.characters applies only to firstCharacters or lastCharacters`);
      optionalBoolean(condition, 'ignoreBlankValues', at, errors);
      const allowed = MATCH_COLUMN_TYPES[condition.match];
      if (!allowed || !nonEmptyString(rule.entity) || !nonEmptyString(condition.column)) return;
      const type = specColumnType(spec, rule.entity, condition.column);
      if (type && !allowed.has(type)) errors.push(`${at}: match '${condition.match}' cannot compare column '${condition.column}' of type ${type}`);
    });
  });
  for (const [table, count] of publishedPerTable) {
    if (count > MAX_PUBLISHED_RULES_PER_TABLE) errors.push(`duplicateDetectionRules: table '${table}' has ${count} published rules; Dataverse allows at most ${MAX_PUBLISHED_RULES_PER_TABLE}`);
  }
}

function validateSolutionVersion(spec, errors) {
  const version = isObject(spec.solution) ? spec.solution.version : undefined;
  if (version === undefined) return;
  // Canonical digits only ('01' is refused): Dataverse stores the parts as integers, so '1.01.0.0' would read back
  // as '1.1.0.0' and every rebuild would see a change.
  if (typeof version !== 'string' || !SOLUTION_VERSION.test(version) || version.split('.').some((part) => Number(part) > INT32_MAX || (part.length > 1 && part[0] === '0'))) {
    errors.push(`solution.version must be four whole numbers separated by dots (major.minor.build.revision), each at most ${INT32_MAX}`);
  }
}

// `profile` says where the spec lives: 'portable' (the default - a file that moves between
// environments) refuses a secret default outright; 'environment' (an environment-bound workspace)
// accepts one only as a Key Vault reference.
// `newList`: a list for messages (spec-shape.js findingList), else a plain one.
function validateConfiguration(spec, { profile = 'portable', newList = () => [] } = {}) {
  const errors = newList();
  const warnings = newList();
  if (!hasConfigurationFields(spec)) return { errors, warnings };
  validateEnvironmentVariables(spec, profile, errors);
  validateConnectionReferences(spec, errors);
  validateCustomApis(spec, errors);
  validateDuplicateRules(spec, errors);
  eachOf(errors, [spec.solution], () => validateSolutionVersion(spec, errors));
  // Same capability gate as app.tables: an older plugin's closed-key check would refuse the spec, or
  // an older build would skip the fields.
  const { isPluginVersion, compareVersions } = appSpec();
  const floor = spec.minimumPluginVersion;
  if (!isPluginVersion(floor) || compareVersions(floor, CONFIGURATION_MIN_VERSION) < 0) {
    warnings.push(`set minimumPluginVersion to '${CONFIGURATION_MIN_VERSION}' or newer when using environmentVariables, connectionReferences, customApis, duplicateDetectionRules or solution.version \u2014 older plugins ignore these fields`);
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------------
// Duplicate-detection rules

const counted = (match) => match === 'firstCharacters' || match === 'lastCharacters';

function hasConfigurationDefinitions(spec) {
  if (!isObject(spec)) return false;
  return Object.keys(FIELDS).some((field) => Array.isArray(spec[field]) && spec[field].length > 0);
}

function usesConfiguration(spec) {
  if (!isObject(spec)) return false;
  if (hasConfigurationDefinitions(spec)) return true;
  return isObject(spec.solution) && spec.solution.version !== undefined;
}

// The build runner's items for this feature: ONE data-model item and ONE solution-version item, whatever the
// number of declarations (per-kind detail never inflates the runner's counts).
function configurationPlanItems(spec) {
  const items = [];
  if (hasConfigurationDefinitions(spec)) items.push({ phase: 'data-model', label: 'configuration' });
  const solution = isObject(spec && spec.solution) ? spec.solution : {};
  if (solution.version !== undefined) items.push({ phase: 'solution', label: `solution version ${solution.uniqueName}` });
  return items;
}

// What a teardown says about the configuration kinds. A teardown never deletes them: nothing proves this
// app owns an environment variable, a connection reference, a Custom API or a duplicate rule (another app
// or flow in the environment can use the same item), so each declared item is named as kept. Only names
// are printed, never a value, a default or a connector. A Custom API bound to a table the spec creates
// (not `existing: true`) blocks that table's delete in Dataverse, so its line says so.
function configurationTeardownNotes(spec) {
  if (!isObject(spec)) return [];
  const kept = 'kept: a teardown does not delete configuration items it cannot prove this app owns';
  const made = new Set((Array.isArray(spec.entities) ? spec.entities : [])
    .filter((e) => isObject(e) && e.existing !== true && nonEmptyString(e.schemaName))
    .map((e) => lower(e.schemaName)));
  const list = (name) => (Array.isArray(spec[name]) ? spec[name].filter(isObject) : []);
  const notes = [];
  for (const v of list('environmentVariables')) notes.push(`environment variable ${v.schemaName} ${kept}`);
  for (const r of list('connectionReferences')) notes.push(`connection reference ${r.logicalName} ${kept}`);
  for (const api of list('customApis')) {
    const table = nonEmptyString(api.boundEntityLogicalName) ? lower(api.boundEntityLogicalName) : null;
    notes.push(table && made.has(table)
      ? `Custom API ${api.uniqueName} ${kept}; it is bound to ${table}, so delete the Custom API first or the table's delete is refused`
      : `Custom API ${api.uniqueName} ${kept}`);
  }
  for (const rule of list('duplicateDetectionRules')) notes.push(`duplicate detection rule ${rule.key} ${kept}`);
  return notes;
}

module.exports = {
  CONFIGURATION_MIN_VERSION,
  FIELDS,
  EV_TYPES,
  MAX_PUBLISHED_RULES_PER_TABLE,
  GUID,
  isObject,
  lower,
  has,
  nonEmptyString,
  hasConfigurationFields,
  typedValueProblem,
  specTableFlag,
  validateConfiguration,
  counted,
  hasConfigurationDefinitions,
  usesConfiguration,
  configurationPlanItems,
  configurationTeardownNotes,
};
