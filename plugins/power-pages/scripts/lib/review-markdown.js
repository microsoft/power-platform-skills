'use strict';

// Renders a review payload (the REPORT_NAME / SITE_NAME / ... / REVIEW_DATA object that
// build-review-data.js writes and templates/security-review-report.html displays) as
// Markdown, so a committed .md report has the same sections, order, and content as the
// HTML one.
//
// Values come from audited sites and tools, so they are data, not Markdown: text is
// escaped, selectors go in code spans sized to their own backticks, and only absolute
// https: links become Markdown links (the same rule as the HTML template's safeHref).

const SEVERITY_LABELS = { critical: 'Critical', high: 'High', warning: 'Warning', medium: 'Medium', info: 'Info', low: 'Low', pass: 'Passed' };
const SEVERITY_ORDER = { critical: 0, high: 0, warning: 1, medium: 1, info: 2, low: 2, pass: 3 };

// Backslash-escapes Markdown punctuation and turns <, >, & into entities so neither
// formatting nor raw HTML from a page can leak into the report.
function mdText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_[\]#|!])/g, '\\$1');
}

// A code span must use a longer backtick run than any it contains (CommonMark 6.1).
function mdCode(value) {
  const s = String(value == null ? '' : value).replace(/\r?\n/g, ' ');
  const longest = Math.max(0, ...(s.match(/`+/g) || []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

function safeHref(href) {
  return typeof href === 'string' && /^https:\/\/[^\s"'<>()]+$/i.test(href) ? href : null;
}

function mdLink(label, href) {
  const url = safeHref(href);
  return url ? `[${mdText(label)}](${url})` : mdText(label);
}

// Table cells can't hold line breaks, so multi-line values become <br>-free "; " runs.
function mdCell(cell) {
  if (cell == null) return '';
  if (typeof cell === 'object') return mdLink(cell.text, cell.href);
  return mdText(String(cell).replace(/\r?\n+/g, '; '));
}

function mdBlock(text) {
  return String(text == null ? '' : text).split(/\r?\n/).map(mdText).join('  \n');
}

function detailsMarkdown(details) {
  const list = Array.isArray(details) ? details : [details];
  const out = [];
  for (const d of list) {
    if (!d || !d.kind) continue;
    out.push(`### ${mdText(d.label || 'Details')}`, '');
    if (d.description) out.push(mdText(d.description), '');
    if (d.kind === 'table' && Array.isArray(d.columns) && Array.isArray(d.rows)) {
      out.push(`| ${d.columns.map(mdText).join(' | ')} |`);
      out.push(`|${d.columns.map(() => '---').join('|')}|`);
      for (const row of d.rows) out.push(`| ${row.map(mdCell).join(' | ')} |`);
      out.push('');
    } else if (d.kind === 'kv' && Array.isArray(d.entries)) {
      for (const e of d.entries) out.push(`- **${mdText(e.key)}:** ${mdCell(e.value)}`);
      out.push('');
    }
  }
  return out;
}

function findingMarkdown(f) {
  const sev = f.severity ? `[${SEVERITY_LABELS[f.severity] || mdText(f.severity)}] ` : '';
  const out = [`### ${sev}${mdText(f.title)}${f.tag ? ` (${mdCode(f.tag)})` : ''}`, ''];
  if (f.location) out.push(`**Location:** ${mdCode(f.location)}`, '');
  if (f.details) out.push(mdBlock(f.details), '');
  if (f.requirement) {
    out.push(`**${mdText(f.requirementLabel || 'Requirement')}**`, '');
    for (const line of String(f.requirement).split(/\r?\n/)) out.push(`> ${mdText(line)}`);
    if (f.requirementSource) out.push('>', `> — ${mdLink(f.requirementSource.label, f.requirementSource.href)}`);
    out.push('');
  }
  if (f.reasoning) out.push('**Why this matters**', '', mdBlock(f.reasoning), '');
  if (f.aiSuggestion) out.push('**AI suggestion**', '', mdBlock(f.aiSuggestion), '');
  if (f.mitigation) out.push('**Mitigation**', '', mdBlock(f.mitigation), '');
  if (f.fix) out.push('**Suggested fix**', '', mdBlock(f.fix), '');
  const links = Array.isArray(f.links) ? f.links.filter((l) => l && l.label) : [];
  if (links.length) {
    out.push(`**${mdText(f.linksLabel || 'References')}**`, '');
    for (const l of links) out.push(`- ${mdLink(l.label, l.href)}`);
    out.push('');
  }
  return out;
}

function renderReviewMarkdown(payload) {
  const data = payload.REVIEW_DATA || {};
  const out = [
    `# ${mdText(payload.REPORT_NAME)}: ${mdText(payload.SITE_NAME)}`,
    '',
    `**Generated:** ${mdText(payload.GENERATED_AT)}  `,
    `**Goal:** ${mdText(payload.GOAL_LABEL)}  `,
    `**Scope:** ${mdText(payload.SCOPE_LABEL)}`,
    '',
  ];
  for (const r of Array.isArray(data.references) ? data.references : []) {
    out.push(`${mdText(r.prefix || '')}${mdLink(r.label, r.href)}`, '');
  }
  out.push('## Summary', '', mdBlock(data.summary), '');
  out.push(...detailsMarkdown(data.overviewDetails));
  if (Array.isArray(data.nextSteps) && data.nextSteps.length) {
    out.push('## Recommended next steps', '');
    data.nextSteps.forEach((s, i) => out.push(`${i + 1}. ${mdText(s)}`));
    out.push('');
  }
  for (const s of data.sections || []) {
    out.push(`## ${mdText(s.label)}`, '');
    if (s.description) out.push(`${mdText(s.description)}${s.link ? ` ${mdLink(s.link.label, s.link.href)}` : ''}`, '');
    const findings = (s.findings || []).some((f) => f.severity)
      ? (s.findings || []).slice().sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 99) - (SEVERITY_ORDER[b.severity] ?? 99))
      : (s.findings || []);
    for (const f of findings) out.push(...findingMarkdown(f));
    const details = detailsMarkdown(s.details);
    if (!findings.length && !details.length) out.push('Nothing to report for this section.', '');
    out.push(...details);
  }
  out.push('---', '', '_AI-generated content may be incorrect._', '');
  return out.join('\n');
}

module.exports = { mdCode, mdLink, mdText, renderReviewMarkdown };
