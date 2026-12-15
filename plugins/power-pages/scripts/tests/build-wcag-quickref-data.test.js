'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { axeRuleCriteria, decodeEntities, htmlToText, parseQuickref } = require('../build-wcag-quickref-data');

// Abridged from the real quickref markup: unclosed <p>/<li>, list items that start with
// <p>, an AAA criterion, and an obsolete 2.0-only criterion (4.1.1).
const article = ({ slug, level, versions, sc, name, text, techniques = '' }) => `
<article role="region" id="${slug}" data-alt-id="x " class="sc-wrapper current filter-levels-${level} filter-hideversion-" data-tags-con="" data-versions="${versions}" aria-labelledby="qr-x" aria-roledescription="success criterion"><header><h4 id="qr-x"><strong>${sc}</strong> <span>${name}</span></h4><p class="h4"><span class="level-${level}">Level</header><div class="sc-content"><div class="sc-text">${text}<div class="understanding"><a href="https://www.w3.org/WAI/WCAG22/Understanding/${slug}.html" class="btn">Understanding ${sc}</a></div>${techniques}</div></article>`;

const FIXTURE = [
  article({
    slug: 'contrast-minimum', level: 'aa', versions: '2.0 2.1 2.2 ', sc: '1.4.3', name: 'Contrast (Minimum)',
    text: '<p>The visual presentation &amp; text, except:<ul><li><p><strong>Large Text:</strong> at least 3:1;<li><p><strong>Logotypes:</strong> no requirement.</ul>',
    techniques: `<section class="tbox tbox-sufficient tab-pane"><p>See <a href="https://www.w3.org/WAI/WCAG22/Understanding/understanding-techniques" class="abouttech">Understanding</a>
      <a href="https://www.w3.org/WAI/WCAG22/Techniques/general/G18">G18: Ensuring a contrast ratio</a>
      <a href="https://www.w3.org/WAI/WCAG22/Techniques/general/G18">G18: Ensuring a contrast ratio</a></section>
      <section class="tbox tbox-advisory tab-pane"><a href="https://www.w3.org/WAI/WCAG22/Techniques/general/G156">G156: Advisory</a></section>
      <section class="tbox tbox-failures tab-pane"><a href="https://www.w3.org/WAI/WCAG22/Techniques/failures/F83">F83: Failure &#8220;background images&#8221;</a></section>`,
  }),
  article({ slug: 'contrast-enhanced', level: 'aaa', versions: '2.0 2.1 2.2 ', sc: '1.4.6', name: 'Contrast (Enhanced)', text: '<p>7:1' }),
  article({ slug: 'parsing', level: 'a', versions: '2.0 2.1 ', sc: '4.1.1', name: 'Parsing', text: '<p>Obsolete' }),
].join('\n');

test('parseQuickref keeps WCAG 2.2 Level A/AA criteria with W3C wording and guidance', () => {
  const criteria = parseQuickref(FIXTURE);
  assert.deepEqual(criteria.map((c) => c.sc), ['1.4.3'], 'AAA and obsolete criteria are excluded');
  const [c] = criteria;
  assert.equal(c.slug, 'contrast-minimum');
  assert.equal(c.level, 'AA');
  assert.equal(c.text, 'The visual presentation & text, except:\n- Large Text: at least 3:1;\n- Logotypes: no requirement.');
  assert.equal(c.understandingUrl, 'https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html');
  assert.deepEqual(c.sufficient, [{ id: 'G18', title: 'Ensuring a contrast ratio', url: 'https://www.w3.org/WAI/WCAG22/Techniques/general/G18' }], 'deduplicated, advisory excluded');
  assert.deepEqual(c.failures.map((f) => f.title), ['Failure \u201cbackground images\u201d']);
});

test('parseQuickref fails loudly when the page shape changes', () => {
  const broken = FIXTURE.replace('<div class="understanding">', '');
  assert.throws(() => parseQuickref(broken), /Could not read the text for 1\.4\.3/);
});

test('text helpers decode entities and keep list structure', () => {
  assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#x2019; &unknown;'), 'a & b <c> \u2019 &unknown;');
  assert.equal(htmlToText('<p>One<ul><li><p>Two<li>Three</ul><p>Note: <em>four</em>'), 'One\n- Two\n- Three\nNote: four');
});

test('axeRuleCriteria keeps only the rules the audit runs', () => {
  const axe = {
    version: '9.9.9',
    getRules: () => [
      { ruleId: 'b-rule', tags: ['wcag2aa', 'wcag143'] },
      { ruleId: 'a-rule', tags: ['wcag2a', 'wcag111', 'wcag111'] },
      { ruleId: 'aaa-only', tags: ['wcag2aaa', 'wcag146'] },
      { ruleId: 'experimental', tags: ['wcag2a', 'experimental', 'wcag111'] },
      { ruleId: 'deprecated', tags: ['wcag2a', 'deprecated', 'wcag411'] },
      { ruleId: 'best-practice', tags: ['best-practice'] },
    ],
  };
  const tagToCriterion = (t) => (/^wcag(\d)(\d)(\d+)$/.exec(t) || []).slice(1).join('.') || null;
  assert.deepEqual(axeRuleCriteria(axe, { wcagTags: ['wcag2a', 'wcag2aa'], tagToCriterion }), {
    axeVersion: '9.9.9',
    rules: [{ id: 'a-rule', criteria: ['1.1.1'] }, { id: 'b-rule', criteria: ['1.4.3'] }],
  });
});
