'use strict';
// The ports of the page upload (engine/features/pages/page-upload.js, the `page.upload` operation): data only, one list per phase, so each
// phase takes exactly the members it uses. A member that asks the environment returns a promise; the files members are synchronous and
// throw what the file system (or the store they stand for) throws, with its `code`. Members of the same name as the page commands'
// (engine/contract/page-command-ports.js) keep that contract.
//   environment - the page backend the command line made (host/genpage-sdk.js), each member its method of the same name:
//     solutionTarget(name)                 the solution a page joins ({ uniqueName, systemSolution? }), or thrown why it cannot be used;
//     read(pageId) / enumeratePages(appId, options) / baseLanguage() / placeInApp(appId, plan)   as the page commands';
//     create(request) / update(pageId, request)   the page written: what was written ({ pageId, publish, turn, ... }), or thrown what is
//                                          known of it (`pageId`, `outcome`, `code`);
//     addToSolution(pageId, target)        the page joins the solution: { added };
//     backend()                            the backend object itself, at once (asking the environment nothing). The rules call placeInApp, and hand checkPageName the backend, through
//                                          it, as the command line always did: a method is looked up on the backend before its arguments are
//                                          built, and checkPageName's own check of its members reads the backend's. placeInApp, baseLanguage
//                                          and enumeratePages stay members of the port all the same, so a backend without one is refused before
//                                          anything is read;
//     underLease(appId, run)               (the operation only) `run(info)` under the app's pages lease and its managed write fence, its
//                                          answer; with no app, `run()` as it is. A refusal of the lease or the fence throws before `run`;
//                                          a fence that could not be opened at all throws with `fenceUnopened: true`, its own `code` if it has one.
//   files - the maker's disk, and the stores kept on it:
//     resolve(p) / writeText(p, text)      as the page commands';
//     linkProblem(p)                       null for a plain file with one name, or for nothing there; otherwise the sentence saying why the
//                                          name is not a file written in place (a link, a hard link, a folder);
//     readText(p)                          the file as UTF-8 text (a BOM kept); thrown when it cannot be read;
//     readBytes(name)                      the bytes of the file `name` names, resolved against the working folder by the member itself (its
//                                          reader looked up before the name is resolved); thrown when it cannot be read;
//     readTurnRecord(appDir, turnId)       the record of a caller-held turn in that app folder's turn store (host/page-turn-store.js), or null;
//     openMarker()                         fixes the base-marker store the run uses; answers nothing;
//     readMarker(codeFile) / readPlainText(p) / pageHash(text) / lineDelta(a, b) / compareWithMarker(marker, facts) /
//     deployedCopyPath(codeFile) / writeMarker(codeFile, marker) / deleteMarker(codeFile)
//                                          the base-marker store (host/genpage-base.js), each its method of the same name;
//     markerStore()                        that store itself, the one openMarker fixed. As with backend(): readPlainText and the unfinished
//                                          state's writeMarker are called on it, and checkPageName is handed it, as they always were.
const PREPARE = Object.freeze({
  files: Object.freeze(['resolve', 'linkProblem', 'readText', 'readBytes', 'readTurnRecord', 'openMarker', 'readMarker']),
});

const RUN = Object.freeze({
  environment: Object.freeze(['solutionTarget', 'read', 'enumeratePages', 'baseLanguage', 'create', 'update', 'placeInApp', 'addToSolution', 'backend']),
  files: Object.freeze(['resolve', 'writeText', 'readTurnRecord', 'readMarker', 'readPlainText', 'pageHash', 'lineDelta', 'compareWithMarker',
    'deployedCopyPath', 'writeMarker', 'deleteMarker', 'markerStore']),
});

// The operation's: both phases, and the lease the command line holds around the second. backend() and markerStore() are not among them:
// the operation answers them itself, with the members it hands the rules (engine/operations/page-upload.js).
const OWN = ['backend', 'markerStore'];
const OPERATION = Object.freeze({
  environment: Object.freeze([...RUN.environment.filter((member) => !OWN.includes(member)), 'underLease']),
  files: Object.freeze([...PREPARE.files, ...RUN.files.filter((member) => !PREPARE.files.includes(member) && !OWN.includes(member))]),
});

const PAGE_UPLOAD_PORTS = Object.freeze({ prepare: PREPARE, run: RUN, operation: OPERATION });

module.exports = { PAGE_UPLOAD_PORTS };
