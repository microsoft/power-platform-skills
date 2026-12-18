'use strict';
// The table types table.list (read/table-list.js) filters by, and the words a refusal names them with: data only, so the
// operation's descriptor (operations/table-list.js) can declare its input without loading the reader.
const TABLE_TYPES = ['custom', 'standard', 'all'];
const TYPE_CHOICES = 'custom, standard or all';

// What Dataverse accepts as a table's logical name, as data a descriptor reads (app.commandStates checks the entity it is given on
// admission) without loading the managed app-component reads (managed/app-components.js, which takes it from here).
// Lower case letters, digits and underscores, not starting with a digit. A table name goes into an XML body (a table's PublishXml:
// engine/managed/table-publish.js), so one that is not shaped like this is left out rather than sent: the platform has no table by that name. An
// answer that names a table of a component in any other shape is not a table either, and a read that must be complete does not take it for one.
const TABLE_NAME = /^[a-z_][a-z0-9_]*$/;

module.exports = { TABLE_TYPES, TYPE_CHOICES, TABLE_NAME };
