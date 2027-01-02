'use strict';
// Where the saves the service refused are written down in a workspace (save-conflict.js has what they are for), and what a dry run says of them.
//
//   <workspace>/save-conflicts/<type>.<id>.<random>.json   one conflict
//   <workspace>/save-conflicts/<type>.<id>.<random>.copy   a copy that was moved away from its place and could not be put back yet
//   <workspace>/apps/<id>.json, views/<id>.json, forms/... the SDK's copy the conflict was about
//   <workspace>/.metadata/apps/<id>.baseline.json          the copy the server gave, which the SDK keeps beside it

const FOLDER = 'save-conflicts';
const COPIES = Object.freeze({ app: 'apps', view: 'views', form: 'forms' });
const RECORD = /^(app|view|form)\.([0-9a-f-]{36})\.[0-9a-f-]{36}\.json$/i;
const DISPLACED = /^(app|view|form)\.([0-9a-f-]{36})\.[0-9a-f-]{36}\.copy$/i;

// As the copy calls it: the app "Loan Desk", the view "Active Loans" of new_loan.
const called = (type, { name, entityLogicalName }, table = entityLogicalName) => `the ${type} "${name}"${type === 'app' ? '' : ` of ${table}`}`;
const orNothing = (read, nothing) => { try { return read(); } catch (error) { if (error.code === 'ENOENT') return nothing; throw error; } };

/**
 * Whether the folder is there; nothing else of a conflict is loaded or read while it is not. Only "not there" means no: any other answer of the disk is
 * thrown, for the folder may hold a record.
 * @param {{ join: Function, lstat: Function }} files
 */
function hasFolder({ join, lstat }, workspaceDir) {
  try { lstat(join(workspaceDir, FOLDER)); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

/**
 * The copies that are not, character for character, the one the server gave: [{ type, id, copy }]. A folder an older version left has them, and one of a build that was ended after it had sent
 * an edit, or before. Throws what the disk answers, but for "not there".
 * @param {{ join: Function, list: (folder: string) => string[], read: (file: string) => string }} files
 */
function unsavedCopies({ join, list, read }, workspaceDir) {
  const found = [];
  for (const [type, folder] of Object.entries(COPIES)) {
    for (const name of orNothing(() => list(join(workspaceDir, folder)), []).filter((one) => one.endsWith('.json'))) {
      const given = orNothing(() => read(join(workspaceDir, '.metadata', folder, name.replace(/\.json$/, '.baseline.json'))), null);
      const now = given === null ? null : read(join(workspaceDir, folder, name));
      if (given !== now) found.push({ type, id: name.replace(/\.json$/, ''), copy: JSON.parse(now) });
    }
  }
  return found;
}

/**
 * What a dry run says of a save an earlier build could not make, or null. It reads the folder only: the records, and - for a folder an older version
 * left - whether an app's, a view's or a form's copy is still the one the server gave, character for character. A folder that cannot be read says nothing here;
 * the build says it.
 * @param {{ join: Function, list: (folder: string) => string[], read: (file: string) => string }} files
 */
function waitingNote({ join, list, read }, workspaceDir) {
  const namesIn = (folder) => orNothing(() => list(join(workspaceDir, folder)), []);
  try {
    const waiting = new Set();
    for (const name of namesIn(FOLDER)) {
      const [, away, id] = DISPLACED.exec(name) || [];
      if (away) waiting.add(`the ${away} ${id} (${join(workspaceDir, FOLDER, name)})`);
      const [, type] = RECORD.exec(name) || [];
      if (!type) continue;
      const { about, local, unpublished } = JSON.parse(read(join(workspaceDir, FOLDER, name)));
      if (unpublished) continue; // no edit: only what the save of a build that was stopped is held to (save-conflict.js hold)
      waiting.add(called(type, local, about.table));
    }
    for (const { type, copy } of unsavedCopies({ join, list, read }, workspaceDir)) waiting.add(called(type, copy));
    return waiting.size ? `An earlier build has an edit of ${[...waiting].join(' and ')} that it could not save. The next --apply looks first at what was changed in the environment since, and stops before it saves if it would undo any of it.` : null;
  } catch { return null; }
}

module.exports = { FOLDER, COPIES, RECORD, DISPLACED, hasFolder, unsavedCopies, waitingNote };
