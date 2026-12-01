'use strict';
// The `scratch` port for a Node host: a throwaway folder for a run that keeps nothing (the SDK's required workspace storage of a read).
//   make(prefix)  a fresh folder whose name starts with `prefix`, in the plugin's own folder of the OS temp directory, with a record of
//                 whose it is (lib/temp-workspace.js makeTempWorkspace: a run that is killed cannot remove it, and the next run does)
//   remove(dir)   the folder and all it holds; a folder already gone is not an error (fs.rmSync with `force`)
// Both are looked up when they are called, not when the port is made: lib/temp-workspace.js is loaded only by a host that makes a
// folder, and a test that replaces `fs.rmSync` sees its replacement called. Callers take it as the `scratch` key, ports/scratch.js, which
// scripts/host/node/ports.js does not compose: temp-workspace reaches child_process (its folder ACL runs icacls), and composing the
// key there would make every importer of the factory reach it.
const fs = require('node:fs');

function createNodeScratch() {
  return Object.freeze({
    make: (prefix) => require('../../lib/temp-workspace.js').makeTempWorkspace(prefix),
    remove: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
  });
}

module.exports = { createNodeScratch };