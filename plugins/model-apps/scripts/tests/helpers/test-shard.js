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
// recorded files, so a new file never needs the record refreshed to be run; refresh it when the parts drift apart.
//
// Each part also lists its files heaviest first, and the suite starts them in that order (a few at a time, as many as the runner
// has cores to spare). Started in the list's order, a file of several minutes whose name sorts late began when the rest of its
// part was nearly done, and that part ran minutes longer than the others although it weighed the same; started first, it runs
// beside the many short files instead of after them.
//
// The deal depends only on the files and the record, never on the system: a file is named with forward slashes to look it up and
// to break a tie, so the parts are the same on Windows, Linux and macOS, run after run, whatever order the files are listed in.
// With no record of any file, every file weighs the same and the deal is round-robin over the files sorted by name.

const RECORD = require('./test-durations.json');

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

// `scripts\tests\a.test.js` (Windows) and `scripts/tests/a.test.js` are one file.
const keyOf = (file) => String(file).replace(/\\/g, '/');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 1;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// The weight of each file, in the list's order: its recorded seconds, or the median of the record for a file it does not name.
function weightsOf(files, seconds = RECORD.seconds) {
  const fallback = median(Object.values(seconds));
  return files.map((file) => (Object.prototype.hasOwnProperty.call(seconds, keyOf(file)) ? seconds[keyOf(file)] : fallback));
}

// The `total` parts of `files`, each listing its files heaviest first. The files are taken heaviest first (a tie goes to the name
// that sorts first), each to the part with the least weight so far; between parts of equal weight, to the one with fewer files,
// then the first. The fewer-files rule makes every part get a file while there are files to deal, and makes a deal of equal
// weights round-robin.
function partsOf(files, total, seconds = RECORD.seconds) {
  const weight = weightsOf(files, seconds);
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

function filesOfShard(files, shard, seconds = RECORD.seconds) {
  return shard ? partsOf(files, shard.total, seconds)[shard.index - 1] : files;
}

module.exports = { shardOption, filesOfShard, partsOf, weightsOf };
