'use strict';
// The values of a business rule, each typed by its column (engine/contract/rule-settlement.js), for the build that is about to
// create the rule. The spec knows the type of every column it declares, so an ordinary build reads nothing here.
const { declaredColumnTypes, ruleLiterals, literalFor, ruleValues, optionsNamed, storedRuleFaults } = require('../../contract/rule-settlement.js');
const { keyTypesOf, goesOn, runEnded } = require('../tables/unkeyed-sample-rows.js');
const { optionCastUrl, parseOptions } = require('../tables/filter-labels.js');
const { readLiveRule } = require('./declared-rule-io.js');

// Dataverse's name of a column type where the spec has another. The rest are the same word (Integer, Memo), or one the spec has none for
// (State, Lookup): the value types do not know those, and the note names them.
const SPEC_TYPE = { String: 'Text', Picklist: 'Choice' };
const lower = (v) => String(v == null ? '' : v).toLowerCase();
const whyOf = ({ thrown, status, why }) => why || (thrown && thrown.message) || `HTTP ${status}`;

/**
 * `valuesOf(rule)` for one build: its literals as a compiler takes them (ruleValues). A column the spec lists without a type (on a table that is already there) is read from the environment:
 * one request for the table, the first time a rule on it is created, naming every such column its rules give a value for. A read that
 * fails leaves the values as they were always sent, with a warning - the rule is then no worse than before this was known.
 * @param {{spec: object, client: object, warn?: Function, madeThisRun?: (table: string) => boolean}} host - `client` is the build's Dataverse requests
 */
function createRuleTyper({ spec, client, warn = () => {}, madeThisRun = () => false }) {
  const tables = new Map();
  const choices = new Map();
  // The options of a table's choice columns as the environment has them, one request for the table, and only when a rule that is created names
  // one by its label. The spec's own numbering is not enough: a build leaves the options of a column or a shared choice that is there as they
  // are, so an option added or moved since has another number there. Only a column of a table this very run made has the spec's numbers.
  async function optionsOf(table) {
    let res;
    try { res = await client.get(optionCastUrl(table, 'Picklist')); } catch (thrown) { if (runEnded(thrown)) throw thrown; return { why: whyOf({ thrown }) }; }
    if (!res || res.status !== 200 || !res.body || !Array.isArray(res.body.value) || goesOn(res.body)) return { why: `HTTP ${res && res.status}` };
    return { columns: new Map(res.body.value.map((row) => [lower(row && row.LogicalName), optionsNamed(parseOptions(row && row.OptionSet && row.OptionSet.Options))])) };
  }
  async function columnsOf(table) {
    const columns = declaredColumnTypes(spec, table);
    const used = (spec.businessRules || []).filter((r) => r && lower(r.entity) === table).flatMap(ruleLiterals).map(({ node }) => lower(node.field));
    const ask = [...new Set(used)].filter((name) => columns.has(name) && columns.get(name).type === null);
    if (!ask.length) return { columns, read: new Set() };
    const answer = await keyTypesOf(client, table, ask, null);
    const unread = !answer || answer.unread;
    for (const name of ask) {
      const type = unread ? null : answer[name];
      columns.set(name, { type: type ? SPEC_TYPE[type] || type : null });
      if (!type) warn(`business rules on ${table}: the type of column '${name}' ${unread ? `could not be read (${whyOf(answer && answer.unread ? answer.unread : { why: 'no answer' })})` : 'is not known to the environment'}, so the values of its rules are sent as the spec writes them. Give the column its type in the spec: while a value does not fit its column, no record of the table can be saved`);
    }
    return { columns, read: new Set(ask) };
  }
  return async function valuesOf(rule) {
    const table = lower(rule.entity);
    if (!tables.has(table)) tables.set(table, await columnsOf(table));
    const { columns, read } = tables.get(table);
    // What the spec alone shows was said by the spec check; only what the read added is said here.
    for (const { node, what, operator } of ruleLiterals(rule)) {
      const { note } = read.has(lower(node.field)) ? literalFor(node, columns.get(lower(node.field)), operator) : {};
      if (note) warn(`business rule "${rule.name}" on ${table}: ${what}: ${note}`);
    }
    const isLive = (column) => column && column.type === 'Choice' && !(column.own && madeThisRun(table));
    const named = ruleLiterals(rule).filter(({ node, operator }) => isLive(columns.get(lower(node.field))) && literalFor(node, { type: 'Choice' }, operator).problem); // with no options to look in, a label is the one problem
    if (named.length && !choices.has(table)) choices.set(table, await optionsOf(table));
    const live = named.length ? choices.get(table) : null;
    const seen = new Map(columns);
    for (const { node } of named) {
      const column = lower(node.field);
      seen.set(column, { type: 'Choice', named: live.columns && live.columns.get(column), unreadable: live.why || 'the environment does not show its options' });
    }
    return ruleValues(rule, seen);
  };
}

/**
 * What is wrong with the values of a rule that is there, read by its id (storedRuleFaults), or null when it could not be read. `columns` as
 * declaredColumnTypes gives them.
 */
async function storedFaultsOf(sdk, id, columns) {
  try {
    const art = await readLiveRule(sdk, id);
    return art ? storedRuleFaults(art.rootCondition, columns).faults : null;
  } catch (err) {
    if (runEnded(err)) throw err;
    return null;
  }
}
module.exports = { createRuleTyper, storedFaultsOf };
