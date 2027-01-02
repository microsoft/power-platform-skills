'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node environment of app.verify — the command's own (scripts/host/verify-node.js commandVerifyEnvironment, over what
// scripts/verify-model-app.js took from its modules as it loaded) — held to the conformance cases (engine/tests/port-conformance/
// verify-environment.js) the in-memory environment passes too, so the bare-V8 proof of app.verify, which runs over the in-memory one,
// says what the command line's does. Every folder is in this test's own temporary folder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerVerifyEnvironmentConformance } = require('../../../engine/tests/port-conformance/verify-environment.js');
// The command makes its environment as it loads, as the dispatcher has it load (host/engine-node-host.js).
require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { commandVerifyEnvironment } = require('../../../../../../plugins/model-apps/scripts/host/verify-node.js');

registerVerifyEnvironmentConformance('node', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-env-conformance-'));
  const existing = path.join(root, '.maker-workspace');
  fs.mkdirSync(existing);
  fs.mkdirSync(path.join(root, 'target'));
  let link = path.join(root, 'link');
  try {
    // A junction needs no privilege on Windows; elsewhere it is a symbolic link to a directory.
    fs.symlinkSync(path.join(root, 'target'), link, 'junction');
  } catch {
    link = null;
  }
  return {
    port: commandVerifyEnvironment(),
    folders: { existing, missing: path.join(root, 'none'), link },
    specPath: path.join(root, 'app-spec.json'),
    specFolder: root,
    done() { fs.rmSync(root, { recursive: true, force: true }); },
  };
});
