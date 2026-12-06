'use strict';
// Runs the dashboard scenarios (engine/tests/helpers/dashboard-vectors.js) on the library's Node modules, in a process of its own:
// the recovery workspace's folder (temp-workspace.js makeTempWorkspace, taken when the module loads, and fs.rmSync, read when it
// removes) and the maker SDK module (host/maker-sdk.js, read when an isolate is made) are replaced, before anything loads them, by
// the scenarios' memory world, so no folder is made and no SDK is built. A process of its own because those replacements are
// process-wide. Prints the answers as JSON; `--write <file>` writes them there instead.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../../../engine/tests/helpers/dashboard-vectors.js');

async function main() {
  const world = V.dashboardWorld();
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib');
  require(path.join(lib, '..', 'host', 'temp-workspace.js')).makeTempWorkspace = (prefix) => world.make(prefix);
  const rmSync = fs.rmSync;
  fs.rmSync = (dir, options) => {
    if (!/^scratch-\d+$/.test(String(dir))) return rmSync(dir, options);
    // The library removes its folder with these options only; any other is a change the record must show.
    if (JSON.stringify(options) !== JSON.stringify({ recursive: true, force: true })) world.log.push(`scratch.remove-options ${JSON.stringify(options)}`);
    return world.remove(dir);
  };
  Object.assign(require(path.join(lib, '..', 'host', 'maker-sdk.js')), world.maker);
  const answers = await V.dashboardAnswers({
    recovery: require(path.join(lib, '..', 'host', 'dashboard-recovery-workspace.js')),
    reopen: require(path.join(lib, '..', '..', 'engine', 'features', 'dashboards', 'dashboard-create-reopen.js')),
    plain: require(path.join(lib, '..', 'host', 'dashboard-plain-publication.js')),
    reconcile: require(path.join(lib, '..', 'host', 'dashboard-reconcile.js')),
  }, world);
  const text = JSON.stringify(answers, null, 2);
  const at = process.argv.indexOf('--write');
  if (at > 0) fs.writeFileSync(process.argv[at + 1], `${text}\n`);
  else process.stdout.write(text);
}

main().catch((err) => {
  process.stderr.write(`${(err && err.stack) || err}\n`);
  process.exitCode = 1;
});
