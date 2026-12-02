'use strict';
// The app folder the web-resource vectors (helpers/web-resource-vectors.js) read, held by the in-memory files port
// (helpers/memory-state-ports.js) instead of a real folder: the engine halves of the reconcile and the content comparison run over
// it, in Node and in a hosting worker's strict realm (engine/tests/helpers/hosted-realm.js), and must answer what the Node bindings
// answered (fixtures/web-resource-golden.json).
//
// It requires nothing (the realm hands it the memory port factory), and adds two things the memory port leaves to its host, both
// the Node files port's own behaviour, not the engine's:
//   - a `\` in a contentPath is a separator (lib/app-source-path.js reads 'scripts\lf.js' as 'scripts/lf.js' on every platform);
//   - a path that escapes the app folder is refused with the Node resolver's whole sentence, where the memory port says only its
//     first half ('must be an app-folder-confined relative path').
// It also makes a read of a vectors file named in READ_FAILS throw, as the Node runner does over fs.readFileSync. Every other answer
// (a missing file, a folder, the bytes, the UTF-8 read with its replacement characters and its BOM) is the memory port's own.

const APP_DIR = '/memory/app';
const NODE_INVALID = 'must be an app-folder-confined relative path (no parent escape, rooted or drive path, or alternate stream)';

// A url port is never asked for by these modules; the memory port would otherwise load Node's.
const NO_URL = Object.freeze({ parse() { throw new Error('the web-resource modules parse no URL'); } });

/**
 * @param {(root: string, options: object) => { files: object }} createMemoryStatePorts
 * @param {Record<string, number[]>} FILES the app folder's files as bytes (web-resource-vectors.js FILES)
 * @param {(file: string) => Error | null} readFailure the error a read of `file` throws instead of reading it (web-resource-vectors.js)
 */
function memoryAppHost(createMemoryStatePorts, FILES, readFailure) {
  const mem = createMemoryStatePorts('/memory', { url: NO_URL });
  for (const rel of Object.keys(FILES)) {
    const file = `${APP_DIR}/${rel}`;
    mem.files.mkdirp(file.slice(0, file.lastIndexOf('/')));
    mem.files.writeAtomic(file, Uint8Array.from(FILES[rel]));
  }
  const files = Object.freeze({
    readText(file) {
      const err = readFailure(file);
      if (err) throw err;
      return mem.files.readText(file);
    },
    appSource(root, rel) {
      try {
        return mem.files.appSource(root, typeof rel === 'string' ? rel.replace(/\\/g, '/') : rel);
      } catch (err) {
        if (err && err.reason === 'invalid-path') err.message = NODE_INVALID;
        throw err;
      }
    },
  });
  return { files, appDir: APP_DIR };
}

module.exports = { memoryAppHost, APP_DIR };
