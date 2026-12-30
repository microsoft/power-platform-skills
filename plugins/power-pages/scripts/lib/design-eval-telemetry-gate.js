"use strict";

// Final outbound gate for design-eval completion telemetry, modelled on audit-telemetry-gate.js.
//
// This is the LAST check before an event is handed to the shared dispatcher (fireAndForget), which re-filters top-level
// fields but treats `eventInfo` as an opaque object. The gate is a VALIDATOR, not a sanitizer: any mismatch rejects the
// whole event (fail closed), and error messages are fixed strings that never echo a rejected value.
//
// Rules:
//   - only `design_eval_run_completed` is accepted; run start is local state only and emits nothing
//   - envelope and top-level keys are a closed set with typed, bounded values
//   - `eventInfo` contains exactly `designEval`, which matches an exact schema for success or failure
//   - NO free-form text: every string is a known enum value, the run id (UUID v4), or the catalog version (x.y.z)
//   - every number is a bounded integer, or a score between 1 and 5 with at most two decimals
//   - serialized size caps on `eventInfo` and the whole event
// No site name, URL, route, page text, file path, issue text, or user value has a slot, so none can pass.

const { UUID_V4_RE, isSafeContextToken } = require("./audit-telemetry-gate");

const EVENT_COMPLETED = "design_eval_run_completed";
const METRICS_SCHEMA_VERSION = 1;

const FAILURE_STAGES = Object.freeze(["site_resolution", "collection", "judging", "grading", "unknown_controlled_failure"]);
const ENTRY_POINTS = Object.freeze(["create_site", "direct"]);
const VERDICTS = Object.freeze(["ready", "not_ready", "incomplete"]);
const A11Y_RESULTS = Object.freeze(["pass", "fail", "incomplete"]);
const PLATFORM_FIT_RESULTS = Object.freeze(["not_requested", "pass", "issues", "fail"]);
const CATEGORY_IDS = Object.freeze(["message", "usability", "craft"]);

const CATALOG_VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const NODE_MAJOR_RE = /^v[0-9]{1,3}$/;
const STREAM_NAME_RE = /^[A-Za-z0-9_]{0,64}$/;
const MAX_COUNT = 10000;
const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_EVENT_INFO_BYTES = 2048;
const MAX_EVENT_BYTES = 4096;

const COMMON_KEYS = Object.freeze([
  "eventName", "eventType", "severity", "pluginName", "pluginVersion", "sessionId", "correlationId",
  "osName", "osVersion", "nodeVersion", "skillName", "eventInfo", "outcome", "durationMs",
]);
const OPTIONAL_CONTEXT_KEYS = Object.freeze(["pacCliVersion", "aiAgentName", "aiAgentVersion"]);

function reject(code) {
  throw new Error(`outgoing_event_rejected:${code}`);
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value, required, optional = []) {
  if (!isPlainObject(value)) return false;
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  return keys.every((key) => allowed.has(key)) && required.every((key) => keys.includes(key));
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT;
const isDuration = (v) => Number.isSafeInteger(v) && v >= 0 && v <= MAX_DURATION_MS;
// A category score is 1 to 5 with at most two decimals, or null when the category was not scored.
const isScore = (v) => v === null || (typeof v === "number" && v >= 1 && v <= 5 && Math.abs(Math.round(v * 100) - v * 100) < 1e-6);

function counts(value, keys, code) {
  if (!hasExactKeys(value, keys)) reject(code);
  for (const key of keys) if (!isCount(value[key])) reject(code);
}

// Exact shape of `designEval` on success. Every field is listed; nothing else may appear.
function assertSuccessShape(p) {
  const keys = ["schemaVersion", "evalRunId", "reportGenerated", "entryPoint", "rerun", "catalogVersion", "verdict",
    "issues", "categories", "accessibility", "platformFit", "coverage", "timing"];
  if (!hasExactKeys(p, keys)) reject("success_shape");
  if (p.reportGenerated !== true) reject("success_report_generated");
  if (typeof p.rerun !== "boolean") reject("rerun");
  if (typeof p.catalogVersion !== "string" || !CATALOG_VERSION_RE.test(p.catalogVersion)) reject("catalog_version");
  if (!VERDICTS.includes(p.verdict)) reject("verdict");
  counts(p.issues, ["major", "minor", "gates"], "issues");
  if (!hasExactKeys(p.categories, CATEGORY_IDS)) reject("categories");
  for (const id of CATEGORY_IDS) {
    const c = p.categories[id];
    if (!hasExactKeys(c, ["score", "major", "minor"]) || !isScore(c.score) || !isCount(c.major) || !isCount(c.minor)) reject("category");
  }
  if (!hasExactKeys(p.accessibility, ["result", "mustFix", "shouldFix", "verify", "bestPractice"])) reject("accessibility");
  if (!A11Y_RESULTS.includes(p.accessibility.result)) reject("accessibility_result");
  for (const key of ["mustFix", "shouldFix", "verify", "bestPractice"]) if (!isCount(p.accessibility[key])) reject("accessibility");
  if (!PLATFORM_FIT_RESULTS.includes(p.platformFit)) reject("platform_fit");
  counts(p.coverage, ["users", "pages", "pagesFailed", "tasks", "tasksCompleted"], "coverage");
  if (!hasExactKeys(p.timing, ["collectMs", "gradeMs"], ["judgeMs"])) reject("timing");
  for (const value of Object.values(p.timing)) if (!isDuration(value)) reject("timing");
}

function assertPayload(payload, outcome) {
  if (!isPlainObject(payload)) reject("payload");
  if (payload.schemaVersion !== METRICS_SCHEMA_VERSION) reject("schema_version");
  if (typeof payload.evalRunId !== "string" || !UUID_V4_RE.test(payload.evalRunId)) reject("run_id");
  if (!ENTRY_POINTS.includes(payload.entryPoint)) reject("entry_point");
  if (outcome === "failure") {
    if (!hasExactKeys(payload, ["schemaVersion", "evalRunId", "reportGenerated", "entryPoint", "failureStage"])) reject("failure_shape");
    if (payload.reportGenerated !== false) reject("failure_report_generated");
    if (!FAILURE_STAGES.includes(payload.failureStage)) reject("failure_stage");
    return;
  }
  assertSuccessShape(payload);
}

function assertContext(data) {
  if (data.eventType !== "Trace") reject("event_type");
  if (data.pluginName !== "power-pages") reject("plugin_name");
  if (data.skillName !== "design-eval") reject("skill_name");
  if (!UUID_V4_RE.test(String(data.sessionId))) reject("session_id");
  if (!UUID_V4_RE.test(String(data.correlationId))) reject("correlation_id");
  if (!NODE_MAJOR_RE.test(String(data.nodeVersion))) reject("node_version");
  for (const key of ["pluginVersion", "osName", "osVersion"]) if (!isSafeContextToken(data[key])) reject(key);
  for (const key of OPTIONAL_CONTEXT_KEYS) if (data[key] !== undefined && !isSafeContextToken(data[key])) reject(key);
}

// Throws on any violation; returns the (unchanged) event when it is safe.
function assertSafeOutgoingEvent(event) {
  if (!hasExactKeys(event, ["name", "data"])) reject("envelope");
  if (typeof event.name !== "string" || !STREAM_NAME_RE.test(event.name)) reject("stream_name");
  const data = event.data;
  if (!isPlainObject(data)) reject("data");
  if (data.eventName !== EVENT_COMPLETED) reject("event_name");
  if (!hasExactKeys(data, COMMON_KEYS, OPTIONAL_CONTEXT_KEYS)) reject("keys");
  if (data.outcome !== "success" && data.outcome !== "failure") reject("outcome");
  if (data.severity !== (data.outcome === "failure" ? "Error" : "Info")) reject("severity");
  if (!isDuration(data.durationMs)) reject("duration");
  assertContext(data);
  if (!hasExactKeys(data.eventInfo, ["designEval"])) reject("event_info");
  assertPayload(data.eventInfo.designEval, data.outcome);
  if (Buffer.byteLength(JSON.stringify(data.eventInfo), "utf8") > MAX_EVENT_INFO_BYTES) reject("event_info_size");
  if (Buffer.byteLength(JSON.stringify(event), "utf8") > MAX_EVENT_BYTES) reject("event_size");
  return event;
}

module.exports = {
  A11Y_RESULTS,
  CATEGORY_IDS,
  ENTRY_POINTS,
  EVENT_COMPLETED,
  FAILURE_STAGES,
  METRICS_SCHEMA_VERSION,
  PLATFORM_FIT_RESULTS,
  VERDICTS,
  assertPayload,
  assertSafeOutgoingEvent,
};
