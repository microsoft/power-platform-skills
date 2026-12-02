'use strict'; // @test area=cli layer=entry kind=pin
// Pins WHEN each entry script that hosts the engine does what a maker or the service can see: for every command-line case its goldens
// run (helpers/cli-cases-*.js and the read pins' extra cases), the order of its requests, the files it writes, renames or removes,
// and its stdout and stderr, as recorded by helpers/effect-order-preload.js. The goldens pin WHAT is printed, written and sent; this
// pins the interleaving, so requiring a module at its point of use instead of at start-up cannot move an effect across a request
// (or a file write across the output) unnoticed. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { makeTempDir } = require('./helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCases, refuseSystemEnded } = require('./helpers/cli-characterization.js');
const reads = require('./helpers/cli-cases-env-reads.js');
const writes = require('./helpers/cli-cases-env-writes.js');
const tools = require('./helpers/cli-cases-host-tools.js');
const { extraReadPinCases } = require('./helpers/read-pin-cases.js');
const { extraReadsPinCases } = require('./helpers/reads-pin-cases.js');
const { GOLDEN_DIR, UPDATE } = require('./helpers/golden.js');

const PRELOAD = path.join(__dirname, 'helpers', 'effect-order-preload.js');
const GENERIC_FAKE = path.join(__dirname, 'helpers', 'fake-power-platform-preload.js');
const GOLDEN = path.join(GOLDEN_DIR, 'effect-order-entries.json');

// The entry scripts that construct the engine (and data-fix.js, the bulk-write entry): the ones whose start-up loads modules lazily.
const SCRIPTS = [
  'add-page-to-solution.js', 'ai-preflight.js', 'apps.js', 'build-model-app.js', 'connector.js', 'data-fix.js', 'dataverse-request.js',
  'download-model-app.js', 'genpage-base.js', 'genpage-shared-check.js', 'get-lookup-metadata.js', 'lint-app-spec.js', 'list-command-states.js',
  'list-connections.js', 'list-custom-apis.js', 'list-languages.js', 'list-tables.js', 'modelapps.js', 'plan-app-promotion.js',
  'preview-app.js', 'preview-form.js', 'provision-solution.js', 'solutions.js', 'teardown-model-app.js', 'verify-model-app.js',
  'write-app-spec-doc.js',
];

function pinnedCases(logDir) {
  const seen = new Set();
  return [...reads.all(), ...writes.all(), ...tools.all(), ...extraReadPinCases(), ...extraReadsPinCases()]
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

let recorded;
function all() {
  if (recorded) return recorded;
  const work = makeTempDir('effect-order-');
  const logDir = path.join(work, 'logs');
  fs.mkdirSync(logDir);
  const cases = pinnedCases(logDir);
  recorded = runCases(path.join(work, 'runs'), cases, { concurrency: 2 }).then((records) => {
    const out = {};
    for (const c of cases) {
      const r = records[c.script][c.id];
      (out[c.script] = out[c.script] || {})[c.id] = { exit: r.exit, events: fs.existsSync(c.log) ? JSON.parse(fs.readFileSync(c.log, 'utf8')) : null };
    }
    return out;
  });
  return recorded;
}

test('every entry script that hosts the engine does what it does in the order its pin recorded', { timeout: 30 * 60 * 1000 }, async () => {
  const records = await all();
  if (UPDATE) {
    for (const script of Object.keys(records)) refuseSystemEnded(script, path.basename(GOLDEN), records[script]);
    const lines = Object.keys(records).sort().map((s) => `  ${JSON.stringify(s)}: {\n${Object.keys(records[s]).sort()
      .map((id) => `    ${JSON.stringify(id)}: ${JSON.stringify(records[s][id])}`).join(',\n')}\n  }`);
    fs.writeFileSync(GOLDEN, `{\n${lines.join(',\n')}\n}\n`);
    return;
  }
  const expected = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const problems = [];
  for (const script of new Set([...Object.keys(expected), ...Object.keys(records)])) {
    const e = expected[script] || {};
    const a = records[script] || {};
    for (const id of new Set([...Object.keys(e), ...Object.keys(a)])) {
      if (!(id in a) || !(id in e)) { problems.push(`${script} ${id}: ${id in a ? 'new' : 'no longer run'}`); continue; }
      if (JSON.stringify(e[id]) === JSON.stringify(a[id])) continue;
      problems.push(`${script} ${id}\n    expected ${JSON.stringify(e[id])}\n    actual   ${JSON.stringify(a[id])}`);
    }
  }
  assert.deepEqual(problems, [], `the order of effects differs from golden/${path.basename(GOLDEN)}`);
});
