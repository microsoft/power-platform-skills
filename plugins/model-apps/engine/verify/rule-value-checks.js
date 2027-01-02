'use strict';
// verify's check of what a business rule holds.
// Its values: a value whose type is not its column's can stop every record of the table from being saved,
// and only the content of the rule shows it. The words are the build's (engine/contract/rule-settlement.js faultText), and so are the types
// it goes by: the deployed ones, never the spec's.
const { declaredColumnTypes, deployedColumnTypes, ruleLiterals, ruleValues, newRuleProblems, valuesOfTree, storedRuleFaults, faultText, storedRuleAdvice, optionsNamed } = require('../contract/rule-settlement.js');

const lower = (v) => String(v == null ? '' : v).toLowerCase();
const LEVEL_WORDS = { Required: 'required', Recommended: 'recommended', None: 'not required' };

/**
 * Where a rule that is there makes a column more or less needed than the App Spec says, as one text, '' where it does not. Only a column both have an
 * action for is compared. A build changes none of these: it leaves an undeclared rule as it is, and the SDK reads 'recommended' as required, so
 * a declared rule looks to it as it was built.
 */
function levelText(rule, levels) {
  const differ = [];
  for (const action of (rule.actions || []).filter((a) => a && a.type === 'SetBusinessRequired')) {
    const want = action.required === false ? 'None' : 'Required';
    const there = levels.filter(({ field }) => field === lower(action.field));
    if (there.length && !there.some(({ level }) => level === want)) differ.push(`it makes '${lower(action.field)}' ${LEVEL_WORDS[there[0].level]}, and the App Spec has it ${LEVEL_WORDS[want]}`);
  }
  return differ.length ? `${differ.join('; ')}. A build does not change that: set it back in the rule in Power Apps` : '';
}

/**
 * @param {object} ctx - the pass (verify-spec.js): spec, read, opts, `columnRows(table)`, the column rows the pass reads of a table anyway,
 *   and `readChoices(table)`, its one read of a table's options (null when the reader has none)
 */
function ruleValueChecks({ spec, read, opts = {}, columnRows, readChoices }) {
  // A row says its type as AttributeType (the Web API) or attributeType (the SDK); a reader that answers names alone says none.
  async function columnsOf(rule) {
    let rows = [];
    try { rows = (await columnRows(lower(rule.entity))) || []; } catch { /* the table's own check says so; no type is known here */ }
    const deployed = new Map(rows.filter((r) => r && typeof r === 'object').map((r) => [lower(r.LogicalName || r.logicalName), r.AttributeType || r.attributeType || '']));
    return deployedColumnTypes(declaredColumnTypes(spec, rule.entity), deployed);
  }
  const said = (rule, faults, on) => `${faults.map((f) => faultText(f, lower(rule.entity))).join('; ')}. ${storedRuleAdvice(rule, faults, on)}`;

  /** What the build that just ended says of a rule it left out, or left switched off; '' when it says nothing, and always on its own. */
  function toldWhy(rule) {
    const told = ((opts.environmentSkipped && opts.environmentSkipped.rulesLeftOut) || []).find((x) => x.rule === `${lower(rule.entity)}|${rule.name}`);
    return told ? `${told.off ? '' : 'left out by the build: '}${told.why}` : '';
  }
  /**
   * Why a rule that is NOT there is one no build creates, as the spec and the environment show. '' when a build would create it, so that it
   * is missing. On its own verify cannot tell a rule a build left out from one somebody deleted: it says only that a build does not create it.
   */
  async function notCreatedWhy(rule) {
    const { columns } = await columnsOf(rule);
    // A choice named by its label, by the options the environment has, as the build looks it up.
    const isLabel = ({ node }) => (columns.get(lower(node.field)) || {}).type === 'Choice' && !/^\s*[+-]?\d+\s*$/.test(String(node.value));
    const choices = readChoices && ruleLiterals(rule).some(isLabel) ? await readChoices(lower(rule.entity)) : null;
    for (const [name, { options }] of (choices && choices.attributes) || []) if (columns.has(name) && columns.get(name).type === 'Choice') columns.set(name, { type: 'Choice', ...optionsNamed(options) });
    const left = newRuleProblems(rule, ruleValues(rule, columns));
    return left ? `is not there, and this version leaves such a rule out because ${left.why}. ${left.advice}` : '';
  }
  // The verify command fails on a value that stops records from being saved while the rule is on. A rule that is off harms nothing, and a build leaves it
  // off for that very reason, so it is a warning. So is a value that only sets nothing: a build makes that rule itself, and nobody can correct it yet. In the verify a build ends with both are warnings: the build neither caused the fault nor repairs
  // it, and a build that would end red for it could not finish for any other change either.
  // `fail(why)` is the caller's: it adds the failed check under its own kind.
  function report(found, { rule, kind, name, isActive, wantActive, fail }, { checks, unverified }) {
    for (const text of found.unsure) unverified.push(`${kind}:${name} (${text}: whether records of ${lower(rule.entity)} can be saved while it is on is not known; create one to see)`);
    // A rule the spec wants off is judged by its state alone: off, it harms nothing.
    if (!found.faults.length || !wantActive) return false;
    const breaks = found.faults.some((f) => f.effect === 'breaks');
    if (!breaks && !isActive) return false; // off, which its state check says
    const text = `${isActive ? '' : 'switched off, so it does not run. Switched on: '}${said(rule, found.faults, isActive)}`;
    if (opts.insideBuild || !breaks || !isActive) checks.push({ kind, name, present: true, detail: '', warning: text });
    else fail(text);
    return true;
  }
  // Only the verify command says it, as of other settings (a build does not), and only of a rule that runs as the spec has it: its state is said first.
  function reportLevels(levels, { rule, kind, name, isActive, wantActive }, { checks }) {
    const text = opts.insideBuild || !isActive || !wantActive ? '' : levelText(rule, levels);
    if (text) checks.push({ kind, name, present: true, detail: '', warning: text });
    return Boolean(text);
  }
  /**
   * One undeclared rule that is there, by a read of its content: one request. It is made whatever the spec says of the rule now, since an
   * undeclared rule keeps what the build that made it wrote. Answers true when it reported the rule, so its state is not reported again.
   */
  async function checkRuleValues(at, out) {
    const { rule, id, kind, name } = at;
    if (!at.wantActive) return false; // off, it harms nothing; on, its state check says so
    let why = 'this reader cannot read a business rule\'s content';
    if (typeof read.ruleValues === 'function') {
      try {
        const { values, levels } = await read.ruleValues(id);
        return report(storedRuleFaults(values, await columnsOf(rule)), at, out) || reportLevels(levels, at, out);
      } catch (error) {
        why = `its content could not be read: ${String((error && error.message) || error)}`;
      }
    } else {
      const literalOf = ruleValues(rule, declaredColumnTypes(spec, rule.entity));
      if (ruleLiterals(rule).every(({ node }) => ['14', '6'].includes(literalOf(node).code))) return false; // nothing the spec says of it could be wrong
    }
    out.unverified.push(`${kind}:${name} (${why}, so its values were not checked)`);
    return false;
  }
  /** The same of a declared rule whose content the caller has read already. */
  const checkReadValues = async (at, art, out) => report(storedRuleFaults(valuesOfTree(art && art.rootCondition), await columnsOf(at.rule)), at, out);
  /**
   * The levels of a declared rule that is what its last build proved. That proof goes by the SDK's reading, which tells 'not required' and not
   * 'recommended', so only an action that requires a column is asked about, in one request more.
   */
  async function checkReadLevels(id, at, out) {
    if (opts.insideBuild || !at.isActive || !at.wantActive || !(at.rule.actions || []).some((a) => a && a.type === 'SetBusinessRequired' && a.required === true)) return false;
    try {
      return reportLevels((await read.ruleValues(id)).levels, at, out);
    } catch (error) {
      out.unverified.push(`${at.kind}:${at.name} (whether it still requires its columns could not be read: ${String((error && error.message) || error)})`);
      return false;
    }
  }
  return { toldWhy, notCreatedWhy, checkRuleValues, checkReadValues, checkReadLevels };
}

module.exports = { ruleValueChecks };
