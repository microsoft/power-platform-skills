'use strict'; // @test area=support layer=unit kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// SCHEDULE REPLAY, ONE COMPARISON: a replay's trace is compared with a recording, or with another replay's, only through
// helpers/seeded-names.js isRecordedTrace. A raw `===` between two traces would hold a replay to a stricter rule than the rest (the seeded
// names' stream position, which the machine's temp folder moves, would make it differ), so a check that passes in one test would
// fail in another for no change of the code. Such comparisons read a trace from a `.trace` property, e.g.
//   entry.sequential = base.schedule === entry.schedule && base.trace === entry.trace;     (record-schedule-replays.js, before)
//   return Object.assign(r, { recorded: r.text === stored.trace });                       (helpers/replay-plant-child.js, before)
// so this fails on any `===` or `!==` with a `.trace` operand, other than a check against null or undefined (a recording that is
// missing), on one line or across lines (`base.trace ===` at a line's end, `entry.trace` on the next). A schedule is a list of
// completions, not a trace, and is compared exactly. The scan asserts it read the files it is written against, so a scan that finds
// nothing to read cannot pass for one that found nothing wrong.
// The same files also pin what a recording may hold: a lifecycle replay folds a rename waited out on Windows before its text is
// recorded (helpers/replay-trace.js foldRetriedRenames), so a brief lock on the recording machine is never baked into a recording.
// No stored recording therefore holds a refused rename, rendered (helpers/replay-trace.js renderTrace) as e.g.
//   file rename FAILED EPERM download/.pages-replace.<pid>.75c91629.tmp/new -> download/pages
// A successful move from a path that itself begins `FAILED ` would read the same; no recording has one, and flagging it errs safe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RECORDING_DIR } = require('../helpers/replay-lifecycle.js');

const RAW = /([\w$.[\]]+)\s*([!=]==)\s*([\w$.[\]]+)/g;
const isTrace = (operand) => /\.trace$/.test(operand);
const isMissing = (operand) => operand === 'null' || operand === 'undefined';

// The whole file is matched at once (\s spans line ends), so a comparison split across lines is found too; a hit is reported by the
// line it starts on.
function rawTraceComparisons(text) {
  const found = [];
  for (const m of text.matchAll(RAW)) {
    const [whole, left, , right] = m;
    if ((isTrace(left) || isTrace(right)) && !isMissing(left) && !isMissing(right)) {
      found.push(`${text.slice(0, m.index).split('\n').length}: ${whole.replace(/\s+/g, ' ')}`);
    }
  }
  return found;
}

const REFUSED_RENAME = /^file rename FAILED /gm;
const refusedRenameLines = (text) => text.split(/\r?\n/).filter((line) => /^file rename FAILED /.test(line));

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' || d.name === 'fixtures' ? [] : jsFiles(full);
    return d.name.endsWith('.js') ? [full] : [];
  });
}

test('the rule bites on the comparisons it is written against, and not on a missing recording', () => {
  assert.equal(rawTraceComparisons('entry.sequential = base.schedule === entry.schedule && base.trace === entry.trace;').length, 1);
  assert.equal(rawTraceComparisons('return Object.assign(r, { recorded: r.text === stored.trace });').length, 1);
  assert.equal(rawTraceComparisons('if (stored[phase].trace === null || s.trace !== undefined) return;').length, 0);
  assert.equal(rawTraceComparisons('const same = isRecordedTrace(base.trace, entry.trace);').length, 0);
  assert.deepEqual(rawTraceComparisons('const a = 1;\r\nentry.sequential = base.schedule === entry.schedule && base.trace ===\r\n  entry.trace;'),
    ['2: base.trace === entry.trace'], 'a comparison split across lines, CRLF');
  assert.equal(rawTraceComparisons('x = base.trace\n  !== entry.trace;').length, 1, 'split before the operator');
  assert.deepEqual(refusedRenameLines('# download: 1 sends\r\nfile rename FAILED EPERM a -> b\r\nfile rename a -> b\r\n'),
    ['file rename FAILED EPERM a -> b']);
  assert.deepEqual(refusedRenameLines('file rename a -> b\nfile link FAILED EPERM a -> b\nlog+ file rename FAILED EPERM a -> b'), []);
});

test('no test or helper compares a trace with === or !==: every comparison goes through isRecordedTrace', () => {
  const files = jsFiles(SORTED_TESTS_DIR).filter((file) => file !== __filename);
  const scanned = files.map((file) => path.relative(SORTED_TESTS_DIR, file).split(path.sep).join('/'));
  assert.ok(scanned.length > 0, 'the scan read no file');
  for (const target of ['record-schedule-replays.js', 'helpers/replay-plant-child.js']) {
    assert.ok(scanned.includes(target), `the scan did not read ${target}, which compares traces`);
  }
  const findings = files.flatMap((file) => rawTraceComparisons(fs.readFileSync(file, 'utf8')).map((hit) => `${path.relative(SORTED_TESTS_DIR, file)}:${hit}`));
  assert.deepEqual(findings, [], 'compare a trace with helpers/seeded-names.js isRecordedTrace(recorded, replayed)');
});

test('no stored schedule-replay recording holds a refused rename: a lock met while recording is folded, never recorded', () => {
  const files = fs.readdirSync(RECORDING_DIR).filter((name) => name.endsWith('.txt'));
  assert.ok(files.some((name) => name.endsWith('.trace.txt')), `no recorded trace found in ${RECORDING_DIR}`);
  const findings = files.flatMap((name) => refusedRenameLines(fs.readFileSync(path.join(RECORDING_DIR, name), 'utf8')).map((line) => `${name}: ${line}`));
  assert.deepEqual(findings, [], 'record again on a machine with no lock held, or fold the refusal before the text is recorded');
});
