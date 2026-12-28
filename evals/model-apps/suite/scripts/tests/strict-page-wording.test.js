'use strict'; // @test area=support layer=entry kind=guard
// The strict page tooling's public wording (helpers/strict-page-wording.js): a review-only text check, no gate and no hook. Each matcher
// family must find what it is for and, left out of the plan, must find nothing (helpers/strict-page-controls.js `prove`), and the strict
// page files as they are must have no hit at all.
//   * The label a private document gives, and a pointer a reader outside cannot follow: each put together at run time from parts, so this file
//     never holds one, and no test depends on what the history of a checkout still holds (a shallow one holds one commit).
//   * What changed: every line added, every changed file name and every commit message after STRICT_PAGE_WORDING_BASE, the revision the
//     tooling was changed from; without it, what this checkout holds that is not committed.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('./helpers/strict-page-rules.js');
const wording = require('./helpers/strict-page-wording.js');
const { bench } = require('./helpers/strict-page-controls.js');

const B = bench('wording');
const KEY = 'script:upload/create-placed';
const asVerdict = (list) => ({ ok: !list.length, rejection: list[0] || null, checks: list, legacy: null });
const word = (...parts) => parts.join('');

function row(name, rule, event, text, source) {
  return B.prove({
    name: `wording-${name}`, key: KEY, rule, side: 'text', event, witness: [{ result: text }],
    judge: (P) => asVerdict(wording.scan(text, { P, source })),
  });
}

describe('the strict page tooling\'s public wording', () => {
  it('the strict page files as they are have no hit', () => {
    const hits = wording.currentFiles(__dirname).flatMap((f) => wording.scan(f.text, { P: rules.plan(), source: f.source }));
    assert.deepEqual(hits.map((h) => `${h.event} ${h.why}`), []);
  });

  // The label in the two places comments give one: after a comment's opening, and inside a sentence, in another letter case and spacing.
  const PHRASES = [
    ['opening', word('// ', 'Accept', 'ance', ' ', 'sheet', ' row 4: every launch is observed')],
    ['sentence', word(' * the launches the ', 'accept', 'ance', '  ', 'sheet', ' lists, in order')],
  ];
  for (const [name, text] of PHRASES) {
    it(`the private label of a document in a comment (${name}) is found by the phrase matcher only`, async () => {
      await row(`phrase-${name}`, 'word.phrase', /^synthetic:2$/, `an ordinary line\n${text}\nanother line`, 'synthetic');
    });
  }

  // Put together here so this file never holds a pointer of either kind.
  const POINTERS = [
    ['internal-host', word('see https://contoso', '.', 'ghe', '.', 'com/org/repo for the plan')],
    ['private-folder', word('kept under C:\\Users\\someone\\.copilot\\', 'session', '-state\\abc\\files')],
  ];
  for (const [name, text] of POINTERS) {
    it(`the ${name} pointer is found by the pointer matcher only`, async () => {
      await row(`pointer-${name}`, 'word.pointer', /^synthetic:2$/, `an ordinary line\n${text}\nanother line`, 'synthetic');
    });
  }

  it('what changed since STRICT_PAGE_WORDING_BASE, or since the last commit, has no hit', () => {
    const hits = wording.changedText(__dirname, process.env.STRICT_PAGE_WORDING_BASE || 'HEAD').flatMap((f) => wording.scan(f.text, { P: rules.plan(), source: f.source }));
    assert.deepEqual(hits.map((h) => `${h.event} ${h.why}`), []);
  });
});
