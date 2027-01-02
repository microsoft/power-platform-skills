'use strict'; // @test area=cli layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Memory: a resume of a stopped data fix (scripts/data-fix.js resume, engine/data/fix-runner.js resumeRemaining) settles the stopped send
// from its batch journal with the approved plan's rows in hand - every row's before and after, tens of MB at 50,000 rows - and needs only
// their ids after that: the fold of the operation's outcomes reads a row's id and nothing else. So once the settling has returned, the
// approved record keeps the rows' ids, in the plan's order, and lets the rest go BEFORE the forward results (tens of MB each) are read
// again; a resume that kept both is the one that ran out of a heap the apply it settles did not need.
//
// Checked over the REAL CLI (its real SDK, the fake of helpers/data-fix-org.js) on the four ways a stopped send is settled
// (data-fix-batch-journal-memory.test.js names them), by helpers/data-fix-recovery-lifetime-preload.js: whether any part of the approved
// row graph is still reachable, counted by v8.queryObjects (which collects first: no reading waits on a collection), as the settling
// starts and returns, and at each read of a forward result after it. `consume-unknown` goes on to send the rows a 502 left: its re-reads
// before and after that send are both read.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { childConfigDir } = require('../helpers/temp-dirs.js');
const { removeTreeSync } = require('../helpers/remove-tree.js');
const { createDataFixOrg, ORIGIN } = require('../helpers/data-fix-org.js');

const ENTRY = path.join(path.resolve(PLUGIN_ROOT), 'scripts', 'data-fix.js');
const ORG_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-org-preload.js');
const LIFETIME_PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-recovery-lifetime-preload.js');
const ROWS = 120;
const BATCH = 40;
const LOG = 'batches-001-apply.jsonl';
const BAD_GATEWAY = { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-fix-recovery-lifetime-'));
after(() => removeTreeSync(root));

let runs = 0;
function freshRun(from) {
  const dir = path.join(root, `run-${(runs += 1)}`);
  if (from) fs.cpSync(from, dir, { recursive: true });
  else fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  return dir;
}

// One CLI process over the fake environment in `dir`; `watch`: under the lifetime preload, its readings answered.
function child(dir, args, { watch = false } = {}) {
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const out = path.join(dir, 'lifetime.json');
  // v8.queryObjects warns that it is experimental, on stderr: the warning is not the build's.
  const node = watch ? ['--no-warnings', '--require', LIFETIME_PRELOAD] : [];
  const proc = spawn(process.execPath, [...node, '--require', ORG_PRELOAD, ENTRY, ...args], {
    cwd: dir,
    env: { ...process.env, FAKE_DATA_FIX_ORG: path.join(dir, 'org.json'), DATA_FIX_LIFETIME_OUT: out, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: childConfigDir(), TMP: tmp, TEMP: tmp, TMPDIR: tmp },
  });
  const chunks = [];
  const err = [];
  proc.stdout.on('data', (c) => chunks.push(c));
  proc.stderr.on('data', (c) => err.push(c));
  return new Promise((resolve) => proc.on('close', (status) => resolve({
    status,
    text: Buffer.concat(chunks).toString('utf8'),
    err: Buffer.concat(err).toString('utf8').slice(-600),
    lifetime: watch && fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null,
  })));
}

const verb = (name, approved) => [name, '--env', ORIGIN, '--app-dir', 'app', '--plan-id', approved.planId, '--approve', approved.approve];
const folderOf = (dir, approved) => path.join(dir, 'app', '.data-fix', approved.planId);
const readLog = (folder) => fs.readFileSync(path.join(folder, LOG), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// A planned app folder of ROWS rows applied in batches of BATCH (`answers`: how each `$batch` is answered, as helpers/data-fix-org-preload.js reads them).
async function appliedApp(answers) {
  const dir = freshRun();
  fs.writeFileSync(path.join(dir, 'org.json'), JSON.stringify(createDataFixOrg({ rows: ROWS }).snapshot()));
  const plan = await child(dir, ['plan', '--env', ORIGIN, '--app-dir', 'app', '--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', '{"contoso_note":"fixed"}', '--max-rows', String(ROWS)]);
  assert.equal(plan.status, 0, plan.err);
  const planned = JSON.parse(plan.text);
  const approved = { planId: planned.planId, approve: planned.planDigest };
  if (answers) fs.writeFileSync(path.join(dir, 'org.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'org.json'), 'utf8')), batchAnswers: answers }));
  await child(dir, [...verb('apply', approved), '--batch-size', String(BATCH)]);
  return { dir, approved };
}

// The four ways (data-fix-batch-journal-memory.test.js): what is removed besides the result entry, and whether the run a 502 stopped
// (its second batch's rows unknown, its last batch's not attempted, so the resume sends them).
const WAYS = {
  construct: { stop: (folder) => fs.rmSync(path.join(folder, 'result-002-apply.json')) },
  'construct-unknown': {
    stop: (folder) => {
      fs.rmSync(path.join(folder, 'result-002-apply.json'));
      const records = readLog(folder);
      records.splice(records.map((r) => r.event).lastIndexOf('outcome'), 1);
      fs.writeFileSync(path.join(folder, LOG), `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
    },
  },
  consume: { stop: () => {} },
  'consume-unknown': { stop: () => {}, stopped: true },
};

const applied = { whole: null, stopped: null };
function appliedFor(way) {
  const kind = WAYS[way].stopped ? 'stopped' : 'whole';
  if (!applied[kind]) applied[kind] = appliedApp(kind === 'stopped' ? [null, BAD_GATEWAY] : null);
  return applied[kind];
}

describe('a resume keeps the approved rows through the settling and only their ids after it', { concurrency: true }, () => {
  for (const way of Object.keys(WAYS)) {
    test(`${way}: the approved row graph is held while the send is settled and let go of before the forward results are read again`, async () => {
      const app = await appliedFor(way);
      const dir = freshRun(app.dir);
      const folder = folderOf(dir, app.approved);
      fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
      WAYS[way].stop(folder);
      const resumed = await child(dir, verb('resume', app.approved), { watch: true });
      const answer = JSON.parse(resumed.text);
      const seen = resumed.lifetime;
      assert.ok(seen && seen.settled === 1, `${way}: the send is settled once (${resumed.status}: ${resumed.err})`);
      assert.equal(seen.parses, 1, `${way}: the approved plan is read once`);
      assert.equal(seen.rows, ROWS);

      // What the resume answers is the operation's own: every approved row folded once, and a run a 502 stopped goes on to send.
      assert.equal(answer.operation.rows, ROWS, `${way}: ${resumed.text.slice(0, 300)}`);
      assert.equal(Object.values(answer.operation.counts).reduce((a, b) => a + b, 0), ROWS);
      assert.equal(answer.phase, 'resume');
      assert.equal(Boolean(answer.resultFile), Boolean(WAYS[way].stopped), `${way}: a resume sends only what a 502 left`);

      assert.deepEqual(seen.during, [
        { held: 1, recordAlive: true, rowsAre: 'rows', idsExact: true },
        { held: 1, recordAlive: true, rowsAre: 'rows', idsExact: true },
      ], `${way}: the settling has the approved rows from its start to its end`);
      const results = WAYS[way].stopped ? ['result-002-apply.json', 'result-002-apply.json', 'result-004-resume.json'] : ['result-002-apply.json'];
      assert.deepEqual(seen.reads.map((r) => r.file), results, `${way}: the forward results read after the settling`);
      for (const [i, read] of seen.reads.entries()) {
        assert.deepEqual(read, { file: results[i], held: 0, recordAlive: true, rowsAre: 'ids', idsExact: true }, `${way}: at read ${i + 1} of a forward result after the settling, the approved record holds its rows' ids, in order, and no part of the rows`);
      }
    });
  }
});
