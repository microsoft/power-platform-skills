'use strict';
// A run of only the test files whose stamp (line 1, test-stamp.js; AGENTS.md "Test stamps") matches what is asked for:
//
//   node scripts/run-tests.js --area teardown                          the stamped teardown files
//   node scripts/run-tests.js --area build,gates --layer root          build or gates files that drive a composed root
//   node scripts/run-tests.js --kind pin --shard=1/2                   the first of two parts of the pin files
//   node scripts/run-tests.js --area teardown --list                   print them, one a line, and run nothing
//   node scripts/run-tests.js --oracles                                the files that read the parser-oracle variables (oracle-tests.js)
//   node scripts/run-tests.js scripts/tests/cli/x.test.js              the files named
//   node scripts/run-tests.js --changed [<ref>] [--why] [--yes]       the files that reach what changed (test-changed.js), nearest first
//
// The whole suite is about 20,000 tests and takes 20 to 30 minutes on a developer's machine, so a contributor who changed one area wants
// that area's tests first, in a minute or two. A selected run is that quicker loop and never the merge gate: the older test files carry no
// stamp and are never selected (an area's selection misses its older tests), and a change reaches past its area through whatever calls it.
// So a selected run says how many unstamped files it did not consider, and that the full run — with no argument, which is
// unchanged — is still the one to pass before a merge: before its tests and again under its summary, below thousands of lines of output.
// The full run is what no argument asks for; an argument this does not know is refused, never ignored.
//
// Pure: the caller passes the discovered files and a function that reads one, so this module touches no file and no process state.

const { LABELS, KEYS, readStamp } = require('./test-stamp.js');
const { filesOfShard } = require('./test-shard.js');
const { ORACLE_TESTS, deriveOracleTests } = require('./oracle-tests.js');
const { weightsOf } = require('./test-shard.js');

const USAGE = 'Usage: node scripts/run-tests.js [<test file>...] [--changed [<git-ref>] [--why] [--yes]] [--area <a>[,<b>]] [--layer <l>[,<m>]] [--kind <k>[,<j>]] [--oracles] [--list] [--shard=<index>/<total>] [--with-sdk <sdk-repo-path>]';
const GATE = 'A selected run is not the merge gate: before a merge, run the whole suite, node scripts/run-tests.js with no file, --area, --layer, --kind or --changed.';
// `--area teardown` and `--area=teardown`; the value is a comma list with no empty item.
const OPTION = /^--(area|layer|kind)(?:=(.*))?$/s;
// `--changed`, `--changed <ref>` and `--changed=<ref>`.
const CHANGED = /^--changed(?:=(.*))?$/s;

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const refused = (message) => ({ exit: 2, stderr: `${message}\n${USAGE}\n` });

// { select: null } when no selection is asked for, with `named` when test files are given by name; { select: { area?: [...],
// layer?: [...], kind?: [...] }, list, changed?, why, yes } for a selection; { error } else. `changed` is { ref } (ref undefined for
// the default) when --changed is given. An option this does not know is refused, and a word is taken for a file's name: the runner
// runs the full suite only when it is asked for nothing else.
function selectOption(args) {
  const select = {};
  const given = [];
  const strays = [];
  let list = false;
  let oracles = false;
  let changed = null;
  let why = false;
  let yes = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === '--list') { list = true; continue; }
    if (arg === '--oracles') { oracles = true; continue; }
    if (arg === '--why') { why = true; continue; }
    if (arg === '--yes') { yes = true; continue; }
    const since = CHANGED.exec(arg);
    if (since) {
      if (changed) return { error: '--changed is given twice: give it once' };
      const ref = since[1] !== undefined ? since[1] : args[at + 1] !== undefined && !args[at + 1].startsWith('-') ? args[(at += 1)] : undefined;
      if (ref === '') return { error: '--changed= needs a git ref: leave it out for the merge base with origin/main' };
      changed = { ref };
      continue;
    }
    // The SDK path is --with-sdk's value, not a stray word (run-tests.js reads it; a selection then refuses --with-sdk below).
    if (arg === '--with-sdk' && args[at + 1] !== undefined && !args[at + 1].startsWith('--')) { at += 1; continue; }
    // test-shard.js reads and checks these two, before this is asked.
    if (arg === '--with-sdk' || arg === '--shard' || arg.startsWith('--shard=')) continue;
    const match = OPTION.exec(arg);
    if (!match) {
      if (arg.startsWith('-')) return { error: `unknown option ${arg}` };
      // A word that is no option's value: a test file's name, or `gates` in `--area build gates`.
      strays.push({ arg, follows: given.length && given[given.length - 1].end === at - 1 ? given[given.length - 1] : null });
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
  // The lexer-oracle CI job's files: a list of their own, chosen by what they read rather than by stamp, so they combine with no label.
  if (oracles) {
    if (given.length || changed) return { error: '--oracles selects the files that read the parser-oracle variables: give it without --area, --layer, --kind or --changed' };
    if (strays.length) return { error: `unexpected argument "${strays[0].arg}"` };
    return { oracles, list };
  }
  if (why && !changed) return { error: '--why prints why --changed picked each file: give --changed with it' };
  if (yes && !changed) return { error: '--yes runs a --changed selection that is long: give --changed with it' };
  if (!given.length && !changed) {
    if (strays.length) return { select: null, named: strays.map((one) => one.arg), list };
    return list ? { error: '--list prints the files a selection runs: give file names, --area, --layer, --kind or --changed with it' } : { select: null };
  }
  // In a selection a stray word is almost always a second label typed with a space (`--area build gates`), which would otherwise
  // be dropped without a word.
  if (strays.length) {
    const { arg, follows } = strays[0];
    if (!given.length) return { error: `unexpected argument "${arg}": --changed takes one git ref` };
    const { key, value } = follows || given[0];
    return { error: `unexpected argument "${arg}": the labels of one option are a comma list, as in --${key} ${value},${arg}` };
  }
  return { select, list, changed, why, yes };
}

// What a selected run runs, or why it runs nothing. `files` is the runner's discovery, in its order; `read(file)` the text of one of them;
// `shard` the runner's --shard (test-shard.js), which deals out the selection, not the whole suite. Answers:
//   null                                    no option that selects and no file name: the full run, as it always was, and not one file is read
//   { exit, stderr, stdout? }               refused (2), or --list (0): print, run nothing, exit with `exit`
//   { files, report, note }                 run `files`; print `report` before the tests and `note` under the summary
// `changedBy(ref)` answers what --changed picks (test-changed.js changedSelection), with files named as in `files`.
function selectedRun(args, files, read, shard, changedBy) {
  const { select, named, oracles, list, changed, why, yes, error } = selectOption(args);
  if (error) return refused(error);
  if (oracles) return oracleRun(args, files, read, shard, list);
  if (!select && !named) return null;
  // The SDK's Jest suite has no stamps, so a selection cannot choose from it, and running all of it would not be what was asked for.
  if (args.includes('--with-sdk')) return refused('a selected run covers the plugin suite only: run --with-sdk without file names, --area, --layer, --kind or --changed');
  if (named) return namedRun(named, files, shard, list);
  const stamped = [];
  for (const file of files) {
    const { stamp } = readStamp(read(file));
    if (stamp) stamped.push({ file, stamp });
  }
  const by = KEYS.filter((key) => select[key]).map((key) => `${key}=${select[key].join(',')}`).join(' ');
  const matching = stamped.filter(({ stamp }) => KEYS.every((key) => !select[key] || select[key].includes(stamp[key]))).map(({ file }) => file);
  if (changed) return changedRun({ changed, why, list, yes, by, files, matching, shard, changedBy });
  const chosen = matching;
  if (!chosen.length) return refused(`no stamped test file has ${by}: the stamped files are mapped in docs/test-map.md`);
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

// The files given by name, as the runner names them, a path from anywhere in the checkout, or a file name only one file has. A name
// that is none of them refuses the run: what was asked for is not run by halves, and never the whole suite instead.
function namedRun(named, files, shard, list) {
  const posix = (file) => file.split('\\').join('/').replace(/^\.\//, '');
  const found = [];
  const unknown = [];
  for (const name of named.map(posix)) {
    const matches = files.filter((file) => name === posix(file) || name.endsWith(`/${posix(file)}`));
    const byName = matches.length ? matches : files.filter((file) => posix(file).endsWith(`/${name}`));
    if (byName.length === 1) found.push(byName[0]);
    else unknown.push(byName.length ? `${name} (${byName.length} files have that name)` : name);
  }
  if (unknown.length) return refused(`not a test file of this suite: ${unknown.join(', ')}`);
  const chosen = files.filter((file) => found.includes(file));
  const part = filesOfShard(chosen, shard);
  if (!part.length) return refused(`part ${shard.index} of ${shard.total} of the ${plural(chosen.length, 'file')} named holds no file: ask for fewer parts`);
  const report = `${plural(chosen.length, 'test file')} given by name\n${GATE}\n`;
  if (list) return { exit: 0, stdout: part.map((file) => `${file}\n`).join(''), stderr: report };
  return { files: part, report, note: '  NOTE  only the files named: not the merge gate — run node scripts/run-tests.js with no selection before a merge' };
}

// Above this many recorded test minutes a --changed selection says what it would run and waits for --yes: a change to a file the
// whole build goes through picks most of the suite, which is not what a quick local run is asked for.
const ASK_ABOVE_MINUTES = 30;

// What --changed picked a file for: its chain's second entry says when it is not a chain of references.
const reasonOf = (chain) => (chain.length === 1 ? 'changed' : chain[1].startsWith('always:') ? 'unknown' : /^reads (?:files of|the whole tree)/.test(chain[1]) ? 'folder' : 'chain');
const REASONS = { changed: 'are changed test files', chain: 'reach a changed file through requires and paths', folder: 'read a folder that holds one', unknown: 'run on any change, as what they read is not recorded' };

// The --changed run: the picked files, nearest first, that also match the labels given; why, how long, and what no test reaches.
function changedRun({ changed, why, list, yes, by, files, matching, shard, changedBy }) {
  let found;
  try {
    found = changedBy(changed.ref);
  } catch (failure) {
    return refused(failure.message);
  }
  const { base, changes, picked, broad, unreached, outside, unknown = [], byChange = [], cores, timed = true } = found;
  const wanted = new Set(matching);
  const chosen = picked.filter(({ file }) => !by || wanted.has(file));
  const names = chosen.map(({ file }) => file);
  const part = filesOfShard(names, shard);
  const seconds = (some) => weightsOf(some).reduce((sum, one) => sum + one, 0);
  const minutes = (some) => Math.round(seconds(some) / 60);
  // The recorded seconds are the model-apps suite's; a caller whose files are not in the record says so (`timed: false`). The
  // runner runs as many files at once as the machine has processors, less one, and no run is shorter than its slowest file.
  const here = timed && cores && part.length ? `, about ${Math.max(1, Math.round(Math.max(seconds(part) / Math.max(1, cores - 1), ...weightsOf(part)) / 60))} min on this machine` : '';
  const time = timed ? `; about ${minutes(names)} of ${minutes(files)} recorded test minutes${here}` : '';
  const lines = [
    `changed since ${base.slice(0, 12)}: ${plural(changes.length, 'file')}; selected ${chosen.length} of ${plural(files.length, 'test file')} (${Math.round((100 * chosen.length) / files.length)}%${time}), nearest first${shard ? `; this is part ${shard.index} of ${shard.total} of them` : ''}`,
  ];
  if (by) lines.push(`${by} kept ${chosen.length} of the ${picked.length} files the change picks`);
  if (chosen.length) {
    const counts = Object.keys(REASONS).map((reason) => [chosen.filter(({ chain }) => reasonOf(chain) === reason).length, REASONS[reason]]).filter(([count]) => count);
    lines.push(`why: ${counts.map(([count, reason]) => `${count} ${reason}`).join(', ')}`);
    const most = byChange.filter(([, count]) => count).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (most.length && changes.length > 1) lines.push(`most picked by: ${most.map(([file, count]) => `${file} (${count})`).join(', ')}`);
  }
  if (unknown.length) lines.push(`${plural(unknown.length, 'file')} ${unknown.length === 1 ? 'is' : 'are'} picked only because helpers/tree-readers.json does not know what ${unknown.length === 1 ? 'it reads' : 'they read'} (--why names them; node scripts/record-tree-readers.js records them)`);
  for (const { file, reached } of broad) {
    lines.push(`NEARLY EVERY TEST: ${file} is reached by ${reached} of ${files.length} test files. A selected run cannot stand in for them: the CI run of the whole suite is the gate for this change.`);
  }
  if (unreached.length) lines.push(`NO TEST reaches ${plural(unreached.length, 'changed file')} - each is a missing test, or is read in a way the selector cannot see (run the whole suite):`, ...unreached.map((file) => `  ${file}`));
  if (outside.length) lines.push(`${plural(outside.length, 'changed file')} outside what this suite tests ${outside.length === 1 ? 'is' : 'are'} read by no test here: ${outside.slice(0, 8).join(', ')}${outside.length > 8 ? `, and ${outside.length - 8} more` : ''}`);
  if (why) lines.push(...chosen.map(({ file, chain }) => `  ${file}: ${chain.length === 1 ? 'changed' : `${chain.slice(1).join(' -> ')}`}`));
  lines.push(GATE);
  const report = `${lines.join('\n')}\n`;
  if (!chosen.length) {
    // Nothing changed is not an error; a change that selects nothing is one, as a label selection that matches nothing is.
    if (!changes.length) return { exit: 0, stdout: '', stderr: report };
    return { exit: 2, stderr: `no test file is selected for this change\n${report}` };
  }
  if (!part.length) return refused(`part ${shard.index} of ${shard.total} of the ${plural(names.length, 'file')} picked holds no file: ask for fewer parts`);
  if (list) return { exit: 0, stdout: part.map((file) => `${file}\n`).join(''), stderr: report };
  if (timed && !yes && minutes(part) > ASK_ABOVE_MINUTES) {
    return { exit: 2, stderr: `${report}NOT RUN: these are ${minutes(part)} recorded test minutes. Add --yes to run them, --list to list them, or name the files to run.\n` };
  }
  const warn = `${unreached.length ? `; NO TEST reaches ${unreached.join(', ')}` : ''}${broad.length ? `; nearly every test is reached by ${broad.map((one) => one.file).join(', ')}: the CI run is the gate` : ''}`;
  return { files: part, report, note: `  NOTE  selected by --changed${by ? ` ${by}` : ''}: not the merge gate — run node scripts/run-tests.js with no selection before a merge${warn}` };
}

// Render summary lines + resolve the exit code from collected suite results. A suite marked `skipped` is reported as SKIP and never fails the
// run — the SDK Jest suite is opt-in, so a missing prerequisite (no Node-20 bin / SDK package) leaves the regression gate green rather than red.
// A selected run's `note` goes last, so the last thing its reader sees is that it was not the gate; it never changes the exit code.
function summarize(results, note) {
  const lines = results.map((r) => `  ${r.skipped ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.skipped ? ` (${r.skipped})` : ''}`);
  const exitCode = results.every((r) => r.ok) ? 0 : 1;
  return { lines: note ? [...lines, note] : lines, exitCode };
}

// The committed oracle list, run only when it is still the list the code gives: a test that came to read a variable and is not on it would
// otherwise skip its oracle checks in the one job that sets them, and pass. Refused (2), naming each file to add or drop.
function oracleRun(args, files, read, shard, list) {
  if (args.includes('--with-sdk')) return refused('--oracles covers the plugin suite only: run --with-sdk without it');
  const slash = (file) => file.split('\\').join('/');
  const derived = deriveOracleTests(files, (file) => read(file));
  const missing = derived.filter((file) => !ORACLE_TESTS.includes(file));
  const stale = ORACLE_TESTS.filter((file) => !derived.includes(file));
  if (missing.length || stale.length) {
    return refused([
      'the oracle list in scripts/tests/helpers/oracle-tests.js is not the list the code gives:',
      ...missing.map((file) => `  ${file} reads a parser-oracle variable: add it to ORACLE_TESTS`),
      ...stale.map((file) => `  ${file} reads none: drop it from ORACLE_TESTS`),
    ].join('\n'));
  }
  const chosen = files.filter((file) => ORACLE_TESTS.includes(slash(file)));
  const part = filesOfShard(chosen, shard);
  if (!part.length) return refused(`part ${shard.index} of ${shard.total} of the ${plural(chosen.length, 'oracle file')} holds no file: ask for fewer parts`);
  const report = [
    `selected the ${plural(chosen.length, 'test file')} that read the parser-oracle variables (scripts/tests/helpers/oracle-tests.js)${shard ? `; this is part ${shard.index} of ${shard.total} of them (${plural(part.length, 'file')})` : ''}`,
    GATE,
  ].join('\n');
  if (list) return { exit: 0, stdout: part.map((file) => `${file}\n`).join(''), stderr: `${report}\n` };
  return { files: part, report: `${report}\n`, note: '  NOTE  selected by --oracles: not the merge gate — run node scripts/run-tests.js with no selection before a merge' };
}

module.exports = { USAGE, selectOption, selectedRun, summarize };
