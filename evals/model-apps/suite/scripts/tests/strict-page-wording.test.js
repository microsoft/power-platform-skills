'use strict'; // @test area=support layer=entry kind=guard
// The strict page tooling's public wording (helpers/strict-page-wording.js): a review-only text check, no gate and no hook. Each matcher
// family must find what it is for and, left out of the plan, must find nothing (helpers/strict-page-controls.js `prove`), and the strict
// page files as they are must have no hit at all.
//   * The label a private document gives, as it stood in two comment lines of the tooling before they were rewritten: read from the newest
//     revision that still holds it (`git log -S`, or STRICT_PAGE_WORDING_BASE), never committed here as a fixture.
//   * A pointer a reader outside cannot follow, put together at run time from parts.
//   * With STRICT_PAGE_WORDING_BASE naming the revision the tooling was changed from: every line added since, every changed file name and
//     every commit message after it.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const path = require('node:path');
const rules = require('./helpers/strict-page-rules.js');
const wording = require('./helpers/strict-page-wording.js');
const { bench } = require('./helpers/strict-page-controls.js');

const B = bench('wording');
const KEY = 'script:upload/create-placed';
const asVerdict = (list) => ({ ok: !list.length, rejection: list[0] || null, checks: list, legacy: null });
const HELPERS = 'evals/model-apps/suite/scripts/tests/helpers';
const word = (...parts) => parts.join('');
const PHRASE = word('accept', 'ance', ' ', 'sheet');

const git = (args) => childProcess.execFileSync('git', args, { cwd: __dirname, encoding: 'utf8' });
/** The newest revision whose `file` still holds the label, or null when this history no longer has one. */
function holding(file) {
  const named = process.env.STRICT_PAGE_WORDING_BASE;
  const revs = named ? [named] : git(['log', '-S', PHRASE, '--format=%H', 'HEAD', '--', file]).split('\n').filter(Boolean);
  for (const rev of revs) {
    let lines;
    try { lines = wording.linesAt(__dirname, rev, file); } catch { continue; }
    if (lines.some((l) => l.toLowerCase().includes(PHRASE))) return rev;
  }
  return null;
}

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

  for (const [file, line] of [['strict-page-completeness.js', 3], ['strict-page-platform.js', 5]]) {
    const at = `${HELPERS}/${file}`;
    const rev = holding(at);
    it(`the earlier ${file}: the private label found at line ${line}, by the phrase matcher only`, { skip: !rev && 'no revision of this history holds the earlier comment' }, async () => {
      const lines = wording.linesAt(__dirname, rev, at);
      const now = wording.scan(require('node:fs').readFileSync(path.join(__dirname, 'helpers', file), 'utf8'), { P: rules.plan(), source: file });
      assert.deepEqual(now, [], 'the rewritten comment still holds a hit');
      await row(`phrase-${file}`, 'word.phrase', new RegExp(`^${file.replace(/\./g, '\\.')}:${line}$`), lines.join('\n'), file);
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

  it('what changed since STRICT_PAGE_WORDING_BASE has no hit', { skip: !process.env.STRICT_PAGE_WORDING_BASE && 'set STRICT_PAGE_WORDING_BASE to the revision the tooling was changed from' }, () => {
    const hits = wording.changedText(__dirname, process.env.STRICT_PAGE_WORDING_BASE).flatMap((f) => wording.scan(f.text, { P: rules.plan(), source: f.source }));
    assert.deepEqual(hits.map((h) => `${h.event} ${h.why}`), []);
  });
});
