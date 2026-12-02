'use strict';
// One part of the plugin suite, for a CI job that runs only that part (scripts/run-tests.js). It is test tooling, so it lives with the
// test helpers rather than in the plugin's library. On a hosted runner, which has few cores, the whole suite
// takes about an hour on Windows, so the workflow splits each system / Node version cell into parts that run side by side, each
// well inside its job's time limit. `--shard=<index>/<total>` is the form of Node's own --test-shard (the index counts from 1), but
// Node's option cannot be used here: helpers/node-test-suite.js starts the suite through run() and refuses every test option.
//
// A part keeps the files whose place in the sorted list, counted from 0, leaves `index - 1` when divided by `total`, as Node's does.
// So the parts of one total share no file and together hold every file, and files next to each other in the list, which tend to
// be alike (the route-oracle files, the workflow files), are dealt to different parts rather than all landing in one.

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

function filesOfShard(files, shard) {
  return shard ? files.filter((_, at) => at % shard.total === shard.index - 1) : files;
}

module.exports = { shardOption, filesOfShard };
