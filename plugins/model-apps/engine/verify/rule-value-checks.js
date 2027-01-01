'use strict';
// verify's check of a business rule's values: a value whose type is not its column's can stop every record of the table from being saved,
// and only the content of the rule shows it. The words are the build's (engine/contract/rule-settlement.js faultText).
const { declaredColumnTypes, ruleLiterals, ruleValues, newRuleFaults, storedRuleFaults, faultText, leftOutAdvice, storedRuleAdvice } = require('../contract/rule-settlement.js');

const lower = (v) => String(v == null ? '' : v).toLowerCase();

function ruleValueChecks({ spec, read, opts = {} }) {
  const columnsOf = (rule) => declaredColumnTypes(spec, rule.entity);
  const said = (rule, faults) => `${faults.map((f) => faultText(f, lower(rule.entity))).join('; ')}. ${storedRuleAdvice(rule, faults)}`;

  /** Why a build leaves this rule out, when it does: as the build that just ended says, else as the spec shows. */
  function leftOutWhy(rule) {
    const told = ((opts.environmentSkipped && opts.environmentSkipped.rulesLeftOut) || []).find((x) => x.rule === `${lower(rule.entity)}|${rule.name}`);
    if (told) return told.why;
    const faults = newRuleFaults(rule, ruleValues(rule, columnsOf(rule))).filter((f) => f.effect === 'breaks');
    return faults.length ? `${faults.map((f) => faultText(f, lower(rule.entity))).join('; ')}. ${leftOutAdvice(rule)}` : '';
  }
  // The verify command fails on a fault. The one a build ends with says it as a warning: the build neither caused it nor repairs it, and a
  // build that would end red for it could not finish for any other change either.
  function report(found, { rule, kind, name, isActive, wantActive }, { add, checks, unverified }) {
    for (const text of found.unsure) unverified.push(`${kind}:${name} (${text}: whether records of ${lower(rule.entity)} can be saved while it is on is not known; create one to see)`);
    // A rule the spec wants off is judged by its state alone: off, it harms nothing.
    if (!found.faults.length || !wantActive) return false;
    const text = `${isActive ? '' : 'switched off, so it does not run. Switched on: '}${said(rule, found.faults)}`;
    if (opts.insideBuild) checks.push({ kind, name, present: true, detail: '', warning: text });
    else add(kind, name, false, text);
    return true;
  }
  /**
   * One undeclared rule that is there, by a read of its content: one request, sent only when the spec gives the rule a value on a column that
   * is not text. Answers true when it reported the rule, so its state is not reported a second time.
   */
  async function checkRuleValues(at, out) {
    const { rule, id, kind, name } = at;
    const columns = columnsOf(rule);
    const literalOf = ruleValues(rule, columns);
    const unknown = ruleLiterals(rule).map(({ node }) => node.field).filter((field) => columns.has(lower(field)) && columns.get(lower(field)).type === null);
    if (unknown.length) out.unverified.push(`${kind}:${name} (the spec gives no type for ${[...new Set(unknown)].map((f) => `'${f}'`).join(', ')}, so whether the rule's values fit was not checked)`);
    if (!ruleLiterals(rule).some(({ node }) => columns.has(lower(node.field)) && columns.get(lower(node.field)).type && !['14', '6'].includes(literalOf(node).code))) return false;
    if (typeof read.declaredRule !== 'function') { out.unverified.push(`${kind}:${name} (this reader cannot read a business rule's content, so its values were not checked)`); return false; }
    let art;
    try {
      art = (await read.declaredRule(id)).artifact;
    } catch (error) {
      out.unverified.push(`${kind}:${name} (its content could not be read, so its values were not checked: ${String((error && error.message) || error)})`);
      return false;
    }
    return report(storedRuleFaults(art.rootCondition, columns), at, out);
  }
  /** The same of a declared rule whose content the caller has read already. */
  const checkReadValues = (at, art, out) => report(storedRuleFaults(art && art.rootCondition, columnsOf(at.rule)), at, out);
  return { leftOutWhy, checkRuleValues, checkReadValues };
}

module.exports = { ruleValueChecks };
