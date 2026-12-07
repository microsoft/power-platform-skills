'use strict'; // @test area=support layer=unit kind=guard
// SCHEDULE REPLAY, ONE COMPARISON: a replay's trace is compared with a recording, or with another replay's, only through
// helpers/seeded-names.js isRecordedTrace. A raw `===` between two traces would hold a replay to a stricter rule than the rest (the seeded
// names' stream position, which the machine's temp folder moves, would make it differ), so a check that passes in one test would
// fail in another for no change of the code. Such comparisons read a trace from a `.trace` property, e.g.
//   entry.sequential = base.schedule === entry.schedule && base.trace === entry.trace;     (record-schedule-replays.js, before)
//   return Object.assign(r, { recorded: r.text === stored.trace });                       (helpers/replay-plant-child.js, before)
// so this fails on any `===` or `!==` with a `.trace` operand, other than a check against null or undefined (a recording that is
// missing). A schedule is a list of completions, not a trace, and is compared exactly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RAW = /([\w$.[\]]+)\s*([!=]==)\s*([\w$.[\]]+)/g;
const isTrace = (operand) => /\.trace$/.test(operand);
const isMissing = (operand) => operand === 'null' || operand === 'undefined';

function rawTraceComparisons(text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [, left, , right] of line.matchAll(RAW)) {
      if ((isTrace(left) || isTrace(right)) && !isMissing(left) && !isMissing(right)) found.push(`${i + 1}: ${line.trim()}`);
    }
  });
  return found;
}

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
});

test('no test or helper compares a trace with === or !==: every comparison goes through isRecordedTrace', () => {
  const findings = jsFiles(__dirname)
    .filter((file) => file !== __filename)
    .flatMap((file) => rawTraceComparisons(fs.readFileSync(file, 'utf8')).map((hit) => `${path.relative(__dirname, file)}:${hit}`));
  assert.deepEqual(findings, [], 'compare a trace with helpers/seeded-names.js isRecordedTrace(recorded, replayed)');
});
