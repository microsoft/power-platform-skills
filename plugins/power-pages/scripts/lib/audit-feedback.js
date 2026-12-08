"use strict";

// Validates the per-issue feedback file the audit report downloads when the
// user rates issues and clicks Submit, and turns it into the closed
// `auditPermissionsFeedback` telemetry payload.
//
// The file is untrusted input (it travels through the browser and the user's
// downloads folder), so validation is a strict allowlist that fails closed:
// exact keys, enum values only, bounded integers, and a bounded size. Nothing
// is sanitized or dropped. Error messages are fixed strings that never echo
// file content. The payload carries only each issue's hash id, its
// category/dimension/severity buckets, and the vote, plus the opaque random
// run id. No titles, tables, roles, permissions, paths, or site names.

const crypto = require("node:crypto");
const fs = require("node:fs");

const {
  CATEGORIES,
  DIMENSIONS,
  UUID_V4_RE,
} = require("./audit-report-validation");

const FEEDBACK_KIND = "power-pages-audit-permissions-feedback";
const FEEDBACK_SCHEMA_VERSION = 1;
const FEEDBACK_VOTES = Object.freeze(["up", "down"]);
const FEEDBACK_SEVERITIES = Object.freeze(["major", "minor"]);
const FEEDBACK_CATEGORIES = Object.freeze(CATEGORIES.map((category) => category.id));
const FEEDBACK_DIMENSIONS = Object.freeze(Object.keys(DIMENSIONS));
const MAX_FEEDBACK_FILE_BYTES = 65536;
const MAX_TOTAL_ISSUES = 999;
const MAX_RATED_ISSUES = 100;

const CATEGORY_OF_DIMENSION = Object.freeze(
  Object.fromEntries(
    CATEGORIES.flatMap((category) => category.dimensions.map((dimension) => [dimension, category.id]))
  )
);

const FILE_KEYS = Object.freeze(["kind", "schemaVersion", "auditRunId", "totalIssueCount", "issues"]);
const ISSUE_KEYS = Object.freeze(["issueId", "category", "dimension", "severity", "vote"]);
const ISSUE_ID_RE = /^[0-9a-f]{64}$/;
const ISSUE_HASH_PREFIX = "power-pages-audit-permissions-issue/v1";

function invalid(code) {
  const error = new Error(`invalid_feedback:${code}`);
  error.code = "AUDIT_FEEDBACK_INVALID";
  throw error;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

function isBoundedInteger(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

// Deterministic issue id: SHA-256 (lowercase hex) of the run id and the
// finding's canonical id, dimension, and severity, joined by newlines. Only
// non-identifying values are hashed, so the id cannot be reversed into a
// title, table, or site name, and it is identical on every submission of the
// same report. The report's issueHash() must produce the same value.
function issueHash(auditRunId, finding) {
  const input = [
    ISSUE_HASH_PREFIX,
    auditRunId || "",
    finding.id,
    finding.dimension,
    finding.severity,
  ].join("\n");
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

// Display order in the report: every major issue, then every minor issue,
// each group keeping the FINDINGS_DATA order.
function orderFindings(findings) {
  return [
    ...findings.filter((finding) => finding.severity === "major"),
    ...findings.filter((finding) => finding.severity === "minor"),
  ];
}

function validateFeedback(feedback) {
  if (!hasExactKeys(feedback, FILE_KEYS)) invalid("shape");
  if (feedback.kind !== FEEDBACK_KIND) invalid("kind");
  if (feedback.schemaVersion !== FEEDBACK_SCHEMA_VERSION) invalid("schema_version");
  if (typeof feedback.auditRunId !== "string" || !UUID_V4_RE.test(feedback.auditRunId)) {
    invalid("run_id");
  }
  if (!isBoundedInteger(feedback.totalIssueCount, 1, MAX_TOTAL_ISSUES)) invalid("total");
  if (!Array.isArray(feedback.issues) || feedback.issues.length === 0) invalid("issues");
  if (feedback.issues.length > MAX_RATED_ISSUES || feedback.issues.length > feedback.totalIssueCount) {
    invalid("issue_count");
  }

  const seen = new Set();
  for (const issue of feedback.issues) {
    if (!hasExactKeys(issue, ISSUE_KEYS)) invalid("issue_shape");
    if (typeof issue.issueId !== "string" || !ISSUE_ID_RE.test(issue.issueId)) invalid("issue_id");
    if (seen.has(issue.issueId)) invalid("duplicate_issue_id");
    seen.add(issue.issueId);
    if (!FEEDBACK_DIMENSIONS.includes(issue.dimension)) invalid("dimension");
    if (issue.category !== CATEGORY_OF_DIMENSION[issue.dimension]) invalid("category");
    if (!FEEDBACK_SEVERITIES.includes(issue.severity)) invalid("severity");
    if (!FEEDBACK_VOTES.includes(issue.vote)) invalid("vote");
  }
  return feedback;
}

// Optional cross-check against the validated report the feedback came from:
// the run id, issue total, and each rated issue's buckets must match.
function assertFeedbackMatchesReport(feedback, report) {
  if (report.auditRunId !== feedback.auditRunId) invalid("report_run_id");
  if (report.findings.length !== feedback.totalIssueCount) invalid("report_total");
  const byId = new Map(report.findings.map((finding) => [issueHash(report.auditRunId, finding), finding]));
  for (const issue of feedback.issues) {
    const finding = byId.get(issue.issueId);
    if (!finding || finding.dimension !== issue.dimension || finding.severity !== issue.severity) {
      invalid("report_issue");
    }
  }
}

function readFeedbackFile(filePath) {
  let raw;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_FEEDBACK_FILE_BYTES) invalid("file");
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error && error.code === "AUDIT_FEEDBACK_INVALID") throw error;
    invalid("file");
  }
  try {
    return JSON.parse(raw);
  } catch {
    return invalid("json");
  }
}

function buildFeedbackPayload(feedback) {
  const issues = [...feedback.issues]
    .sort((a, b) => (a.issueId < b.issueId ? -1 : a.issueId > b.issueId ? 1 : 0))
    .map((issue) => ({
      issueId: issue.issueId,
      category: issue.category,
      dimension: issue.dimension,
      severity: issue.severity,
      vote: issue.vote,
    }));
  return {
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    auditRunId: feedback.auditRunId,
    totalIssueCount: feedback.totalIssueCount,
    ratedIssueCount: issues.length,
    upvoteCount: issues.filter((issue) => issue.vote === "up").length,
    downvoteCount: issues.filter((issue) => issue.vote === "down").length,
    issues,
  };
}

// Re-validates a built payload; the outbound gate calls this so the event can
// only carry a shape that buildFeedbackPayload() could have produced.
function validateFeedbackPayload(payload) {
  const keys = [
    "schemaVersion",
    "auditRunId",
    "totalIssueCount",
    "ratedIssueCount",
    "upvoteCount",
    "downvoteCount",
    "issues",
  ];
  if (!hasExactKeys(payload, keys)) invalid("payload_shape");
  validateFeedback({
    kind: FEEDBACK_KIND,
    schemaVersion: payload.schemaVersion,
    auditRunId: payload.auditRunId,
    totalIssueCount: payload.totalIssueCount,
    issues: payload.issues,
  });
  const ups = payload.issues.filter((issue) => issue.vote === "up").length;
  if (
    payload.ratedIssueCount !== payload.issues.length ||
    payload.upvoteCount !== ups ||
    payload.downvoteCount !== payload.issues.length - ups
  ) {
    invalid("payload_counts");
  }
  for (let index = 1; index < payload.issues.length; index += 1) {
    if (payload.issues[index - 1].issueId >= payload.issues[index].issueId) invalid("payload_order");
  }
  return payload;
}

module.exports = {
  FEEDBACK_CATEGORIES,
  FEEDBACK_DIMENSIONS,
  FEEDBACK_KIND,
  FEEDBACK_SCHEMA_VERSION,
  FEEDBACK_SEVERITIES,
  FEEDBACK_VOTES,
  ISSUE_HASH_PREFIX,
  ISSUE_ID_RE,
  MAX_RATED_ISSUES,
  assertFeedbackMatchesReport,
  buildFeedbackPayload,
  issueHash,
  orderFindings,
  readFeedbackFile,
  validateFeedback,
  validateFeedbackPayload,
};
