'use strict'; // @test area=build layer=entry kind=pin
// A module of the build command that an installation cannot load stops an apply before it does anything: the command's entry
// requires it at its top, so the failure is met as the entry loads — for the command line, and for a direct `app.build` request to
// the Node engine host, which loads the entry as the first thing its lease port does. No lease is taken, no workspace is made, the
// Azure CLI is not started, no request is sent, and no journal or status file is written.
//
// The real command and the real request, each in a child process recorded by the route oracle's recorder against its answering
// Dataverse (helpers/engine-app-build-runs.js), with the module made unavailable to every file that requires it.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runBuild, ENV } = require('../helpers/engine-app-build-runs.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const UNLOADABLE = ['engine/support/hash.js', 'scripts/host/engine-build-deps.js'];
const APPLY = ['--env', ENV, '--spec', '@app-spec.json', '--apply', '--non-interactive'];

// A preload that fails every load of one file, whoever asks for it, as a file missing from the installation fails.
function unloadable(dir, file) {
  fs.mkdirSync(dir, { recursive: true });
  const preload = path.join(dir, 'unloadable-preload.js');
  fs.writeFileSync(preload, `'use strict';
const Module = require('node:module');
const realLoad = Module._load;
Module._load = function unloadableLoad(request, parent, isMain) {
  let file = null;
  try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the real load reports it */ }
  if (file === ${JSON.stringify(file)}) throw Object.assign(new Error('planted: cannot load ' + ${JSON.stringify(path.basename(file))}), { code: 'PLANTED_LOAD' });
  return realLoad.apply(this, arguments);
};
`);
  return preload;
}
const azCalls = (run) => (Array.isArray(run.azCalls) ? run.azCalls.length : Number(run.azCalls || 0));

const root = makeTempDir('app-build-unloadable-');
for (const module of UNLOADABLE) {
  for (const [name, what] of [['the build command with --apply', { argv: APPLY }], ['a direct app.build request', { direct: {} }]]) {
    test(`${name} with ${module} unavailable does nothing at all: no lease, no workspace, no sign-in, no request, no journal`, async () => {
      const work = path.join(root, `${path.basename(module, '.js')}-${what.direct ? 'direct' : 'command'}`);
      const run = await runBuild(work, { ...what, preloads: [unloadable(path.join(work, 'plant'), path.join(PLUGIN, ...module.split('/')))] });
      assert.equal(run.exit, 1, run.stdout || run.stderr);
      assert.deepEqual(run.sends, [], 'a request was sent');
      assert.equal(azCalls(run), 0, 'the Azure CLI was started');
      assert.deepEqual(run.marks, [], 'the run changed its folder');
      assert.deepEqual(run.tree.filter((entry) => /maker-workspace|build-log|build-status|\.lock/.test(entry)), [], 'a workspace, a lease, a journal or a status file was left');
      const planted = `planted: cannot load ${path.basename(module)}`;
      if (what.direct) {
        // Answered as a failure that changed nothing, in the load error's own words (full diagnostics are this host's default).
        const answer = JSON.parse(run.stdout.split('\n')[0]);
        assert.deepEqual([answer.ok, answer.error.code, answer.error.outcome, answer.error.message], [false, 'OPERATION_FAILED', 'nothing', planted]);
      } else {
        assert.ok(run.stderr.includes(planted), run.stderr.slice(-300));
      }
    });
  }
}
