"use strict";

// Issue answers for the audit-permissions report.
//
// For each issue the user can answer "Useful?" (yes/no) and select "Fix
// this". The report page sends answers straight to the telemetry collector (there is no
// Node hop), so the page carries its own closed validator. This module holds
// the Node reference for the same rules, used by tests to prove the page's
// validator accepts exactly the same events, plus the render-time decisions:
//   - issueHash(): deterministic issue ids from non-identifying values only
//   - resolveFeedbackConfig(): whether voting is enabled for this report, and
//     the public collector settings it may use
//   - validateFeedbackEvent(): the closed event schema (fails closed, never
//     echoes values)
//
// A feedback event carries only: fixed event metadata, the plugin version,
// random session/correlation ids, the random audit run id, counts, and
// per-issue { issueId, category, dimension, severity, useful, wantsFix }. No
// titles, tables, roles, permissions, paths, or site names.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { CATEGORIES, DIMENSIONS, UUID_V4_RE } = require("./audit-report-validation");

const EVENT_FEEDBACK = "audit_permissions_feedback_submitted";
const FEEDBACK_SCHEMA_VERSION = 2;
const FEEDBACK_USEFUL = Object.freeze(["yes", "no", null]);
const FEEDBACK_SEVERITIES = Object.freeze(["major", "minor"]);
const FEEDBACK_CATEGORIES = Object.freeze(CATEGORIES.map((category) => category.id));
const FEEDBACK_DIMENSIONS = Object.freeze(Object.keys(DIMENSIONS));
const MAX_TOTAL_ISSUES = 999;
const MAX_ANSWERED_ISSUES = 100;
const MAX_EVENT_BYTES = 24576;
const ISSUE_ID_RE = /^[0-9a-f]{64}$/;
const ISSUE_HASH_PREFIX = "power-pages-audit-permissions-issue/v2";
const PLUGIN_VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/;
const STREAM_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const ENVELOPE_IKEY_RE = /^o:[0-9a-f]{32}$/;
const INSTRUMENTATION_KEY_RE = /^[0-9a-f]{32}-[0-9A-Za-z-]{1,64}$/;
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const COLLECTOR_HOST_RE = /(^|\.)(microsoft\.com|azure\.cn)$/;

const CATEGORY_OF_DIMENSION = Object.freeze(
  Object.fromEntries(
    CATEGORIES.flatMap((category) => category.dimensions.map((dimension) => [dimension, category.id]))
  )
);

const ENVELOPE_KEYS = Object.freeze(["ver", "name", "time", "iKey", "data"]);
const DATA_KEYS = Object.freeze([
  "eventName",
  "eventType",
  "severity",
  "pluginName",
  "pluginVersion",
  "sessionId",
  "correlationId",
  "skillName",
  "eventInfo",
]);
const PAYLOAD_KEYS = Object.freeze([
  "schemaVersion",
  "auditRunId",
  "totalIssueCount",
  "answeredIssueCount",
  "usefulYesCount",
  "usefulNoCount",
  "wantsFixCount",
  "issues",
]);
const ISSUE_KEYS = Object.freeze(["issueId", "category", "dimension", "severity", "useful", "wantsFix"]);
const CONFIG_KEYS = Object.freeze(["collectorUrl", "iKey", "eventStream", "pluginVersion"]);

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

function isCount(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

// Deterministic issue id: SHA-256 (lowercase hex) of a fixed prefix, the
// report's random REPORT_ID, and the finding's canonical id, dimension, and
// severity, joined by newlines. Only non-identifying values are hashed, so the
// id cannot be reversed into a title, table, or site name. It is identical on
// every submission of the same report and differs between reports (even with
// no audit run id), so a fix selection copied from one report never resolves
// against another. The report's issueHash() must match.
function issueHash(reportId, finding) {
  if (typeof reportId !== "string" || !UUID_V4_RE.test(reportId)) {
    throw new Error("issueHash requires the report's REPORT_ID.");
  }
  const input = [
    ISSUE_HASH_PREFIX,
    reportId,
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

function validateFeedbackPayload(payload) {
  if (!hasExactKeys(payload, PAYLOAD_KEYS)) invalid("payload_shape");
  if (payload.schemaVersion !== FEEDBACK_SCHEMA_VERSION) invalid("schema_version");
  if (typeof payload.auditRunId !== "string" || !UUID_V4_RE.test(payload.auditRunId)) invalid("run_id");
  if (!isCount(payload.totalIssueCount, 1, MAX_TOTAL_ISSUES)) invalid("total");
  // An empty list is allowed: after an earlier submission, the report sends an
  // empty replacement when the user clears every answer.
  if (!Array.isArray(payload.issues)) invalid("issues");
  if (payload.issues.length > MAX_ANSWERED_ISSUES || payload.issues.length > payload.totalIssueCount) {
    invalid("issue_count");
  }
  let yes = 0;
  let no = 0;
  let fix = 0;
  let previous = "";
  for (const issue of payload.issues) {
    if (!hasExactKeys(issue, ISSUE_KEYS)) invalid("issue_shape");
    if (typeof issue.issueId !== "string" || !ISSUE_ID_RE.test(issue.issueId)) invalid("issue_id");
    if (issue.issueId <= previous) invalid("issue_order");
    previous = issue.issueId;
    if (!FEEDBACK_DIMENSIONS.includes(issue.dimension)) invalid("dimension");
    if (issue.category !== CATEGORY_OF_DIMENSION[issue.dimension]) invalid("category");
    if (!FEEDBACK_SEVERITIES.includes(issue.severity)) invalid("severity");
    if (!FEEDBACK_USEFUL.includes(issue.useful)) invalid("useful");
    if (issue.wantsFix !== true && issue.wantsFix !== false) invalid("wants_fix");
    if (issue.useful === null && issue.wantsFix === false) invalid("unanswered");
    if (issue.useful === "yes") yes += 1;
    if (issue.useful === "no") no += 1;
    if (issue.wantsFix) fix += 1;
  }
  if (
    payload.answeredIssueCount !== payload.issues.length ||
    payload.usefulYesCount !== yes ||
    payload.usefulNoCount !== no ||
    payload.wantsFixCount !== fix
  ) {
    invalid("counts");
  }
  return payload;
}

// Validates the whole wire envelope before `eventInfo` is serialized. Every
// key is fixed, every string is a constant, an enum, or a strictly formatted
// id/version/time, and the size is capped. The report page runs the same
// rules in validateFeedbackEvent() inside its BEGIN/END feedback-validator block.
function validateFeedbackEvent(envelope) {
  if (!hasExactKeys(envelope, ENVELOPE_KEYS)) invalid("envelope");
  if (envelope.ver !== "4.0") invalid("ver");
  if (typeof envelope.name !== "string" || !STREAM_NAME_RE.test(envelope.name)) invalid("name");
  if (typeof envelope.time !== "string" || !ISO_TIME_RE.test(envelope.time)) invalid("time");
  if (typeof envelope.iKey !== "string" || !ENVELOPE_IKEY_RE.test(envelope.iKey)) invalid("ikey");
  const data = envelope.data;
  if (!hasExactKeys(data, DATA_KEYS)) invalid("data_shape");
  if (data.eventName !== EVENT_FEEDBACK) invalid("event_name");
  if (data.eventType !== "Trace" || data.severity !== "Info") invalid("event_type");
  if (data.pluginName !== "power-pages" || data.skillName !== "audit-permissions") invalid("plugin");
  if (typeof data.pluginVersion !== "string" || !PLUGIN_VERSION_RE.test(data.pluginVersion)) {
    invalid("plugin_version");
  }
  for (const key of ["sessionId", "correlationId"]) {
    if (typeof data[key] !== "string" || !UUID_V4_RE.test(data[key])) invalid(key);
  }
  if (!hasExactKeys(data.eventInfo, ["auditPermissionsFeedback"])) invalid("event_info");
  validateFeedbackPayload(data.eventInfo.auditPermissionsFeedback);
  if (Buffer.byteLength(JSON.stringify(envelope), "utf8") > MAX_EVENT_BYTES) invalid("size");
  return envelope;
}

function validateFeedbackConfig(config) {
  if (config === null) return null;
  if (!hasExactKeys(config, CONFIG_KEYS)) throw new Error("FEEDBACK_CONFIG has invalid properties.");
  let url;
  try {
    url = new URL(config.collectorUrl);
  } catch {
    throw new Error("FEEDBACK_CONFIG.collectorUrl must be a URL.");
  }
  if (url.protocol !== "https:" || !COLLECTOR_HOST_RE.test(url.hostname) || url.search || url.hash) {
    throw new Error("FEEDBACK_CONFIG.collectorUrl must be an https Microsoft collector URL.");
  }
  if (typeof config.iKey !== "string" || !INSTRUMENTATION_KEY_RE.test(config.iKey)) {
    throw new Error("FEEDBACK_CONFIG.iKey is invalid.");
  }
  if (typeof config.eventStream !== "string" || !STREAM_NAME_RE.test(config.eventStream)) {
    throw new Error("FEEDBACK_CONFIG.eventStream is invalid.");
  }
  if (typeof config.pluginVersion !== "string" || !PLUGIN_VERSION_RE.test(config.pluginVersion)) {
    throw new Error("FEEDBACK_CONFIG.pluginVersion is invalid.");
  }
  return config;
}

// Decides at render time whether this report may send answers, using the
// same switches as the plugin's Node telemetry: the repo kill switch
// (`disabled` or an unreadable ikey.json), a provisioned default-region key,
// and the user's transmission opt-out (env var or config.json). Returns the
// public collector settings for the default region, or null to hide voting.
// Never throws: any problem means no voting.
function resolveFeedbackConfig(options = {}) {
  const env = options.env || process.env;
  const pluginRoot = options.pluginRoot || path.resolve(__dirname, "..", "..");
  try {
    const telemetryDir = path.join(pluginRoot, "scripts", "lib", "telemetry");
    const ikeyPath = env.POWER_PLATFORM_SKILLS_IKEY_JSON || path.join(telemetryDir, "ikey.json");
    const cfg = JSON.parse(fs.readFileSync(ikeyPath, "utf8"));
    if (!cfg || cfg.disabled === true) return null;
    const { isTransmissionOptedOut } = require("./telemetry/lib/user-config");
    const configDir =
      env.POWER_PLATFORM_SKILLS_CONFIG_DIR || path.join(require("node:os").homedir(), ".power-platform-skills");
    if (isTransmissionOptedOut(configDir, "power-pages", env)) return null;
    const region = cfg.regions && cfg.regions[cfg.default_region || "us"];
    if (!region || !region.instrumentation_key || !region.collector_url) return null;
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8")
    );
    return validateFeedbackConfig({
      collectorUrl: region.collector_url,
      iKey: region.instrumentation_key,
      eventStream: cfg.event_stream_name,
      pluginVersion: manifest.version,
    });
  } catch {
    return null;
  }
}

module.exports = {
  CATEGORY_OF_DIMENSION,
  EVENT_FEEDBACK,
  FEEDBACK_CATEGORIES,
  FEEDBACK_DIMENSIONS,
  FEEDBACK_SCHEMA_VERSION,
  FEEDBACK_SEVERITIES,
  FEEDBACK_USEFUL,
  ISSUE_HASH_PREFIX,
  ISSUE_ID_RE,
  MAX_EVENT_BYTES,
  MAX_ANSWERED_ISSUES,
  issueHash,
  orderFindings,
  resolveFeedbackConfig,
  validateFeedbackConfig,
  validateFeedbackEvent,
  validateFeedbackPayload,
};
