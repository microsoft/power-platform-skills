'use strict';
// That a build saved this solution's creation record (engine/build/writer/creation-record.js) and has not published it. What is only saved can fall back to
// what was published before, so the next build from this workspace that makes nothing of its own, and so would not look at the record at all, publishes it.
//
// One small file per solution, there only while a publish is owed: `<workspace>/creation-record-unpublished.<solution>.json`,
//   { "version": 1, "environment": "<fingerprint>", "organization": "<organization id>", "solution": "<solution id>" }
// It is named so that a build finds out with one look at the disk that there is none, and then loads and sends nothing (scripts/host/sdk-build.js). It only
// says where to look: what is published is read from the service. A file that is not whole, or is another environment's, says nothing, and one that
// cannot be written is not written. Two environments built from one workspace share the file; the later one's word stands, and the other loses no more than this note.
const { createPageOwnershipRecords } = require('./page-ownership-records.js');

const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// A solution's unique name is letters, digits and underscores; any other would be a path.
const fileOf = (solution) => (/^\w+$/.test(String(solution)) ? `creation-record-unpublished.${String(solution).toLowerCase()}.json` : null);

function openUnpublishedRecord(ports, { workspaceDir, environment, solution }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const quietly = (fn) => { try { return fn(); } catch { return null; } };
  const at = (create) => {
    const root = fileOf(solution) && workspaceRoot(workspaceDir, create);
    return root ? files.join(root, fileOf(solution)) : null;
  };
  const noteAt = (file) => {
    const stat = files.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const note = JSON.parse(files.readText(file));
    return note && note.version === 1 && note.environment === environmentFingerprint(environment) && GUID.test(note.organization) && GUID.test(note.solution) ? note : null;
  };
  const read = () => quietly(() => { const file = at(false); return file && noteAt(file); });
  return {
    /** Notes that a publish is owed. Answers whether it is noted. */
    keep: ({ organization, solution: id }) => quietly(() => {
      files.writeAtomic(at(true), `${JSON.stringify({ version: 1, environment: environmentFingerprint(environment), organization, solution: id })}\n`);
      return true;
    }) === true,
    /** Nothing is owed any more; another environment's note stays. */
    drop: () => quietly(() => { if (read()) files.unlink(at(false)); }),
    /** `{ organization, solution }` by id, or null. */
    read: () => { const note = read(); return note && { organization: note.organization, solution: note.solution }; },
  };
}

module.exports = { fileOf, openUnpublishedRecord };
