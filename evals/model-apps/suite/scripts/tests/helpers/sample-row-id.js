'use strict';
// The id a test double's seeder answers for the `i`-th sample row of `table`: a GUID, as Dataverse answers one, since the sample-data phase uses an
// id only when it is one (engine/transport/insert-outcome.js joinIds). The same table and row always give the same id, and two rows never share one.
const { createHash } = require('node:crypto');

function sampleRowId(table, i) {
  const hex = createHash('sha256').update(`${table}/${i}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

module.exports = { sampleRowId };
