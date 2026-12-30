'use strict';
// The tables this workspace's own runs of one app created, each by the id the service answered its create with, until a run has given the
// app's roles their access. Grant admission reads it (engine/build/grant-first-build.js): the data stage and the full build are two
// invocations of one first build, and so is a rerun of one that stopped before its roles.
//
// One small file per environment, solution and app: `<workspace>/first-build-tables/<sha256>.json`,
//   { "version": 1, "environment": "<fingerprint>", "solution": "<solution id>", "ended": false,
//     "tables": { "contoso_project": { "id": "<MetadataId>", "rows": "contoso_projects" } } }
// The workspace can be shared, copied, restored or edited, so that file proves nothing alone: each table it names counts only when this user's
// own account of it on this machine (`ports.account`, scripts/host/first-build-account.js) says the same, under what identifies it:
//   the table's create    { "version": 1, "table": "contoso_project", "id": "<MetadataId>", "rows": "contoso_projects", "solution": "<solution id>" }
//   the first build over  { "version": 1, "ended": true }, for that app in that solution, whatever becomes of the workspace
// The solution's id tells an app built anew after its solution was removed from the one whose first build is over.
// Both can only spare a question, so everything here fails towards asking: a record that is missing, does not read back whole, was made for
// another environment or app, differs from the other, or stands beside any sign of a finished build answers nothing, and a change that cannot
// be made is not made.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { createRecordLease } = require('./record-lease.js');
const { STAGES } = require('../support/stages.js');

const DIRECTORY = 'first-build-tables';
const GUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const NAME = /^[a-z][a-z0-9_]*$/;
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Whether the workspace shows a finished build, or cannot show that there was none. Releases before this record leave these two alone:
//   last-applied.json   written by a finished build, and by a download of an app that exists;
//   build-log.jsonl     one JSON object a line, a run between its `run-start` and its `run-end`:
//     {"event":"run-start","app":"Projects","apply":true,"phases":["solution","data-model","sample-data"]}   (no `phases`: every phase)
//     {"event":"run-end","status":"complete","ok":3,...}                                                     ("halt" for one that stopped)
//   A build whose verify found something missing is complete there and leaves no last-applied.json, so both are asked. The log names the
//   app by its display name, which can change, so a finished build of any app in this workspace counts. A line that does not parse, or no
//   log at all beside a record, says that this account is not whole.
function mayHaveFinished(files, root) {
  try { files.lstat(files.join(root, 'last-applied.json')); return true; } catch (error) { if (error.code !== 'ENOENT') return true; }
  let phases;
  for (const line of files.readText(files.join(root, 'build-log.jsonl')).split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (entry.event === 'run-start') phases = entry.phases;
    else if (entry.event === 'run-end' && entry.status === 'complete' && JSON.stringify(phases) !== JSON.stringify(STAGES.data)) return true;
  }
  return false;
}

function openFirstBuildTables(ports, { workspaceDir, environment, solution, app, solutionId }) {
  const { files, account } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const { withRecordLease } = createRecordLease(ports);
  const sha256 = sha256Of(ports);
  const quietly = (fn) => { try { return fn(); } catch { return null; } };
  const own = [String(solution).toLowerCase(), String(app).toLowerCase()];
  const live = GUID.test(String(solutionId).toLowerCase()) ? String(solutionId).toLowerCase() : null; // the solution's id, where this run read it
  const madeKey = (table, id) => ['table', environmentFingerprint(environment), ...own, table, id];
  const endedKey = (id) => ['ended', environmentFingerprint(environment), ...own, id];
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    const dir = root && workspaceRoot(files.join(root, DIRECTORY), create);
    const fingerprint = environmentFingerprint(environment);
    const name = `${sha256(JSON.stringify([fingerprint, ...own]))}.json`;
    return dir ? { root, dir, name, file: files.join(dir, name), fingerprint } : null;
  };
  // The record at `at`: undefined when there is none; one that is not whole throws, and is never replaced or added to.
  const recordAt = (at) => {
    let stat;
    try { stat = files.lstat(at.file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('not a plain file');
    const d = JSON.parse(files.readText(at.file));
    if (!isRecord(d) || d.version !== 1 || d.environment !== at.fingerprint || !GUID.test(d.solution) || typeof d.ended !== 'boolean' || !isRecord(d.tables)
      || !Object.entries(d.tables).every(([table, t]) => NAME.test(table) && isRecord(t) && GUID.test(t.id) && NAME.test(t.rows))) throw new Error('not a whole record');
    return d;
  };
  const change = (create, next) => quietly(() => {
    const at = place(create);
    return at && withRecordLease(at.dir, at.name, () => {
      const record = next(recordAt(at), at);
      if (record) files.writeAtomic(at.file, `${JSON.stringify(record)}\n`);
    });
  });
  return {
    // A table whose create the service has just answered. Nothing is added once the roles have had their access.
    note: (table, { id, rows }) => quietly(() => {
      const made = { id: String(id).toLowerCase(), rows: String(rows).toLowerCase() };
      if (!live || !NAME.test(table) || !GUID.test(made.id) || !NAME.test(made.rows) || account.read(endedKey(live))) return;
      account.keep(madeKey(table, made.id), { version: 1, table, ...made, solution: live });
      change(true, (had, at) => {
        const same = had && had.solution === live ? had : null;
        return same && same.ended ? null : { version: 1, environment: at.fingerprint, solution: live, ended: false, tables: { ...(same && same.tables), [table]: made } };
      });
    }),
    // The roles have their access: from here on more access is a change of an app that exists. Kept as a mark, not removed, so that a table
    // a later data stage adds to that app does not start the account again. The user's own mark comes first: it outlives the workspace's.
    end: () => {
      const had = quietly(() => { const at = place(false); return at && recordAt(at); });
      for (const id of new Set([live, had && had.solution])) if (id) quietly(() => account.keep(endedKey(id), { version: 1, ended: true }));
      change(false, (now) => (now && !now.ended ? { ...now, ended: true, tables: {} } : null));
    },
    // Map table -> { id, rows }, or null.
    read: () => quietly(() => {
      const at = place(false);
      const record = at && recordAt(at);
      if (!record || record.ended || mayHaveFinished(files, at.root) || account.read(endedKey(record.solution))) return null;
      const mine = ([table, { id, rows }]) => {
        const kept = account.read(madeKey(table, id));
        return !!kept && kept.version === 1 && kept.table === table && kept.id === id && kept.rows === rows && kept.solution === record.solution;
      };
      return new Map(Object.entries(record.tables).filter(mine));
    }),
  };
}

module.exports = { DIRECTORY, openFirstBuildTables };
