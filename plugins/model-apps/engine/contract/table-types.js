'use strict';
// The table types table.list (read/table-list.js) filters by, and the words a refusal names them with: data only, so the
// operation's descriptor (operations/table-list.js) can declare its input without loading the reader.
const TABLE_TYPES = ['custom', 'standard', 'all'];
const TYPE_CHOICES = 'custom, standard or all';

module.exports = { TABLE_TYPES, TYPE_CHOICES };
