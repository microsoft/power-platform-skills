#!/usr/bin/env node
'use strict';
// Records what verify's command line (scripts/verify-model-app.js) takes from this plugin's Node modules — WHEN it reads each member and
// with WHICH receiver and argument count it calls it, in order — as the command stood before its logic moved into the engine (BASE
// below). verify-entry-captures.test.js replays some of the same scenarios on the code as it is and compares. The fixture's `scenarios`
// are those reads and calls; its `extended` the same run watched wider — the dispatcher's own reads (the run's token getter) and the
// command's lookups and calls of its output streams' `write`, in one order with the rest (the probe's second table).
//
// Each scenario is a route-oracle verify replay (record-route-oracle.js --check --only <name>) with helpers/verify-capture-probe.js
// preloaded: the answers are the committed recordings, so the run is the command's real one, over the CLI or the dispatcher
// (scripts/modelapps.js app.verify) as the scenario says. The build scenarios (`build-*`) run the build command and are left out.
//
//   node scripts/tests/helpers/record-verify-captures.js --write   # record the fixture again from BASE
//   node scripts/tests/helpers/record-verify-captures.js --check   # the fixture equals what BASE answers
//   … --base <checkout>   use a checkout of BASE already on disk instead of adding (and removing) a worktree next to this repository
//
// Without BASE in the clone, --check says so and exits 0: there is nothing to compare against, and the fixture is what the test reads.
const { REPO_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const BASE = 'd7a593017';
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'verify-entry-captures.json');
const REPO = path.resolve(REPO_ROOT);
const PROBE = path.join(__dirname, 'verify-capture-probe.js');
const RECORDINGS = path.join(REPO, 'evals', 'model-apps', 'engine', 'recordings', 'route-oracle', 'verify');

const scenarios = () => fs.readdirSync(RECORDINGS).filter((f) => f.endsWith('.jsonl') && !f.startsWith('build-')).map((f) => f.slice(0, -'.jsonl'.length)).sort();

// A run of `isTranslationExport` per request (the client's send-once test) is one line `… ×N`: the number of requests is pinned by the
// recordings, the table pins only that it is asked, how, and where in the order.
function collapse(events) {
  const rows = [];
  for (const event of events) {
    const last = rows[rows.length - 1];
    if (last && last.event === event) last.times += 1;
    else rows.push({ event, times: 1 });
  }
  return rows.map(({ event, times }) => (times === 1 ? event : `${event} ×${times}`));
}

// Replays `scenario` in `pluginDir` with the probe and answers the probe's two tables, { events, extended } (helpers/verify-capture-probe.js).
// The replay's own verdict is not read: the probe's write of its table is itself a file the replay did not record.
function captureScenario(pluginDir, scenario, scratch) {
  const out = path.join(scratch, `${scenario}.json`);
  const preload = path.join(scratch, `${scenario}.preload.js`);
  fs.writeFileSync(preload, `require(${JSON.stringify(PROBE)}).install(${JSON.stringify(out)}, ${JSON.stringify(pluginDir)});\n`);
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  // A checkout from before the tests left the plugin replays with its own recorder; a later one with the suite's (evals/model-apps/suite).
  const own = path.join(pluginDir, 'scripts', 'tests', 'record-route-oracle.js');
  const recorder = fs.existsSync(own) ? own : path.join(TESTS_ROOT, 'scripts', 'tests', 'record-route-oracle.js');
  spawnSync(process.execPath, [recorder, '--check', '--operation', 'verify', '--only', scenario, '--preload', preload], { cwd: pluginDir, env, stdio: 'ignore', windowsHide: true });
  if (!fs.existsSync(out)) throw new Error(`verify-captures: ${scenario} left no table`);
  const { events, extended } = JSON.parse(fs.readFileSync(out, 'utf8'));
  return { events: collapse(events), extended: collapse(extended) };
}

function record(checkout) {
  const pluginDir = path.join(checkout, 'plugins', 'model-apps');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-captures-'));
  try {
    const table = {};
    const extended = {};
    for (const scenario of scenarios()) ({ events: table[scenario], extended: extended[scenario] } = captureScenario(pluginDir, scenario, scratch));
    return { recordedFrom: BASE, scenarios: table, extended };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function hasBase() {
  return spawnSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: REPO, stdio: 'ignore' }).status === 0;
}

function withBase(given, fn) {
  if (given) return fn(path.resolve(given));
  const dir = `${REPO}-verify-captures-base`;
  execFileSync('git', ['worktree', 'add', '--detach', '--quiet', dir, BASE], { cwd: REPO, stdio: 'ignore' });
  try {
    return fn(dir);
  } finally {
    execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: REPO, stdio: 'ignore' });
  }
}

if (require.main === module) {
  const at = process.argv.indexOf('--base');
  const given = at === -1 ? null : process.argv[at + 1];
  if (!given && !hasBase()) {
    process.stdout.write(`verify-entry-captures: ${BASE} is not in this clone, nothing to compare; the committed fixture stands\n`);
    process.exit(0);
  }
  const table = `${JSON.stringify(withBase(given, record), null, 2)}\n`;
  if (process.argv.includes('--write')) {
    fs.writeFileSync(FIXTURE, table);
    process.stdout.write(`wrote ${path.relative(process.cwd(), FIXTURE)}\n`);
  } else if (process.argv.includes('--check')) {
    const same = fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n') === table;
    process.stdout.write(same ? 'verify-entry-captures: fixture matches\n' : 'verify-entry-captures: fixture differs from the record\n');
    process.exitCode = same ? 0 : 1;
  } else {
    process.stdout.write(table);
  }
}

module.exports = { captureScenario, FIXTURE, BASE };
