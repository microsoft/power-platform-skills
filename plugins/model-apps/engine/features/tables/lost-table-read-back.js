'use strict';
// The read-back of a table create whose answer was lost (entity-provision.js provisionDataModelSteps). `readTable` is the table's own
// narrow read (findExistingTable), made again after a wait while it reads as missing, up to three reads in all - a table just made can
// read as missing for a moment (#796), and the same read finds it a second later. Found, it answers what that read answers; still
// missing, or a read that cannot tell, null: the caller stops, as missing is no proof the create did not run.
async function readBackLostTable(readTable, { sleep, attempts = 3 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await sleep(1000);
    let found;
    try { found = await readTable(); } catch { return null; }
    if (found) return found;
  }
  return null;
}

// What the maker is told when the read-back cannot find the table: the build stops rather than send the create a second time.
const lostTableStopNote = (schemaName) => `the answer to the create of table ${schemaName} was lost and the table cannot be read back yet, so the build stops here rather than send the create again \u2014 run the build again: it reads the table first and creates it only if it is not there`;

module.exports = { readBackLostTable, lostTableStopNote };
