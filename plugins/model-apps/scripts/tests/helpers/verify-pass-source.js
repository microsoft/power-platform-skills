'use strict';
// The verify pass's source, for the tests that hold it to a rule by reading it (a query filter it must use, a module it must ask, the
// check kinds it emits). The pass is engine/verify/verify-spec.js and the family modules it was cut into; scripts/host/verify-spec.js
// is only its Node binding, so a scan of that file finds nothing and would pass whatever the pass did.
//
// The files are the coordinator and every engine/verify/ module it requires, followed transitively: a family module added later is
// scanned without editing a list. A require is matched in the one form these modules use, e.g.
//   const { registerViews } = require('./view-checks.js');
// (a require of a module outside engine/verify/ — '../features/…' — is not followed: those modules are not the pass). A file that is
// missing throws when it is read, so a scan whose target moved fails instead of finding nothing.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const VERIFY_DIR = path.join(PLUGIN_ROOT, 'engine', 'verify');
const COORDINATOR = 'verify-spec.js';

function verifyPassFiles() {
  const found = [COORDINATOR];
  for (let i = 0; i < found.length; i++) {
    const text = fs.readFileSync(path.join(VERIFY_DIR, found[i]), 'utf8');
    for (const m of text.matchAll(/\brequire\('\.\/([a-z0-9-]+\.js)'\)/g)) if (!found.includes(m[1])) found.push(m[1]);
  }
  return found.map((file) => path.join(VERIFY_DIR, file));
}

// { files: absolute paths, text: their sources joined, CRLF read as LF (a checkout may convert line ends) }
function verifyPassSource() {
  const files = verifyPassFiles();
  return { files, text: files.map((file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).join('\n') };
}

module.exports = { verifyPassFiles, verifyPassSource };
