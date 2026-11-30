'use strict';
// A run of only the test files whose stamp (line 1, lib/test-stamp.js; AGENTS.md "Test stamps") matches what is asked for:
//
//   node scripts/run-tests.js --area teardown                          the stamped teardown files
//   node scripts/run-tests.js --area build,gates --layer root          build or gates files that drive a composed root
//   node scripts/run-tests.js --kind pin --shard=1/2                   the first of two parts of the pin files
//   node scripts/run-tests.js --area teardown --list                   print them, one a line, and run nothing
//
// The whole suite is about 20,000 tests and takes 20 to 30 minutes on a developer's machine, so a contributor who changed one area wants
// that area's tests first, in a minute or two. A selected run is that quicker loop and never the merge gate: the older test files carry no
// stamp and are never selected (an area's selection misses its older tests), and a change reaches past its area through whatever calls it.
// So a selected run says how many unstamped files it did not consider, and that the full run — with none of these options, which is
// unchanged — is still the one to pass before a merge: before its tests and again under its summary, below thousands of lines of output.
//
// Pure: the caller passes the discovered files and a function that reads one, so this module touches no file and no process state.

const { LABELS, KEYS, readStamp } = require('./test-stamp.js');
const { filesOfShard } = require('./test-shard.js');

const USAGE = 'Usage: node scripts/run-tests.js [--area <a>[,<b>]] [--layer <l>[,<m>]] [--kind <k>[,<j>]] [--list] [--shard=<index>/<total>] [--with-sdk <sdk-repo-path>]';
const GATE = 'A selected run is not the merge gate: before a merge, run the whole suite, node scripts/run-tests.js with no --area, --layer or --kind.';
// `--area teardown` and `--area=teardown`; the value is a comma list with no empty item.
const OPTION = /^--(area|layer|kind)(?:=(.*))?$/s;
// What is near enough to a selection option to be a slip (`--areas`, `--kinds=pin`, `--list=yes`) is refused rather than ignored: the runner
// ignores an argument it does not know, so a misspelt selection would otherwise start the whole 20-30 minute suite.
const NEAR = /^--(?:area|layer|kind|list)/;

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const refused = (message) => ({ exit: 2, stderr: `${message}\n${USAGE}\n` });

// { select: null } when no selection is asked for; { select: { area?: [...], layer?: [...], kind?: [...] }, list } for one; { error } else.
function selectOption(args) {
  const select = {};
  const given = [];
  const strays = [];
  let list = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === '--list') { list = true; continue; }
    // The SDK path is --with-sdk's value, not a stray word (run-tests.js reads it; a selection then refuses --with-sdk below).
    if (arg === '--with-sdk' && args[at + 1] !== undefined && !args[at + 1].startsWith('--')) { at += 1; continue; }
    const match = OPTION.exec(arg);
    if (!match) {
      if (NEAR.test(arg)) return { error: `unknown option ${arg}` };
      // A word that is no option's value, e.g. `gates` in `--area build gates`, kept with the option it follows (if it follows one).
      if (!arg.startsWith('--')) strays.push({ arg, follows: given.length && given[given.length - 1].end === at - 1 ? given[given.length - 1] : null });
      continue;
    }
    const key = match[1];
    // The space form takes the next argument unless it is another option: `--area --list` is a missing value, not an area named `--list`.
    const value = match[2] !== undefined ? match[2] : args[at + 1] !== undefined && !args[at + 1].startsWith('--') ? args[(at += 1)] : '';
    const labels = value.split(',');
    if (labels.some((label) => label === '')) return { error: `--${key} needs one or more labels, separated by commas with no spaces` };
    if (select[key]) return { error: `--${key} is given twice: give it once, with its labels separated by commas` };
    const unknown = labels.find((label) => !LABELS[key].includes(label));
    if (unknown !== undefined) return { error: `unknown ${key} "${unknown}": the ${key} labels are ${LABELS[key].join(', ')}` };
    select[key] = [...new Set(labels)];
    given.push({ key, value, end: at });
  }
  if (!given.length) return list ? { error: '--list prints the files a selection runs: give --area, --layer or --kind with it' } : { select: null };
  // Only with a selection: the runner ignores words it does not know, and the full run keeps doing so. In a selection a stray word is
  // almost always a second label typed with a space (`--area build gates`), which would otherwise be dropped without a word.
  if (strays.length) {
    const { arg, follows } = strays[0];
    const { key, value } = follows || given[0];
    return { error: `unexpected argument "${arg}": the labels of one option are a comma list, as in --${key} ${value},${arg}` };
  }
  return { select, list };
}

// What a selected run runs, or why it runs nothing. `files` is the runner's discovery, in its order; `read(file)` the text of one of them;
// `shard` the runner's --shard (lib/test-shard.js), which deals out the selection, not the whole suite. Answers:
//   null                                    no --area, --layer or --kind: the full run, as it always was, and not one file is read
//   { exit, stderr, stdout? }               refused (2), or --list (0): print, run nothing, exit with `exit`
//   { files, report, note }                 run `files`; print `report` before the tests and `note` under the summary
function selectedRun(args, files, read, shard) {
  const { select, list, error } = selectOption(args);
  if (error) return refused(error);
  if (!select) return null;
  // The SDK's Jest suite has no stamps, so a selection cannot choose from it, and running all of it would not be what was asked for.
  if (args.includes('--with-sdk')) return refused('a selected run covers the plugin suite only: run --with-sdk without --area, --layer or --kind');
  const stamped = [];
  for (const file of files) {
    const { stamp } = readStamp(read(file));
    if (stamp) stamped.push({ file, stamp });
  }
  const by = KEYS.filter((key) => select[key]).map((key) => `${key}=${select[key].join(',')}`).join(' ');
  const chosen = stamped.filter(({ stamp }) => KEYS.every((key) => !select[key] || select[key].includes(stamp[key]))).map(({ file }) => file);
  if (!chosen.length) return refused(`no stamped test file has ${by}: the stamped files are mapped in docs/architecture/test-map.md`);
  const part = filesOfShard(chosen, shard);
  if (!part.length) return refused(`part ${shard.index} of ${shard.total} of the ${plural(chosen.length, 'file')} with ${by} holds no file: ask for fewer parts`);
  // A file with no stamp, or with a stamp that is not valid (which the stamp guard fails), is never selected, whatever was asked for.
  const unconsidered = files.length - stamped.length;
  const report = [
    `selected ${chosen.length} of ${plural(stamped.length, 'stamped test file')} by ${by}${shard ? `; this is part ${shard.index} of ${shard.total} of them (${plural(part.length, 'file')})` : ''}`,
    `${plural(unconsidered, 'test file')} ${unconsidered === 1 ? 'carries' : 'carry'} no valid stamp and ${unconsidered === 1 ? 'was' : 'were'} not considered: a selected run never runs them.`,
    GATE,
  ].join('\n');
  if (list) return { exit: 0, stdout: part.map((file) => `${file}\n`).join(''), stderr: `${report}\n` };
  return { files: part, report: `${report}\n`, note: `  NOTE  selected by ${by}: not the merge gate — run node scripts/run-tests.js with no --area, --layer or --kind before a merge` };
}

// Render summary lines + resolve the exit code from collected suite results. A suite marked `skipped` is reported as SKIP and never fails the
// run — the SDK Jest suite is opt-in, so a missing prerequisite (no Node-20 bin / SDK package) leaves the regression gate green rather than red.
// A selected run's `note` goes last, so the last thing its reader sees is that it was not the gate; it never changes the exit code.
function summarize(results, note) {
  const lines = results.map((r) => `  ${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.skipped ? ` (${r.skipped})` : ''}`);
  const exitCode = results.every((r) => r.ok) ? 0 : 1;
  return { lines: note ? [...lines, note] : lines, exitCode };
}

module.exports = { USAGE, selectOption, selectedRun, summarize };
