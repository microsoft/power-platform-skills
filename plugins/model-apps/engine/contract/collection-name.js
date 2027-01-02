'use strict';
// The collection name (EntitySetName) Dataverse gives a new table nobody chose one for: the address of its rows, /api/data/v9.x/<name>. It is made of the
// logical name and not of the plural a maker writes. Live-verified:
//   contoso_thing -> contoso_things      contoso_box -> contoso_boxes    contoso_class -> contoso_classes    contoso_category -> contoso_categories
//   contoso_day -> contoso_daies         contoso_branch -> contoso_branchs, contoso_wishs, contoso_quizs, contoso_womans, contoso_leafs, contoso_plan2s
//   contoso_child -> contoso_children    contoso_grandchild -> contoso_grandchildren
// Dataverse does not hold the name to be unique. A second table with it is made without an error, and the address then leads to any of them
// (live-verified), not always to the same one, so no row can be read or written by it for certain.
const lower = (name) => String(name).toLowerCase();

// Every last letter and a digit are verified. "child" shows that Dataverse has words of its own, and for the others English bends the rule is only a guess:
// good enough to look for a table that is there, never to refuse one.
const BENT = /(?:mouse|louse|goose|foot|tooth|(?:^|_)ox)$/;
const isVerified = (logical) => /[a-z0-9]$/.test(lower(logical)) && !BENT.test(lower(logical));

function collectionNameOf(logical) {
  const name = lower(logical);
  if (name.endsWith('child')) return `${name}ren`;
  if (/[sx]$/.test(name)) return `${name}es`;
  return name.endsWith('y') ? `${name.slice(0, -1)}ies` : `${name}s`;
}

/** The pairs of tables of a spec that would get one collection name, by what is verified: [{ tables: [first, second], name }], as they are written. */
function sharedCollectionNames(entities) {
  const first = new Map();
  const shared = [];
  for (const e of Array.isArray(entities) ? entities : []) {
    if (!e || typeof e.schemaName !== 'string' || !isVerified(e.schemaName)) continue;
    const name = collectionNameOf(e.schemaName);
    const other = first.get(name);
    if (other === undefined) first.set(name, e.schemaName);
    else if (lower(other) !== lower(e.schemaName)) shared.push({ tables: [other, e.schemaName], name });
  }
  return shared;
}

// A warning and no error: an app whose two tables are both there already goes on being built, and only the environment says whether they are. The build asks
// it before its first write (features/tables/collection-names.js) and stops where it would have to make one of them.
const sharedCollectionNameWarning = ({ tables: [one, other], name }) => `entities ${one} and ${other}: Dataverse gives both tables the collection name '${name}', and by it rows are then read from, and written to, the one or the other \u2014 a build that has to make one of them stops. Give a table that is not made yet another schemaName.`;

module.exports = { collectionNameOf, isVerified, sharedCollectionNames, sharedCollectionNameWarning };
