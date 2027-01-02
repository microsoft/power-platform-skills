'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Pins what scripts/data-fix.js does where page-write-scripts-pinned.test.js does not reach: a planned write that meets another
// maker's edit (conflict) or a deleted row (gone), as an apply and as a revert; a throttled `$batch`, waited out or longer than
// --max-throttle-wait-ms allows; a `$batch` whose answer is lost, carried out or not, and the resume after it; a write bound to an
// app's build lease (--app, --workspace) and a later write of the same plan that names another; a plan over a secured column. Per
// run: the exit status, stdout, stderr, every request the run handed its Dataverse layer in order (helpers/page-write-pin-preload.js)
// and the CONTENT of every file it wrote (the plan's journal, approval, results and review), with the plan's random id, the clock
// and the digests replaced — so moving the command behind an engine operation cannot change a write, a decision or a file.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runCases } = require('../helpers/cli-characterization.js');
const writes = require('../helpers/cli-cases-env-writes.js');
const { ENV } = require('../helpers/cli-cases-env-reads.js');
const { GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');

const HELPERS = path.join(SORTED_TESTS_DIR, 'helpers');
const RECORDER = path.join(HELPERS, 'page-write-pin-preload.js');
const ARGV_IDS = path.join(HELPERS, 'page-pin-argv-preload.js');
const DATA_FIX_ORG = path.join(HELPERS, 'data-fix-org-preload.js');
const DATA_FIX = path.resolve(PLUGIN_ROOT, 'scripts', 'data-fix.js');
const GOLDEN = path.join(GOLDEN_DIR, 'data-fix-entry-pins.json');

// The fixed rows of helpers/cli-cases-env-writes.js: the plan's filter (contoso_status eq 'open') names the first two.
const ROW_1 = '00000000-0000-4000-8000-000000000001';
const THROTTLED = (seconds) => ({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': String(seconds) }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) });
const LOST = (applied) => ({ lost: true, applied });

// What a plan's files and output hold that changes from run to run: its random id, the clock, the digests (and a revert review's
// name, which carries a digest's prefix), a lease's process id and host. The rows' and the fake identity's ids are fixed and kept.
const FIXED = new Set([ROW_1, '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333']);
const VARYING = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => (FIXED.has(id.toLowerCase()) ? id : '<id>')],
  [/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, '<time>'],
  [/\b[0-9a-f]{64}\b/g, '<digest>'],
  [/revert-review-[0-9a-f]{12}/g, 'revert-review-<id>'],
  [/("(?:pid|startedAtMs|acquiredAtMs|heartbeatAtMs|expiresAtMs|atMs)": ?)\d+/g, '$1<n>'],
  [/("(?:host|hostname)": ?")[^"]*"/g, '$1<host>"'],
];
const scrub = (text) => VARYING.reduce((t, [re, to]) => t.replace(re, to), text);

// A case's setup runs the verbs before the one pinned (each with the fake org; `state` is merged into the fake's state file before
// that verb, as another maker's edit or the service's answers), and hands the pinned run the plan's ids through page-pin-argv-preload.
function cases() {
  const base = writes.dataFix().find((c) => c.id === 'fake/plan');
  const plan = base.argv;
  const head = (verb, ...more) => [verb, '--env', ENV, '--app-dir', 'app', '--plan-id', '<plan-id>', ...more];
  const apply = (...more) => head('apply', '--approve', '<plan-digest>', ...more);
  const orgFile = (ctx) => `${ctx.run}.fake-org.json`;
  const merge = (ctx, state) => {
    if (!state) return;
    fs.writeFileSync(orgFile(ctx), JSON.stringify({ ...JSON.parse(fs.readFileSync(orgFile(ctx), 'utf8')), ...state }));
  };
  const step = (ctx, argv) => {
    const tmp = `${ctx.run}.setup-tmp`;
    fs.mkdirSync(tmp, { recursive: true });
    const env = { ...process.env, FAKE_DATA_FIX_ORG: orgFile(ctx), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: `${ctx.run}.setup-config`, TMP: tmp, TEMP: tmp, TMPDIR: tmp };
    const run = spawnSync(process.execPath, ['--require', DATA_FIX_ORG, DATA_FIX, ...argv], { cwd: ctx.run, env, encoding: 'utf8' });
    return JSON.parse(run.stdout);
  };
  const ids = (ctx) => `${ctx.run}.ids.json`;
  // `before`: [argv, state][] run after the plan, in order; `state`: merged before the pinned run.
  const pinned = (id, argv, { before = [], state, plan: planned = plan } = {}) => ({
    ...base,
    id,
    argv,
    normalize: [...base.normalize, [/\b[0-9a-f]{64}\b/g, '<digest>'], [/revert-review-[0-9a-f]{12}/g, 'revert-review-<id>']],
    preloads: [DATA_FIX_ORG, ARGV_IDS],
    env: (ctx) => ({ ...base.env(ctx), PAGE_PIN_ARGV_IDS: ids(ctx) }),
    setup: (ctx) => {
      base.setup(ctx);
      const made = step(ctx, planned);
      const found = { planId: made.planId, planDigest: made.planDigest };
      const sub = (a) => a.map((x) => (x === '<plan-id>' ? found.planId : x === '<plan-digest>' ? found.planDigest : x));
      for (const [a, s] of before) {
        merge(ctx, s);
        const out = step(ctx, sub(a));
        if (out.revertDigest) found.revertDigest = out.revertDigest;
      }
      merge(ctx, state);
      fs.writeFileSync(ids(ctx), JSON.stringify(found));
    },
  });
  const APPLIED = [apply(), null];
  const REVIEWED = [APPLIED, [head('revert'), null]];
  return [
    pinned('pin/apply-conflict', apply(), { state: { touch: [[ROW_1, 'edited elsewhere']] } }),
    pinned('pin/apply-gone', apply(), { state: { remove: [ROW_1] } }),
    pinned('pin/apply-throttled', apply(), { state: { batchAnswers: [THROTTLED(1)] } }),
    pinned('pin/apply-throttled-past-wait', apply('--max-throttle-wait-ms', '0'), { state: { batchAnswers: [THROTTLED(5)] } }),
    pinned('pin/apply-unanswered-carried-out', apply(), { state: { batchAnswers: [LOST(true)] } }),
    pinned('pin/apply-unanswered-not-carried-out', apply(), { state: { batchAnswers: [LOST(false)] } }),
    pinned('pin/resume-after-unanswered', head('resume', '--approve', '<plan-digest>'), { before: [[apply(), { batchAnswers: [LOST(true)] }]] }),
    pinned('pin/resume-after-unanswered-not-carried-out', head('resume', '--approve', '<plan-digest>'), { before: [[apply(), { batchAnswers: [LOST(false)] }]] }),
    pinned('pin/apply-again', apply(), { before: [APPLIED] }),
    pinned('pin/revert-conflict', head('revert', '--approve', '<revert-digest>'), { before: REVIEWED, state: { touch: [[ROW_1, 'edited elsewhere']] } }),
    pinned('pin/revert-gone', head('revert', '--approve', '<revert-digest>'), { before: REVIEWED, state: { remove: [ROW_1] } }),
    pinned('pin/revert-wrong-digest', head('revert', '--approve', 'nope'), { before: REVIEWED }),
    pinned('pin/apply-app-lease', apply('--app', 'contoso_app')),
    pinned('pin/apply-app-workspace', apply('--app', 'contoso_app', '--workspace', 'ws')),
    pinned('pin/resume-other-app', head('resume', '--approve', '<plan-digest>', '--app', 'contoso_other'), { before: [[apply('--app', 'contoso_app'), { batchAnswers: [LOST(true)] }]] }),
    pinned('pin/workspace-without-app', apply('--workspace', 'ws')),
    pinned('pin/plan-secured-column', [...plan.slice(0, 5), '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_secret: 'x' }), '--max-rows', '10']),
  ];
}

const name = (id) => id;
let recorded;
function all() {
  if (recorded) return recorded;
  const work = makeTempDir('data-fix-entry-pins-');
  const logDir = path.join(work, 'logs');
  fs.mkdirSync(logDir);
  const runs = new Map();
  const list = cases().map((c, i) => {
    const log = path.join(logDir, `${i}.json`);
    const env = (ctx) => {
      runs.set(c.id, ctx.run);
      return { ...c.env(ctx), PAGE_PIN_INNER_PRELOADS: c.preloads.join(path.delimiter), PAGE_PIN_REQUEST_LOG: log };
    };
    const { preloads, ...rest } = c;
    return { ...rest, preload: RECORDER, env, log };
  });
  recorded = runCases(path.join(work, 'runs'), list, { concurrency: 2 }).then((records) => {
    const out = {};
    for (const c of list) {
      const record = records[c.script][c.id];
      record.requests = fs.existsSync(c.log) ? JSON.parse(scrub(fs.readFileSync(c.log, 'utf8'))) : null;
      const dir = runs.get(c.id);
      // The files' contents, read from the run's folder (the shared recorder keeps only their hashes); written with '/' and with
      // the run's folder replaced, so the pin is the same on every operating system and line ending.
      const files = {};
      const normalized = (rel) => (c.normalize || []).reduce((t, [re, to]) => t.replace(re, to), rel);
      const walk = (at, rel = '') => fs.readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(at, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`]));
      const onDisk = new Map(walk(dir).map((rel) => [normalized(rel), rel]));
      for (const key of Object.keys(record.files || {}).sort()) {
        const rel = onDisk.get(key.replace(/\\/g, '/'));
        if (record.files[key] === 'removed' || rel === undefined) { files[scrub(key)] = record.files[key] === 'removed' ? 'removed' : '<not found>'; continue; }
        const text = fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
        const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // The lease scope records the workspace as the runner resolved it (lower-cased on Windows; through the temp folder's link on
        // macOS, where /var is /private/var), so the run's folder is matched in any case and in both spellings, the resolved (longer)
        // one first — otherwise /private<RUN> would be left.
        const spellings = [...new Set([fs.realpathSync.native(dir), fs.realpathSync(dir), dir])].sort((a, b) => b.length - a.length);
        const at = spellings.flatMap((d) => [d.replace(/\\/g, '\\\\'), d, d.replace(/\\/g, '/')]).map((d) => new RegExp(esc(d), 'gi'));
        files[scrub(key)] = scrub(at.reduce((t, re) => t.replace(re, '<RUN>'), text)).replace(/<RUN>((?:\\\\[^"\\]+)+)/g, (_, p) => `<RUN>${p.replace(/\\\\/g, '/')}`);
      }
      out[name(c.id)] = { argv: record.argv, exit: record.exit, stdout: scrub(record.stdout), stderr: scrub(record.stderr), files, requests: record.requests };
    }
    return out;
  });
  return recorded;
}

test('data-fix.js prints, writes and sends exactly what its entry pins recorded', { timeout: 20 * 60 * 1000 }, async () => {
  const records = await all();
  const text = `${JSON.stringify(records, null, 2)}\n`;
  if (UPDATE) {
    fs.writeFileSync(GOLDEN, text);
    return;
  }
  const expected = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const problems = [];
  for (const id of new Set([...Object.keys(expected), ...Object.keys(records)])) {
    if (!(id in records) || !(id in expected)) { problems.push(`${id}: ${id in records ? 'new' : 'no longer run'}`); continue; }
    for (const field of ['argv', 'exit', 'stdout', 'stderr', 'files', 'requests']) {
      if (JSON.stringify(expected[id][field]) === JSON.stringify(records[id][field])) continue;
      problems.push(`${id}: ${field} differs\n    expected ${JSON.stringify(expected[id][field]).slice(0, 1200)}\n    actual   ${JSON.stringify(records[id][field]).slice(0, 1200)}`);
    }
  }
  assert.deepEqual(problems, [], 'data-fix.js no longer does what golden/data-fix-entry-pins.json pinned');
});
