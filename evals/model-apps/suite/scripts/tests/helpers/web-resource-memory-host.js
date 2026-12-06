'use strict';
// The app folder the web-resource vectors (helpers/web-resource-vectors.js) read, held by the in-memory files port
// (helpers/memory-state-ports.js) instead of a real folder: the engine halves of the reconcile and the content comparison run over
// it, in Node and in a hosting worker's strict realm (engine/tests/helpers/hosted-realm.js), and must answer what the Node bindings
// answered (fixtures/web-resource-golden.json).
//
// It requires nothing (the realm hands it the memory port factory). It adds one thing: a read of a vectors file named in READ_FAILS
// throws, as the Node runner does over fs.readFileSync. Every other answer (the app-folder path, a missing file, a folder, the
// bytes, the UTF-8 read with its replacement characters and its BOM) is the memory port's own.

const APP_DIR = '/memory/app';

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
    appSource: mem.files.appSource,
  });
  return { files, appDir: APP_DIR };
}

module.exports = { memoryAppHost, APP_DIR };
