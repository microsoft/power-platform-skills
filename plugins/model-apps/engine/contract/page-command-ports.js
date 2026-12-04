'use strict';
// The ports of the page commands (engine/features/pages/page-commands.js): data only, one set per command, so each command takes exactly
// the members it uses. A member that is asked about the environment returns a promise; the files members are synchronous and throw a
// refusal as the file system (or the safe write it stands for) throws it, with its `code`.
//   environment — the page backend the command line made (host/genpage-sdk.js), each member its method of the same name:
//     enumerateEnv()                       every page of the environment: { ok, pages: [{ pageId, name }] } or { ok: false, code, error };
//     enumeratePages(appId, options)       the pages in an app's navigation, published or saved: { ok, pages: [{ pageId, name }] } or a refusal;
//     read(pageId)                         one page whole (its files, name and configuration), thrown when it cannot be read;
//     runtimeTypes(dataSources, options)   the TypeScript declarations of the tables, as text;
//     describe(pageId) / baseLanguage()    a page's name and tables / the environment's base language code;
//     placeInApp(appId, plan) / removeFromApp(appId, pageId, options) / delete(pageId, options)   the backend's writes, each answering
//                                          what it did or throwing what it knows of it;
//     compilerRefresh(input)               the compiler refresh of one page (host/compiler-refresh.js) over that backend.
//   files — the maker's disk:
//     resolve(p) / dirname(p) / join(folder, name)   `p` made absolute against the working folder / its folder / a path in a folder;
//     isThere(p)                           whether ANY entry is at `p` (lstat: a dangling link is there);
//     outputFolder(p, options)             the folder made safe to write in (host/safe-fs.js assertSafeOutputDir), its real path;
//     plainFileTarget(p)                   refuses a name that is not a plain file or nothing (assertPlainFileTarget);
//     sameFile(a, b)                       whether two names are one file (sameFile);
//     readBytes(p)                         the bytes there, or null when there is no such file; readText(p) the file as UTF-8;
//     writeText(p, text)                   the text written safely as UTF-8 (writeFileSafe), the path written;
//     removeFile(p)                        the file removed if it is there (removeFileSafe): whether it was.
const ENV = (...members) => Object.freeze({ environment: Object.freeze(members) });

const PAGE_COMMAND_PORTS = Object.freeze({
  list: ENV('enumerateEnv', 'enumeratePages'),
  download: Object.freeze({
    environment: Object.freeze(['enumeratePages', 'read']),
    files: Object.freeze(['join', 'isThere', 'outputFolder', 'plainFileTarget', 'readBytes', 'writeText', 'removeFile']),
  }),
  types: Object.freeze({
    environment: Object.freeze(['runtimeTypes']),
    files: Object.freeze(['resolve', 'dirname', 'isThere', 'outputFolder', 'plainFileTarget', 'writeText']),
  }),
  'add-to-app': ENV('describe', 'baseLanguage', 'placeInApp'),
  'remove-from-app': ENV('removeFromApp'),
  delete: ENV('delete'),
  'prepare-compiler-refresh': Object.freeze({
    environment: Object.freeze(['compilerRefresh']),
    files: Object.freeze(['resolve', 'dirname', 'isThere', 'outputFolder', 'plainFileTarget', 'sameFile', 'readText', 'writeText']),
  }),
});

module.exports = { PAGE_COMMAND_PORTS };
