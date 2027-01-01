'use strict';
// Where the saves the service refused are written down in a workspace (save-conflict.js has what they are for), and what a dry run says of them.
//
//   <workspace>/save-conflicts/<type>.<id>.<random>.json   one conflict
//   <workspace>/apps/<id>.json, views/<id>.json            the SDK's copy the conflict was about
//   <workspace>/.metadata/apps/<id>.baseline.json          the copy the server gave, which the SDK keeps beside it

const FOLDER = 'save-conflicts';
const COPIES = Object.freeze({ app: 'apps', view: 'views' });
const RECORD = /^(app|view)\.([0-9a-f-]{36})\.[0-9a-f-]{36}\.json$/i;

const orNothing = (read, nothing) => { try { return read(); } catch (error) { if (error.code === 'ENOENT') return nothing; throw error; } };

/**
 * What a dry run says of a save an earlier build could not make, or null. It reads the folder only: the records, and - for a folder an older version
 * left - whether an app's or a view's copy is still the one the server gave, character for character. A folder that cannot be read says nothing here;
 * the build says it.
 * @param {{ join: Function, list: (folder: string) => string[], read: (file: string) => string }} files
 */
function waitingNote({ join, list, read }, workspaceDir) {
  const namesIn = (folder) => orNothing(() => list(join(workspaceDir, folder)), []);
  try {
    const waiting = new Set();
    for (const name of namesIn(FOLDER)) {
      const [, type] = RECORD.exec(name) || [];
      if (!type) continue;
      const { about } = JSON.parse(read(join(workspaceDir, FOLDER, name)));
      waiting.add(type === 'app' ? `the app "${about.name}"` : `a default view of ${about.table}`);
    }
    for (const [type, folder] of Object.entries(COPIES)) {
      for (const name of namesIn(folder).filter((one) => one.endsWith('.json'))) {
        const given = orNothing(() => read(join(workspaceDir, '.metadata', folder, name.replace(/\.json$/, '.baseline.json'))), null);
        if (given !== null && given !== read(join(workspaceDir, folder, name))) waiting.add(`the ${type} ${name.slice(0, -5)}`);
      }
    }
    return waiting.size ? `An earlier build has an edit of ${[...waiting].join(' and ')} that it could not save. The next --apply looks first at what was changed in the environment since, and stops before it saves if it would undo any of it.` : null;
  } catch { return null; }
}

module.exports = { FOLDER, COPIES, RECORD, waitingNote };
