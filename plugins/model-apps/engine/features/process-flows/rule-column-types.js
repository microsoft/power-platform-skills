'use strict';
// What the environment says about the values of business rules (engine/contract/rule-settlement.js): the types of the columns they are
// for, the numbers of the options they name, and the values a rule that is there holds. Raw reads; nothing is written, and the build's
// workspace, which may hold a maker's own edit of a rule, is not touched.
const { declaredColumnTypes, deployedColumnTypes, differText, ruleLiterals, literalFor, ruleValues, optionsNamed, valuesOfStored, storedRuleFaults } = require('../../contract/rule-settlement.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { keyTypesOf, goesOn, runEnded } = require('../tables/unkeyed-sample-rows.js');
const { optionCastUrl, parseOptions } = require('../tables/filter-labels.js');
const { serviceFailure } = require('../../transport/retry-policy.js');

const lower = (v) => String(v == null ? '' : v).toLowerCase();
const whyOf = ({ thrown, status, why }) => why || (thrown && thrown.message) || `HTTP ${status}`;
const quoted = (names) => names.map((n) => `'${n}'`).join(', ');

/** The values a rule that is there holds (valuesOfStored), by one request. Throws when they cannot be read. */
async function readStoredValues(client, id) {
  const res = await client.get(`/workflows(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`);
  if (!res || res.status !== 200 || !res.body || typeof res.body.WfomJson !== 'string') throw serviceFailure(`HTTP ${res && res.status}`, { status: res && res.status, answered: res && res.body && res.body.error });
  return valuesOfStored(res.body.WfomJson);
}

/**
 * For one build, { valuesOf, judge }.
 *   valuesOf(rule)          the literals of a rule that is about to be created, as a compiler takes them (ruleValues)
 *   judge(table, stored)    what is wrong with the values of a rule that is there (storedRuleFaults)
 * Both go by the DEPLOYED types: a build keeps a column that is there with another type than the spec's. One request for a table, naming
 * every column its rules give a value for, when the first of them is created or judged; none for a table this run made, whose columns are
 * the spec's. A type that could not be read is the spec's for a rule that is created, with a warning, and proves nothing of one that is there.
 * @param {{spec: object, client: object, warn?: Function, madeThisRun?: (table: string) => boolean, readFresh?: Function}} host
 */
function createRuleTyper({ spec, client, warn = () => {}, madeThisRun = () => false, readFresh = (table, read) => read() }) {
  const types = new Map();
  const choices = new Map();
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
  // one by its label. The spec's own numbering is not enough: a build leaves the options of a column or a shared choice that is there as they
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

  async function valuesOf(rule) {
    const table = lower(rule.entity);
    const names = (spec.businessRules || []).filter((r) => r && lower(r.entity) === table).flatMap(ruleLiterals).map(({ node }) => lower(node.field));
    const declared = declaredColumnTypes(spec, table);
    const { columns, known, differ, why } = await deployedOf(table, names);
    const unread = [...new Set(names)].filter((name) => columns.has(name) && !known.has(name));
    if (unread.length) sayOnce(`business rules on ${table}: the type of column ${quoted(unread)} could not be read${why ? ` (${why})` : ''}, so the values of its rules are written for the type the spec gives, or as the spec writes them where it gives none. While a value does not fit its column, no record of the table can be saved`);
    for (const d of differ) sayOnce(differText(table, d));
    // What the spec alone shows was said by the spec check; only what the environment adds is said here.
    for (const { node, what, operator } of ruleLiterals(rule)) {
      const name = lower(node.field);
      const { note } = columns.get(name) !== declared.get(name) ? literalFor(node, columns.get(name), operator) : {};
      if (note) sayOnce(`business rule "${rule.name}" on ${table}: ${what}: ${note}`);
    }
    const isLive = (column) => column && column.type === 'Choice' && !(column.own && madeThisRun(table));
    const named = ruleLiterals(rule).filter(({ node, operator }) => isLive(columns.get(lower(node.field))) && literalFor(node, { type: 'Choice' }, operator).cannot); // with no options to look in, a label is the one problem
    const live = named.length ? await optionsOf(table) : null;
    const seen = new Map(columns);
    for (const { node } of named) {
      const column = lower(node.field);
      seen.set(column, { type: 'Choice', ...(live.columns && live.columns.get(column)), unreadable: live.why || 'the environment does not show its options' });
    }
    return ruleValues(rule, seen);
  }
  const judge = async (table, stored) => storedRuleFaults(stored, await deployedOf(table, stored.map((v) => v.field)));
  return { valuesOf, judge };
}

module.exports = { createRuleTyper, readStoredValues };
