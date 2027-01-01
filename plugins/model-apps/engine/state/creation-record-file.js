'use strict';
// What this workspace's builds of one app still owe the solution's creation record (engine/build/writer/creation-record.js): the entries of what they made, kept as
// soon as a step has made it. A run can be killed, its save refused, and what is only saved can be lost again; the next build from here then writes the entries again,
// and names the app in those that were made before it. That is the one way a later build comes to name an app in an entry: the same workspace, environment, solution
// and app name. The name of an app alone proves nothing, in another workspace least of all.
//
// One file per environment, solution and app, there only while it holds something (`name`, by scripts/host/sdk-build.js, binds it to the three):
//   { "version": 1, "solution": "<solution id>", "owed": true, "saved": "<sha256 of the content last sent>", "entries": [ <as in contract/creation-record.js> ] }
// `owed`: the entries are not known to be published. Without it they only wait for their app. A file that is missing, not whole, or of a solution made again since says
// nothing, and one that cannot be written is not written.
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { guid, isEntry } = require('../contract/creation-record.js');

function openCreationRecordFile(ports, { workspaceDir, name }) {
  const { files } = ports;
  const { workspaceRoot } = createPageOwnershipRecords(ports);
  const quietly = (fn) => { try { return fn(); } catch { return null; } };
  const at = (create) => { const root = workspaceRoot(workspaceDir, create); return root && files.join(root, name); };
  return {
    read: () => quietly(() => {
      const file = at(false);
      const stat = files.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1) return null;
      const held = JSON.parse(files.readText(file));
      const whole = held.version === 1 && guid(held.solution) === held.solution && typeof held.owed === 'boolean' && (held.saved === null || typeof held.saved === 'string')
        && Array.isArray(held.entries) && held.entries.every(isEntry);
      return whole ? held : null;
    }),
    /** Answers whether it is kept. */
    write: (held) => quietly(() => { files.writeAtomic(at(true), `${JSON.stringify({ version: 1, ...held })}\n`, { rnd: 'build' }); return true; }) === true,
    drop: () => { quietly(() => files.unlink(at(false))); },
  };
}

module.exports = { openCreationRecordFile };