'use strict';

// Accessibility audit reports in the plugin's shared review design.
//
// HTML uses the same template, theme, and layout as the security, scan, and performance
// reports (templates/security-review-report.html via render-template.js), and Markdown is
// rendered from the same payload (review-markdown.js), so both artifacts show the same
// sections in the same order. review-data.js builds that payload.

const fs = require('fs');
const path = require('path');

const { fillTemplate, renderTemplate } = require('../render-template');
const { renderReviewMarkdown } = require('../review-markdown');
const { buildReviewPayload } = require('./review-data');

const TEMPLATE_PATH = path.join(__dirname, '..', 'templates', 'security-review-report.html');
const REQUIRED_KEYS = ['REPORT_NAME', 'SITE_NAME', 'GOAL_LABEL', 'SCOPE_LABEL', 'GENERATED_AT', 'REVIEW_DATA'];

// In-memory HTML, for tests and callers that compose output themselves.
function renderHtmlReport(report, options = {}) {
  return fillTemplate(fs.readFileSync(TEMPLATE_PATH, 'utf8'), options.payload || buildReviewPayload(report, options));
}

function renderMarkdownReport(report, options = {}) {
  return renderReviewMarkdown(options.payload || buildReviewPayload(report, options));
}

// Writes the HTML report and copies the Power Pages logo beside it, exactly like the
// other review reports. Re-audits replace the previous report in place.
function writeHtmlReport(file, report, options = {}) {
  renderTemplate({
    templatePath: TEMPLATE_PATH,
    outputPath: path.resolve(file),
    dataObject: options.payload || buildReviewPayload(report, options),
    requiredKeys: REQUIRED_KEYS,
    overwrite: true,
    quiet: true,
  });
}

module.exports = { TEMPLATE_PATH, renderHtmlReport, renderMarkdownReport, writeHtmlReport };