'use strict';
// The Node ports of the page upload (engine/features/pages/page-upload.js, engine/contract/page-upload-ports.js) for
// scripts/genpage-upload.js: the page backend the command line made, and this machine's disk with the stores kept on it. What the command
// line captured when it was loaded (`captured`: the safe write, the turn store and its reader) is called bare, as it called them; the `fs`
// and `path` modules' methods, the text reader it chose (`readFile`) and the base-marker store's members are looked up at each call, as it
// looked them up.
const fs = require('node:fs');

// The skill writes these inputs — the prompt, agent-message and page-name files, connectors.json, actions.json —
// into the working directory just before the upload, and a write through a link left at one of those names (a
// symbolic link, a junction, or a hard link whose other name lives elsewhere) rewrites the file it points to,
// outside the working directory included. The skill checks each name before it writes (SKILL.md Phase 6); this is
// the check that holds when that step was skipped: the upload stops, and says the linked file may have been
// changed. Returns null for a plain file, and for a path that is not there (the read reports that).
//
// Scope: both checks close a link left in the folder BEFORE the run, such as one shipped in a cloned repository. A
// process racing the skill to plant one between its check and its write is out of their reach. Such a process
// already holds the user's rights over the whole working directory (its pages, plan and manifest), and no check
// inside the skill can stop it.
function notPlainFile(abs) {
  let st;
  try { st = fs.lstatSync(abs); } catch (e) {
    return e && e.code === 'ENOENT' ? null : `${abs} could not be inspected (${(e && e.code) || e})`;
  }
  if (st.isFile() && st.nlink <= 1) return null;
  if (st.isSymbolicLink()) return `${abs} is a symbolic link or junction, not a file written in place — writing it may have changed the file it points to; check that file, remove the link and re-run`;
  if (st.isFile()) return `${abs} is a hard link (${st.nlink} names for one file), not a file written in place — writing it changed its other names too; check them, remove this one and re-run`;
  return `${abs} is not a plain file (a folder or a special file) — remove it and re-run`;
}

// The page backend's methods, each called on the backend as the command line called it.
function backendPort(genpage) {
  return {
    solutionTarget: (...args) => genpage.solutionTarget(...args),
    read: (...args) => genpage.read(...args),
    enumeratePages: (...args) => genpage.enumeratePages(...args),
    baseLanguage: (...args) => genpage.baseLanguage(...args),
    create: (...args) => genpage.create(...args),
    update: (...args) => genpage.update(...args),
    placeInApp: (...args) => genpage.placeInApp(...args),
    addToSolution: (...args) => genpage.addToSolution(...args),
    // The backend itself, for the calls the command line made on it with arguments built after the method was looked up.
    backend: () => genpage,
  };
}

const MARKER = ['readMarker', 'readPlainText', 'pageHash', 'lineDelta', 'compareWithMarker', 'deployedCopyPath', 'writeMarker', 'deleteMarker'];

// `readFile` is the text reader the command line chose when its run began, called bare as `(path, 'utf8')`; `chooseBase()` answers the
// base-marker store, asked once, when the rule opens it (`openMarker`), and each marker member is then that store's method of the same
// name, called on it; `markerStore()` answers the store itself.
function filesPort({ path, readFile, chooseBase, captured }) {
  let base;
  const port = {
    resolve: (p) => path.resolve(p),
    linkProblem: (abs) => notPlainFile(abs),
    readText: (abs) => readFile(abs, 'utf8'),
    // As the command line read it: `fs.readFileSync` looked up, then the name resolved.
    readBytes: (name) => fs.readFileSync(path.resolve(name)),
    writeText: (target, text) => captured.writeFileSafe(target, text, { encoding: 'utf8' }),
    readTurnRecord: (appDir, turnId) => captured.readTurnRecord(captured.appTurnStore(appDir), turnId),
    openMarker: () => {
      base = chooseBase();
    },
    markerStore: () => base,
  };
  for (const name of MARKER) port[name] = (...args) => base[name](...args);
  return port;
}

module.exports = { notPlainFile, backendPort, filesPort };
