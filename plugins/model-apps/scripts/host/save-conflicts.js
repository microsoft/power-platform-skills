'use strict';
// The files of the saves the service refused (engine/features/app/save-conflict.js has what they are for): <workspace>/save-conflicts, one file per
// conflict, and the SDK's workspace copy each is about. A build that meets no conflict asks once whether the folder is there, and does nothing else.
//
// The SDK keeps an artifact's copy in <workspace>/<folder>/<id>.json and what it knows of it beside, in .metadata:
//   .metadata/apps/<id>.meta.json   { "etag": "W/\"5357\"", "languageCode": 1033, "projectionVersion": 9, "siblingEtags": { ... }, ... }
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

const { FOLDER, COPIES, RECORD, DISPLACED } = require('../../engine/features/app/save-conflict-note.js');

const thereOrNull = (read) => { try { return read(); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };

function saveConflictStore(workspaceDir) {
  const root = path.join(workspaceDir, FOLDER);
  const copyOf = (type, id) => path.join(workspaceDir, COPIES[type], `${id}.json`);
  const everything = () => thereOrNull(() => fs.readdirSync(root)) || [];
  const names = () => everything().filter((name) => RECORD.test(name)).sort();
  const store = Object.freeze({
    folder: root,
    list(type, id) {
      return names().map((name) => ({ name, type: RECORD.exec(name)[1], id: RECORD.exec(name)[2] }))
        .filter((one) => one.type === type && (id === undefined || one.id.toLowerCase() === String(id).toLowerCase()))
        .map((one) => ({ ...one, text: fs.readFileSync(path.join(root, one.name), 'utf8') }));
    },
    // Under a name nobody else draws, whole or not at all: two builds of the folder can add one at the same moment.
    add(type, id, text) {
      const name = `${type}.${id}.${randomUUID()}.json`;
      fs.mkdirSync(root, { recursive: true });
      require('./apply-snapshot-store.js').writeFileAtomic(path.join(root, name), text);
      return name;
    },
    remove(name) { thereOrNull(() => fs.unlinkSync(path.join(root, name))); },
    fileOf: (name) => path.join(root, name),
    header(type, id) {
      const text = thereOrNull(() => fs.readFileSync(path.join(workspaceDir, '.metadata', COPIES[type], `${id}.meta.json`), 'utf8'));
      if (text === null) return null;
      const { etag, siblingEtags, memberEtags, projectionVersion, languageCode } = JSON.parse(text);
      return { version: { etag, siblingEtags, memberEtags }, parser: projectionVersion, language: languageCode };
    },
    // A move is one step: whatever stood there is now here, to be looked at in peace. What is not the copy that was asked for goes back to its place, and is
    // kept here for as long as it is not there again: nobody else has it. Answers null, or { kept } - the name of that file, null when it is back.
    moveAway(type, id, accept) {
      const aside = `${type}.${id}.${randomUUID()}.copy`;
      fs.mkdirSync(root, { recursive: true });
      try { require('./rename-retry.js').renameWithRetry(fs, copyOf(type, id), path.join(root, aside)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      let ours = false;
      try { ours = accept(fs.readFileSync(path.join(root, aside), 'utf8')); } catch { /* a copy that cannot be read is not the one */ }
      if (!ours) return { kept: store.putBack(aside) ? null : aside };
      store.remove(aside);
      return null;
    },
    displaced: () => everything().filter((name) => DISPLACED.test(name)).sort().map((name) => ({ name, type: DISPLACED.exec(name)[1], id: DISPLACED.exec(name)[2], text: fs.readFileSync(path.join(root, name), 'utf8') })),
    // By a link, which never replaces a copy another build has written meanwhile; a drive without links gets a new file, which does not either. The
    // displaced file goes only once its content stands in its place.
    putBack(name) {
      const [aside, place] = [path.join(root, name), copyOf(DISPLACED.exec(name)[1], DISPLACED.exec(name)[2])];
      const text = thereOrNull(() => fs.readFileSync(aside, 'utf8'));
      if (text === null) return true; // another build of the folder has put it back
      try { fs.linkSync(aside, place); } catch (error) {
        if (error.code !== 'EEXIST') {
          const made = require('./node/ports/files.js').filesPort().createNew(place, text);
          if (made && made.partial) { fs.unlinkSync(place); throw made.partial; }
          if (made && made !== 'taken') throw error;
        }
      }
      if (thereOrNull(() => fs.readFileSync(place, 'utf8')) !== text) return false;
      store.remove(name);
      return true;
    },
  });
  return store;
}

/** The conflicts of a workspace, for the writer (engine/ports/writer.js `saveConflicts`) and the build's preflight. */
function openSaveConflicts({ workspaceDir, environment, approved, warn, flags }) {
  return require('../../engine/features/app/save-conflict.js').createSaveConflicts(saveConflictStore(workspaceDir), {
    environment: new URL(environment).origin, approved, warn, flags, sha256Hex: (text) => createHash('sha256').update(text).digest('hex'), clearFolder: require('../../engine/managed/push-outcome.js').RESET_WORKSPACE,
  });
}

module.exports = { openSaveConflicts, saveConflictStore };
