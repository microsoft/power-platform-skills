'use strict';
// What the hosted teardown preview (inventory.js) may take as proven, in one place.
//
// TABLE_ANSWER_COVERS: the parts of a table whose users outside it the platform's answer about the TABLE itself names, saved and published
// (`RetrieveDependenciesForDelete`, type 1). Live-verified on 9.2.26112 for these four, each used by a view, form or dashboard of another table or app
// and by nothing else. A form, view or chart that were not listed would be asked about by itself; columns are too many for that.
//   relationships  NOT covered: a lookup on another table, in a form or view there, is not named. A table that is removed answers for its own lookups as
//                  for any column of it; and one on a table that stays is an item of its own, asked about by itself. What only joins the link table
//                  of an N:N is named by no answer at all, and is broken by the removal. To look for it would take every view, each maker's own
//                  among them, so a table with an N:N is not decided (inventory.js `link-use-unproven`).
//   keys           not shown either way: nothing that refers to a key could be made. A table that has one is not decided.
const TABLE_ANSWER_COVERS = Object.freeze(['columns', 'forms', 'views', 'charts']);

// Whether something PROVES that a build of this app made a table or relationship. That the app's solution holds it does not: what a maker added by hand is
// there too. Nothing that this preview reads proves it yet, so none is, and each is undecided (`origin-unproven`) until it is.
const provesOrigin = () => false;

// Whether the lists that are read tell everything a publish of a table releases. Its views, forms and charts are listed with their state; that a
// change of the table itself, a column or a label is pending is in no read that was tried. So a removal that needs such a publish is not decided.
const PUBLISH_IS_TOLD = false;

module.exports = { TABLE_ANSWER_COVERS, provesOrigin, PUBLISH_IS_TOLD };
