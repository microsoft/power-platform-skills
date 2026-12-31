'use strict';
// Which of the things inside a table (inventory.js INSIDE_A_TABLE) the platform's answer about the TABLE itself is proven to speak for: whether
// `RetrieveDependenciesForDelete` of a table names what still needs one of its columns, keys, relationships, forms, views or charts.
//
// Only a check in a live environment proves one, so none is listed yet. A part that is not listed is never taken for free of dependents: each form,
// view and chart is then asked about itself, and the columns, keys and relationships, which are too many for that, leave the table undecided.
// So until they are listed, no app with a table of its own can be approved.
const TABLE_ANSWER_COVERS = Object.freeze([]);

module.exports = { TABLE_ANSWER_COVERS };
