'use strict';
// The values of a business rule, each typed by its column (engine/contract/rule-settlement.js), for the build that is about to
// create the rule. The spec knows the type of every column it declares, so an ordinary build reads nothing here.
const { declaredColumnTypes, ruleLiterals, literalFor, ruleValues } = require('../../contract/rule-settlement.js');
const { keyTypesOf } = require('../tables/unkeyed-sample-rows.js');

// Dataverse's name of a column type where the spec has another. The rest are the same word (Integer, Memo), or one the spec has none for
// (State, Lookup): the value types do not know those, and the note names them.
const SPEC_TYPE = { String: 'Text', Picklist: 'Choice' };
const lower = (v) => String(v == null ? '' : v).toLowerCase();
const whyOf = ({ thrown, status, why }) => why || (thrown && thrown.message) || `HTTP ${status}`;

/**
 * `valuesOf(rule)` for one build: its literals as a compiler takes them (ruleValues). A column the spec lists without a type (on a table that is already there) is read from the environment:
 * one request for the table, the first time a rule on it is created, naming every such column its rules give a value for. A read that
 * fails leaves the values as they were always sent, with a warning - the rule is then no worse than before this was known.
 * @param {{spec: object, client: object, warn?: Function}} host - `client` is the build's Dataverse requests
 */
function createRuleTyper({ spec, client, warn = () => {} }) {
  const tables = new Map();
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
    return ruleValues(rule, columns);
  };
}

module.exports = { createRuleTyper };
