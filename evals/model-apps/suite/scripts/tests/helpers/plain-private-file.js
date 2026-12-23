'use strict';
// For the tests that are about what the import does WITH the settings copy it gives pac — not about how the copy is made private. The real `createPrivateFile` (host/private-folder.js) asks Windows for an
// access list: `whoami`, `cacls` and, once a process, the Windows PowerShell helper that replaces the folder's list — about a second for each copy made by a process of its own —, and a test that reaches pac
// through the importer makes one. The way it is made is pinned where it is the subject: private-folder-lockdown.test.js (the rule, over a stand-in for the machine, and the real programs) and
// solution-settings-snapshot.test.js (the real import, the result read back through another route).
//
// `install()` puts a plain exclusive create in its place — the same `wx` and mode 0600 the real one uses to create the file — and must run BEFORE solution-settings.js is loaded: the script takes the function
// when it loads. A test that wants the real one passes `privateFile: realCreatePrivateFile` among the importer's dependencies. The preload (fake-power-platform-preload.js) installs it for a child process
// unless its configuration says `realPrivateFolder`.
const fs = require('node:fs');
const path = require('node:path');

// The tests that use this are also run against the script as it was before host/private-folder.js existed, to see which of them fail there (the regression tests of the change that added it): in a tree without
// the module there is nothing to replace, and the importer makes its copy as it did.
let privateFolder = null;
try {
  privateFolder = require('../../../../../../plugins/model-apps/scripts/host/private-folder.js');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

const realCreatePrivateFile = privateFolder ? privateFolder.createPrivateFile : undefined;

function plainCreatePrivateFile(dir, name, bytes) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  return file;
}

// The folder the copy is made in, the plain way: what the importer's workspace maker does without the lock-down's own maker.
function plainMakePrivateTempFolder(start) {
  return fs.mkdtempSync(start);
}

function install() {
  if (!privateFolder) return;
  privateFolder.createPrivateFile = plainCreatePrivateFile;
  // A tree from before the lock-down made the folder itself has no such maker, and nothing to replace.
  if (privateFolder.makePrivateTempFolder) privateFolder.makePrivateTempFolder = plainMakePrivateTempFolder;
}

module.exports = { install, realCreatePrivateFile, plainCreatePrivateFile };
