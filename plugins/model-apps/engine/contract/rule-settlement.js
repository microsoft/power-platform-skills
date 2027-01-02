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
//
// What leaves here is a number the SDK takes: a sign, digits without a leading zero (the platform writes the text into the form's script,
// where 010 is eight), at most one point, and at most 28 digits before it. A whole number also has to fit the column.
const GROUPED = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/; // 1,000 and 12,345.5
const NUMBER = /^[+-]?(?:\d{1,28}(?:\.\d*)?|\.\d+)$/;
const INT32 = 2147483647;
function numberText(text, whole) {
  // One comma and no point is two numbers, by who writes it: 1,234 is 1234 to one maker and 1.234 to another.
  if (!whole && /^[+-]?\d{1,3},\d{3}$/.test(text)) return { problem: `can be read as ${text.replace(',', '')} or as ${text.replace(',', '.')}: write the one you mean` };
  const plain = (GROUPED.test(text) ? text.replace(/,/g, '') : text).replace(/^([+-]?)0+(?=\d)/, '$1');
  const right = whole ? /^[+-]?\d+$/.test(plain) && Math.abs(Number(plain)) <= INT32 + (plain.startsWith('-') ? 1 : 0) : NUMBER.test(plain);
  return right ? { text: plain } : { problem: whole ? 'is not a whole number' : 'is not a number: write it with a point and nothing between the digits, like 1234.5' };
}
// A date the SDK takes for a condition has no zone and is read as UTC: 2026-03-15, 2026-03-15T10:30, 2026-03-15T10:30:00.123. With a zone on
// it (2026-03-15T10:30:00Z, or +02:00) the SDK sends the value as text, which is what breaks the table, so a condition's zone is worked in.
// An action's value goes through as it is written, and there the form with Z is the one that was measured to work.
const DATE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{2}:\d{2})(:\d{2})?(\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?)?$/i;
/** A date's parts, { date, time, seconds, fraction, zone }, or null when the text is none: a day, a time or a zone that does not exist. */
function dateParts(text) {
  const [, year, month, day, time, seconds = '', fraction = '', zone = ''] = DATE.exec(text) || [];
  if (!year || (fraction && !seconds)) return null;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const at = new Date(`${date}T${time || '00:00'}${seconds}Z`);
  // 2026-02-30 is read as the 2nd of March: a day that is not the one written is no date. A zone goes from -12:00 to +14:00.
  const [, hours = 0, minutes = 0] = /^[+-](\d{2}):?(\d{2})$/.exec(zone) || [];
  if (Number.isNaN(at.getTime()) || at.getUTCDate() !== Number(day) || minutes > 59 || Number(hours) * 60 + Number(minutes) > 840) return null;
  const offset = (zone.startsWith('-') ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
  return { date, time, seconds, fraction, zone, utc: new Date(at.getTime() - offset * 60000).toISOString().slice(0, 19) };
}
// Live-measured: with a time of day in its value, On never matches a record, on a user-local and on a time-zone-independent column; with the day alone, or midnight, it acts the whole
// day, and a date-only column cuts the time. NotOn was not measured. The value is sent as it is written all the same: which day is meant is the maker's to say.
const BY_DAY = ['On', 'NotOn'];
const isMidnight = ({ utc, fraction }) => utc.endsWith('T00:00:00') && !/[1-9]/.test(fraction);
function dateText(text, condition) {
  const parts = dateParts(text);
  if (!parts) return { problem: `is not a date: write it as 2026-03-15${BY_DAY.includes(condition) ? '' : ', or as 2026-03-15T10:30:00Z with a time'}` };
  const { date, time, seconds, fraction, zone, utc } = parts;
  if (!time) return { text: date };
  const z = zone && !condition ? 'Z' : '';
  return { text: zone && !/^z$/i.test(zone) ? `${utc}${fraction}${z}` : `${date}T${time}${seconds}${fraction}${z}` };
}
// One moment has many texts, and the platform may give a stored date back in another one than was sent (2026-03-15 as 2026-03-15T00:00:00, 10:30Z as 10:30:00): the one form two are compared in.
function comparableDate(text) {
  const parts = dateParts(String(text).trim());
  return parts ? `${parts.utc}${parts.fraction.replace(/\.?0+$/, '')}` : text;
}
// `condition`: the operator of a condition; null for an action.
// Whether a condition gives a date with a time: only then does it matter whether its column holds the day alone.
const hasTime = (node) => Boolean((dateParts(String(node.value).trim()) || {}).time);
function textFor(raw, code, column, condition) {
  const text = raw.trim();
  if (code === '0') {
    if (/^(?:true|yes|1)$/i.test(text)) return { text: 'true' };
    return /^(?:false|no|0)$/i.test(text) ? { text: 'false' } : { problem: 'is not yes or no: write true or false' };
  }
  if (code === '2') return dateText(text, condition);
  if (code !== '10') return numberText(text, code === '5');
  const number = numberText(text, true);
  return number.problem ? optionText(text, column) : number;
}
// A choice named by a label: the number of the ONE option with exactly that label, in any language it has. Two options with the label, or none,
// is a problem and never a guess. The spec check looks in the spec; the build looks in the environment (rule-column-types.js), which alone
// knows the numbers of the options that are there.
function optionText(text, { named, unreadable }) {
  if (!named) return { problem: unreadable ? `could not be looked up among the options of the column (${unreadable}): write the number of the option` : 'is not the number of an option: write the number' };
  const numbers = named(text);
  if (numbers.length === 1) return { text: String(numbers[0]) };
  return { problem: numbers.length ? `is the label of more than one option (${numbers.join(', ')}): write the number of the one you mean` : 'is no option of the column: write the label of one, or its number' };
}
/** A choice column's options, given as [{ value, labels }]: `numbers`, and `named(label)`, the numbers of those with a label, each once. */
const optionsNamed = (options) => ({ numbers: options.map((o) => o.value), named: (label) => [...new Set(options.filter((o) => o.labels.includes(label)).map((o) => o.value))] });
function declaredOptions(column, spec) {
  const { normalizeChoiceOptions } = require('./schema-feature-contract.js');
  const shared = column.globalChoice && listOf(spec.globalChoices).find((g) => lc(g.name) === lc(column.globalChoice));
  const options = Array.isArray(column.options) && column.options.length ? column.options : shared && shared.options;
  return Array.isArray(options) ? optionsNamed(normalizeChoiceOptions(options).map(({ value, label }) => ({ value, labels: appSpec().labelAliases(label) }))) : {};
}

const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
const PRESENCE = new Set(['ContainsData', 'DoesNotContainData']);

/**
 * What the spec says of a table's columns: logical name -> { type, named, table }: for a choice, the numbers of the options with a label (optionText), and whether they are the column's `own`; for a relationship's lookup, the table it points at; the spec's column type, or null where the spec lists a column of a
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
      const type = c.type || (entity.existing === true ? null : 'Text');
      declare(c.schemaName, type, type === 'Choice' ? { ...declaredOptions(c, spec), own: !c.globalChoice } : { dateOnly: c.dateTimeBehavior === undefined && entity.existing === true ? undefined : c.dateTimeBehavior === 'DateOnly' });
    }
  }
  return types;
}

// Dataverse's name of a column type where the spec has another; the rest are the same word, or one the spec has none for (State).
const SPEC_TYPE = { String: 'Text', Picklist: 'Choice' };
// Spec types the platform reports as Virtual: such a read does not contradict them.
const VIRTUAL_TYPES = new Set(['MultiChoice', 'File', 'Image']);
/**
 * The columns as the ENVIRONMENT has them: { columns, known, differ }. A build keeps a column that is there with another type than the
 * spec's, so what decides a value is the deployed type. `deployed`: logical name -> AttributeType, '' where the read did not say. `known`:
 * the names it said; `differ`: those whose values are another kind than the spec's, [{ name, said, type }].
 */
function deployedColumnTypes(columns, deployed) {
  const seen = new Map(columns);
  const known = new Set();
  const differ = [];
  for (const [name, raw] of deployed) {
    if (!raw || raw === 'Unknown') continue;
    known.add(name);
    const type = SPEC_TYPE[raw] || raw;
    const said = (columns.get(name) || {}).type;
    if (said === type || (said && columnValuesOf(said) && columnValuesOf(said) === columnValuesOf(type)) || (type === 'Virtual' && VIRTUAL_TYPES.has(said))) continue;
    if (said) differ.push({ name, said, type });
    seen.set(name, { type });
  }
  return { columns: seen, known, differ };
}
const kindOf = (type) => (columnValuesOf(type) || { words: RECORD_COLUMNS.has(type) ? 'a record' : `a ${type} value` }).words;
const differText = (table, { name, said, type }) => `business rules on ${table}: column '${name}' holds ${kindOf(type)} in the environment and ${kindOf(said)} in the spec. A build keeps the column as it is, so the rules' values are written for the environment's`;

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
    return authored.record ? { ...authored, cannot: said } : { ...authored, note: `${said}; records of the table may not be savable while the rule is on` };
  }
  if (!authored.record) {
    const ask = operator === null ? '' : ', or ask only whether the lookup has a value (ContainsData, DoesNotContainData)';
    return { ...authored, cannot: `a lookup holds a record, and ${JSON.stringify(node.value)} does not name one. Write the value as ${RECORD_FORM}${ask}` };
  }
  const tables = column.table ? [column.table] : column.type === 'Customer' ? ['account', 'contact'] : null;
  return tables && !tables.includes(authored.record.entityType) ? { ...authored, cannot: `the lookup points at ${tables.join(' or ')}, not at ${authored.record.entityType}` } : authored;
}

/**
 * One literal as it is sent: { code, text }, `note` when the maker should know something about it, and `cannot` when no rule can be created
 * with it: why, as a sentence after the literal's name. A build leaves a new rule with such a value out (newRuleProblems).
 * @param {object} node - a condition, a SetFieldValue / SetDefaultValue action or an apply-action
 * @param {{type: string|null}|undefined} column - its column (declaredColumnTypes); undefined when nothing is known of it
 * @param {string|null} operator - a condition's operator; null for an action
 */
function literalFor(node, column, operator) {
  // No proof of what the column holds: what the spec says of it decides nothing. The literal is kept as the spec types it, for a comparison.
  if (column && column.unread) return { ...literalFor(node, { ...column, unread: undefined }, operator), note: undefined, unread: true, cannot: `what the column holds in the environment could not be read (${column.unread})` };
  const authored = asAuthored(node);
  const type = column && column.type;
  if (operator === null && !authored.record && !authored.text.trim()) return { ...authored, cannot: 'an action needs a value, and this one is empty' };
  if (!type) return authored;
  if (RECORD_COLUMNS.has(type)) return recordFor(node, column, operator);
  if (authored.record) return { ...authored, cannot: `the column holds ${(columnValuesOf(type) || { words: `what a ${type} column holds` }).words}, not a record` };
  const values = columnValuesOf(type);
  // A choice, a state and a status are only ever compared for equality: the SDK refuses a rule that does anything else with one.
  if (operator !== null && !EQUALITY.includes(operator) && ['10', '12', '13'].includes(values ? values.code : authored.code)) {
    return { ...authored, cannot: `'${operator}' does not work on a choice: use Equals, DoesNotEqual, ContainsData or DoesNotContainData` };
  }
  if (!values) {
    // A number for a column of such a kind is held to the same form: the platform takes a comma out, so that 12,5 would be 125 (live-measured).
    const { problem } = ['3', '4', '5', '7'].includes(authored.code) ? numberText(authored.text.trim(), authored.code === '5') : {};
    if (problem) return { ...authored, cannot: `"${node.value}" ${problem}` };
    return { ...authored, note: `which type of value a ${type} column needs here is not known, so the value is sent as ${node.dataType ? `dataType "${node.dataType}" says` : 'text'}. If it does not fit, records of the table can not be saved while the rule is on: create one record after the build to check` };
  }
  if (operator !== null && !keepsType(values.code, operator)) {
    return { ...authored, cannot: `'${operator}' compares text, and the column holds ${values.words}: use ${OPERATORS[values.code].join(', ')}` };
  }
  const { text = authored.text, problem } = values.code === '14' ? {} : textFor(authored.text, values.code, column, operator);
  const literal = { ...authored, code: values.code, text, ...(problem ? { cannot: `"${node.value}" ${problem}` } : {}) };
  if (values.code === '10' && !problem && column.numbers && !column.numbers.includes(Number(text)) && column.named(authored.text.trim()).length) {
    literal.note = `"${node.value}" is the label of an option and the number of none, and is sent as a number: write the number of the option`;
  }
  if (node.dataType !== undefined && authored.code !== values.code) {
    literal.note = `dataType "${node.dataType}" does not fit the column, which holds ${values.words}. The column decides; ${values.token ? `write dataType "${values.token}" or leave it out` : 'leave dataType out'}`;
  }
  // Live-measured: a date-only column cuts the time of the value a rule compares it with, so the day is what goes out, and `timed` what was written.
  if (values.code === '2' && !problem && operator !== null && column.dateOnly && text.length > 10) Object.assign(literal, { text: text.slice(0, 10), timed: text });
  if (values.code === '2' && operator === null && (column.dateOnly !== false || (!problem && isMidnight(dateParts(authored.text.trim()))))) literal.dayBefore = true; // a day without a time (DAY_BEFORE): the value names none, or the column may keep none
  if (values.code === '2' && !problem && BY_DAY.includes(operator)) {
    const parts = dateParts(authored.text.trim());
    const unless = column.dateOnly === undefined ? ', unless the column holds a date without a time' : '';
    if (!column.dateOnly && !isMidnight(parts)) Object.assign(literal, { byDay: true, note: `${literal.note ? `${literal.note}. ` : ''}'${operator}' compares the day, and with a time of day in its value it ${operator === 'On' ? 'never matches a record' : 'can match every record'}${unless}: write ${parts.date}` });
  }
  return literal;
}

/**
 * The literals of one rule as its columns type them, for a compiler: `node => { code, text }`, asked with the nodes of `rule` itself. They
 * are kept beside the rule, never in it: a declared rule is recorded and compared as the maker wrote it, and a value type written INTO
 * the declaration would read as an edit of a deployed rule. A compiler that is given none writes `asAuthored`.
 */
function ruleValues(rule, columns) {
  const columnAt = new Map(columns);
  const judged = new Map(ruleLiterals(rule).map(({ node, operator }) => [node, literalFor(node, columnAt.get(lc(node.field)), operator)]));
  return (node) => judged.get(node) || asAuthored(node);
}

/** The first value no rule can be created with, for a create that can no longer be left out (rule-settlement.js stageCreate); null when there is none. */
function unfitValue(rule, literalOf) {
  const bad = ruleLiterals(rule).find(({ node }) => literalOf(node).cannot);
  return bad ? `${bad.what}: ${literalOf(bad.node).cannot}. Nothing of this rule was sent` : null;
}

// What the SDK this plugin carries does with the type of an ACTION's value. `false`: it writes every one as text, whatever it is given. The
// one place to change when a bundle that keeps the type comes in: business-rule-value-types.test.js holds this to the real bundle and
// fails until both say the same. With `true`, no new rule has a fault below, and a build creates the rules it left out.
const BUNDLED_SDK = { typesActionValues: false };
// What a value written as text does to a column of another type, live-measured for each. `breaks`: the platform refuses to save a record the
// rule applies to. `never`: it saves the record and leaves the column as it was. A whole number works, and so does a lookup, which is no
// text. A floating point default was not tried, and is taken as the other number kinds are.
const AS_TEXT = {
  SetFieldValue: { breaks: ['0', '2', '3', '4'], never: ['7', '10'] },
  SetDefaultValue: { breaks: ['2', '3', '4'], never: ['0', '7', '10'] },
};
const effectAsText = (action, code) => ['breaks', 'never'].find((effect) => AS_TEXT[action] && AS_TEXT[action][effect].includes(code)) || null;
const wordsOf = (code) => (Object.values(COLUMN_VALUES).find((v) => v.code === code) || { words: 'its value' }).words;

/** What is wrong with the values of a rule this build would create: [{ effect, what, words }], for the actions the SDK cannot write right. */
function newRuleFaults(rule, literalOf) {
  if (BUNDLED_SDK.typesActionValues) return [];
  return ruleLiterals(rule).filter(({ node, operator }) => operator === null && !literalOf(node).unread).map(({ node, what }) => ({ effect: effectAsText(node.type, literalOf(node).code), what, words: wordsOf(literalOf(node).code) })).filter((f) => f.effect);
}
// The values of a rule that is THERE, as [{ field, type, operator, action }]: `operator` null for an action's. From its condition tree as the
// SDK reads it, or from the content the platform stores. Only typed values are in it: a record, another column and a formula are not.
function valuesOfTree(root) {
  const found = [];
  const add = (node, operator, action) => { if ((node.valueType || 'Value') === 'Value') found.push({ field: lc(node.field), type: String(node.valueWorkflowType || '14'), operator, action }); };
  const walk = (branch) => {
    for (const c of listOf(branch && branch.clauses)) if (!PRESENCE.has(c.operator)) add(c, c.operator || '', null);
    for (const a of [...listOf(branch && branch.trueBranch), ...listOf(branch && branch.falseBranch)]) {
      if (AS_TEXT[a.type]) add(a, null, a.type);
      else if (a.type === 'Recommendation') for (const p of listOf(a.applyActions)) add(p, null, a.type);
      else walk(a); // a nested condition, which only Maker makes
    }
  };
  walk(root);
  return found;
}
// WfomJson, as RetrieveProcessWithWfomJson answers it beside `Entity`. A comparison:
//   { "__class": "BinaryExpression:#...", "conditionOperatoroperator": "6", "left": { "attributeName": "new_count" }, "right": [{ "__class": "PrimitiveExpression:#...", "primitiveValue": "5", "type": "5" }] }
// and an action's value, inside an ActionStep when it is a recommendation's:
//   { "__class": "SetAttributeValueStep:#...", "specification": { "propertyName": "new_rate", "propertyValueExpr": { "__class": "PrimitiveExpression:#...", "primitiveValue": "12.5", "type": "14" } } }
const STORED_OPERATORS = { 6: 'Equals', 7: 'DoesNotEqual', 8: 'Contains', 9: 'DoesNotContain', 10: 'BeginsWith', 11: 'DoesNotBeginWith', 12: 'EndsWith', 13: 'DoesNotEndWith', 14: 'IsGreaterThan', 15: 'IsGreaterThanEqualTo', 16: 'IsLessThan', 17: 'IsLessThanEqualTo', 20: 'On', 21: 'NotOn' };
// A document that is not a whole rule proves nothing of its values, and throws: no branch with its condition, a comparison without its column,
// its operator or what it is compared with, an action without what it sets, or a value without its type.
function valuesOfStored(wfomJson) {
  const found = [];
  let branches = 0;
  const whole = (ok) => { if (!ok) throw new Error('the answer was not a whole business rule'); };
  const isA = (node, name) => String((node && node.__class) || '').startsWith(`${name}:`);
  const add = (field, value, operator, action) => { whole(value && value.__class && (!isA(value, 'PrimitiveExpression') || value.type)); if (isA(value, 'PrimitiveExpression') && value.primitiveValue !== null) found.push({ field: lc(field), type: String(value.type), operator, action }); };
  const walk = (node, inside) => {
    if (!node || typeof node !== 'object') return;
    if (isA(node, 'ConditionBranchStep') && node.conditionExpression && node.conditionExpression.__class) branches += 1;
    if (isA(node, 'UnaryExpression')) whole(node.operand && node.operand.__class && node.conditionOperatoroperator);
    if (isA(node, 'BinaryExpression')) {
      const { left, right, conditionOperatoroperator: code } = node;
      whole(left && Array.isArray(right) && right.length && right.every((one) => one && one.__class));
      // Two conditions joined (and, or), a comparison with the stage of a process, or one with a column, whose name and operator say what the value is for.
      if (isA(left, 'EntityAttributeExpression')) {
        whole(typeof left.attributeName === 'string' && left.attributeName.trim() && STORED_OPERATORS[code]);
        for (const value of right) add(left.attributeName, value, STORED_OPERATORS[code], null);
      } else whole(code && ['BinaryExpression', 'UnaryExpression', 'MethodCallExpression'].some((name) => isA(left, name)));
    }
    const action = isA(node, 'SetAttributeValueStep') ? 'SetFieldValue' : isA(node, 'SetDefaultValueStep') ? 'SetDefaultValue' : null;
    if (action) whole(node.specification && node.specification.propertyName);
    if (action) add(node.specification.propertyName, node.specification.propertyValueExpr, null, inside ? 'Recommendation' : action);
    for (const child of Object.values(node)) walk(child, inside || isA(node, 'ActionStep'));
  };
  const stored = JSON.parse(wfomJson);
  whole(isA(stored, 'WorkflowStep'));
  walk(stored, false);
  whole(branches);
  return found;
}
/**
 * What is wrong with them: { faults, unsure, unread }, `unread` true when the deployed type of a column one is for is not `known`, `unsure` naming the values whose type is not the column's in a way nobody measured, or may
 * not be because the deployed type is not `known`. `columns` and `known` as deployedColumnTypes gives them: a rule is never called
 * harmful by what the spec says of a column.
 */
function storedRuleFaults(stored, { columns, known }) {
  const found = { faults: [], unsure: [], unread: false };
  for (const { field, type, operator, action } of stored) {
    if (!known.has(field) || operator === '') found.unread = true;
    const values = columns.has(field) && columnValuesOf(columns.get(field).type);
    if (!values || type === values.code || (operator !== null && !keepsType(values.code, operator))) continue;
    const what = operator !== null ? `the condition on '${field}'` : action === 'Recommendation' ? `the recommendation's change of '${field}'` : `the action ${action} on '${field}'`;
    const effect = type !== '14' ? null : operator !== null ? 'breaks' : effectAsText(action, values.code);
    if (type === '14' && !effect && AS_TEXT[action]) continue; // a whole number, which an action sets as text
    if (effect && known.has(field)) found.faults.push({ effect, what, words: values.words, condition: operator !== null });
    else found.unsure.push(`${what} holds ${wordsOf(type)}, and the column ${values.words}${known.has(field) ? '' : ' by the spec'}`);
  }
  return found;
}
/** One fault in the words a maker reads, the same wherever it is said. */
function faultText({ effect, what, words, condition }, table) {
  if (effect === 'never') return `${what} sets nothing: it holds ${words}, written as text, which the platform ignores`;
  return `${condition ? `no record of ${table} could` : `records of ${table} it applies to could not`} be saved while this rule is on: ${what} holds ${words}, written as text`;
}
const DAY_BEFORE = 'Before you make it in Maker: a rule or a default value made there that sets a date without a time saves the DAY BEFORE on forms of people west of UTC, such as in the Americas. That is a fault of Dataverse, not of the rule. For people at or east of UTC it saves the right day, and a condition on a date works everywhere'; // live-measured on real forms: the script the platform makes sets midnight UTC, and the next save of an open form writes that day, also with a rule for the whole table
/**
 * Why a build leaves a NEW rule out, as { why, advice }, or null when it creates it: a value no rule can be created with, a recommendation
 * without the words of its button (live-measured: the platform refuses the create, which leaves the build with one it can neither finish
 * nor drop), or an action that would stop records from being saved. A rule that is there is never judged by this.
 */
function newRuleProblems(rule, literalOf) {
  const declared = isDeclaredRule(rule);
  const said = (unread) => ruleLiterals(rule).filter(({ node }) => literalOf(node).cannot && Boolean(literalOf(node).unread) === unread).map(({ node, what }) => `${what}: ${literalOf(node).cannot}`);
  const wrong = said(false);
  const unread = said(true);
  // An undeclared rule takes no recommendation at all.
  for (const a of declared ? listOf(rule.actions) : []) {
    if (a.type === 'Recommendation' && !(typeof a.acceptanceText === 'string' && a.acceptanceText.trim())) wrong.push(`the recommendation on '${a.field}' needs acceptanceText, the words of the button that accepts it`);
  }
  const breaking = newRuleFaults(rule, literalOf).filter((f) => f.effect === 'breaks').map((f) => faultText(f, lc(rule.entity)));
  if (!wrong.length && !breaking.length && !unread.length) return null;
  // A declared rule cannot be made in Maker instead: the build stops at one of that name.
  const byHand = declared ? '' : ', or make the rule in Maker under this name, which a build then keeps';
  const advice = [
    ...(wrong.length ? [`Correct that in the spec and build again${byHand}`] : []),
    ...(unread.length ? ['Run the build again: it creates the rule once that can be read'] : []),
    ...(breaking.length ? [`${breaking.length < listOf(rule.actions).length ? 'Take the action out of it' : 'Take the rule out of the spec'}${byHand}; once a version of this plugin can write the value, a full build creates the rule`] : []), // a rule without an action is none
  ];
  return { why: [...wrong, ...unread, ...breaking].join('; '), advice: [...advice, ...(byHand && (wrong.length || breaking.length) && ruleLiterals(rule).some(({ node }) => literalOf(node).dayBefore) ? [DAY_BEFORE] : [])].join('. ') };
}

/** What to do about a rule that is there with such faults, and is `on` or not; each way is followed to its end in the tests. */
function storedRuleAdvice(rule, faults, on = true) {
  const breaking = faults.filter((f) => f.effect === 'breaks');
  if (!breaking.length) return 'Set the column another way; the rule harms nothing as it is';
  const declared = isDeclaredRule(rule);
  // Made anew, a condition is written right; an action only once the SDK keeps its type.
  const corrected = BUNDLED_SDK.typesActionValues || breaking.every((f) => f.condition);
  const anew = `delete it in Maker${declared ? ', build once with the rule taken out of the spec, then put it back' : ''} and build again`;
  if (!on) {
    const kept = declared ? 'It harms nothing while it is off' : 'To leave it off, set its status to "Draft" in the spec';
    return corrected ? `To have it on, ${anew}: this version writes it right. ${kept}` : `${kept}. Do not switch it on`;
  }
  const off = declared
    ? `switch it off in Maker, set its status to "Draft" in the spec and build with --authorize "adopt:rule:${lc(rule.entity)}/${rule.name}"`
    : 'set its status to "Draft" in the spec and build again, which switches it off';
  return corrected ? `To correct it, ${anew}: this version writes it right. To only switch it off, ${off}` : `To switch it off, ${off}`;
}

/** What the spec alone shows of a rule's values, each a sentence after the rule's label. None of it stops a build. */
function ruleValueNotes(spec, rule) {
  const columns = declaredColumnTypes(spec, rule.entity);
  const literalOf = ruleValues(rule, columns);
  const notes = ruleLiterals(rule).filter(({ node }) => literalOf(node).note).map(({ node, what }) => `${what}: ${literalOf(node).note}${literalOf(node).byDay && !isDeclaredRule(rule) ? '. A rule that is there already keeps its value: to change it, delete the rule in Maker and build again' : ''}`);
  // A value that is missing is an error of its own.
  const left = ruleLiterals(rule).some(({ node }) => node.value === undefined || node.value === null) ? null : newRuleProblems(rule, literalOf);
  if (left) return [...notes, `${left.why}. A build does not create this rule. ${left.advice}`];
  return [...notes, ...newRuleFaults(rule, literalOf).map((f) => `${faultText(f, lc(rule.entity))}. A build creates the rule all the same`)];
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
  ruleValueNotes,
  optionsNamed,
  BUNDLED_SDK,
  newRuleFaults,
  comparableDate,
  hasTime,
  deployedColumnTypes,
  differText,
  valuesOfTree,
  valuesOfStored,
  storedRuleFaults,
  faultText,
  newRuleProblems,
  storedRuleAdvice,
};
