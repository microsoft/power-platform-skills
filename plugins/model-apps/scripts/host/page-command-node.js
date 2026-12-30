'use strict';
// The Node ports of the page commands (engine/features/pages/page-commands.js, engine/contract/page-command-ports.js) for scripts/genpage.js:
// the page backend the command line made, and this machine's disk. The safe writes and the compiler refresh are the functions the command
// line captured when it was loaded (`captured`), each called bare; so are the `fs` and `path` modules, whose methods are looked up at each
// call, as the command line looked them up.

// The page backend's methods, each called on the backend as the command line called it.
function backendPort(genpage, prepareCompilerRefresh, env, records) {
  return {
    enumerateEnv: (...args) => genpage.enumerateEnv(...args),
    enumeratePages: (...args) => genpage.enumeratePages(...args),
    read: (...args) => genpage.read(...args),
    runtimeTypes: (...args) => genpage.runtimeTypes(...args),
    describe: (...args) => genpage.describe(...args),
    baseLanguage: (...args) => genpage.baseLanguage(...args),
    // A page an upload created and did not place is recorded on this machine (host/page-create-record.js): the placement of that page removes the record.
    placeInApp: (appId, options) => {
      const [page] = records && options && Array.isArray(options.pages) ? options.pages : [];
      return (page ? records().watchedBackend(genpage, { env, appId, pageId: page.pageId }) : genpage).placeInApp(appId, options);
    },
    removeFromApp: (...args) => genpage.removeFromApp(...args),
    delete: (...args) => genpage.delete(...args),
    // The vendored compiler parses the source: the CLI takes no compiler of its own, and only syntax is checked (host/compiler-refresh.js).
    compilerRefresh: (input) => prepareCompilerRefresh(input, { genpage }),
  };
}

function filesPort({ fs, path, assertSafeOutputDir, assertPlainFileTarget, writeFileSafe, removeFileSafe, sameFile }) {
  return {
    resolve: (p) => path.resolve(p),
    dirname: (p) => path.dirname(p),
    join: (folder, name) => path.join(folder, name),
    // lstat, not `fs.existsSync`: existsSync follows a link and answers "no" for a DANGLING one (a link whose target is missing), which
    // would let a pre-flight skip the very entry it exists to refuse, and the write would then refuse it after the pages before it had
    // been written. Any answer but "nothing there" - an unreadable entry, a file where a folder should be - counts as present, so it
    // reaches `assertSafeOutputDir`, which refuses it in its own words.
    isThere: (target) => {
      try {
        fs.lstatSync(target);
        return true;
      } catch (error) {
        return !(error && error.code === 'ENOENT');
      }
    },
    outputFolder: (...args) => assertSafeOutputDir(...args),
    plainFileTarget: (...args) => assertPlainFileTarget(...args),
    sameFile: (...args) => sameFile(...args),
    // Only asked for a name `assertPlainFileTarget` has passed: a regular file with one name, or none.
    readBytes: (file) => {
      try {
        return fs.readFileSync(file);
      } catch (error) {
        if (error && error.code === 'ENOENT') return null;
        throw error;
      }
    },
    // utf8 keeps a byte order mark as U+FEFF: the page holds its text exactly (download writes it so), so a BOM the page has is compared,
    // not dropped.
    readText: (file) => fs.readFileSync(file, 'utf8'),
    writeText: (target, text) => writeFileSafe(target, text, { encoding: 'utf8' }),
    removeFile: (target) => removeFileSafe(target),
  };
}

// `env` (the environment's origin) names the records of a create, and `records` loads host/page-create-record.js, which keeps them: this module reaches no file store.
function pageCommandPorts(genpage, captured, env, records, warn) {
  return { environment: backendPort(genpage, captured.prepareCompilerRefresh, env, records), files: filesPort(captured), ...(warn ? { warn } : {}) };
}

module.exports = { pageCommandPorts };
