'use strict';
// The short check, for every change of the plugin: this checkout beside the released version, on Linux. The tools of the full comparison, each with little:
//   scenarios   the suite's own scenarios on both versions, held to reviewed/linux.json (surface.js --suite)
//   specs       the App Specs the released version accepts and this one refuses (spec-check.js)
//   hand-overs  what a maker of the release has when the plugin is updated: an app, a stopped build and a row repair, taken over by this version, and the app
//               handed back; each with the same work inside this version beside it (cross-version.js, these cells only)
//
//   node .github/release-comparison/short-check.js [--only scenarios,specs,hand-overs] [--jobs <n>] --out <folder>
//
// --out keeps a folder of each with all it found, and the rows that would explain what no list explains yet.
// Exit code: 0 all passed, 1 one failed, 2 a check could not be made.
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { options, run, say } = require('./lib/setup.js');

const CELLS = ['P>T built rebuild-same-command', 'P>T built teardown', 'P>T cut-webresource rebuild-twice', 'P>T fix-planned fix-apply', 'P>T fix-applied fix-revert', 'relay P>T>P'];

run((argv) => {
  const o = options(argv, { valued: ['only', 'jobs', 'out'] });
  const jobs = ['--jobs', o.jobs || String(os.availableParallelism())];
  const parts = { scenarios: ['surface.js', '--plugin', 'model-apps', '--suite', ...jobs], specs: ['spec-check.js'], 'hand-overs': ['cross-version.js', '--cells', CELLS.join(), ...jobs] };
  const codes = (o.only ? o.only.split(',') : Object.keys(parts)).map((name) => {
    const started = Date.now();
    const [script, ...more] = parts[name];
    const { status } = spawnSync(process.execPath, [path.join(__dirname, script), ...more, '--head', 'HEAD', '--out', path.resolve(o.out, name)], { stdio: 'inherit', windowsHide: true });
    say(`== ${name}: exit ${status}, ${Math.round((Date.now() - started) / 1000)} s\n`);
    return [0, 1].includes(status) ? status : 2;
  });
  return Math.max(...codes);
});
