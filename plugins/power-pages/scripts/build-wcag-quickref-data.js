#!/usr/bin/env node
'use strict';

// Maintainer tool: regenerates the committed WCAG data the accessibility audit uses as
// its source of truth. It never runs during an audit, and it never touches the network:
// you save the quick reference page yourself, so the input is reviewable.
//
//   1. Save https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa as HTML.
//   2. Run install-a11y-deps.js so the pinned axe-core is in the per-user cache.
//   3. node scripts/build-wcag-quickref-data.js --quickref <saved.html> --axe <axe-core dir>
//
// Outputs (overwritten):
//   scripts/lib/a11y/wcag-quickref-data.json  55 WCAG 2.2 Level A/AA criteria: number,
//     quickref anchor, name, level, official wording, Understanding link, sufficient
//     techniques, and failures.
//   scripts/lib/a11y/axe-rule-criteria.json   For the pinned axe-core: every rule the audit
//     runs (WCAG A/AA level tags, not experimental or deprecated) and the criteria it maps to.
//
// wcag-quickref.test.js pins the criterion count and the axe version, so a W3C errata or
// an axe pin bump that skips this step fails the tests.

const fs = require('fs');
const path = require('path');

const QUICKREF_URL = 'https://www.w3.org/WAI/WCAG22/quickref/?versions=2.2&levels=aaa';
const OUT_DIR = path.join(__dirname, 'lib', 'a11y');

// The quickref is generated HTML with a stable per-criterion shape (abridged):
//   <article role="region" id="contrast-minimum" data-alt-id="..."
//            class="sc-wrapper current filter-levels-aa filter-hideversion-"
//            data-versions="2.0 2.1 2.2 " ... aria-roledescription="success criterion">
//     <header><h4 id="qr-..."><strong>1.4.3</strong> <span>Contrast (Minimum)</span></h4>
//       <p class="h4"><span class="level-aa">Level AA</header>
//     <div class="sc-content"><div class="sc-text"><p>The visual presentation ...<ul><li>...
//       <div class="understanding"><a href="https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html" ...>
//       ... <section class="tbox tbox-sufficient ..."> <a href="https://www.w3.org/WAI/WCAG22/Techniques/general/G18">G18: ...</a>
//       ... <section class="tbox tbox-advisory ..."> ...
//       ... <section class="tbox tbox-failures ..."> <a href=".../Techniques/failures/F24">F24: Failure of ...</a>
// Paragraph and list tags are unclosed (the page omits optional end tags), so text is
// split on opening tags rather than parsed as a tree.
const ARTICLE_RE = /<article role="region" id="([a-z0-9-]+)"[^>]*class="sc-wrapper[^"]*filter-levels-(a{1,3})[^"]*"[^>]*data-versions="([^"]*)"[^>]*aria-roledescription="success criterion">([\s\S]*?)(?=<article |<\/main>|$)/g;

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, e.toLowerCase()) ? NAMED_ENTITIES[e.toLowerCase()] : m;
  });
}

// Normative text keeps its paragraph and list structure as plain text:
// paragraphs on their own lines, list items as "- " lines.
function htmlToText(html) {
  const text = html
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    // The page writes list items as <li><p>Term: text, so the marker must absorb the
    // paragraph tag that follows it or the item loses its "- " prefix.
    .replace(/<li[^>]*>(\s*<p[^>]*>)?/gi, '\n- ')
    .replace(/<(p|hr|br|div|ul|ol|dl|dt|dd)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && line !== '-')
    .join('\n');
}

function techniqueLinks(sectionHtml) {
  const out = [];
  const seen = new Set();
  const re = /<a href="(https:\/\/www\.w3\.org\/WAI\/WCAG22\/Techniques\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(sectionHtml))) {
    const label = htmlToText(m[2]).replace(/\n/g, ' ');
    const idMatch = /^([A-Z]+\d+):\s*(.*)$/.exec(label);
    if (!idMatch || seen.has(idMatch[1])) continue;
    seen.add(idMatch[1]);
    out.push({ id: idMatch[1], title: idMatch[2], url: m[1] });
  }
  return out;
}

function sectionOf(body, kind) {
  const start = body.indexOf(`class="tbox tbox-${kind}`);
  if (start < 0) return '';
  const end = body.indexOf('<section', start + 10);
  return body.slice(start, end < 0 ? undefined : end);
}

function parseQuickref(html) {
  const criteria = [];
  let m;
  ARTICLE_RE.lastIndex = 0;
  while ((m = ARTICLE_RE.exec(html))) {
    const [, slug, levelRaw, versions, body] = m;
    const level = levelRaw.toUpperCase();
    if (!versions.split(/\s+/).includes('2.2') || level === 'AAA') continue;
    const head = /<h4[^>]*><strong>([0-9.]+)<\/strong>\s*<span>([\s\S]*?)<\/span>/.exec(body);
    if (!head) throw new Error(`Could not read the heading for #${slug}`);
    const textStart = body.indexOf('<div class="sc-text">');
    const textEnd = body.indexOf('<div class="understanding">');
    if (textStart < 0 || textEnd < textStart) throw new Error(`Could not read the text for ${head[1]}`);
    const understanding = /<div class="understanding">\s*<a href="([^"]+)"/.exec(body);
    criteria.push({
      sc: head[1],
      slug,
      name: decodeEntities(head[2]).trim(),
      level,
      text: htmlToText(body.slice(textStart + '<div class="sc-text">'.length, textEnd)),
      understandingUrl: understanding ? understanding[1] : null,
      sufficient: techniqueLinks(sectionOf(body, 'sufficient')),
      failures: techniqueLinks(sectionOf(body, 'failures')),
    });
  }
  return criteria;
}

// axe-core metadata only, no DOM needed: getRules() returns { ruleId, tags, help, helpUrl }.
function axeRuleCriteria(axe, { wcagTags, tagToCriterion }) {
  const levels = new Set(wcagTags);
  const rules = axe.getRules()
    .filter((r) => r.tags.some((t) => levels.has(t)) && !r.tags.includes('experimental') && !r.tags.includes('deprecated'))
    .map((r) => ({ id: r.ruleId, criteria: [...new Set(r.tags.map(tagToCriterion).filter(Boolean))] }))
    .filter((r) => r.criteria.length > 0)
    .sort((a, b) => a.id.localeCompare(b.id));
  return { axeVersion: axe.version, rules };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const quickrefFile = arg('quickref');
  const axeDir = arg('axe');
  if (!quickrefFile || !axeDir) {
    process.stderr.write('Usage: node build-wcag-quickref-data.js --quickref <saved quickref.html> --axe <axe-core package dir>\n');
    return 2;
  }
  const criteria = parseQuickref(fs.readFileSync(quickrefFile, 'utf8'));
  if (criteria.length !== 55) {
    process.stderr.write(`Expected 55 WCAG 2.2 Level A/AA criteria, found ${criteria.length}. Check that the saved page is ${QUICKREF_URL}.\n`);
    return 1;
  }
  const data = {
    source: {
      title: 'How to Meet WCAG (Quick Reference)',
      url: QUICKREF_URL,
      version: '2.2',
      levels: ['A', 'AA'],
      copyright: 'Copyright © World Wide Web Consortium. W3C® liability, trademark and document use rules apply.',
      license: 'https://www.w3.org/copyright/document-license-2023/',
    },
    criteria,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'wcag-quickref-data.json'), JSON.stringify(data, null, 2) + '\n');

  // Required by path, so a maintainer points at the exact pinned package they installed.
  const axe = require(path.resolve(axeDir));
  const { WCAG_TAGS, tagToCriterion } = require('./lib/a11y/axe-runner');
  const map = axeRuleCriteria(axe, { wcagTags: WCAG_TAGS, tagToCriterion });
  fs.writeFileSync(path.join(OUT_DIR, 'axe-rule-criteria.json'), JSON.stringify(map, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ criteria: criteria.length, axeVersion: map.axeVersion, axeRules: map.rules.length }) + '\n');
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { axeRuleCriteria, decodeEntities, htmlToText, parseQuickref };
