'use strict';
// What the hosted teardown preview (inventory.js) may take as proven, in one place.
//
// TABLE_ANSWER_COVERS: the parts of a table whose users outside it the platform's answer about the TABLE itself names, saved and published
// (`RetrieveDependenciesForDelete`, type 1). Live-verified on 9.2.26112 for these four, each used by a view, form or dashboard of another table or app
// and by nothing else. A form, view or chart that were not listed would be asked about by itself; columns are too many for that.
//   relationships  NOT covered: a lookup on another table, in a form or view there, is not named. A table that is removed answers for its own lookups as
//                  for any column of it; and one on a table that stays is an item of its own, asked about by itself. What only joins the link table
//                  of an N:N is named by neither answer, and is broken by the removal; the link table's own answer names it, as below.
//   keys           not shown either way: nothing that refers to a key could be made. A table that has one is not decided.
//
// THE LINK TABLE of an N:N is a table too, and its own answer names every system view and chart that joins it: saved or published, also while a join that
// was removed is not published yet, and a chart that spells the name in another way (live-verified; an N:N that nothing joins has none). It does not stop
// the removal, and it names no personal view, chart or dashboard and no flow. Those break as well, and not even an administrator can list another person's:
// the list is empty, without an error. So a removal that takes an N:N along says so beside it (`untold`), for the person who approves it.
const TABLE_ANSWER_COVERS = Object.freeze(['columns', 'forms', 'views', 'charts']);

// Whether something PROVES that a build of this app made a table or relationship. That the app's solution holds it does not: what a maker added by hand is
// there too. Nothing that this preview reads proves it yet, so none is, and each is undecided (`origin-unproven`) until it is.
const provesOrigin = () => false;

// A PUBLISH OF A TABLE releases every saved change of it, whoever's. Its views, forms and charts are listed with their state; that a change of the table
// itself or a column is pending is in no read that was tried (only a choice's label is): each answers the new value, before the publish and after it (live-verified). So no
// list is the whole of it, and a removal that needs such a publish says so each time (`releasesMore`, beside `releases`), for the person who approves it.

module.exports = { TABLE_ANSWER_COVERS, provesOrigin };
