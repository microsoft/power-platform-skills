'use strict';
// Which parts of an app a teardown may delete: the ones that are this app's, or that the maker approved, and that nothing outside uses. No request and no clock: the
// reads are parts.js's.
//
// A part: { id, kind, may, users: [{ type, id, parent }], along: Set(ids), on: [ids of tables], withPart? }
//   may     whether it may be deleted at all: proved to be this app's, or approved
//   users   who uses it, as Dataverse answers it (RetrieveDependenciesForDelete), e.g.
//           { "dependentcomponenttype": 26, "dependentcomponentobjectid": "<view id>", "dependentcomponentparentid": "<MetadataId>" }; the parent is filled for a column only
//   along   what goes with it: a table's views, forms, keys and lookups, an app's navigation, a flow's table
//   on      the tables it is on or between. A part on a table of this list is kept with it: on a kept table nothing is deleted
//
// INSIDE is only what this run deletes, and what goes along with that. A part that stays is outside from then on, so its own users are looked at again: gone through
// until nothing changes. A part is only ever taken out, so it ends.
const COLUMN = 2; // solutioncomponent.componenttype: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent

/**
 * @param {ReadonlyArray<object>} parts
 * @returns {{ goes: Set<string>, stays: Map<string, { why: 'not-proved' | 'used' | 'table', by: object[] }> }} ids; `by` the users, or the tables, that keep it
 */
function closure(parts) {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const goes = new Set(parts.filter((part) => part.may).map((part) => part.id));
  const stays = new Map(parts.filter((part) => !part.may).map((part) => [part.id, { why: 'not-proved', by: [] }]));
  for (let changed = true; changed;) {
    changed = false;
    const inside = new Set([...goes].flatMap((id) => [id, ...byId.get(id).along]));
    const isInside = ({ type, id, parent }) => inside.has(id) || (type === COLUMN && inside.has(parent));
    for (const id of [...goes]) {
      const part = byId.get(id);
      const users = part.users.filter((user) => !isInside(user));
      const tables = part.on.filter((table) => byId.has(table) && !goes.has(table));
      if (!users.length && !tables.length) continue;
      goes.delete(id);
      stays.set(id, users.length ? { why: 'used', by: users } : { why: 'table', by: tables.map((table) => byId.get(table)) });
      changed = true;
    }
  }
  return { goes, stays };
}

module.exports = { closure };
