'use strict';
// What the environment says about the values of business rules (engine/contract/rule-settlement.js): the types of the columns they are
// for, the numbers of the options they name, and the values a rule that is there holds. Raw reads; nothing is written, and the build's
// workspace, which may hold a maker's own edit of a rule, is not touched.
const { declaredColumnTypes, deployedColumnTypes, differText, ruleLiterals, literalFor, hasTime, ruleValues, optionsNamed, valuesOfStored, storedRuleFaults } = require('../../contract/rule-settlement.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { keyTypesOf, goesOn, runEnded } = require('../tables/unkeyed-sample-rows.js');
const { optionCastUrl, parseOptions } = require('../tables/filter-labels.js');
const { readExistingDateBehaviors } = require('../tables/date-behavior.js');
const { serviceFailure } = require('../../transport/retry-policy.js');

const lower = (v) => String(v == null ? '' : v).toLowerCase();
const whyOf = ({ thrown, status, why }) => why || (thrown && thrown.message) || `HTTP ${status}`;

// What a rule that is there does to how much a column is needed, as [{ field, level }], level 'Required', 'Recommended' or 'None': the steps of its first
// branch alone, which is where the actions of a spec go. Read from the raw content, because the SDK reads this step as `required`, true for everything
// but '0', so a recommended column looks required to it. E.g., beside the steps valuesOfStored reads:
//   { "__class": "SetFieldRequiredLevelStep:#Microsoft.Crm.Workflow.ObjectModel", "controlId": "new_price", "requiredLevel": "2", ... }
// A level with another code is left out: nothing is known of it.
const LEVEL_CODES = { 0: 'None', 1: 'Required', 2: 'Recommended' };
function levelsOfStored(wfomJson) {
  const stepsOf = (node) => (node && node.steps && Array.isArray(node.steps.list) ? node.steps.list : []);
  const isA = (node, name) => String((node && node.__class) || '').startsWith(`${name}:`);
  const condition = stepsOf(JSON.parse(wfomJson)).find((step) => isA(step, 'ConditionStep'));
  return stepsOf(stepsOf(condition).find((step) => isA(step, 'ConditionBranchStep')))
    .filter((step) => isA(step, 'SetFieldRequiredLevelStep') && LEVEL_CODES[step.requiredLevel])
    .map((step) => ({ field: lower(step.controlId), level: LEVEL_CODES[step.requiredLevel] }));
}

/** What a rule that is there holds, { values (valuesOfStored), levels (levelsOfStored) }, by one request. Throws when it cannot be read. */
async function readStoredRule(client, id) {
  const res = await client.get(`/workflows(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`);
  if (!res || res.status !== 200 || !res.body || typeof res.body.WfomJson !== 'string') throw serviceFailure(`HTTP ${res && res.status}`, { status: res && res.status, answered: res && res.body && res.body.error });
  return { values: valuesOfStored(res.body.WfomJson), levels: levelsOfStored(res.body.WfomJson) };
}

/**
 * For one build, { valuesOf, judge }.
 *   valuesOf(rule)          the literals of a rule that is about to be created, as a compiler takes them (ruleValues)
 *   judge(table, stored)    what is wrong with the values of a rule that is there (storedRuleFaults)
 * Both go by the DEPLOYED types: a build keeps a column that is there with another type than the spec's. One request for a table, naming
 * every column its rules give a value for, when the first of them is created or judged; none for a table this run made, whose columns are
 * the spec's. A type that could not be read proves nothing, whatever the spec says of it: a new rule with a value for that column is left out, and one that is off is not switched on.
 * @param {{spec: object, client: object, warn?: Function, madeThisRun?: (table: string) => boolean, readFresh?: Function}} host
 */
function createRuleTyper({ spec, client, warn = () => {}, madeThisRun = () => false, readFresh = (table, read) => read() }) {
  const types = new Map();
  const choices = new Map();
  const dateKinds = new Map();
  const said = new Set();
  const sayOnce = (text) => { if (!said.has(text)) { said.add(text); warn(text); } };

  async function deployedOf(table, names) {
    const declared = declaredColumnTypes(spec, table);
    if (madeThisRun(table)) return { columns: declared, known: new Set(declared.keys()), differ: [], why: null };
    if (!types.has(table)) types.set(table, { deployed: new Map(), why: null });
    const at = types.get(table);
    const ask = [...new Set(names)].filter((name) => name && !at.deployed.has(name));
    if (ask.length) {
      const answer = await keyTypesOf(client, table, ask, null);
      const unread = !answer || answer.unread;
      for (const name of ask) at.deployed.set(name, (!unread && answer[name]) || '');
      if (unread) at.why = whyOf((answer && answer.unread) || { why: 'no answer' });
    }
    return { ...deployedColumnTypes(declared, at.deployed), why: at.why };
  }

  // The options of a table's choice columns as the environment has them, one request for the table, and only when a rule that is created names
  // one by its label, or by a quoted number the spec lists no option for, which may be a label. The spec's own numbering is not enough: a build leaves the options of a column or a shared choice that is there as they
  // are, so an option added or moved since has another number there. Only a column of a table this very run made has the spec's numbers.
  // An answer that is not whole answers nothing: a label is unique only among ALL the options.
  //   { "value": [ { "LogicalName": "new_status", "OptionSet": { "Options": [ { "Value": 1, "Label": {...} } ], "Options@odata.nextLink": "..." } } ] }
  async function readOptions(table) {
    const res = await client.get(optionCastUrl(table, 'Picklist'));
    if (!res || res.status !== 200) throw serviceFailure(`HTTP ${res && res.status}`, { status: res && res.status, answered: res && res.body && res.body.error });
    const rows = res.body && res.body.value;
    const counted = (holder, key, list) => holder[key] === undefined || holder[key] === list.length;
    const labelled = (o) => parseOptions([o])[0].labels.some((l) => typeof l === 'string' && l.trim());
    const whole = Array.isArray(rows) && !goesOn(res.body) && counted(res.body, '@odata.count', rows) && new Set(rows.map((r) => lower(r && r.LogicalName))).size === rows.length
      && rows.every(({ OptionSet: set } = {}) => set && !goesOn(set) && !Object.keys(set).some((k) => /^Options@odata\.nextLink$/i.test(k)) && Array.isArray(set.Options) && counted(set, 'Options@odata.count', set.Options)
        && set.Options.every((o) => o && Number.isInteger(o.Value) && labelled(o)) && new Set(set.Options.map((o) => o.Value)).size === set.Options.length);
    if (!whole) throw serviceFailure('the answer was not a whole list of options');
    return new Map(rows.map((row) => [lower(row.LogicalName), optionsNamed(parseOptions(row.OptionSet.Options))]));
  }
  async function optionsOf(table) {
    if (choices.has(table)) return choices.get(table);
    try {
      const columns = await readFresh(table, () => readOptions(table));
      choices.set(table, { columns });
      return { columns };
    } catch (thrown) {
      if (runEnded(thrown)) throw thrown;
      return { why: whyOf({ thrown }) }; // not kept: the next rule asks again
    }
  }

  // Which date columns hold the day alone, one request for the table, and only when a condition of a rule that is created gives one a time: the type is
  // the same for all of them. What the spec says counts only for a table this run made.
  async function withDateKinds(rule, table, columns, known) {
    const names = ruleLiterals(rule).filter(({ node, operator }) => operator !== null && hasTime(node)).map(({ node }) => lower(node.field)).filter((name) => known.has(name) && (columns.get(name) || {}).type === 'DateTime');
    if (!names.length || madeThisRun(table)) return;
    // The reader turns whatever a read throws into a reason; the end of the run itself is none.
    let ended = null;
    const reader = { get: async (...args) => { try { return await client.get(...args); } catch (thrown) { if (runEnded(thrown)) ended = thrown; throw thrown; } } };
    if (!dateKinds.has(table)) dateKinds.set(table, await readExistingDateBehaviors({ dataverse: reader }, table));
    if (ended) throw ended;
    const { columns: kinds, reason } = dateKinds.get(table);
    if (!kinds) dateKinds.delete(table); // not kept: the next rule asks again
    for (const name of names) {
      const read = kinds && kinds.has(name);
      columns.set(name, { ...columns.get(name), dateOnly: read ? kinds.get(name).behavior === 'DateOnly' : undefined, ...(read ? {} : { unread: reason || 'the environment does not say which kind of date it holds' }) });
    }
  }

  async function valuesOf(rule) {
    const table = lower(rule.entity);
    const names = (spec.businessRules || []).filter((r) => r && lower(r.entity) === table).flatMap(ruleLiterals).map(({ node }) => lower(node.field));
    const declared = declaredColumnTypes(spec, table);
    const { columns, known, differ, why } = await deployedOf(table, names);
    for (const d of differ) sayOnce(differText(table, d));
    const isLive = (column, name) => known.has(name) && column && column.type === 'Choice' && !(column.own && madeThisRun(table));
    const unlisted = ({ value }, { numbers }) => typeof value === 'string' && !(numbers && numbers.includes(Number(value))); // "5" may be a label; a bare 5 is a number
    const named = ruleLiterals(rule).filter(({ node, operator }) => {
      const column = columns.get(lower(node.field));
      return isLive(column, lower(node.field)) && (unlisted(node, column) || literalFor(node, { type: 'Choice' }, operator).cannot); // with no options to look in, a label is the one problem
    });
    const live = named.length ? await optionsOf(table) : null;
    const seen = new Map(columns);
    await withDateKinds(rule, table, seen, known);
    for (const { node } of ruleLiterals(rule)) if (!known.has(lower(node.field))) seen.set(lower(node.field), { type: null, ...columns.get(lower(node.field)), unread: why || 'the environment does not name its type' });
    for (const { node } of named) {
      const column = lower(node.field);
      seen.set(column, { type: 'Choice', ...(live.columns && live.columns.get(column)), unreadable: live.why || 'the environment does not show its options' });
    }
    // What the spec alone shows was said by the spec check; only what the environment adds is said here.
    for (const { node, what, operator } of ruleLiterals(rule)) {
      const by = (map) => literalFor(node, map.get(lower(node.field)), operator);
      const [{ note, byDay }, before] = [by(seen), by(declared)];
      if (note && note !== before.note && !(byDay && before.byDay)) sayOnce(`business rule "${rule.name}" on ${table}: ${what}: ${note}`);
    }
    return ruleValues(rule, seen);
  }
  const judge = async (table, stored) => storedRuleFaults(stored, await deployedOf(table, stored.map((v) => v.field)));
  return { valuesOf, judge };
}

module.exports = { createRuleTyper, readStoredRule };
