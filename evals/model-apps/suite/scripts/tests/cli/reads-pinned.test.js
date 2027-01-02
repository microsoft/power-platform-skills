'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Pins what the seven read scripts whose logic moves behind engine read operations (list-custom-apis, list-languages, list-tables,
// solutions, write-app-spec-doc, plan-app-promotion, verify-model-app) do for every command-line case their output goldens already run
// (helpers/cli-cases-env-*.js, cli-cases-host-tools.js), plus the cases of helpers/reads-pin-cases.js that reach further into a fake
// environment: the exit status, stdout, stderr and files cli-characterization.js records, AND every request each run handed the
// Dataverse transport, in order, with its method, URL, headers and body (helpers/write-request-recorder-preload.js). The output goldens
// say what a maker sees; this one also says what the environment was sent, so moving a script's reads behind an operation cannot
// change the wire while the output stays the same.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCases, refuseSystemEnded } = require('../helpers/cli-characterization.js');
const reads = require('../helpers/cli-cases-env-reads.js');
const writes = require('../helpers/cli-cases-env-writes.js');
const tools = require('../helpers/cli-cases-host-tools.js');
const { extraReadsPinCases } = require('../helpers/reads-pin-cases.js');
const { GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');

const RECORDER = path.join(SORTED_TESTS_DIR, 'helpers', 'write-request-recorder-preload.js');
const GENERIC_FAKE = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');
const SCRIPTS = ['list-custom-apis.js', 'list-languages.js', 'list-tables.js', 'solutions.js', 'write-app-spec-doc.js', 'plan-app-promotion.js', 'verify-model-app.js'];
// The host-tools family runs several spec tools; only write-app-spec-doc's cases are this file's.
const FAMILIES = [reads.listCustomApis, reads.listLanguages, reads.listTables, reads.solutions, writes.planAppPromotion, writes.verifyModelApp, tools.specTools];

/** The goldens' cases and the extra ones, each run under the recorder, which loads the case's own preload (if any) inside it. */
function pinnedCases(logDir) {
  return [...FAMILIES.flatMap((f) => f()), ...extraReadsPinCases()].filter((c) => SCRIPTS.includes(c.script)).map((c, i) => {
    const log = path.join(logDir, `${i}.json`);
    const env = (ctx) => ({
      ...(typeof c.env === 'function' ? c.env(ctx) : (c.env || {})),
      // The generic fake answers Azure CLI tokens through `auth.getAuthToken`; the az-token client reads it at call time only when
      // told to, or it stops at "az is not on PATH" (write-request-recorder-preload.js says why). The other fakes (apps org, org
      // languages, custom APIs) answer below the token read, and asking for it would bypass them, so only the generic fake's cases do.
      ...(c.id.startsWith('fake/') && c.preload === GENERIC_FAKE ? { WRITE_PIN_AZ_TOKEN: '1' } : {}),
      WRITE_PIN_INNER_PRELOAD: c.preload || '',
      WRITE_PIN_REQUEST_LOG: log,
      WRITE_PIN_VIRTUAL_CLOCK: '1',
    });
    return { ...c, preload: RECORDER, env, log };
  });
}

const name = (script) => `reads-pins-${script.replace(/\.js$/, '')}.json`;

let recorded;
function all() {
  if (recorded) return recorded;
  const work = makeTempDir('reads-pins-');
  const logDir = path.join(work, 'logs');
  fs.mkdirSync(logDir);
  const cases = pinnedCases(logDir);
  recorded = runCases(path.join(work, 'runs'), cases, { concurrency: 2 }).then((records) => {
    for (const c of cases) records[c.script][c.id].requests = fs.existsSync(c.log) ? JSON.parse(fs.readFileSync(c.log, 'utf8')) : null;
    return records;
  });
  return recorded;
}

for (const script of SCRIPTS) {
  test(`${script} prints, writes and sends exactly what its pin recorded`, { timeout: 30 * 60 * 1000 }, async () => {
    const records = (await all())[script];
    const file = path.join(GOLDEN_DIR, name(script));
    const text = JSON.stringify(records, null, 2) + '\n';
    if (UPDATE) {
      refuseSystemEnded(script, name(script), records);
      fs.writeFileSync(file, text);
      return;
    }
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
    const problems = [];
    for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
      if (!(id in records) || !(id in expected)) { problems.push(`${id}: ${id in records ? 'new' : 'no longer run'}`); continue; }
      for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files', 'requests']) {
        if (JSON.stringify(expected[id][field]) === JSON.stringify(records[id][field])) continue;
        if (field === 'requests' && Array.isArray(expected[id].requests) && Array.isArray(records[id].requests)) {
          const e = expected[id].requests;
          const a = records[id].requests;
          const at = e.findIndex((r, i) => JSON.stringify(r) !== JSON.stringify(a[i]));
          const i = at < 0 ? e.length : at;
          problems.push(`${id}: request ${i} of ${e.length} (now ${a.length}) differs\n    expected ${JSON.stringify(e[i])}\n    actual   ${JSON.stringify(a[i])}`);
          continue;
        }
        problems.push(`${id}: ${field} differs\n    expected ${JSON.stringify(expected[id][field]).slice(0, 800)}\n    actual   ${JSON.stringify(records[id][field]).slice(0, 800)}`);
      }
    }
    assert.deepEqual(problems, [], `${script} no longer does what golden/${name(script)} pinned`);
  });
}
