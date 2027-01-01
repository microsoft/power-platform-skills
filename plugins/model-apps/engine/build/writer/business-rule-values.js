'use strict';
// What the business-rules phase does about a rule whose values this version cannot write right (engine/contract/rule-settlement.js
// newRuleFaults): a new one that would stop records of its table from being saved is left out and named, and one that is there is
// left as it is, with what to do. Nothing here writes.
const { declaredColumnTypes, ruleLiterals, ruleValues, newRuleFaults, faultText, leftOutAdvice, storedRuleAdvice } = require('../../contract/rule-settlement.js');
const { createRuleTyper, storedFaultsOf } = require('../../features/process-flows/rule-column-types.js');
const { businessRuleFilter } = require('../../features/process-flows/business-rule-filter.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { familiesOf } = require('../../support/sdk-families.js');

const lower = (v) => String(v == null ? '' : v).toLowerCase();
const said = (faults, table) => faults.map((f) => faultText(f, table)).join('; ');

// `readFresh(table, read)`: the build's read of a table it may have made moments ago. `createdTables`: the tables this run made.
function createRuleValueSteps({ spec, provision, warn = () => {}, result, runner, readFresh, createdTables }) {
  const valuesOf = createRuleTyper({ spec, client: requestClientOf(provision), warn, madeThisRun: (table) => createdTables.has(table) });
  const labelOf = (rule) => `business rule "${rule.name}" on ${lower(rule.entity)}`;

  /** Leave a rule out that is not there yet: true when it was. The reason goes to the step, the result and the end of the build. */
  function leaveOut(rule, literalOf) {
    const faults = newRuleFaults(rule, literalOf).filter((f) => f.effect === 'breaks');
    if (!faults.length) return false;
    const why = `${said(faults, lower(rule.entity))}. ${leftOutAdvice(rule)}`;
    (result.skipped.rulesLeftOut = result.skipped.rulesLeftOut || []).push({ rule: `${lower(rule.entity)}|${rule.name}`, why });
    runner.skip('business-rules', `${labelOf(rule)} (left out \u2014 ${said(faults, lower(rule.entity))})`);
    return true;
  }
  /** The same for a declared rule: only when nothing of it is bound or may have been sent, and no rule of its name is there. */
  async function leaveOutDeclared(rule, { committed, pending, effects }) {
    if (committed || (pending && (effects || []).some((e) => e && e.attemptToken === pending.token && e.state !== 'definitely-unsent'))) return false;
    const literalOf = await valuesOf(rule);
    if (!newRuleFaults(rule, literalOf).some((f) => f.effect === 'breaks')) return false;
    const there = await readFresh(lower(rule.entity), () => familiesOf(provision).records.queryRecords('workflow', { select: ['workflowid'], filter: businessRuleFilter(rule.name, lower(rule.entity)), paginate: true }));
    return Array.isArray(there) && !there.length && leaveOut(rule, literalOf);
  }
  /**
   * A rule that is there. `running`: it is on, and is read only when the spec gives it a value that every version so far wrote as text. Not
   * running: it is about to be switched on, and is read when it holds any value that could have the wrong type - so that a rule a maker
   * switched off because nothing could be saved is not switched on again. Answers why it must stay off, or ''.
   */
  async function checkStored(rule, id, { running }) {
    const table = lower(rule.entity);
    const columns = declaredColumnTypes(spec, table);
    const literalOf = ruleValues(rule, columns);
    const suspect = running ? newRuleFaults(rule, literalOf).length > 0
      : ruleLiterals(rule).some(({ node }) => columns.has(lower(node.field)) && !['14', '6'].includes(literalOf(node).code));
    if (!suspect) return '';
    const faults = await storedFaultsOf(provision, id, columns);
    if (!faults) {
      if (running) return '';
      warn(`${labelOf(rule)} is switched off, and its content could not be read, so it stays off: run the build again to switch it on`);
      return 'its content could not be read';
    }
    const breaking = faults.filter((f) => f.effect === 'breaks');
    if (!faults.length || (!running && !breaking.length)) return '';
    warn(`${labelOf(rule)}${running ? '' : ' is switched off and stays off'}: ${said(faults, table)}. ${storedRuleAdvice(rule, faults)}`);
    return running ? '' : said(breaking, table);
  }
  return { valuesOf, leaveOut, leaveOutDeclared, checkStored };
}

module.exports = { createRuleValueSteps };
