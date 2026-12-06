'use strict';
// Load the build writer again, whole. The writer is the facade host/sdk-build.js and the modules it was cut into, host/build-writer/*.js and,
// as each is purified and moved, engine/build/writer/*.js, each its own cached CommonJS module. Evicting the facade alone hands back the cached parts — with the dependencies they bound when they
// were first loaded (a stand-in installed for a test never reaches them) and with their own module state (the protected hookups, the
// spent quarantine acknowledgments, the settled ledgers) — so a test that needs a stand-in for a dependency the writer binds at load, or a
// writer of its own, evicts every part. The cache is put back as it was afterwards: the rest of the test process keeps the writer every
// other test loaded, and the stand-ins stay bound only in the copy this returns.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const FACADE = path.join(LIB, '..', 'host', 'sdk-build.js');
const WRITER_DIR = path.join(LIB, '..', 'host', 'build-writer');
// Where the writer's parts live: the host folder they were cut into (moved there from scripts/lib) and the engine folder they move to. Both are read, so a part is
// found wherever it is while the move is under way, and a folder emptied by the last move (or not made yet) is simply empty.
const WRITER_DIRS = [WRITER_DIR, path.join(LIB, '..', '..', 'engine', 'build', 'writer')];

// Read from the folder, not listed: a part added by a later cut is evicted too, without a change here.
function writerFiles() {
  const partsOf = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(dir, f)) : []);
  return [FACADE, ...WRITER_DIRS.flatMap(partsOf)];
}

// The writer's source, for a test that reads the code it guards: the facade and every part, in writerFiles() order, LF line endings
// (a checkout may give CRLF), joined by a newline. A guard that read host/sdk-build.js reads all of the writer this way, so a call
// moved into any part — or added to a new one — is still in what it reads. `lines` also says, for a line index of the joined text,
// which file and line it is, so a finding can name where it is.
function writerSource() {
  const texts = writerFiles().map((file) => [file, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')]);
  const where = [];
  for (const [file, text] of texts) {
    const rel = path.relative(path.join(LIB, '..', '..'), file).split(path.sep).join('/');
    text.split('\n').forEach((_, i) => where.push(`${rel}:${i + 1}`));
  }
  return { text: texts.map(([, text]) => text).join('\n'), where };
}

// `file`: the module to require once the writer is evicted (the facade by default). `stubs`: absolute module path -> the exports the writer
// is given for that module while it loads. `during(exports)` runs while the fresh copy is still the cached one (for a test that requires
// more of it), and its result is returned.
function loadWriterFresh(file = FACADE, { stubs = {}, during = (exports) => exports } = {}) {
  const evict = writerFiles();
  if (!evict.includes(file)) evict.push(file);
  const saved = new Map([...new Set([...evict, ...Object.keys(stubs)])].map((k) => [k, require.cache[k]]));
  try {
    for (const f of evict) delete require.cache[f];
    for (const [k, exports] of Object.entries(stubs)) {
      const stub = new Module(k, module);
      stub.filename = k;
      stub.loaded = true;
      stub.exports = exports;
      require.cache[k] = stub;
    }
    return during(require(file));
  } finally {
    for (const [k, m] of saved) {
      if (m) require.cache[k] = m;
      else delete require.cache[k];
    }
  }
}

module.exports = { FACADE, WRITER_DIR, WRITER_DIRS, writerFiles, writerSource, loadWriterFresh };
