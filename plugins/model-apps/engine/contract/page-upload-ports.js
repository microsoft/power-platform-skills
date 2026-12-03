'use strict';
// The ports of the page upload (engine/features/pages/page-upload.js, the `page.upload` operation): data only, one list per phase, so each
// phase takes exactly the members it uses. A member that asks the environment returns a promise; the files members are synchronous and
// throw what the file system (or the store they stand for) throws, with its `code`. Members of the same name as the page commands'
// (engine/contract/page-command-ports.js) keep that contract.
//   environment — the page backend the command line made (lib/genpage-sdk.js), each member its method of the same name:
//     solutionTarget(name)                 the solution a page joins ({ uniqueName, systemSolution? }), or thrown why it cannot be used;
//     read(pageId) / enumeratePages(appId, options) / baseLanguage() / placeInApp(appId, plan)   as the page commands';
//     create(request) / update(pageId, request)   the page written: what was written ({ pageId, publish, turn, … }), or thrown what is
//                                          known of it (`pageId`, `outcome`, `code`);
//     addToSolution(pageId, target)        the page joins the solution: { added };
//     underLease(appId, run)               (the operation only) `run(info)` under the app's pages lease and its managed write fence, its
//                                          answer; with no app, `run()` as it is. A refusal of the lease or the fence throws before `run`.
//   files — the maker's disk, and the stores kept on it:
//     resolve(p) / writeText(p, text)      as the page commands';
//     linkProblem(p)                       null for a plain file with one name, or for nothing there; otherwise the sentence saying why the
//                                          name is not a file written in place (a link, a hard link, a folder);
//     readText(p) / readBytes(p)           the file as UTF-8 text (a BOM kept) / its bytes; thrown when it cannot be read;
//     readTurnRecord(appDir, turnId)       the record of a caller-held turn in that app folder's turn store (lib/page-turn-store.js), or null;
//     openMarker()                         fixes the base-marker store the run uses; answers nothing;
//     readMarker(codeFile) / readPlainText(p) / pageHash(text) / lineDelta(a, b) / compareWithMarker(marker, facts) /
//     deployedCopyPath(codeFile) / writeMarker(codeFile, marker) / deleteMarker(codeFile)
//                                          the base-marker store (lib/genpage-base.js), each its method of the same name.
const PREPARE = Object.freeze({
  files: Object.freeze(['resolve', 'linkProblem', 'readText', 'readBytes', 'readTurnRecord', 'openMarker', 'readMarker']),
});

const RUN = Object.freeze({
  environment: Object.freeze(['solutionTarget', 'read', 'enumeratePages', 'baseLanguage', 'create', 'update', 'placeInApp', 'addToSolution']),
  files: Object.freeze(['resolve', 'writeText', 'readTurnRecord', 'readMarker', 'readPlainText', 'pageHash', 'lineDelta', 'compareWithMarker',
    'deployedCopyPath', 'writeMarker', 'deleteMarker']),
});

// The operation's: both phases, and the lease the command line holds around the second.
const OPERATION = Object.freeze({
  environment: Object.freeze([...RUN.environment, 'underLease']),
  files: Object.freeze([...PREPARE.files, ...RUN.files.filter((member) => !PREPARE.files.includes(member))]),
});

const PAGE_UPLOAD_PORTS = Object.freeze({ prepare: PREPARE, run: RUN, operation: OPERATION });

module.exports = { PAGE_UPLOAD_PORTS };
