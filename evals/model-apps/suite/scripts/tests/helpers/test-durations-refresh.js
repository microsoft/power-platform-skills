'use strict';
// Rebuilds test-durations.json, the seconds each test file takes, by which run-tests.js --shard deals the suite into CI parts
// (test-shard.js), and holds the checks that say when the record is due. Test tooling: nothing the plugin ships loads it.
//
//   node scripts/tests/helpers/test-durations-refresh.js <job log>...     # from evals/model-apps/suite; rewrites the record
//   node scripts/tests/helpers/test-durations-refresh.js --check          # the freshness checks and predicted minutes only
//
// A job log is the text of one CI job of the suite (a run's logs, downloaded), or the output of a local
// `node scripts/run-tests.js > run.log`. Give the logs of one CI run of every part of every system / Node version cell; when two
// logs of the same cell time one file, the log given first wins, so give the newest first. A file no log times (its tests are
// declared in a shared helper, or its job was cut short) keeps the seconds the record held; a file that is gone is dropped.
// The output is the same for the same logs and the same test files: keys sorted, seconds to one decimal, LF line ends, and no
// runner, machine or job name in it.

const { TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { partsOf, weightsOf, checkedRecord, RECORD_NAME } = require('./test-shard.js');

// The record and the test files it names are the suite's: both are read under TESTS_ROOT, where the runner finds its test files.
const RECORD_FILE = path.join(TESTS_ROOT, ...RECORD_NAME.split('/'));

// When the record is due. The Windows CI job runs one of eight parts in 30 minutes, of which set-up takes up to 4; a part runs its files a
// few at a time on the runner's cores. The record's seconds are on the common scale of the six cells; the slowest cell measured,
// Windows on Node 20, runs at about 1.73 times that scale, with 3 files at a time (4 cores, one left to the runner).
const DRIFT = {
  parts: 8,
  slots: 3,
  slowestFactor: 1.73,
  // The slowest part's predicted minutes may not pass this: 6 minutes under the job's limit after its set-up, for runner noise.
  ceilingMinutes: 20,
  // One file runs on one slot from start to end, so no file may take more than this share of the ceiling: a part holding it could
  // not finish sooner, however the rest is dealt.
  oneFileShare: 0.75,
  // A file the record does not name weighs the median, so beyond this share of the suite the deal is guesswork.
  unrecordedShare: 0.05,
  // Names of files that are gone: past this share, files were renamed, and their new names weigh the median.
  goneShare: 0.05,
};

const minutesOn = (seconds) => (seconds * DRIFT.slowestFactor) / 60;

// The predicted minutes of one part on the slowest system: its files in the order the part lists them (heaviest first), each
// started on the slot that frees first, as node:test's run() starts files a few at a time.
function predictedMinutes(part, seconds) {
  const slots = new Array(DRIFT.slots).fill(0);
  for (const weight of weightsOf(part, seconds)) {
    let slot = 0;
    for (let other = 1; other < slots.length; other += 1) if (slots[other] < slots[slot]) slot = other;
    slots[slot] += weight;
  }
  return minutesOn(Math.max(...slots));
}

const percent = (count, of) => `${Math.round((100 * count) / of)}%`;
const REFRESH = 'node scripts/tests/helpers/test-durations-refresh.js <job logs>';

// What is stale or too slow about the record, as sentences that say what to do; empty when it is fresh.
function recordDrift(files, seconds) {
  const keys = files.map((file) => String(file).replace(/\\/g, '/'));
  const named = new Set(keys);
  const problems = [];
  const unrecorded = keys.filter((key) => !Object.hasOwn(seconds, key));
  if (unrecorded.length > DRIFT.unrecordedShare * keys.length) {
    problems.push(`${unrecorded.length} of ${keys.length} test files (${percent(unrecorded.length, keys.length)}) have no recorded duration, over ${percent(DRIFT.unrecordedShare, 1)}: refresh ${RECORD_NAME} (${REFRESH}); e.g. ${unrecorded.slice(0, 3).join(', ')}`);
  }
  const recorded = Object.keys(seconds);
  const gone = recorded.filter((key) => !named.has(key));
  if (gone.length > DRIFT.goneShare * recorded.length) {
    problems.push(`${RECORD_NAME} names ${gone.length} files that are gone (${percent(gone.length, recorded.length)}), over ${percent(DRIFT.goneShare, 1)}: refresh it (${REFRESH}); e.g. ${gone.slice(0, 3).join(', ')}`);
  }
  const oneFileMinutes = DRIFT.oneFileShare * DRIFT.ceilingMinutes;
  for (const key of keys.filter((file) => Object.hasOwn(seconds, file)).sort()) {
    const minutes = minutesOn(seconds[key]);
    if (minutes > oneFileMinutes) problems.push(`${key} takes about ${minutes.toFixed(1)} minutes on the slowest system, over the ${oneFileMinutes} one file may take of a part: split it or make it faster`);
  }
  const heaviest = Math.max(...partsOf(files, DRIFT.parts, seconds).map((part) => predictedMinutes(part, seconds)));
  if (heaviest > DRIFT.ceilingMinutes) {
    problems.push(`the slowest of ${DRIFT.parts} parts is predicted at ${heaviest.toFixed(1)} minutes on the slowest system, over ${DRIFT.ceilingMinutes}: run the suite in more parts (the workflow's matrix and --shard together) or make its slowest files faster`);
  }
  return problems;
}

// ---- The titles each test file declares, to tell which file a log line belongs to: the spec reporter names tests, not files.

// A string literal's value, or null when it is not a plain literal (the text comes from the plugin's own test files).
function literal(source) {
  try {
    return Function(`"use strict"; return (${source});`)();
  } catch {
    return null;
  }
}

// The end of a `${...}` substitution that starts at `at`: braces nest inside it.
function substitutionEnd(text, at) {
  let depth = 1;
  let end = at + 2;
  for (; end < text.length && depth; end += 1) depth += text[end] === '{' ? 1 : text[end] === '}' ? -1 : 0;
  return end;
}

// A template title, e.g. `${name} keeps ${count} rows`, is matched by its fixed text in order with anything between; a title with
// too little fixed text (fewer than 8 characters) would match the titles of other files, so it is left out.
function templateTitle(body) {
  const chunks = [];
  let chunk = '';
  for (let at = 0; at < body.length;) {
    if (body[at] === '\\') { chunk += body.slice(at, at + 2); at += 2; continue; }
    if (body[at] === '$' && body[at + 1] === '{') { chunks.push(chunk); chunk = ''; at = substitutionEnd(body, at); continue; }
    chunk += body[at];
    at += 1;
  }
  chunks.push(chunk);
  const text = chunks.map((part) => literal(`\`${part}\``) ?? part);
  if (text.length === 1) return { exact: text[0] };
  if (text.join('').length < 8) return null;
  const escape = (part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return { pattern: new RegExp(`^${text.map(escape).join('[\\s\\S]*?')}$`) };
}

// test('title', ...), it("title", ...), describe(`title`, ...), suite.skip('title', ...): the first argument's text.
const DECLARATION = /(?<![.\w$])(?:test|it|describe|suite)(?:\.(?:skip|only|todo))?\s*\(\s*(?:\n\s*)?(['"`])/g;

function titleIndex(files, read) {
  const exact = new Map();
  const patterns = [];
  for (const file of files) {
    const source = read(file);
    DECLARATION.lastIndex = 0;
    for (let match = DECLARATION.exec(source); match; match = DECLARATION.exec(source)) {
      const quote = match[1];
      let body = '';
      for (let at = DECLARATION.lastIndex; at < source.length && source[at] !== quote;) {
        if (source[at] === '\\') { body += source.slice(at, at + 2); at += 2; continue; }
        if (quote === '`' && source[at] === '$' && source[at + 1] === '{') {
          const end = substitutionEnd(source, at);
          body += source.slice(at, end);
          at = end;
          continue;
        }
        body += source[at];
        at += 1;
      }
      const title = quote === '`' ? templateTitle(body) : { exact: literal(`${quote}${body}${quote}`) };
      if (!title || title.exact === null) continue;
      if (title.pattern) patterns.push({ pattern: title.pattern, file });
      else {
        if (!exact.has(title.exact)) exact.set(title.exact, new Set());
        exact.get(title.exact).add(file);
      }
    }
  }
  return (name) => (exact.has(name) ? [...exact.get(name)] : [...new Set(patterns.filter((entry) => entry.pattern.test(name)).map((entry) => entry.file))]);
}

// ---- Job logs.
// A CI job log's lines carry a timestamp; a local run's do not:
//   2026-01-30T10:02:03.4567890Z Complete job name: test-model-apps-scripts (ubuntu-latest, node 20, part 3 of 4)
//   2026-01-30T10:02:41.0000000Z === plugin node:test (253 files, part 3 of 4) ===
//   2026-01-30T10:02:44.0000000Z ✔ builds the app (812.5ms)
//   2026-01-30T10:02:44.0000000Z ▶ a suite
//   2026-01-30T10:02:44.0000000Z   ✔ a subtest (3.1ms)                     <- indented: inside a top-level test, not added again
//   2026-01-30T10:02:44.0000000Z ✔ a suite (40.2ms)                       <- a suite's closing line carries its time
//   2026-01-30T10:02:45.0000000Z ﹣ needs the SDK (0.2ms) # SKIP
//   2026-01-30T10:20:00.0000000Z ℹ duration_ms 1078000.1                  <- the end of the suite's section
// A log whose section has no end (a job cancelled or out of time) is left out: its last files were not timed.
const LINE = /^(?:\d{4}-\d\d-\d\dT\S+Z )?(.*)$/;
const TOP_LEVEL = /^[✔✖﹣] (.*) \(([\d.]+)(ms|s)\)(?: # .*)?$/;
const JOB = 'Complete job name: ';

function readLog(text, titlesOf) {
  const lines = text.split(/\r?\n/).map((line) => LINE.exec(line)[1]);
  const job = lines.find((line) => line.startsWith(JOB));
  let at = lines.findIndex((line) => line.startsWith('=== plugin node:test ('));
  if (at < 0) return { error: 'it has no "=== plugin node:test" section' };
  const rows = [];
  let ended = false;
  for (at += 1; at < lines.length; at += 1) {
    if (lines[at].startsWith('ℹ duration_ms ')) { ended = true; break; }
    const match = TOP_LEVEL.exec(lines[at]);
    if (match) rows.push({ ms: Number(match[2]) * (match[3] === 's' ? 1000 : 1), files: titlesOf(match[1]) });
  }
  if (!ended) return { error: 'its "=== plugin node:test" section has no end (the job was cut short)' };
  // Each file's tests are reported together. A title only one file declares anchors its line; a title several files declare goes to
  // the file of the nearest anchor before, else after, that declares it too (two passes, so a run of such titles settles); a line no
  // file declares (a title built at run time) joins the file of the anchors on both sides when they are the same file.
  const file = rows.map((row) => (row.files.length === 1 ? row.files[0] : null));
  const near = (from, step) => { let k = from; while (k >= 0 && k < rows.length && !file[k]) k += step; return file[k] || null; };
  for (let pass = 0; pass < 2; pass += 1) {
    for (let k = 0; k < rows.length; k += 1) {
      if (file[k] || rows[k].files.length < 2) continue;
      const before = near(k - 1, -1);
      const after = near(k + 1, 1);
      file[k] = rows[k].files.find((candidate) => candidate === before) || rows[k].files.find((candidate) => candidate === after) || null;
    }
  }
  const perFile = {};
  let unknownMs = 0;
  for (let k = 0; k < rows.length; k += 1) {
    let owner = file[k];
    if (!owner) {
      const before = near(k - 1, -1);
      if (before && before === near(k + 1, 1) && (rows[k].files.length === 0 || rows[k].files.includes(before))) owner = before;
    }
    if (owner) perFile[owner] = (perFile[owner] || 0) + rows[k].ms;
    else unknownMs += rows[k].ms;
  }
  // The cell is the job's name without its part, e.g. "test-model-apps-scripts (ubuntu-latest, node 20)"; it only groups the logs.
  return { cell: job ? job.slice(JOB.length).replace(/, part \d+ of \d+\)$/, ')') : null, perFile, unknownMs };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const round = (seconds) => Math.round(seconds * 10) / 10 || 0;

// The new record from the logs. Systems differ in speed by a near-constant factor, so each cell is put on the cells' common scale:
// its factor is the median, over the files every cell timed (half a second or more in all), of the file's seconds there to its
// mean over the cells. A file's seconds are then the mean of its scaled times over the cells that timed it.
function rebuild(files, logs, previous) {
  const keys = files.map((file) => file.replace(/\\/g, '/'));
  const titlesOf = titleIndex(keys, (key) => fs.readFileSync(path.join(TESTS_ROOT, key), 'utf8'));
  const timed = new Map();
  const notes = [];
  for (const [index, log] of logs.entries()) {
    const read = readLog(log.text, titlesOf);
    if (read.error) { notes.push(`${log.name}: left out, ${read.error}`); continue; }
    const cell = read.cell || `local run ${index + 1}`;
    if (!timed.has(cell)) timed.set(cell, {});
    const times = timed.get(cell);
    for (const [key, ms] of Object.entries(read.perFile)) if (!Object.hasOwn(times, key)) times[key] = ms / 1000;
    if (read.unknownMs > 0) notes.push(`${log.name}: ${(read.unknownMs / 1000).toFixed(1)} s of tests matched no current test file`);
  }
  const cells = [...timed.keys()];
  if (!cells.length) throw new Error('no log has a complete "=== plugin node:test" section');
  const sumOf = (key) => cells.reduce((sum, cell) => sum + timed.get(cell)[key], 0);
  const reference = keys.filter((key) => cells.every((cell) => Object.hasOwn(timed.get(cell), key)) && sumOf(key) > 0.5);
  if (!reference.length) throw new Error('the logs time no test file in every cell, so the cells cannot be put on one scale: give the logs of every part of each cell');
  const factor = new Map(cells.map((cell) => [cell, median(reference.map((key) => timed.get(cell)[key] / (sumOf(key) / cells.length)))]));
  const seconds = {};
  let fromLogs = 0;
  let kept = 0;
  for (const key of [...keys].sort()) {
    const scaled = cells.filter((cell) => Object.hasOwn(timed.get(cell), key)).map((cell) => timed.get(cell)[key] / factor.get(cell));
    if (scaled.length) {
      seconds[key] = round(scaled.reduce((sum, value) => sum + value, 0) / scaled.length);
      fromLogs += 1;
    } else if (previous && Object.hasOwn(previous, key)) {
      seconds[key] = round(previous[key]);
      kept += 1;
    }
  }
  const record = {
    why: 'scripts/run-tests.js --shard deals the test files into parts by these weights (scripts/tests/helpers/test-shard.js), so the CI parts take about as long. A file not named here weighs the median.',
    source: `Seconds per test file: the sum of its top-level tests' durations in the suite's job logs, each system / Node version cell scaled to the cells' common mean and averaged over the cells that ran the file; ${fromLogs} files timed from ${cells.length} cells, ${kept} kept from the record before.`,
    refresh: `${REFRESH} (see its header); run-tests.test.js fails when it is due.`,
    seconds,
  };
  return { record, notes };
}

const serialize = (record) => `${JSON.stringify(record, null, 2)}\n`;

function suiteFiles() {
  const { pluginTestFiles } = require('../../run-tests.js');
  return [...pluginTestFiles(path.join(TESTS_ROOT, 'scripts', 'tests')), ...pluginTestFiles(path.join(TESTS_ROOT, 'engine', 'tests'), path.join('engine', 'tests'))];
}

function main(argv) {
  if (!argv.length) {
    process.stderr.write(`Usage: ${REFRESH}   (newest first)  |  --check\n`);
    return 2;
  }
  const files = suiteFiles();
  const current = checkedRecord(JSON.parse(fs.readFileSync(RECORD_FILE, 'utf8')));
  if (argv[0] === '--check') {
    const minutes = partsOf(files, DRIFT.parts, current.seconds).map((part) => predictedMinutes(part, current.seconds).toFixed(1));
    process.stdout.write(`predicted minutes of each of ${DRIFT.parts} parts on the slowest system: ${minutes.join(' / ')}\n`);
    const problems = recordDrift(files, current.seconds);
    process.stdout.write(problems.length ? `${problems.join('\n')}\n` : 'the record is fresh\n');
    return problems.length ? 1 : 0;
  }
  const logs = argv.map((file) => ({ name: path.basename(file), text: fs.readFileSync(file, 'utf8') }));
  const { record, notes } = rebuild(files, logs, current.seconds);
  checkedRecord(record, 'the rebuilt record');
  fs.writeFileSync(RECORD_FILE, serialize(record));
  for (const note of notes) process.stderr.write(`${note}\n`);
  process.stdout.write(`${RECORD_NAME}: ${record.source}\n`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { DRIFT, recordDrift, predictedMinutes, readLog, titleIndex, rebuild, serialize };
