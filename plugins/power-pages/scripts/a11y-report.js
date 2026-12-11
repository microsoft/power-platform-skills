#!/usr/bin/env node
'use strict';

// Renders the accessibility audit's committed reports from an a11y-audit.js JSON report:
//
//   node a11y-report.js --input <RUN_DIR>/audit.json \
//     --markdown <PROJECT_ROOT>/docs/accessibility/accessibility-audit.md \
//     --html <PROJECT_ROOT>/docs/accessibility/accessibility-audit.html \
//     [--annotations <RUN_DIR>/annotations.json] [--site-name "Contoso"]
//
// Both files come from one payload (lib/a11y/review-data.js), so they always match, and
// the HTML uses the same template and layout as the plugin's other review reports. Every
// WCAG reference links to the W3C WCAG 2.2 Level A/AA quick reference.
//
// Prints { status, markdown, html, conformance } JSON on success.
// Exit codes: 0 written, 1 failed to read or write, 2 usage error.

const fs = require('fs');
const path = require('path');

const { buildReviewPayload } = require('./lib/a11y/review-data');
const { renderMarkdownReport, writeHtmlReport } = require('./lib/a11y/html-report');

const USAGE = 'Usage: node a11y-report.js --input <audit.json> [--markdown <file>] [--html <file>] [--annotations <file>] [--site-name <name>]\n';

function parse(argv) {
  const opts = {};
  const known = { '--input': 'input', '--markdown': 'markdown', '--html': 'html', '--annotations': 'annotations', '--site-name': 'siteName' };
  for (let i = 0; i < argv.length; i++) {
    const key = known[argv[i]];
    if (!key || i + 1 >= argv.length) return { error: `Unknown or incomplete argument: ${argv[i]}` };
    opts[key] = argv[++i];
  }
  if (!opts.input) return { error: '--input is required' };
  if (!opts.markdown && !opts.html) return { error: 'Pass --markdown, --html, or both' };
  return { opts };
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Can't read ${label} ${file}: ${err.code || err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} ${file} is not valid JSON`);
  }
}

// Annotations steer wording only, so an unexpected shape is rejected rather than guessed.
function checkAnnotations(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('annotations must be a JSON object');
  if (a.summary !== undefined && typeof a.summary !== 'string') throw new Error('annotations.summary must be a string');
  if (a.nextSteps !== undefined && !(Array.isArray(a.nextSteps) && a.nextSteps.every((s) => typeof s === 'string'))) {
    throw new Error('annotations.nextSteps must be an array of strings');
  }
  if (a.findings !== undefined) {
    if (!a.findings || typeof a.findings !== 'object' || Array.isArray(a.findings)) throw new Error('annotations.findings must be an object keyed by rule id');
    for (const [id, note] of Object.entries(a.findings)) {
      if (!note || typeof note !== 'object' || Array.isArray(note)) throw new Error(`annotations.findings["${id}"] must be an object`);
      for (const k of ['source', 'fix', 'affects', 'group']) {
        if (note[k] !== undefined && typeof note[k] !== 'string') throw new Error(`annotations.findings["${id}"].${k} must be a string`);
      }
      if (note.group !== undefined && note.group !== 'should-fix') throw new Error(`annotations.findings["${id}"].group can only be "should-fix"`);
    }
  }
  if (a.fixesApplied !== undefined) {
    const ok = Array.isArray(a.fixesApplied) && a.fixesApplied.every((x) => x && typeof x === 'object'
      && ['finding', 'file', 'change'].every((k) => typeof x[k] === 'string'));
    if (!ok) throw new Error('annotations.fixesApplied must be an array of { finding, file, change } strings');
  }
  return a;
}

function main(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const { opts, error } = parse(argv);
  if (error) {
    stderr.write(`${error}\n${USAGE}`);
    return 2;
  }
  try {
    const report = readJson(opts.input, 'audit report');
    if (!report || !report.conformance || !Array.isArray(report.violations)) {
      throw new Error(`${opts.input} is not a report from this version of a11y-audit.js (no conformance). Re-run the audit.`);
    }
    const annotations = opts.annotations ? checkAnnotations(readJson(opts.annotations, 'annotations')) : null;
    const payload = buildReviewPayload(report, { annotations, siteName: opts.siteName });
    if (opts.markdown) {
      fs.mkdirSync(path.dirname(path.resolve(opts.markdown)), { recursive: true });
      fs.writeFileSync(opts.markdown, renderMarkdownReport(report, { payload }));
    }
    if (opts.html) writeHtmlReport(opts.html, report, { payload });
    stdout.write(JSON.stringify({
      status: 'ok',
      markdown: opts.markdown || null,
      html: opts.html || null,
      conformance: report.conformance.summary,
    }) + '\n');
    return 0;
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { checkAnnotations, main };
