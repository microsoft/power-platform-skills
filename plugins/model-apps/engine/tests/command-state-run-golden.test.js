'use strict'; // @test area=features layer=recorded kind=golden
// What the command-state run decides and sends must not change by a byte. Its `apply` WRITES command rows (the hidden / disabled state of a
// button) in a maker's environment, so every request it hands its client is pinned — method, url, body and headers, in order — for a dry
// run's plan and for every step of an apply, and so is every decision: an approval missing or no longer matching the row, a row changed after
// it was read, a write refused, unanswered or answered without the flags, a row that drifts after its write or by the end, a publication not
// seen, a retry with the same observer. Every case of helpers/command-state-run-cases.js gives the answer recorded in
// fixtures/command-state-run.json, which was captured from scripts/lib/command-state-run.js over scripts/lib/command-state-transport.js
// before either moved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runCommandStateRunCases } = require('./helpers/command-state-run-cases.js');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'command-state-run.json'), 'utf8'));

test('the recording covers a plan, a complete apply, and every refusal and unknown outcome of a row write', () => {
  const codes = new Set(recorded.cases.flatMap((c) => c.steps.map((s) => s.error && s.error.code)).filter(Boolean));
  for (const code of Object.values(recorded.vocabulary.CODES).filter((c) => !/phase-unsupported|publish-required|keyed-unsupported|legacy-create-conflict/.test(c))) {
    assert.ok(codes.has(code), `a case stops with ${code}`);
  }
  const outcomes = new Set(recorded.cases.flatMap((c) => c.result.rows.map((r) => r.outcome)));
  for (const outcome of recorded.vocabulary.ROW_OUTCOMES) assert.ok(outcomes.has(outcome), `a row ends ${outcome}`);
  const patches = recorded.cases.flatMap((c) => c.steps.flatMap((s) => s.sent.filter((r) => Array.isArray(r))));
  assert.ok(patches.length > 20 && patches.every(([method, , , options]) => method === 'PATCH' && /^W\/"\d+"$/.test(options.headers['If-Match'])), 'every write is a conditional PATCH');
  assert.ok(recorded.cases.every((c) => c.unexpected.length === 0), 'the in-memory org answered every request');
});

test('scripts/lib/command-state-run.js over the library transport gives every case the recorded answer', async () => {
  assert.deepEqual(JSON.parse(await runCommandStateRunCases(require('../../scripts/lib/command-state-run.js'), require('../../scripts/lib/command-state-transport.js'), 'lib')), recorded);
});
