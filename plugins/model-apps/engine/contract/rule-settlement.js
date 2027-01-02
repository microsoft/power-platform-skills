'use strict';
// The pure App Spec contract half of scripts/host/rule-settlement.js, which re-exports these names.
// app-spec.js requires this module, so its exports are read when a rule is checked, not while the two load.
const appSpec = () => require('./app-spec.js');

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
const isLiteral = (v) => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

function isDeclaredRule(rule) {
  return !!rule && rule.reconcile === 'declared';
}

function ruleKey(rule) {
  return rule && rule.key ? String(rule.key) : `${lc(rule && rule.entity)}/${String((rule && rule.name) || '')}`;
}

/**
 * A rule as the build's record of rules it left out names it (engine/state/unavailable-rules.js), one text: its table and name, and for a declared rule its
 * managed key too, since another key - or none - is another rule that may share both.
 *   ["contoso_order","Lock closed orders"]   ["contoso_order","Lock closed orders","lock-closed"]
 */
function ruleIdentity(rule) {
  return JSON.stringify([lc(rule.entity), String(rule.name || ''), ...(isDeclaredRule(rule) ? [ruleKey(rule)] : [])]);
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
  const literal = (v, what) => { if (!isLiteral(v)) errors.push(`${label}: ${what} must be a literal string, number or boolean`); };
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

module.exports = {
  LOGICS,
  lc,
  isDeclaredRule,
  ruleKey,
  ruleIdentity,
  ruleShapeErrors,
  validateDeclaredRule,
};
