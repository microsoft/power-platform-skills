'use strict';
// The runs the direct app.build pins compare (engine-node-app-build-direct*.test.js): the build command and a direct request to the Node
// engine host's app.build (helpers/engine-app-build-direct.js), each a child process recorded by the route oracle's recorder against the
// same answering Dataverse — the committed cold build's scenario (fixtures/route-oracle/build/scenarios.js `cold-representative`) — and
// what each run sent, signed with, wrote and printed, with the run's folder spelled the same way on every machine (helpers/run-folder.js).
const { PLUGIN_ROOT, TESTS_ROOT, REPO_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('./route-oracle-recorder.js');
const { runFolderNormaliser, runFolderRelative, slashRunPaths } = require('./run-folder.js');
const { ofCreationRecord } = require('./route-oracle-kit.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const RECORDINGS = path.resolve(REPO_ROOT, 'evals', 'model-apps', 'engine', 'recordings', 'route-oracle', 'build');
const SCENARIOS = path.join(TESTS_ROOT, 'scripts', 'tests', 'fixtures', 'route-oracle', 'build', 'scenarios.js');
const DIRECT = 'scripts/tests/helpers/engine-app-build-direct.js';
const TWO_LINKS = path.join(__dirname, 'journal-two-links-preload.js');

// The committed cold build's header: its App Spec, its environment, the token its fake Azure CLI hands out, its seed and its scenario.
const COLD = JSON.parse(fs.readFileSync(path.join(RECORDINGS, 'cold-representative.jsonl'), 'utf8').split(/\r?\n/, 1)[0]);
const ENV = COLD.inputs.environment;
const AMBIENT = COLD.inputs.credentials.token;

/**
 * One run in `work`: the command with `argv`, or (`direct`) the direct request with that argument object. `prepare(appDir)` lays out the
 * app folder (beside the App Spec) before the run starts; `preloads` are loaded into the child; `credentials`: what its fake Azure CLI answers each
 * token request (route-oracle-recorder.js runEntry).
 */
async function runBuild(work, { argv, direct, prepare, preloads = [], credentials = null }) {
  fs.mkdirSync(work, { recursive: true });
  const appDir = path.join(fs.realpathSync.native(work), 'run', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  if (prepare) prepare(appDir);
  const header = {
    ...COLD,
    source: { ...COLD.source, entry: direct ? DIRECT : COLD.source.entry },
    inputs: { ...COLD.inputs, argv: direct ? [JSON.stringify({ env: ENV, ...direct })] : argv },
  };
  const run = await recorder.runEntry({ header, mode: 'record', workDir: work, scenarioModule: SCENARIOS, preloads, credentials, ...(direct ? {} : { buildRoute: null }) });
  const rel = runFolderRelative(run.dirs.run);
  const norm = (text) => slashRunPaths(runFolderNormaliser(run.dirs.run)(text));
  const sends = run.events.filter((e) => e.ev === 'send');
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  return {
    exit: run.exit.status,
    sends: sends.map((e) => `${e.method} ${e.url}`),
    writes: sends.filter((e) => e.method !== 'GET' && e.method !== 'HEAD').length,
    // The ParameterXml of each PublishXml sent, in order, but the one of the solution's creation record, which has tests of its own (a send's body is `{ "text": "{\"ParameterXml\":\"<importexportxml>...\"}" }`).
    publishes: sends.filter((e) => /\/PublishXml$/.test(new URL(e.url).pathname) && !ofCreationRecord(e)).map((e) => { try { return JSON.parse(e.body.text).ParameterXml; } catch { return null; } }),
    bearers: [...new Set(sends.map((e) => (e.headers.find(([name]) => name === 'Authorization') || [])[2]))],
    azCalls: run.azCalls,
    // Every change the run made to its folder (the recorder's marks), relative to the run's folder, sorted: the workspace's writers run
    // side by side, so two runs may make the same changes in another order. A temporary sibling's name carries the process id, a time
    // and a random part (`build-status.json.<pid>.<random>.tmp`, `<name>.json.<pid>.<ms>.<random>.tmp`), which no two runs share.
    marks: run.events.filter((e) => e.ev === 'mark' && typeof e.path === 'string' && rel(e.path) !== null)
      .map((e) => `${e.op} ${rel(e.path).replace(/\.\d+(?:\.[0-9a-z]+)+\.tmp\b/g, '.<tmp>')}`).sort(),
    tree: recorder.listTree(run.dirs.run).map((e) => e.rel),
    // The bytes of every file the run left (the workspace's journal, status file, baseline and the rest), with the run's folder spelled
    // the same way: the recorder's fixed clock and seeded ids make them a function of the build alone, so two runs of one build match. A
    // link (a workspace laid out as one) is not followed: what it points at is not a file the run left.
    files: Object.fromEntries(recorder.listTree(run.dirs.run).filter((e) => !e.dir && fs.lstatSync(e.abs).isFile()).map((e) => [e.rel, norm(fs.readFileSync(e.abs, 'utf8'))])),
    stdout: norm(read(run.dirs.stdout)),
    stderr: norm(read(run.dirs.stderr)),
  };
}

module.exports = { runBuild, ENV, AMBIENT, TWO_LINKS };
