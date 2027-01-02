'use strict';
// RetrieveDependenciesForDelete of the fake lifecycle organization (fake-lifecycle-org.js): who uses a component, as the service was measured to name them.
//   { "value": [ { "dependentcomponenttype": 26, "dependentcomponentobjectid": "<view id>", "dependentcomponentparentid": "0000...", "requiredcomponenttype": 1, "requiredcomponentobjectid": "<id>", "dependencytype": 2 } ] }
//
// MEASURED, and modelled so: the answer of a table names the apps that hold it or a part of it, their navigations, the lookups on OTHER tables that point at it, the views, forms,
// charts and dashboards elsewhere that show a part of it, its process flows, its command buttons and column visualizations - and is empty for what goes with the table: its own
// columns, views, forms, charts, keys and business rules. An N:N is not in it. What only joins the link table of an N:N is in the link table's own answer alone. A relationship's answer
// names the forms and views that show its lookup. An id that is not there has no users.
const EMPTY = '00000000-0000-0000-0000-000000000000';
const TYPES = { systemforms: 60, savedqueries: 26, savedqueryvisualizations: 59 };
const XML = { systemforms: ['formxml'], savedqueries: ['fetchxml', 'layoutxml'], savedqueryvisualizations: ['datadescription', 'presentationdescription'] };
const TABLE = { systemforms: 'objecttypecode', savedqueries: 'returnedtypecode', savedqueryvisualizations: 'primaryentitytypecode' };
const lc = (value) => String(value == null ? '' : value).toLowerCase().replace(/[{}]/g, '');
const named = (text, name) => new RegExp(`(^|[^a-z0-9_])${name}([^a-z0-9_]|$)`).test(text);

function dependentsOf({ rowsOf, metadata, appComponentsOf, button = 10358, visualization = 10377 }, id, type) {
  const out = new Map();
  const add = (kind, one) => out.set(lc(one), { dependentcomponenttype: kind, dependentcomponentobjectid: lc(one), dependentcomponentparentid: EMPTY, requiredcomponenttype: type, requiredcomponentobjectid: lc(id), requiredcomponentparentid: EMPTY, dependencytype: 2 });
  const layers = (row) => [row.data, row.published].filter(Boolean);
  const text = (set, row) => lc(layers(row).flatMap((data) => XML[set].map((column) => data[column] || '')).join('\n'));
  const parts = Object.keys(TYPES).flatMap((set) => [...rowsOf(set).values()].map((row) => ({ set, row, table: lc(row.data[TABLE[set]]), text: text(set, row) })));
  const table = [...metadata.tables.values()].find((one) => lc(one.MetadataId) === lc(id));
  const relationship = [...metadata.relationships.values()].find((one) => lc(one.MetadataId) === lc(id));

  if (type === 1 && table) {
    const own = parts.filter((part) => part.table === table.LogicalName);
    const ids = new Set([lc(id), ...own.map((part) => lc(part.row.id))]);
    for (const part of parts) {
      if (part.table === table.LogicalName) continue;
      if (table.IsIntersect ? named(part.text, table.LogicalName) : [...ids].some((one) => part.text.includes(one)) || (part.set !== 'systemforms' && named(part.text, table.LogicalName)) || named(part.text, `targetentitytype>${table.LogicalName}</targetentitytype`)) add(TYPES[part.set], part.row.id);
    }
    if (table.IsIntersect) return [...out.values()];
    for (const one of metadata.relationships.values()) if (lc(one.ReferencedEntity) === table.LogicalName && lc(one.ReferencingEntity) !== table.LogicalName) add(10, one.MetadataId);
    for (const app of rowsOf('appmodules').values()) if (appComponentsOf(app).some((component) => ids.has(lc(component.data.objectid)))) add(80, app.id);
    for (const row of rowsOf('sitemaps').values()) if (layers(row).some((data) => named(lc(data.sitemapxml), table.LogicalName))) add(62, row.id);
    for (const row of rowsOf('workflows').values()) if (lc(row.data.primaryentity) === table.LogicalName && Number(row.data.category) === 4) add(29, row.id);
    for (const row of rowsOf('appactions').values()) if (lc(row.data.contextvalue) === table.LogicalName) add(button, row.id);
    for (const row of rowsOf('controlconfigurations').values()) if (lc(row.data.entitylogicalname) === table.LogicalName) add(visualization, row.id);
  }
  if (type === 10 && relationship && relationship.ReferencingAttribute) {
    for (const part of parts) if (part.table === lc(relationship.ReferencingEntity) && named(part.text, lc(relationship.ReferencingAttribute))) add(TYPES[part.set], part.row.id);
  }
  if (type === 60 || type === 26 || type === 59) {
    for (const app of rowsOf('appmodules').values()) if (appComponentsOf(app).some((component) => lc(component.data.objectid) === lc(id))) add(80, app.id);
    for (const part of parts) if (lc(part.row.id) !== lc(id) && part.text.includes(lc(id))) add(TYPES[part.set], part.row.id);
  }
  return [...out.values()];
}

module.exports = { dependentsOf };
