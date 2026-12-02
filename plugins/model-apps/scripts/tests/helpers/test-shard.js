'use strict';
// One part of the plugin suite, for a CI job that runs only that part (scripts/run-tests.js). It is test tooling, so it lives with the
// test helpers rather than in the plugin's library. On a hosted runner, which has few cores, the whole suite
// takes about an hour on Windows, so the workflow splits each system / Node version cell into parts that run side by side, each
// well inside its job's time limit. `--shard=<index>/<total>` is the form of Node's own --test-shard (the index counts from 1), but
// Node's option cannot be used here: helpers/node-test-suite.js starts the suite through run() and refuses every test option.
//
// The files are dealt by how long they take, not by their place in the list. Dealt round-robin, as Node's own option does, one part
// took 17 to 23 minutes of a 30-minute job while another took 5 to 11, because a few files take minutes each and the rest take
// seconds. So each file weighs the seconds test-durations.json records for it (from CI runs), and the files are dealt heaviest
// first, each to the part that holds the least so far (the longest-processing-time rule): the parts of one total share no file,
// together hold every file, and weigh about the same. A file the record does not name (a new one) weighs the median of the
// recorded files, so a new file never needs the record refreshed to be run. A record that is not an object of test file -> seconds
// (0 or more) stops the launcher; run-tests.test.js fails when the record is stale or predicts a part too slow, and
// test-durations-refresh.js rebuilds it from CI job logs.
//
// Each part also lists its files heaviest first, and the suite starts them in that order (a few at a time, as many as the runner
// has cores to spare). Started in the list's order, a file of several minutes whose name sorts late began when the rest of its
// part was nearly done, and that part ran minutes longer than the others although it weighed the same; started first, it runs
// beside the many short files instead of after them.
//
// The deal depends only on the files and the record, never on the system: a file is named with forward slashes to look it up and
// to break a tie, so the parts are the same on Windows, Linux and macOS, run after run, whatever order the files are listed in.
// With no record of any file, every file weighs the same and the deal is round-robin over the files sorted by name.

const RECORD_NAME = 'scripts/tests/helpers/test-durations.json';
const TEST_FILE = /^(?:scripts|engine)\/tests\/[^\\]*\.test\.js$/;

const describe = (value) => (Array.isArray(value) ? 'an array' : value === null ? 'null' : typeof value === 'string' ? 'a string' : String(typeof value === 'object' ? 'an object' : value));
const shown = (value) => (typeof value === 'number' ? String(value) : JSON.stringify(value));
const isRecordObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// What is wrong with a map of test file -> seconds, or null. Every weight must be a finite number of seconds, 0 or more: a string
// would be concatenated into a part's load ("0" + "10"), and NaN or a negative weight broke the comparisons of the deal, which then
// sent every file to the first part and left the others empty; a CI part that runs nothing passes.
function secondsProblem(seconds) {
  if (!isRecordObject(seconds)) return `"seconds" is ${describe(seconds)}, not an object of test file -> seconds`;
  for (const [file, value] of Object.entries(seconds)) {
    if (!TEST_FILE.test(file)) return `${JSON.stringify(file)} is not a test file named with forward slashes (scripts/tests/... or engine/tests/...)`;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return `${JSON.stringify(file)}: ${shown(value)} is not a number of seconds, 0 or more`;
  }
  return null;
}

// The record as loaded, or an Error naming the record and its first bad entry. Checked once, when the launcher loads this file, so a
// broken record stops every CI part before any test starts rather than dealing parts that are silently wrong.
function checkedRecord(record, name = RECORD_NAME) {
  const problem = !isRecordObject(record) ? `the record is ${describe(record)}, not an object`
    : secondsProblem(record.seconds) || (Object.keys(record.seconds).length === 0 ? '"seconds" names no test file' : null);
  if (problem) throw new Error(`${name}: ${problem}. Rebuild it with node scripts/tests/helpers/test-durations-refresh.js (see its header).`);
  return record;
}

const RECORD = checkedRecord(require('./test-durations.json'));

const USAGE = 'Usage: node scripts/run-tests.js [--shard=<index>/<total>] [--with-sdk <sdk-repo-path>]';
// The whole argument, e.g. `--shard=2/4`: no space form, no zero, no sign, no leading zero.
const SHARD = /^--shard=([1-9]\d*)\/([1-9]\d*)$/;

// Answers { shard: null } when no part is asked for, { shard: { index, total } } for one, and { error } (a usage line) for
// anything else that names the option: `--shard` alone, a malformed value, an index past the total, or the option twice.
function shardOption(args) {
  const given = args.filter((arg) => arg === '--shard' || arg.startsWith('--shard='));
  if (given.length === 0) return { shard: null };
  const match = given.length === 1 ? SHARD.exec(given[0]) : null;
  if (!match || Number(match[1]) > Number(match[2])) return { error: USAGE };
  return { shard: { index: Number(match[1]), total: Number(match[2]) } };
}

// `scripts\tests\a.test.js` (Windows), `./scripts/tests/a.test.js` and `scripts/tests/a.test.js` are one file.
const keyOf = (file) => String(file).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 1;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// The weight of each file, in the list's order: its recorded seconds, or the median of the record for a file it does not name.
function weightsOf(files, seconds = RECORD.seconds) {
  if (seconds !== RECORD.seconds) {
    const problem = secondsProblem(seconds);
    if (problem) throw new Error(`the seconds given to the deal: ${problem}`);
  }
  const fallback = median(Object.values(seconds));
  return files.map((file) => (Object.prototype.hasOwnProperty.call(seconds, keyOf(file)) ? seconds[keyOf(file)] : fallback));
}

// The `total` parts of `files`, each listing its files heaviest first. The files are taken heaviest first (a tie goes to the name
// that sorts first), each to the part with the least weight so far; between parts of equal weight, to the one with fewer files,
// then the first. The fewer-files rule makes every part get a file while there are files to deal, and makes a deal of equal
// weights round-robin.
function partsOf(files, total, seconds = RECORD.seconds) {
  // Whole milliseconds, so that the loads of two parts that weigh the same compare equal (0.1 + 0.2 is not 0.3 in floating point)
  // and the fewer-files rule decides between them, as it does on every system alike.
  const weight = weightsOf(files, seconds).map((value) => Math.round(value * 1000));
  const keys = files.map(keyOf);
  const order = files.map((_, at) => at).sort((a, b) => weight[b] - weight[a] || (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : a - b));
  const parts = Array.from({ length: total }, () => []);
  const load = new Array(total).fill(0);
  for (const at of order) {
    let part = 0;
    for (let other = 1; other < total; other += 1) {
      if (load[other] < load[part] || (load[other] === load[part] && parts[other].length < parts[part].length)) part = other;
    }
    parts[part].push(files[at]);
    load[part] += weight[at];
  }
  return parts;
}

// With at least as many files as parts, every part holds a file: the deal gives each file to a part with the least load and, of
// those, the fewest files, so an empty part takes the next file. Asserted here as well, in the launcher's process, because a CI part
// that runs no file passes; a selection of fewer files than parts may leave a part empty, and test-select.js refuses that itself.
function filesOfShard(files, shard, seconds = RECORD.seconds) {
  if (!shard) return files;
  const parts = partsOf(files, shard.total, seconds);
  const empty = parts.findIndex((part) => part.length === 0);
  if (files.length >= shard.total && empty >= 0) throw new Error(`part ${empty + 1} of ${shard.total} of ${files.length} test files holds no file`);
  return parts[shard.index - 1];
}

module.exports = { shardOption, filesOfShard, partsOf, weightsOf, checkedRecord, RECORD_NAME };
