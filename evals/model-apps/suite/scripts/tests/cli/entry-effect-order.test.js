'use strict'; // @test area=cli layer=entry kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Pins WHEN each entry script that hosts the engine does what a maker or the service can see: for every command-line case its goldens
// run (helpers/cli-cases-*.js and the read pins' extra cases), the order of its requests, the files it writes, renames or removes,
// and its stdout and stderr, as recorded by helpers/effect-order-preload.js. The goldens pin WHAT is printed, written and sent; this
// pins the interleaving, so requiring a module at its point of use instead of at start-up cannot move an effect across a request
// (or a file write across the output) unnoticed. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
//
// What a default run replays. All the cases take minutes (a child process each), so by default each script replays a SAMPLE picked
// from the golden: its --help, its normal run (exit 0) with the most effects, and its run with the most requests — the ones where a
// module loaded at its point of use has a request, a file or a stretch of output to move. Every case of the golden is still checked
// to be one the case files make (and every case they make to be in the golden), without running it. EFFECT_ORDER_FULL=1 replays them
// all, as UPDATE_GOLDENS=1 does; run it after a change to when an entry script loads what it needs.
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCases, refuseSystemEnded } = require('../helpers/cli-characterization.js');
const reads = require('../helpers/cli-cases-env-reads.js');
const writes = require('../helpers/cli-cases-env-writes.js');
const tools = require('../helpers/cli-cases-host-tools.js');
const { extraReadPinCases } = require('../helpers/read-pin-cases.js');
const { extraReadsPinCases } = require('../helpers/reads-pin-cases.js');
const { extraEffectOrderCases } = require('../helpers/effect-order-cases.js');
const pageFiles = require('../helpers/cli-cases-page-files.js');
const os = require('node:os');
const { GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');

const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'effect-order-preload.js');
const GENERIC_FAKE = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');
const GOLDEN = path.join(GOLDEN_DIR, 'effect-order-entries.json');
const FULL = UPDATE || process.env.EFFECT_ORDER_FULL === '1';

// The entry scripts that construct the engine (and data-fix.js, the bulk-write entry): the ones whose start-up loads modules lazily.
const SCRIPTS = [
  'add-page-to-solution.js', 'ai-preflight.js', 'apps.js', 'build-model-app.js', 'connector.js', 'create-connection-reference.js',
  'data-fix.js', 'dataverse-request.js', 'download-model-app.js', 'generate-page-manifest.js', 'genpage-base.js',
  'genpage-plan-provenance.js', 'genpage-shared-check.js', 'genpage-upload.js', 'genpage-worker-output.js', 'genpage.js',
  'get-lookup-metadata.js', 'lint-app-spec.js', 'list-command-states.js', 'list-connections.js', 'list-custom-apis.js',
  'list-dataverse-operations.js', 'list-languages.js', 'list-tables.js', 'modelapps.js', 'plan-app-promotion.js', 'preview-app.js',
  'preview-form.js', 'promote-intent-pages.js', 'provision-entities.js', 'provision-solution.js', 'solution-settings.js', 'solutions.js',
  'teardown-model-app.js', 'verify-model-app.js', 'write-app-spec-doc.js', 'write-page-plan.js',
];

function pinnedCases(logDir) {
  const seen = new Set();
  return [...reads.all(), ...writes.all(), ...tools.all(), ...extraReadPinCases(), ...extraReadsPinCases(), ...extraEffectOrderCases(), ...pageFiles()]
    .filter((c) => SCRIPTS.includes(c.script))
    .filter((c) => !seen.has(`${c.script}\0${c.id}`) && seen.add(`${c.script}\0${c.id}`))
    .map((c, i) => {
      const log = path.join(logDir, `${i}.json`);
      const env = (ctx) => ({
        ...(typeof c.env === 'function' ? c.env(ctx) : (c.env || {})),
        // As in reads-pinned.test.js: over the generic fake the az-token client reads the fake's token at call time.
        ...(c.id.startsWith('fake/') && c.preload === GENERIC_FAKE ? { WRITE_PIN_AZ_TOKEN: '1' } : {}),
        WRITE_PIN_INNER_PRELOAD: c.preload || '',
        EFFECT_ORDER_LOG: log,
      });
      return { ...c, preload: PRELOAD, env, log };
    });
}

// An event list ends [requestsSoFar, 'end'], so its last entry's first field is how many requests the run sent.
const requestsOf = (record) => (record.events ? record.events[record.events.length - 1][0] : 0);
const effectsOf = (record) => (record.events ? record.events.length : 0);

// The sample a default run replays: per script, `contract/help`, the normal run with the most effects and the run with the most
// requests (the first in id order on a tie), picked from the golden — so it is the same on every machine and moves only with it.
function sampleOf(expected) {
  const keep = new Set();
  for (const [script, byId] of Object.entries(expected)) {
    const ids = Object.keys(byId).sort();
    const most = (pick, measure) => ids.filter(pick).reduce((best, id) => (best === null || measure(byId[id]) > measure(byId[best]) ? id : best), null);
    const picked = [ids.includes('contract/help') ? 'contract/help' : null, most((id) => byId[id].exit === 0, effectsOf), most(() => true, requestsOf)];
    for (const id of picked) if (id !== null) keep.add(`${script}\0${id}`);
  }
  return keep;
}

function run(cases) {
  const work = makeTempDir('effect-order-');
  // Each case is its own child process; the sample runs wider than the full set, which keeps the concurrency it was recorded at.
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const concurrency = FULL ? 2 : Math.max(2, Math.min(6, cpus - 1));
  return runCases(path.join(work, 'runs'), cases, { concurrency }).then((records) => {
    const out = {};
    for (const c of cases) {
      const r = records[c.script][c.id];
      (out[c.script] = out[c.script] || {})[c.id] = { exit: r.exit, events: fs.existsSync(c.log) ? JSON.parse(fs.readFileSync(c.log, 'utf8')) : null };
    }
    return out;
  });
}

test('every entry script that hosts the engine does what it does in the order its pin recorded', { timeout: 30 * 60 * 1000 }, async () => {
  const logDir = path.join(makeTempDir('effect-order-logs-'), 'logs');
  fs.mkdirSync(logDir);
  const every = pinnedCases(logDir);
  const expected = UPDATE ? null : JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const sample = FULL ? null : sampleOf(expected);
  const records = await run(FULL ? every : every.filter((c) => sample.has(`${c.script}\0${c.id}`)));
  if (UPDATE) {
    for (const script of Object.keys(records)) refuseSystemEnded(script, path.basename(GOLDEN), records[script]);
    const lines = Object.keys(records).sort().map((s) => `  ${JSON.stringify(s)}: {\n${Object.keys(records[s]).sort()
      .map((id) => `    ${JSON.stringify(id)}: ${JSON.stringify(records[s][id])}`).join(',\n')}\n  }`);
    fs.writeFileSync(GOLDEN, `{\n${lines.join(',\n')}\n}\n`);
    return;
  }
  const problems = [];
  // The case files and the golden name the same cases, whether or not this run replays them all.
  const made = new Set(every.map((c) => `${c.script}\0${c.id}`));
  for (const script of Object.keys(expected)) {
    for (const id of Object.keys(expected[script])) if (!made.has(`${script}\0${id}`)) problems.push(`${script} ${id}: no longer made by the case files`);
  }
  for (const c of every) if (!(expected[c.script] && c.id in expected[c.script])) problems.push(`${c.script} ${c.id}: new (record it with UPDATE_GOLDENS=1)`);
  for (const script of Object.keys(records)) {
    const e = expected[script] || {};
    const a = records[script];
    for (const id of Object.keys(a)) {
      if (!(id in e)) continue;
      if (JSON.stringify(e[id]) === JSON.stringify(a[id])) continue;
      problems.push(`${script} ${id}\n    expected ${JSON.stringify(e[id])}\n    actual   ${JSON.stringify(a[id])}`);
    }
  }
  assert.deepEqual(problems, [], `the order of effects differs from golden/${path.basename(GOLDEN)}`);
});
