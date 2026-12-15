#!/usr/bin/env node
'use strict';

// Maps the "Fix selected issues: #ab12cd34, ..." message the report copies to
// the clipboard back to the report's findings. Issue ids are deterministic
// SHA-256 hashes (see issueHash in scripts/lib/audit-feedback.js), so they are
// recomputed from the validated report; nothing is guessed. Unknown or
// ambiguous ids are reported instead of matched.
//
// The user pastes the message into the chat; this script never reads the
// clipboard. When the pasted text contains a "Fix selected issues: #..." line,
// only that line is used. Otherwise the text may also contain issue titles
// copied from the report: a title matches only when it appears in full
// (case, spacing, and quote/dash style are ignored). Titles shorter than
// MIN_TITLE_LENGTH match only as a whole line (an optional bullet or number
// is allowed), never inside surrounding prose. Partial titles and
// descriptions in the user's own words never match, so nothing is guessed.
//
// Usage: node resolve-fix-selection.js --report <permissions-audit.html> --selection-file <path> [--ids-only]
//
// The user's text is read from a UTF-8 file, never from a command-line
// argument: interpolating pasted text into a shell command would expand
// `$name`, backticks, and `$(...)` (corrupting titles such as
// "Missing $expand read permission") and could execute commands.
//
// Issue IDs are unique to one report; titles are not. Use --ids-only when
// searching several reports for the one a selection came from, so a title
// cannot resolve against the wrong report.

const fs = require('fs');
const path = require('path');
const { validateReport } = require('../../../scripts/lib/audit-report-validation');
const { issueHash, orderFindings } = require('../../../scripts/lib/audit-feedback');

const FIX_SELECTION_RE = /fix selected issues:\s*(#?[0-9a-f]{8,64}(?:\s*,\s*#?[0-9a-f]{8,64})*)/i;
// Issue IDs as the report shows them: "#" + 8+ hex characters, or a bare full
// ID. Bare words of only a–f letters (for example inside a title) are ignored.
const ID_TOKEN_RE = /#[0-9a-f]{8,64}\b|\b[0-9a-f]{16,64}\b|\b(?=[0-9a-f]*[0-9])[0-9a-f]{8,15}\b/g;
const MIN_TITLE_LENGTH = 10;
const MAX_SELECTION_BYTES = 64 * 1024;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--report') args.report = argv[++i];
    else if (argv[i] === '--selection-file') args.selectionFile = argv[++i];
    else if (argv[i] === '--ids-only') args.idsOnly = true;
  }
  return args;
}

// Returns the normalized "Fix selected issues: #..." line, or null.
function extractFixSelection(text) {
  const match = String(text || '').match(FIX_SELECTION_RE);
  if (!match) return null;
  const ids = match[1].split(',').map((token) => `#${token.trim().replace(/^#/, '').toLowerCase()}`);
  return `Fix selected issues: ${ids.join(', ')}`;
}

// Lowercase, unify quotes/dashes, and collapse whitespace so a title copied
// from the browser matches the report's title.
function normalizeText(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Finds report titles that appear in full in the text, longest first; each
// match is blanked out so a shorter title inside it cannot also match.
// Normalized lines of the pasted text, without a leading bullet or number
// and without surrounding quotes or trailing sentence punctuation.
function textLines(text) {
  return new Set(String(text || '').split(/\r?\n/)
    .map((line) => normalizeText(line)
      .replace(/^(?:[-*\u2022]|\d+[.)])\s+/, '')
      .replace(/^["']+|["']+$/g, '')
      .replace(/[.;,]+$/, '')
      .trim())
    .filter(Boolean));
}

function matchTitles(text, ordered) {
  let remaining = normalizeText(text);
  const lines = textLines(text);
  const byTitle = new Map();
  for (const entry of ordered) {
    const title = normalizeText(entry.finding.title);
    if (!title) continue;
    if (!byTitle.has(title)) byTitle.set(title, []);
    byTitle.get(title).push(entry);
  }
  const matched = [];
  const ambiguous = [];
  for (const title of [...byTitle.keys()].sort((a, b) => b.length - a.length)) {
    if (title.length < MIN_TITLE_LENGTH) {
      if (!lines.has(title)) continue;
    } else {
      if (!remaining.includes(title)) continue;
      remaining = remaining.split(title).join(' '.repeat(title.length));
    }
    const entries = byTitle.get(title);
    if (entries.length > 1) ambiguous.push(entries[0].finding.title);
    else matched.push(entries[0]);
  }
  return { matched, ambiguous };
}

function resolveFixSelection(reportPath, selection, { idsOnly = false } = {}) {
  const report = validateReport(path.resolve(reportPath));
  const ordered = orderFindings(report.findings).map((finding) => ({
    issueId: issueHash(report.reportId, finding),
    finding,
  }));
  const tokens = [...new Set((String(selection).toLowerCase().match(ID_TOKEN_RE) || [])
    .map((token) => token.replace(/^#/, '')))];
  const selected = [];
  const unknown = [];
  const ambiguous = [];
  const add = (entry, matchedBy) => {
    if (!selected.some((item) => item.issueId === entry.issueId)) selected.push({ ...entry, matchedBy });
  };
  for (const token of tokens) {
    const matches = ordered.filter((entry) => entry.issueId.startsWith(token));
    if (matches.length === 0) unknown.push(token);
    else if (matches.length > 1) ambiguous.push(token);
    else add(matches[0], 'id');
  }
  const titles = idsOnly ? { matched: [], ambiguous: [] } : matchTitles(selection, ordered);
  titles.matched.forEach((entry) => add(entry, 'title'));
  ambiguous.push(...titles.ambiguous);
  selected.sort((a, b) => ordered.findIndex((e) => e.issueId === a.issueId) - ordered.findIndex((e) => e.issueId === b.issueId));
  return {
    status: unknown.length || ambiguous.length ? 'partial' : 'ok',
    selected: selected.map(({ issueId, finding, matchedBy }) => ({
      matchedBy,
      shortId: issueId.slice(0, 8),
      issueId,
      id: finding.id,
      severity: finding.severity,
      dimension: finding.dimension,
      title: finding.title,
      table: finding.table ?? null,
      permission: finding.permission ?? null,
      scope: finding.scope ?? null,
      fix: finding.fix,
      rootCause: finding.rootCause ?? null,
      rootCauseReason: finding.rootCauseReason ?? null,
    })),
    unknown,
    ambiguous,
  };
}

function fail(payload) {
  process.stderr.write(`${JSON.stringify({ status: 'error', ...payload })}\n`);
  process.exit(1);
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  if (!args.report || typeof args.selectionFile !== 'string') {
    process.stderr.write('Usage: resolve-fix-selection.js --report <path> --selection-file <path> [--ids-only]\n');
    process.exit(1);
  }
  let text;
  try {
    const stat = fs.statSync(path.resolve(args.selectionFile));
    if (!stat.isFile() || stat.size > MAX_SELECTION_BYTES) fail({ code: 'INVALID_SELECTION_FILE' });
    text = fs.readFileSync(path.resolve(args.selectionFile), 'utf8');
  } catch {
    fail({ code: 'INVALID_SELECTION_FILE' });
  }
  const selection = extractFixSelection(text) || text;
  try {
    const result = resolveFixSelection(args.report, selection, { idsOnly: Boolean(args.idsOnly) });
    if (result.selected.length === 0) {
      fail({ code: 'NO_MATCHING_ISSUES', unknown: result.unknown, ambiguous: result.ambiguous });
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Could not resolve the selection: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

module.exports = { extractFixSelection, normalizeText, resolveFixSelection };
