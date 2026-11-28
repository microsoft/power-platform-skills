'use strict';
// The mutation gate of the run journal (helpers/journal-mutants.js has the mutants and how each must be killed).
// The normal pass checks only that every mutant's anchor still occurs exactly once in today's source and that each has
// one disposition, so the list cannot rot silently. `MA_MUTATE=1` runs the gate: for each mutant, in a child process
// with the mutant applied in memory by the module loader (the working tree is never edited), the schedule explorer at
// its normal bound and the hand-written suites the mutant names (`MA_MUTATE_HAND=1`: every hand suite, for every
// mutant); it then asserts that each mutant is killed as the data says — by one of its named explorer invariants, by
// its named hand test — or, for a documented equivalent, by nothing. `MA_MUTANT_ONLY=M01,X02` runs some of them;
// `MA_MUTATE_OUT=<file>` writes the table as JSON.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { MUTANTS, KILLS, anchorProblems, SEQUENCES, DISPATCH, CONTRACT } = require('./helpers/journal-mutants.js');

const ENGINE = path.resolve(__dirname, '..');
// NODE_OPTIONS unescapes backslashes, so the loader's path goes in with forward slashes.
const LOADER = path.join(__dirname, 'helpers', 'journal-mutants.js').replace(/\\/g, '/');
const EXPLORER = 'journal-schedules.test.js';
const HAND = [SEQUENCES, DISPATCH, CONTRACT, 'journal-scopes.test.js', 'row-store-semantics.test.js'];
const INVARIANT = /^[ \t]+(?:#\s*)?(once|receipt|authority|proven|evidence|order|obligation|exclusive|slot|coded|janitor|harness|feasible|vacuous):/gm;
const FAILED = /^[ \t]*not ok \d+ - (.+?)(?: # .*)?$/gm;

test('every mutant of the gate still finds its code, and says how it is killed', () => {
  assert.deepEqual(anchorProblems(), []);
  for (const m of MUTANTS) {
    const k = KILLS[m.id];
    assert.ok(k, `${m.id} has no disposition`);
    assert.equal(['explorer', 'tests', 'equivalent'].filter((x) => k[x]).length, 1, `${m.id} has exactly one disposition`);
    if (k.equivalent) assert.ok(k.equivalent.length > 40, `${m.id}: an equivalent mutant says why another guard makes it unreachable`);
    for (const t of k.tests || []) assert.ok(HAND.includes(t.file) && t.title.length > 10, `${m.id}: a hand kill names its file and test`);
  }
  assert.deepEqual(Object.keys(KILLS).sort(), MUTANTS.map((m) => m.id).sort());
});

function run(id, files) {
  const env = { ...process.env, MA_MUTANT: id, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require "${LOADER}"`.trim() };
  delete env.MA_EXPLORE;
  delete env.MA_MUTATE;
  // The test runner marks its children; a child that inherits the mark refuses to run its files as a run of its own.
  delete env.NODE_TEST_CONTEXT;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', '--test-timeout=300000', ...files.map((f) => path.join('tests', f))], { cwd: ENGINE, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  // A child that never ran its tests (a loader that failed, a crash at start) says nothing about the mutant.
  if (!/^[ \t]*(?:not )?ok \d+ - /m.test(text)) throw new Error(`mutant ${id}: ${files.join(', ')} did not run:\n${text.slice(0, 2000)}`);
  return {
    exit: r.status,
    seconds: Math.round((Date.now() - started) / 1000),
    invariants: [...new Set([...text.matchAll(INVARIANT)].map((x) => x[1]))].sort(),
    failed: [...new Set([...text.matchAll(FAILED)].map((x) => x[1].trim()))],
  };
}

const MUTATE = process.env.MA_MUTATE === '1';
const only = (process.env.MA_MUTANT_ONLY || '').split(',').filter(Boolean);

test('the mutation gate: every mutant is killed as its data says', { skip: !MUTATE && 'MA_MUTATE=1 runs the gate' }, (t) => {
  const table = [];
  for (const m of MUTANTS.filter((x) => !only.length || only.includes(x.id))) {
    const k = KILLS[m.id];
    const explorer = run(m.id, [EXPLORER]);
    const handFiles = process.env.MA_MUTATE_HAND === '1' || !k.explorer ? [...new Set([...(k.tests || []).map((x) => x.file), ...HAND])] : [];
    const hand = handFiles.length ? run(m.id, handFiles) : null;
    const byExplorer = explorer.invariants;
    const byTests = hand ? hand.failed.filter((x) => !/^tests[\\/]/.test(x)) : [];
    let verdict;
    if (k.explorer) verdict = k.explorer.some((x) => byExplorer.includes(x)) ? 'killed by the explorer' : 'NOT killed as claimed';
    else if (k.tests) verdict = k.tests.every((x) => byTests.includes(x.title)) ? 'killed by a hand test' : 'NOT killed as claimed';
    else verdict = byExplorer.length || byTests.length || explorer.exit !== 0 || (hand && hand.exit !== 0) ? 'NOT equivalent: something kills it' : 'equivalent (survives, as documented)';
    const row = { id: m.id, title: m.title, claim: k, verdict, explorer: { exit: explorer.exit, invariants: byExplorer, failed: explorer.failed, seconds: explorer.seconds }, hand: hand && { exit: hand.exit, failed: byTests, seconds: hand.seconds } };
    table.push(row);
    t.diagnostic(`${m.id} ${verdict}: explorer [${byExplorer.join(', ') || 'nothing'}]${hand ? `; hand tests [${byTests.join(' | ') || 'nothing'}]` : ''} (${explorer.seconds}s${hand ? ` + ${hand.seconds}s` : ''})`);
  }
  if (process.env.MA_MUTATE_OUT) fs.writeFileSync(process.env.MA_MUTATE_OUT, JSON.stringify(table, null, 2));
  const wrong = table.filter((r) => /^NOT/.test(r.verdict));
  assert.equal(wrong.length, 0, wrong.map((r) => `${r.id} (${r.title}): ${r.verdict}`).join('\n'));
});
