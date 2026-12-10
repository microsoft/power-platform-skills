#!/usr/bin/env node
'use strict';

// Maps the "Fix selected issues: #ab12cd34, ..." message the report copies to
// the clipboard back to the report's findings. Issue ids are deterministic
// SHA-256 hashes (see issueHash in scripts/lib/audit-feedback.js), so they are
// recomputed from the validated report; nothing is guessed. Unknown or
// ambiguous ids are reported instead of matched.
//
// Usage: node resolve-fix-selection.js --report <permissions-audit.html> --selection "<pasted message>"

const path = require('path');
const { validateReport } = require('../../../scripts/lib/audit-report-validation');
const { issueHash, orderFindings } = require('../../../scripts/lib/audit-feedback');

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--report') args.report = argv[++i];
    else if (argv[i] === '--selection') args.selection = argv[++i];
  }
  return args;
}

function resolveFixSelection(reportPath, selection) {
  const report = validateReport(path.resolve(reportPath));
  const ordered = orderFindings(report.findings).map((finding) => ({
    issueId: issueHash(report.auditRunId, finding),
    finding,
  }));
  const tokens = [...new Set((String(selection).toLowerCase().match(/#?\b[0-9a-f]{8,64}\b/g) || [])
    .map((token) => token.replace(/^#/, '')))];
  const selected = [];
  const unknown = [];
  const ambiguous = [];
  for (const token of tokens) {
    const matches = ordered.filter((entry) => entry.issueId.startsWith(token));
    if (matches.length === 0) unknown.push(token);
    else if (matches.length > 1) ambiguous.push(token);
    else if (!selected.some((entry) => entry.issueId === matches[0].issueId)) selected.push(matches[0]);
  }
  return {
    status: unknown.length || ambiguous.length ? 'partial' : 'ok',
    selected: selected.map(({ issueId, finding }) => ({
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

if (require.main === module) {
  const args = parseArgs(process.argv);
  if (!args.report || typeof args.selection !== 'string') {
    process.stderr.write('Usage: resolve-fix-selection.js --report <path> --selection "<pasted message>"\n');
    process.exit(1);
  }
  try {
    const result = resolveFixSelection(args.report, args.selection);
    if (result.selected.length === 0) {
      process.stderr.write(`${JSON.stringify({ status: 'error', code: 'NO_MATCHING_ISSUES', unknown: result.unknown, ambiguous: result.ambiguous })}\n`);
      process.exit(1);
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Could not resolve the selection: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

module.exports = { resolveFixSelection };
