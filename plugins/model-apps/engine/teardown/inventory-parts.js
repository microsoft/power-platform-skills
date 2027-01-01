'use strict';
// What is inside a table that a teardown preview would remove (inventory.js): its keys, N:N relationships, columns and business rules, and whether what was
// read of them is whole and agrees with itself. Pure.

const { concreteVersion } = require('../contract/row-version.js');
const { low, byText } = require('./inventory-records.js');

const RULE = 2; // workflow.category of a business rule
// What an effect's version is when an effect before it changes the row (live-verified for a rule, its activated copy and a flow): the one read at
// approval is refused then, so the removal reads the row again after its own change, and nothing else may have changed it.
const AS_LEFT = 'as-left';
const isLinkOf = (logical) => (row) => [row.Entity1LogicalName, row.Entity2LogicalName].map(low).includes(logical);

/**
 * The keys and N:N relationships of a table: { why } when they were not read, or `contradicts` itself - it is another table's answer, names a relationship
 * of other tables, or lacks one that the list of the spec's relationships has.
 */
function insideOf(facts, logical) {
  const read = facts.inside.get(logical);
  if (!read || !read.row) return { why: (read && read.why) || 'partial' };
  const { LogicalName, Keys, ManyToManyRelationships } = read.row;
  const links = ManyToManyRelationships.map((one) => ({ id: low(one.MetadataId), table: low(one.IntersectEntityName), managed: one.IsManaged, other: [one.Entity1LogicalName, one.Entity2LogicalName].map(low).find((end) => end !== logical) || logical }));
  const listed = facts.relationships ? facts.relationships.rows.filter(isLinkOf(logical)).map((row) => low(row.MetadataId)) : [];
  const whole = low(LogicalName) === logical && ManyToManyRelationships.every(isLinkOf(logical)) && new Set(links.map((one) => one.id)).size === links.length && listed.every((id) => links.some((one) => one.id === id));
  return whole ? { keys: Keys, links, managed: [...Keys, ...ManyToManyRelationships].some((one) => one.IsManaged) } : { why: 'partial', contradicts: true };
}

/** The link table of an N:N by its name: { id }, or { why, contradicts? } as insideOf: a relationship named it, so a list without it is not whole. */
function linkTableOf(read, logical) {
  const hits = [...read.byId].filter(([, row]) => low(row.LogicalName) === logical);
  if (hits.length === 1 && hits[0][1].IsIntersect) return { id: hits[0][0] };
  return read.complete ? { why: 'partial', contradicts: true } : { why: read.why };
}

/**
 * The columns of a table: { ids, others, managed }, `others` those the spec does not name, or { why, contradicts? } as insideOf. Every table has the column
 * of its id, and that of each lookup a relationship put on it. A column the platform keeps for another one (the name of a lookup or choice, the id of an
 * image, the base value of an amount) is not named.
 *   { "LogicalName": "contoso_ownername", "AttributeOf": "contoso_owner", "IsCustomAttribute": true, ... }
 */
function columnsOf(spec, facts, logical) {
  const read = facts.columns.get(logical);
  if (!read || !read.complete) return { why: (read && read.why) || 'partial' };
  const byName = new Map(read.rows.map((row) => [low(row.LogicalName), row]));
  const lookups = (facts.relationships ? facts.relationships.rows : []).filter((row) => low(row.ReferencingEntity) === logical).map((row) => low(row.ReferencingAttribute));
  const ids = new Set(read.rows.map((row) => low(row.MetadataId)));
  if (byName.size !== read.rows.length || ids.size !== read.rows.length || !read.rows.some((row) => row.IsPrimaryId) || !lookups.every((name) => byName.has(name))) return { why: 'partial', contradicts: true };
  const entity = spec.entities.find((one) => low(one.schemaName) === logical);
  const own = new Set([entity.primaryAttribute, ...(entity.columns || [])].filter(Boolean).map((column) => low(column.schemaName)).concat(lookups));
  const isMoney = (name) => byName.has(name) && byName.get(name).AttributeType === 'Money';
  const servesOwn = (name) => (name.endsWith('_base') && own.has(name.slice(0, -5)) && isMoney(name) && isMoney(name.slice(0, -5))) || read.rows.some((row) => low(row.AttributeOf) === name && own.has(low(row.LogicalName)));
  const others = read.rows.filter((row) => row.IsCustomAttribute && !row.IsPrimaryId && !row.AttributeOf && !own.has(low(row.LogicalName)) && !servesOwn(low(row.LogicalName)));
  return {
    ids: [...ids],
    others: others.map((row) => ({ kind: 'column', id: low(row.MetadataId), name: row.LogicalName })).sort((a, b) => byText(a.name, b.name)),
    managed: read.rows.some((row) => row.IsCustomAttribute && row.IsManaged),
  };
}

/** The activated copies of a rule, as [id, row]. */
const copiesOf = (workflows, id) => [...workflows.byId].filter(([, copy]) => copy.type === 2 && low(copy._parentworkflowid_value) === id);

/**
 * What removing a business rule takes, in order: { effects, why }. The platform deletes neither a rule that is on nor a table that has one, and neither
 * switching a rule off nor deleting it removes its activated copy (live-verified); switching off changes both rows. `why`: a copy that is a product's, or
 * on while its rule is off, is not explained by the rule; and each row needs its version.
 */
function ruleEffects(id, row, copies) {
  const isOn = row.statecode === 1;
  const version = (value) => concreteVersion(value['@odata.etag']);
  const rows = [[id, row], ...copies];
  const unclear = copies.some(([, copy]) => copy.ismanaged || copy.category !== RULE || low(copy.primaryentity) !== low(row.primaryentity) || (!isOn && copy.statecode === 1));
  return {
    why: unclear ? 'rule-copy-unclear' : rows.some(([, value]) => version(value) === null) ? 'version-unread' : null,
    effects: [...(isOn ? [{ action: 'deactivate', kind: 'workflow', id, version: version(row) }] : []), ...rows.map(([one, value]) => ({ action: 'delete', kind: 'workflow', id: one, version: isOn ? AS_LEFT : version(value) }))],
    // The version each of them had is what the approval is for, also where an effect of ours changes it.
    versions: rows.map(([one, value]) => `${one}|${version(value)}`).sort(),
  };
}

/**
 * The business rules on a table that no item of the spec is (`known`, their ids): { rules: [{ id, name, copies, effects, versions }], managed, why }. `why`: a
 * copy without its rule, or ruleEffects'.
 */
function otherRulesOf(workflows, logical, known) {
  const here = [...workflows.byId].filter(([, row]) => row.category === RULE && low(row.primaryentity) === logical);
  const definitions = here.filter(([, row]) => row.type === 1);
  const orphan = here.some(([, row]) => row.type === 2 && !definitions.some(([id]) => id === low(row._parentworkflowid_value)));
  const rules = definitions.filter(([id, row]) => !known.has(id) && !row.ismanaged).map(([id, row]) => { const copies = copiesOf(workflows, id); return { id, name: row.name, copies: copies.map(([copy]) => copy), ...ruleEffects(id, row, copies) }; });
  return { rules, managed: definitions.some(([id, row]) => !known.has(id) && row.ismanaged), why: orphan ? 'rule-copy-unclear' : rules.map((rule) => rule.why).find(Boolean) || null };
}

module.exports = { insideOf, linkTableOf, columnsOf, copiesOf, ruleEffects, otherRulesOf, RULE, AS_LEFT };
