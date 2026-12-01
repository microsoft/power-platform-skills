'use strict';
// Load the build writer again, whole. The writer is the facade lib/sdk-build.js and the modules it was cut into, lib/build-writer/*.js,
// each its own cached CommonJS module. Evicting the facade alone hands back the cached parts — with the dependencies they bound when they
// were first loaded (a stand-in installed for a test never reaches them) and with their own module state (the protected hookups, the
// spent quarantine acknowledgments, the settled ledgers) — so a test that needs a stand-in for a dependency the writer binds at load, or a
// writer of its own, evicts every part. The cache is put back as it was afterwards: the rest of the test process keeps the writer every
// other test loaded, and the stand-ins stay bound only in the copy this returns.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const LIB = path.join(__dirname, '..', '..', 'lib');
const FACADE = path.join(LIB, 'sdk-build.js');
const WRITER_DIR = path.join(LIB, 'build-writer');

// Read from the folder, not listed: a part added by a later cut is evicted too, without a change here.
function writerFiles() {
  return [FACADE, ...fs.readdirSync(WRITER_DIR).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(WRITER_DIR, f))];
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

module.exports = { FACADE, WRITER_DIR, writerFiles, loadWriterFresh };
