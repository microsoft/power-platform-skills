'use strict';
// The tables this workspace's own runs of one app created, each by the id the service answered its create with, until a run has given the
// app's roles their access. Grant admission reads it (engine/build/grant-first-build.js): the data stage and the full build are two
// invocations of one first build, and so is a rerun of one that stopped before its roles.
//
// One small file per environment, solution and app: `<workspace>/first-build-tables/<sha256>.json`,
//   { "version": 1, "environment": "<fingerprint>", "ended": false,
//     "tables": { "contoso_project": { "id": "<MetadataId>", "rows": "contoso_projects" } } }
// It can only spare a question, so everything here fails towards asking: a record that is missing, does not read back whole, was made for
// another environment or app, or stands beside any sign of a finished build answers nothing, and a change that cannot be made is not made.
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

function openFirstBuildTables(ports, { workspaceDir, environment, solution, app }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const { withRecordLease } = createRecordLease(ports);
  const sha256 = sha256Of(ports);
  const quietly = (fn) => { try { return fn(); } catch { return null; } };
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    const dir = root && workspaceRoot(files.join(root, DIRECTORY), create);
    const fingerprint = environmentFingerprint(environment);
    const name = `${sha256(JSON.stringify([fingerprint, String(solution).toLowerCase(), String(app).toLowerCase()]))}.json`;
    return dir ? { root, dir, name, file: files.join(dir, name), fingerprint } : null;
  };
  // The record at `at`: undefined when there is none; one that is not whole throws, and is never replaced or added to.
  const recordAt = (at) => {
    let stat;
    try { stat = files.lstat(at.file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('not a plain file');
    const d = JSON.parse(files.readText(at.file));
    if (!isRecord(d) || d.version !== 1 || d.environment !== at.fingerprint || typeof d.ended !== 'boolean' || !isRecord(d.tables)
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
    note: (table, { id, rows }) => change(true, (had, at) => {
      const made = { id: String(id).toLowerCase(), rows: String(rows).toLowerCase() };
      if ((had && had.ended) || !NAME.test(table) || !GUID.test(made.id) || !NAME.test(made.rows)) return null;
      return { version: 1, environment: at.fingerprint, ended: false, tables: { ...(had && had.tables), [table]: made } };
    }),
    // The roles have their access: from here on more access is a change of an app that exists. Kept as a mark, not removed, so that a table
    // a later data stage adds to that app does not start the account again.
    end: () => change(false, (had) => (had && !had.ended ? { ...had, ended: true, tables: {} } : null)),
    // Map table -> { id, rows }, or null.
    read: () => quietly(() => {
      const at = place(false);
      const record = at && recordAt(at);
      return record && !record.ended && !mayHaveFinished(files, at.root) ? new Map(Object.entries(record.tables)) : null;
    }),
  };
}

module.exports = { DIRECTORY, openFirstBuildTables };
