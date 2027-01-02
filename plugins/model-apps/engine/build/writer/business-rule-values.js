'use strict';
// What the business-rules phase does about a rule it cannot write right (engine/contract/rule-settlement.js newRuleProblems): a new one is
// left out and named, and the build goes on; one that is there is left as it is, with what to do. Nothing here writes.
const { declaredColumnTypes, ruleValues, newRuleFaults, faultText, newRuleProblems, storedRuleAdvice, valuesOfTree } = require('../../contract/rule-settlement.js');
const { createRuleTyper, readStoredValues } = require('../../features/process-flows/rule-column-types.js');
const { runEnded } = require('../../features/tables/unkeyed-sample-rows.js');
const { businessRuleFilter } = require('../../features/process-flows/business-rule-filter.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { retireGoneWorkflow } = require('./workflow-row-gone.js');

const UNREAD_TYPES = 'what its columns hold in the environment could not be read';
const lower = (v) => String(v == null ? '' : v).toLowerCase();

// `readFresh(table, read)`: the build's read of a table it may have made moments ago. `createdTables`: the tables this run made.
function createRuleValueSteps({ spec, provision, env, warn = () => {}, result, runner, readFresh, createdTables }) {
  const client = requestClientOf(provision);
  const { valuesOf, judge } = createRuleTyper({ spec, client, warn, madeThisRun: (table) => createdTables.has(table), readFresh });
  const labelOf = (rule) => `business rule "${rule.name}" on ${lower(rule.entity)}`;
  const said = (rule, faults) => faults.map((f) => faultText(f, lower(rule.entity))).join('; ');
  const breaking = (faults) => faults.filter((f) => f.effect === 'breaks');
  // `off`: it is there, and stays switched off.
  const leftOut = (rule, why, off) => { (result.skipped.rulesLeftOut = result.skipped.rulesLeftOut || []).push({ rule: `${lower(rule.entity)}|${rule.name}`, why, ...(off ? { off: true } : {}) }); };

  // No proof, no switching on: said, and recorded so that the verify this build ends with does not call it wrong. Answers why.
  function staysOff(rule, why, advice) {
    leftOut(rule, `it is there, switched off, and stays off: ${why}. ${advice}`, true);
    warn(`${labelOf(rule)} is switched off and stays off: ${why}. ${advice}`);
    return why;
  }
  // Why a rule that is off may not be switched on: values known to stop records, or values nobody could check.
  function judgedOff(rule, { faults, unread }, unreadWhy) {
    if (breaking(faults).length) return staysOff(rule, said(rule, breaking(faults)), storedRuleAdvice(rule, breaking(faults), false));
    return unread ? staysOff(rule, unreadWhy, 'Run the build again to switch it on. Before you do that in Maker, check that each value of the rule fits the type of its column') : '';
  }

  /** Leave a rule out that is not there yet: true when it was. The reason goes to the step, the result and the end of the build. */
  function leaveOut(rule, literalOf) {
    const left = newRuleProblems(rule, literalOf);
    if (!left) return false;
    leftOut(rule, `${left.why}. ${left.advice}`);
    runner.skip('business-rules', `${labelOf(rule)} (left out \u2014 ${left.why})`);
    return true;
  }
  /** The same for a declared rule: only when nothing of it is bound or may have been sent, and no rule of its name is there. */
  async function leaveOutDeclared(rule, { committed, pending, effects }) {
    if (committed || (pending && (effects || []).some((e) => e && e.attemptToken === pending.token && e.state !== 'definitely-unsent'))) return false;
    const literalOf = await valuesOf(rule);
    if (!newRuleProblems(rule, literalOf)) return false;
    const there = await readFresh(lower(rule.entity), () => familiesOf(provision).records.queryRecords('workflow', { select: ['workflowid'], filter: businessRuleFilter(rule.name, lower(rule.entity)), paginate: true }));
    return Array.isArray(there) && !there.length && leaveOut(rule, literalOf);
  }
  /**
   * A declared rule whose recorded create has values of another type than this version would send, and was never carried out: the store lets go
   * of it, when a fresh read shows no row of its id, so that it is planned anew. Answers '', or why it is left out instead: nothing was sent.
   */
  async function planAnew(rule, pending, store) {
    const left = newRuleProblems(rule, await valuesOf(rule));
    const { kept } = left ? {} : await retireGoneWorkflow({ store, provision, env, family: 'rule', key: pending.key, generation: null, rootId: pending.root.id.toLowerCase(), attemptToken: pending.token });
    if (!left && !kept) return '';
    const why = left ? left.why : `an earlier build prepared it with values of another type than its columns hold, and that could not be taken back (${kept})`;
    leftOut(rule, `${why}. ${left ? left.advice : 'Run the build again. If it says the same then, give the rule another "key" in the spec'}`);
    return why;
  }
  /**
   * A rule that is there. `running`: it is on, and is looked at only when the spec gives it a value that every version so far wrote as
   * text. Not running: it is about to be switched on, and is always looked at, whatever the spec says of it now - so that a rule a maker
   * switched off because nothing could be saved is not switched on again. `root`: its condition tree, when the caller has read it. Answers
   * why it must stay off, or ''.
   */
  async function checkStored(rule, id, { running, root }) {
    if (running && !newRuleFaults(rule, ruleValues(rule, declaredColumnTypes(spec, rule.entity))).length) return '';
    let stored = root && valuesOfTree(root);
    if (!stored) {
      try { stored = await readStoredValues(client, id); } catch (err) { if (runEnded(err)) throw err; }
    }
    const found = stored ? await judge(lower(rule.entity), stored) : { faults: [], unread: true };
    if (!running) return judgedOff(rule, found, stored ? UNREAD_TYPES : 'its content could not be read');
    if (found.faults.length) warn(`${labelOf(rule)}: ${said(rule, found.faults)}. ${storedRuleAdvice(rule, found.faults)}`);
    return '';
  }
  /**
   * Whether a declared rule a build created as a Draft must stay one: '' when it may be switched on. An earlier version typed its values by the
   * declaration alone, and its create is finished only as it was recorded. `root`: the rule's condition tree as read.
   */
  async function keepOff(rule, root) {
    return judgedOff(rule, await judge(lower(rule.entity), valuesOfTree(root)), UNREAD_TYPES);
  }
  return { valuesOf, leaveOut, leaveOutDeclared, planAnew, checkStored, keepOff };
}

module.exports = { createRuleValueSteps };
