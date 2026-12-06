'use strict';
// Stand-ins for `az` and `pac` that a test puts first on its child's PATH, for a run of a real pcf command with no real CLI behind it.
//   az   signed out: exits 1 with the Azure CLI's own sign-in error on stderr, as `az account get-access-token` does for a signed-out user.
//        Signed in when the child's env has PCF_FAKE_AZ_TOKEN: `az account get-access-token` then prints that value, as `-o tsv` does.
//   pac  exits 0 with one line on stdout, as a `pac pcf push` that succeeded (the push itself is not what such a test checks).
// Each is a shim in a folder of its own that starts this file with node and its name (the same shapes as helpers/az-guard.js):
//   Windows  az.cmd   @"<node>" "<this file>" az %*      (host/process-runner.js starts a .cmd through cmd.exe, as it does the real az.cmd)
//   other    az       #!/bin/sh + exec "<node>" "<this file>" az "$@"   (mode 0755)
// The suite's own stand-in for az (helpers/az-guard.js) records every call it answers and fails the run on it; a folder put before it
// on PATH is not seen there, which is what a test that wants a signed-out az of its own does.
const fs = require('node:fs');
const path = require('node:path');

if (require.main === module) {
  const name = process.argv[2];
  if (name === 'az') {
    if (process.env.PCF_FAKE_AZ_TOKEN && process.argv.includes('get-access-token')) {
      process.stdout.write(`${process.env.PCF_FAKE_AZ_TOKEN}\n`);
      process.exit(0);
    }
    process.stderr.write("ERROR: Please run 'az login' to setup account.\n");
    process.exit(1);
  }
  process.stdout.write(`fake ${name}: ${process.argv.slice(3).join(' ')}\n`);
  process.exit(0);
}

/**
 * Writes the stand-ins into `dir` (which must exist) and returns `env` with `dir` first on PATH and `.CMD` in PATHEXT.
 * @param {string} dir
 * @param {NodeJS.ProcessEnv} env
 */
function fakeCliEnv(dir, env) {
  // Required here, not at the top: the shim runs this file as its program on every call, and does not need them.
  const { shimFor, withCmdInPathext } = require('./az-guard.js');
  const { withPathFirst } = require('../../host/process-runner.js');
  for (const name of ['az', 'pac']) {
    const quoted = [process.execPath, __filename].map((part) => `"${part}"`).join(' ');
    const shim = shimFor(process.platform, `${quoted} ${name}`);
    const file = path.join(dir, shim.name.replace(/^az/, name));
    fs.writeFileSync(file, shim.text);
    if (shim.mode !== null) fs.chmodSync(file, shim.mode);
  }
  return withCmdInPathext(withPathFirst(env, dir, process.platform), process.platform);
}

module.exports = { fakeCliEnv };
