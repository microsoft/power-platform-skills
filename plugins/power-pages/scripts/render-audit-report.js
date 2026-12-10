#!/usr/bin/env node
/**
 * render-audit-report.js — Renders the permissions audit report HTML from a JSON data file.
 *
 * Usage:
 *   node render-audit-report.js --output <path> --data <json-file>
 *
 * Required keys in the JSON data file:
 *   SITE_NAME, AUDIT_DESC, SUMMARY, FINDINGS_DATA, INVENTORY_DATA, SCORECARD_DATA (object or null),
 *   AUDIT_RUN_ID (random run id or null)
 *
 * REPORT_ID (a random UUID v4 that seeds the report's issue IDs) and
 * FEEDBACK_CONFIG are computed here, never taken from the data file. Issue
 * voting is enabled only when the report has a run id and plugin telemetry is
 * allowed (not hard-disabled, provisioned, and the user has not opted out).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { renderTemplate, parseArgs } = require('./lib/render-template');
const { resolveFeedbackConfig } = require('./lib/audit-feedback');

const args = parseArgs(process.argv);

if (!args.output || !args.data) {
  console.error(
    'Usage: node render-audit-report.js --output <path> --data <json-file>'
  );
  process.exit(1);
}

const dataPath = path.resolve(args.data);
let data;
try {
  data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
} catch {
  console.error(`Data file not found or not valid JSON: ${dataPath}`);
  process.exit(1);
}
data.REPORT_ID = crypto.randomUUID();
data.FEEDBACK_CONFIG = data.AUDIT_RUN_ID ? resolveFeedbackConfig() : null;

renderTemplate({
  templatePath: path.join(__dirname, '..', 'skills', 'audit-permissions', 'assets', 'audit-report.html'),
  outputPath: path.resolve(args.output),
  dataObject: data,
  requiredKeys: ['SITE_NAME', 'AUDIT_DESC', 'SUMMARY', 'FINDINGS_DATA', 'INVENTORY_DATA', 'SCORECARD_DATA', 'AUDIT_RUN_ID'],
});
