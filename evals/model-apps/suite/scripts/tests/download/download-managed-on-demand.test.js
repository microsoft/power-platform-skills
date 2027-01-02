'use strict'; // @test area=download layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The managed restore's modules are loaded by a managed download alone (scripts/host/app-read-download.js managedParts): the ten
// files helpers/managed-load-probe.js MANAGED_MODULES names first-load about 120 modules (entity provisioning, the form and dashboard
// reconcilers, the managed feature contract, ...), none of which a plain download calls, and loading them made a one-page download
// read, compile and keep that much more code. What this holds (the boundary is in plugins/model-apps/AGENTS.md, "Download: the
// managed restore is loaded on demand"):
//
//   a plain one-page download (memory-budget `download small`: every read answered in one page of results, no continuation;
//   the app has no generative page) succeeds and writes what only a download writes, loads none of the ten, and loads no more
//   plugin modules than PLAIN_DOWNLOAD_MODULES;
//   a managed download has loaded all ten when it sends its first request (WhoAmI, the sign-in check);
//   a damaged managed module fails a managed download first: ahead of a refused double and of an earlier spec that cannot be read,
//   with nothing sent - and, for a caller of readForDownload, before the stale page stages in <out> are cleaned up.
//
// Each scenario runs in a process of its own (helpers/managed-load-probe.js), so the module cache is the command's alone.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runFolderRelative } = require('../helpers/run-folder.js');
const { measure } = require('../helpers/memory-budget.js');
const { MANAGED_MODULES } = require('../helpers/managed-load-probe.js');
const { deadPid } = require('../helpers/kill-target-client.js');
const { onceOwnerGone, reuseNote } = require('../helpers/pid-gone.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const PROBE = path.join(SORTED_TESTS_DIR, 'helpers', 'managed-load-probe.js');
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'module-count-preload.js');
const pluginRelative = runFolderRelative(PLUGIN);
const DAMAGED = 'managed-load-probe: declared-form-io.js is damaged';

// The plugin files (.js and .json) a plain one-page download's process had loaded when it exited, as a ceiling with no head-room
// (the convention of command-module-count.test.js): measured on Windows with Node 26 when the ten were made to load on demand. It
// was 422 while app-read-download.js required them at its top. Lower it when a change lowers the count; raise it only with the
// reason in the change. `MODULE_COUNT_PRINT=1` prints the count. 304 (from 303) since change-set responses are read by
// engine/transport/change-set-answer.js, which engine/transport/dataverse-requests.js loads. 305 since a Ctrl+C while the sign-in runs ends
// the Azure CLI (host/node/exit-cleanup.js, which host/node/engine-node-tokens.js loads): it went on running before.
// Keeping the on-demand parser and request helper on the combined route brings this to 301.
const PLAIN_DOWNLOAD_MODULES = 301;

function probe(scenario, outDir, store, damage, stageOwner) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync(process.execPath, [PROBE, scenario, outDir, store, ...(damage ? ['--damage', damage] : []), ...(stageOwner ? ['--stage-owner', String(stageOwner)] : [])], {
    encoding: 'utf8', timeout: 120000, env: { ...env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(r.status, 0, `${scenario}: the probe failed\n${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}

test('a plain one-page download succeeds, loads none of the managed restore\'s modules, and loads no more than its pin', async () => {
  let seeded = null;
  const continued = [];
  const measured = await measure({
    command: 'download', input: 'small', traceGc: false,
    nodeFlags: ['--require', PRELOAD],
    env: (run) => ({ MODULE_COUNT_FILE: path.join(run, 'modules.jsonl') }),
    // The harness seeds out/app-spec.json with the input spec (the earlier spec the download reads), so a field of that file proves
    // the download wrote it only where the seed does not hold it. The seed is kept here, before the run, to hold that true.
    prepare: (run) => {
      seeded = {
        spec: JSON.parse(fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8')),
        baseline: fs.existsSync(path.join(run, 'out', '.maker-workspace', 'last-applied.json')),
      };
    },
    // A continuation read carries the service's $skiptoken (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results).
    observe: (arrival) => { if (/[?&]\$skiptoken=/i.test(arrival.url)) continued.push(arrival.url); },
    inspect: ({ run }) => ({
      records: fs.readFileSync(path.join(run, 'modules.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
      spec: JSON.parse(fs.readFileSync(path.join(run, 'out', 'app-spec.json'), 'utf8')),
      baseline: fs.existsSync(path.join(run, 'out', '.maker-workspace', 'last-applied.json')),
    }),
  });
  assert.equal(measured.status, 0, measured.stderr.slice(-2000));
  // The success payload is one JSON line, e.g. (the run folder redacted):
  //   {"ok":true,"spec":"<run>\\out\\app-spec.json","pages":0,"entities":1,"webResources":0,"droppedSubareas":0,"notRoundTripped":{...}}
  const answers = measured.stdout.split(/\r?\n/).filter((line) => line.startsWith('{"ok":'));
  assert.equal(answers.length, 1, `one answer line\n${measured.stdout}`);
  const answer = JSON.parse(answers[0]);
  assert.equal(answer.ok, true, 'the download answered success');
  assert.match(answer.spec, /[\\/]out[\\/]app-spec\.json$/, 'the spec it wrote is <out>/app-spec.json');
  assert.equal(answer.entities, 1, 'the one table was read');
  // "One-page" is one page of RESULTS: no read needed a continuation. The app has no generative page, so `pages` is 0.
  assert.equal(answer.pages, 0, 'no generative page: the one page is a page of results, not an app page');
  assert.deepEqual(continued, [], 'every read was answered in one page of results');
  const { records, spec, baseline } = measured.inspected;
  assert.ok(seeded, 'the seed was read before the run');
  assert.equal(seeded.spec.app.uniqueName, undefined, 'the seed names no app unique name');
  assert.equal('descriptionInventory' in seeded.spec, false, 'the seed holds no description inventory');
  assert.equal(seeded.baseline, false, 'the seed has no deployed baseline');
  assert.equal(spec.app.uniqueName, 'contoso_memoryreview', 'the download wrote the app it read');
  assert.ok(spec.descriptionInventory && typeof spec.descriptionInventory === 'object', 'the download wrote the description inventory');
  assert.equal(baseline, true, 'the download wrote its deployed baseline');
  const own = records.filter((record) => pluginRelative(record.main) === 'scripts/download-model-app.js');
  assert.equal(own.length, 1, 'one process ran the download');
  const loaded = own[0].loaded.map(pluginRelative).filter((m) => m !== null);
  if (process.env.MODULE_COUNT_PRINT) process.stdout.write(`plain one-page download: ${loaded.length} plugin modules at exit\n`);
  assert.deepEqual(MANAGED_MODULES.filter((m) => loaded.includes(m)), [], 'none of the managed restore\'s modules');
  // A host-signed read's own modules are loaded only for a port whose host signs: a local download's port is engine-signed.
  assert.deepEqual(['engine/ports/http-signed.js', 'engine/transport/host-signed-run.js'].filter((m) => loaded.includes(m)), [], 'none of a host-signed read\'s modules');
  assert.ok(loaded.length <= PLAIN_DOWNLOAD_MODULES, `${loaded.length} plugin modules loaded, more than the pin of ${PLAIN_DOWNLOAD_MODULES}`);
});

test('a managed download has loaded every module of the managed restore when it sends WhoAmI, its first request', () => {
  const dir = makeTempDir('managed-on-demand-');
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  const r = probe('whoami', out, path.join(dir, 'bindings.json'));
  assert.equal(r.first, '/api/data/v9.2/WhoAmI');
  assert.deepEqual(r.loadedAtFirst, [...MANAGED_MODULES]);
});

test('a damaged managed module fails a managed download ahead of a refused double and of an earlier spec that cannot be read, with nothing sent', () => {
  const dir = makeTempDir('managed-on-demand-');
  const store = path.join(dir, 'bindings.json');
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  // Intact, each case stops on its own check, so the damaged runs below are told apart from them.
  assert.deepEqual(probe('double', out, store), { error: 'download main: makeDownloadSdk is a double of the older read\'s parts, which this run does not take; hand the run a transport', requests: 0, emitted: [] });
  assert.deepEqual(probe('double', out, store, 'declared-form-io.js'), { error: DAMAGED, requests: 0, emitted: [] }, 'the import error, not the double\'s refusal');
  const unreadable = path.join(dir, 'unreadable');
  fs.mkdirSync(path.join(unreadable, 'app-spec.json'), { recursive: true });
  assert.deepEqual(probe('prior', unreadable, store), { error: null, requests: 0, emitted: [{ ok: false, code: 'prior-spec-unreadable' }] });
  assert.deepEqual(probe('prior', unreadable, store, 'declared-form-io.js'), { error: DAMAGED, requests: 0, emitted: [] }, 'the import error, not the earlier spec\'s refusal');
});

test('readForDownload called with managed options meets a damaged managed module before it cleans up a stale page stage, and sends nothing', async () => {
  const dir = makeTempDir('managed-on-demand-');
  const store = path.join(dir, 'bindings.json');
  // A stage a stopped download left (scripts/host/node/page-tree-swap.js removeStalePageStages): its owner gone, unchanged for two days.
  const gone = deadPid();
  const staged = (out) => {
    fs.mkdirSync(out);
    const stage = path.join(out, `.download-pages.${gone}.0a1b2c3d.tmp`);
    fs.mkdirSync(stage);
    const old = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(stage, old, old);
    return stage;
  };
  const intact = path.join(dir, 'intact');
  const intactStage = staged(intact);
  const { stage, error } = await onceOwnerGone(gone, () => probe('direct', intact, store, undefined, gone));
  assert.equal(fs.existsSync(intactStage), false, `an intact run removes the stale stage: owner ${stage.owner}; removal attempts ${stage.removals.join(', ') || 'none'}${reuseNote(gone, stage.ranAs)}${error ? `; download: ${error}` : ''}`);
  assert.equal(stage.owner, 'gone', 'the intact run checked the owner before removing the stage');
  const damaged = path.join(dir, 'damaged');
  const damagedStage = staged(damaged);
  const { stage: damagedRun, ...outcome } = probe('direct', damaged, store, 'declared-form-io.js', gone);
  assert.deepEqual(outcome, { error: DAMAGED, requests: 0, emitted: [] });
  assert.deepEqual([damagedRun.owner, damagedRun.removals], ['not checked', []], 'the damaged import stops before cleanup');
  assert.equal(fs.existsSync(damagedStage), true, 'the stale stage is still there');
});
