'use strict';
// The pure App Spec contract half of scripts/host/rule-settlement.js, which re-exports these names.
// app-spec.js requires this module, so its exports are read when a rule is checked, not while the two load.
const appSpec = () => require('./app-spec.js');
const { normalizeGuid } = require('./canonical.js');

// ---------------------------------------------------------------------------------------------------------------
// The declaration: its shape, its compiler (compileRuleIntent; sdk-build's businessRuleDef, kept for undeclared rules, compiles a
// legacy rule the same way) and the node projection.

const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const LOGICS = ['AND', 'OR'];
// The payload field of each legacy action, and the closed key set of every action shape.
const ACTION_KEYS = {
  SetVisibility: ['visible'],
  LockUnlock: ['lock'],
  SetBusinessRequired: ['required'],
  SetFieldValue: ['value', 'dataType'],
  SetDefaultValue: ['value', 'dataType'],
  ShowErrorMessage: ['errorMessage'],
  Recommendation: ['recommendationTitle', 'messageText', 'acceptanceText', 'applyActions'],
};
const ACTION_TYPES = Object.keys(ACTION_KEYS);
const NEW_ACTION_TYPES = ['SetDefaultValue', 'ShowErrorMessage', 'Recommendation'];
const CONDITION_KEYS = ['key', 'field', 'operator', 'value', 'dataType'];
const APPLY_ACTION_KEYS = ['key', 'field', 'value', 'dataType'];
const lc = (v) => String(v == null ? '' : v).toLowerCase();
// A literal the platform can hold as a `Value` operand. An object, array or null is refused rather than coerced
// (String({}) is "[object Object]").
// A value of a lookup column is a record, named by its table and id: { table: 'account', id: '<guid>', label?: 'Contoso' }.
const RECORD_KEYS = ['table', 'id', 'label'];
const isRecordValue = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.table === 'string' && !!v.table.trim() && normalizeGuid(v.id) !== ''
  && (v.label === undefined || typeof v.label === 'string') && Object.keys(v).every((k) => RECORD_KEYS.includes(k));
const RECORD_FORM = '{ "table": "account", "id": "<the id of the record>" }';
const isLiteral = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

function isDeclaredRule(rule) {
  return !!rule && rule.reconcile === 'declared';
}

function ruleKey(rule) {
  return rule && rule.key ? String(rule.key) : `${lc(rule && rule.entity)}/${String((rule && rule.name) || '')}`;
}

/**
 * Shape errors of one rule that the general spec gate does not cover: the declared opt-in, conditionLogic, node
 * keys, the closed key sets and payloads of every action shape (the three newer shapes always, the legacy ones
 * in declared mode), literal-only values and recommendation apply-actions. `checkField(field, what)`, when given,
 * is called for every nested apply-action field (the caller already checks top-level fields).
 * @returns {string[]}
 */
function ruleShapeErrors(rule, { checkField } = {}) {
  const errors = [];
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return errors;
  const label = `business rule '${rule.name || '(unnamed)'}'`;
  const declared = rule.reconcile === 'declared';
  if (rule.reconcile !== undefined && rule.reconcile !== 'declared') errors.push(`${label}: reconcile must be "declared" when present`);
  if (rule.conditionLogic !== undefined && !LOGICS.includes(rule.conditionLogic)) errors.push(`${label}: conditionLogic must be AND|OR`);
  if (rule.key !== undefined && (typeof rule.key !== 'string' || !KEY_RE.test(rule.key))) errors.push(`${label}: key must match ${KEY_RE}`);
  const seen = new Set();
  const checkKey = (node, what) => {
    if (node.key === undefined) {
      if (declared) errors.push(`${label}: ${what} needs a key (reconcile: "declared")`);
      return;
    }
    if (typeof node.key !== 'string' || !KEY_RE.test(node.key)) { errors.push(`${label}: ${what} key must match ${KEY_RE}`); return; }
    if (seen.has(node.key)) errors.push(`${label}: key '${node.key}' is used twice (keys are unique across conditions, actions and apply-actions)`);
    seen.add(node.key);
  };
  const closed = (node, allowed, what) => {
    for (const k of Object.keys(node)) if (!allowed.includes(k)) errors.push(`${label}: ${what} does not take '${k}'`);
  };
  const dataTypeOk = (node, what) => {
    if (node.dataType !== undefined && !appSpec().BUSINESS_RULE_DATA_TYPES.includes(node.dataType)) errors.push(`${label}: ${what} dataType must be one of ${appSpec().BUSINESS_RULE_DATA_TYPES.join('|')}`);
  };
  const literal = (v, what) => { if (!isLiteral(v) && !isRecordValue(v)) errors.push(`${label}: ${what} must be a literal string, number or boolean, or ${RECORD_FORM} for a lookup`); };
  const nonEmptyText = (v, what) => { if (typeof v !== 'string' || !v.trim()) errors.push(`${label}: ${what} must be a non-empty string`); };

  (Array.isArray(rule.conditions) ? rule.conditions : []).forEach((c, i) => {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return;
    const what = `condition ${i + 1}`;
    checkKey(c, what);
    if (declared) closed(c, CONDITION_KEYS, what);
    if (c.value !== undefined && c.value !== null && c.value !== '') literal(c.value, `${what} value`);
  });
  (Array.isArray(rule.actions) ? rule.actions : []).forEach((a, i) => {
    if (!a || typeof a !== 'object' || Array.isArray(a)) return;
    const what = `action ${i + 1} (${a.type})`;
    if (!ACTION_TYPES.includes(a.type)) { errors.push(`${label}: action type must be one of ${ACTION_TYPES.join('|')}`); return; }
    checkKey(a, what);
    if (declared || NEW_ACTION_TYPES.includes(a.type)) closed(a, ['key', 'type', 'field', 'label', ...ACTION_KEYS[a.type]], what);
    if (a.type === 'SetFieldValue' && a.value !== undefined) literal(a.value, `${what} value`);
    if (a.type === 'SetDefaultValue') {
      if (a.value === undefined) errors.push(`${label}: ${what} needs 'value'`);
      else literal(a.value, `${what} value`);
      dataTypeOk(a, what);
    }
    if (a.type === 'ShowErrorMessage') nonEmptyText(a.errorMessage, `${what} errorMessage`);
    if (a.type === 'Recommendation') {
      nonEmptyText(a.recommendationTitle, `${what} recommendationTitle`);
      nonEmptyText(a.messageText, `${what} messageText`);
      if (a.acceptanceText !== undefined && typeof a.acceptanceText !== 'string') errors.push(`${label}: ${what} acceptanceText must be a string`);
      // Measured: the SDK stores a recommendation's title as its display name, so a different label could not persist.
      if (a.label !== undefined && a.label !== a.recommendationTitle) errors.push(`${label}: ${what} label must equal recommendationTitle (the platform shows the title as the action's name)`);
      if (!Array.isArray(a.applyActions) || !a.applyActions.length) {
        errors.push(`${label}: ${what} needs a non-empty applyActions[]`);
      } else {
        a.applyActions.forEach((p, j) => {
          const pw = `${what} applyActions ${j + 1}`;
          if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${label}: ${pw} must be an object`); return; }
          checkKey(p, pw);
          closed(p, APPLY_ACTION_KEYS, pw);
          if (typeof p.field !== 'string' || !p.field) errors.push(`${label}: ${pw} needs a field`);
          else if (typeof checkField === 'function') checkField(p.field, pw);
          if (p.value === undefined) errors.push(`${label}: ${pw} needs 'value'`);
          else literal(p.value, `${pw} value`);
          dataTypeOk(p, pw);
        });
      }
    }
  });
  return errors;
}

/** Every reason this declared rule cannot be settled, before any request: its shape. [] when it can. */
const RULE_SCOPES = ['Entity', 'AllForms'];
function validateDeclaredRule(rule, opts) {
  if (!isDeclaredRule(rule)) return ['the rule is not declared (reconcile: "declared")'];
  const errors = ruleShapeErrors(rule, opts);
  // The scopes this helper stages and proves: the table (Entity) and all forms (AllForms). A single-form scope needs a
  // form id this declaration cannot name, so it is refused rather than half-written.
  if (rule.scope !== undefined && !RULE_SCOPES.includes(rule.scope)) errors.push(`business rule '${rule.name || '(unnamed)'}': scope must be one of ${RULE_SCOPES.join('|')}`);
  return errors;
}

// ---------------------------------------------------------------------------------------------------------------
// How a business rule's literal value is typed: one rule for the spec check and for both of the build's compilers
// (build/writer/business-rules.js, features/process-flows/rule-settlement.js).
//
// A rule stores each literal with a type code, and the platform evaluates the rule on EVERY create and update of the table. A literal
// whose code is not the column's makes those saves fail - also for records the rule does not match - so the code follows the column,
// never only what the author wrote. Live-measured, every kind below: the same rule with String ('14') refused the record, and with the
// column's code it worked.

// The platform's WorkflowAttributeType, a numeric string, by the spec's `dataType` token.
const WORKFLOW_ATTRIBUTE_TYPE = {
  boolean: '0', customer: '1', datetime: '2', decimal: '3', float: '4', double: '4', integer: '5',
  lookup: '6', money: '7', owner: '8', partylist: '9', picklist: '10', key: '11', state: '12',
  status: '13', string: '14', memo: '14', uniqueidentifier: '15', entitynamereference: '16',
  entity: '17', entitycollection: '18', multiselectpicklist: '23',
};
// Unknown tokens fall back to String rather than being forwarded. The spec check already restricts `dataType` to
// BUSINESS_RULE_DATA_TYPES, so this is unreachable from a valid spec; an unmapped token would be an out-of-domain code on the wire.
function workflowAttributeType(dataType) {
  return WORKFLOW_ATTRIBUTE_TYPE[String(dataType || 'String').toLowerCase()] || '14';
}

// The code of a column's values, by the spec's column type, with the words a maker reads and the `dataType` that says the same (a date
// has none). A column type that is not here (BigInt, MultiChoice, a state or status column, a file) was never measured: its
// values go as they always did, with a note that says so.
const TEXT = { code: '14', words: 'text', token: 'String' };
const COLUMN_VALUES = {
  Text: TEXT, Memo: TEXT, AutoNumber: TEXT,
  Integer: { code: '5', words: 'a whole number', token: 'Integer' },
  Decimal: { code: '3', words: 'a decimal number', token: 'Decimal' },
  Double: { code: '4', words: 'a floating point number', token: 'Double' },
  Money: { code: '7', words: 'a currency amount', token: 'Money' },
  Boolean: { code: '0', words: 'yes or no', token: 'Boolean' },
  Choice: { code: '10', words: 'a choice', token: 'Picklist' },
  DateTime: { code: '2', words: 'a date', token: null },
};
// The columns whose value is a record. One way to name it was measured, for an action and for an Equals condition on a lookup; a text, and
// an id alone, the SDK refuses in the middle of the build.
const RECORD_COLUMNS = new Set(['Lookup', 'Customer', 'Owner']);
const columnValuesOf = (type) => (Object.hasOwn(COLUMN_VALUES, String(type)) ? COLUMN_VALUES[type] : null);

// The operators whose literal keeps the column's type on the wire. With any other the SDK writes the literal as text whatever it is
// given, and for a choice column it refuses the rule once the literal says it is a choice - so such a condition stays as it was.
const EQUALITY = ['Equals', 'DoesNotEqual'];
const ORDER = ['IsGreaterThan', 'IsGreaterThanEqualTo', 'IsLessThan', 'IsLessThanEqualTo'];
const OPERATORS = { 0: EQUALITY, 10: EQUALITY, 2: [...EQUALITY, ...ORDER, 'On', 'NotOn'], 3: [...EQUALITY, ...ORDER], 4: [...EQUALITY, ...ORDER], 5: [...EQUALITY, ...ORDER], 7: [...EQUALITY, ...ORDER] };
const keepsType = (code, operator) => code === '14' || OPERATORS[code].includes(operator);

// The text of a value in the form the platform reads for the column: { text }, or { problem } when it is none. A text that already works
// is kept byte for byte; only one the platform or the SDK would refuse is rewritten.
const GROUPED = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/; // 1,000 and 12,345.5
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const INT32 = 2147483647;
function numberText(text, whole) {
  const plain = (GROUPED.test(text) ? text.replace(/,/g, '') : text).replace(/^([+-]?)0+(?=\d)/, '$1');
  const right = whole ? /^[+-]?\d+$/.test(plain) && Math.abs(Number(plain)) <= INT32 + (plain.startsWith('-') ? 1 : 0) : NUMBER.test(plain);
  return right ? { text: plain } : { problem: whole ? 'is not a whole number' : 'is not a number: write it with a point and nothing between the digits, like 1234.5' };
}
// A date the SDK takes for a condition has no zone and is read as UTC: 2026-03-15, 2026-03-15T10:30, 2026-03-15T10:30:00.123. With a zone on
// it (2026-03-15T10:30:00Z, or +02:00) the SDK sends the value as text, which is what breaks the table, so a condition's zone is worked in.
// An action's value goes through as it is written, and there the form with Z is the one that was measured to work.
const DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;
function dateText(text, condition) {
  const [, year, month, day, time, zone] = DATE.exec(text) || [];
  const date = year && `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const at = date ? new Date(`${date}T${time || '00:00'}Z`) : null;
  // 2026-02-30 is read as the 2nd of March: a day that is not the one written is no date.
  if (!at || Number.isNaN(at.getTime()) || at.getUTCDate() !== Number(day)) return { problem: 'is not a date: write it as 2026-03-15, or as 2026-03-15T10:30:00Z with a time' };
  if (!time) return { text: date };
  if (zone && !/^z$/i.test(zone)) {
    const utc = new Date(`${date}T${time}${zone.includes(':') ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`}`).toISOString();
    return { text: condition ? utc.slice(0, -1) : utc };
  }
  return { text: `${date}T${time}${zone && !condition ? 'Z' : ''}` };
}
function textFor(raw, code, column, condition) {
  const text = raw.trim();
  if (code === '0') {
    if (/^(?:true|yes|1)$/i.test(text)) return { text: 'true' };
    return /^(?:false|no|0)$/i.test(text) ? { text: 'false' } : { problem: 'is not yes or no: write true or false' };
  }
  if (code === '2') return dateText(text, condition);
  if (code !== '10') return numberText(text, code === '5');
  if (!numberText(text, true).problem) return { text };
  const value = (column.options ? column.options() : Object.create(null))[text];
  return value !== undefined ? { text: String(value) } : { problem: `is no option of the column: write ${column.options ? 'the label of one, or ' : ''}its number` };
}

const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
const PRESENCE = new Set(['ContainsData', 'DoesNotContainData']);

/**
 * What the spec says of a table's columns: logical name -> { type, options, table }: for a choice, the number of each option label; for a relationship's lookup, the table it points at; the spec's column type, or null where the spec lists a column of a
 * table that is already there without a type (only the environment knows it then). A column with two declarations of different types
 * is null too: the build makes one of them and keeps it.
 */
function declaredColumnTypes(spec, table) {
  const types = new Map();
  const declare = (name, type, more) => {
    if (typeof name !== 'string' || !name) return;
    const key = lc(name);
    types.set(key, { type: types.has(key) && types.get(key).type !== type ? null : type, ...more });
  };
  for (const r of listOf(spec && spec.relationships)) {
    if (r.type === 'OneToMany' && lc(r.referencing) === lc(table) && r.lookup) declare(r.lookup.schemaName, 'Lookup', { table: lc(r.referenced) });
  }
  for (const entity of listOf(spec && spec.entities).filter((e) => lc(e.schemaName) === lc(table))) {
    if (entity.primaryAttribute) declare(entity.primaryAttribute.schemaName, 'Text');
    for (const c of listOf(entity.columns)) {
      // app-spec.js requires this module, so its map is asked for when a label is looked up.
      const options = c.type === 'Choice' ? () => appSpec().choiceValueMap(entity, spec)[lc(c.schemaName)] || Object.create(null) : undefined;
      declare(c.schemaName, c.type || (entity.existing === true ? null : 'Text'), options && { options });
    }
  }
  return types;
}

/** Every literal of a rule, in order: { node, what, operator }. Nodes whose operator or action takes no value are left out. */
function ruleLiterals(rule) {
  const out = [];
  for (const c of listOf(rule && rule.conditions)) if (!PRESENCE.has(c.operator)) out.push({ node: c, what: `the condition on '${c.field}'`, operator: c.operator });
  for (const a of listOf(rule && rule.actions)) {
    if (a.type === 'SetFieldValue' || a.type === 'SetDefaultValue') out.push({ node: a, what: `the action ${a.type} on '${a.field}'`, operator: null });
    if (a.type === 'Recommendation') for (const p of listOf(a.applyActions)) out.push({ node: p, what: `the recommendation's change of '${p.field}'`, operator: null });
  }
  return out;
}

// A record goes out as the platform's own lookup value: the SDK writes { __class: 'LookupExpression:#Microsoft.Crm.Workflow.Expressions', type: '6', entityType, label, staticValue }.
const asRecord = ({ table, id, label }) => ({ code: '6', record: { entityType: lc(table), id: normalizeGuid(id), ...(label === undefined ? {} : { label }) } });
const asAuthored = (node) => (isRecordValue(node.value) ? asRecord(node.value) : { code: workflowAttributeType(node.dataType), text: String(node.value) });
// Which record a lookup value names. Its label is for a reader: the platform may answer another one, or none, than was sent.
const recordOfLookup = ({ entityType, id }) => ({ entityType: lc(entityType), id: normalizeGuid(id) });
/** A literal as the SDK's node keeps it. */
const literalProps = ({ code, text, record }) => (record ? { valueType: 'Lookup', lookupValue: record, valueWorkflowType: code } : { valueType: 'Value', value: text, valueWorkflowType: code });
function recordFor(node, column, operator) {
  const authored = asAuthored(node);
  if (operator !== null && !EQUALITY.includes(operator)) {
    const said = `'${operator}' compares text, and the column holds a record. Use Equals or DoesNotEqual with a record, or ContainsData or DoesNotContainData without a value`;
    return authored.record ? { ...authored, refused: said } : { ...authored, note: `${said}; records of the table may not be savable while the rule is on` };
  }
  if (!authored.record) {
    const ask = operator === null ? '' : ', or ask only whether the lookup has a value (ContainsData, DoesNotContainData)';
    return { ...authored, refused: `a lookup holds a record, and ${JSON.stringify(node.value)} does not name one. Write the value as ${RECORD_FORM}${ask}` };
  }
  const tables = column.table ? [column.table] : column.type === 'Customer' ? ['account', 'contact'] : null;
  return tables && !tables.includes(authored.record.entityType) ? { ...authored, refused: `the lookup points at ${tables.join(' or ')}, not at ${authored.record.entityType}` } : authored;
}

/**
 * One literal as it is sent: { code, text }, `note` when the maker should know something about it, and `problem` when its text is no
 * value of the column - the build does not create a rule with such a value (unfitValue). `refused` is the same for a value no version ever
 * created a rule with: the spec check stops at it.
 * @param {object} node - a condition, a SetFieldValue / SetDefaultValue action or an apply-action
 * @param {{type: string|null}|undefined} column - its column (declaredColumnTypes); undefined when nothing is known of it
 * @param {string|null} operator - a condition's operator; null for an action
 */
function literalFor(node, column, operator) {
  const authored = asAuthored(node);
  const type = column && column.type;
  if (!type) return authored;
  if (RECORD_COLUMNS.has(type)) return recordFor(node, column, operator);
  if (authored.record) return { ...authored, refused: `the column holds ${(columnValuesOf(type) || { words: `what a ${type} column holds` }).words}, not a record` };
  const values = columnValuesOf(type);
  if (!values) {
    return { ...authored, note: `which type of value a ${type} column needs here is not known, so the value is sent as ${node.dataType ? `dataType "${node.dataType}" says` : 'text'}. If it does not fit, records of the table can not be saved while the rule is on: create one record after the build to check` };
  }
  if (operator !== null && !keepsType(values.code, operator)) {
    return { ...authored, note: `'${operator}' compares text, and the column holds ${values.words}. Records of the table may not be savable while the rule is on: use ${OPERATORS[values.code].join(', ')} instead` };
  }
  const read = values.code === '14' ? {} : textFor(authored.text, values.code, column, operator !== null);
  const literal = { ...authored, code: values.code, ...read };
  if (node.dataType !== undefined && authored.code !== values.code) {
    literal.note = `dataType "${node.dataType}" does not fit the column, which holds ${values.words}. The column decides; ${values.token ? `write dataType "${values.token}" or leave it out` : 'leave dataType out'}`;
  }
  return literal;
}

/**
 * The literals of one rule as its columns type them, for a compiler: `node => { code, text }`, asked with the nodes of `rule` itself. They
 * are kept beside the rule, never in it: a declared rule is recorded and compared as the maker wrote it, and a value type written INTO
 * the declaration would read as an edit of a deployed rule. A compiler that is given none writes `asAuthored`.
 */
function ruleValues(rule, columns) {
  const judged = new Map(ruleLiterals(rule).map(({ node, operator }) => [node, literalFor(node, columns.get(lc(node.field)), operator)]));
  return (node) => judged.get(node) || asAuthored(node);
}

/** Why this rule cannot be created with these literals (ruleValues): its first value that is none of its column's, or null. A rule that is there already is never asked. */
function unfitValue(rule, literalOf) {
  const bad = ruleLiterals(rule).find(({ node }) => literalOf(node).problem || literalOf(node).refused);
  if (!bad) return null;
  const { problem, refused } = literalOf(bad.node);
  return refused ? `${bad.what}: ${refused}` : `${bad.what}: "${bad.node.value}" ${problem}. Nothing of this rule was sent: as it is, no record of ${lc(rule.entity)} could be saved while the rule is on`;
}

/** What the spec alone shows of a rule's values, each a whole sentence part after the rule's label: { notes, errors }. */
function ruleValueFindings(spec, rule) {
  const columns = declaredColumnTypes(spec, rule.entity);
  const found = { notes: [], errors: [] };
  for (const { node, what, operator } of ruleLiterals(rule)) {
    if (node.value === undefined || node.value === null) continue; // said already: the value is missing
    const { note, problem, refused } = literalFor(node, columns.get(lc(node.field)), operator);
    if (refused) found.errors.push(`${what}: ${refused}`);
    if (note) found.notes.push(`${what}: ${note}`);
    if (problem) found.notes.push(`${what}: "${node.value}" ${problem}. A build that has to create this rule stops at it`);
  }
  // Live-measured: the platform refuses the create of one without it ("The label ... is not set"), which leaves the build with a create it can
  // neither finish nor drop. An undeclared rule takes no recommendation at all.
  for (const a of isDeclaredRule(rule) ? listOf(rule.actions) : []) {
    if (a.type === 'Recommendation' && !(typeof a.acceptanceText === 'string' && a.acceptanceText.trim())) found.errors.push(`the recommendation on '${a.field}' needs acceptanceText, the words of the button that accepts it: the platform refuses a recommendation without it`);
  }
  return found;
}

module.exports = {
  LOGICS,
  lc,
  isDeclaredRule,
  ruleKey,
  ruleShapeErrors,
  validateDeclaredRule,
  workflowAttributeType,
  asAuthored,
  declaredColumnTypes,
  ruleLiterals,
  literalFor,
  ruleValues,
  unfitValue,
  literalProps,
  recordOfLookup,
  isRecordValue,
  ruleValueFindings,
};
