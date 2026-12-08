#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");

const {
  deriveAuditMetrics,
  validateAuditMetrics,
  validateReport,
} = require("./lib/audit-report-validation");
const { pick } = require("./lib/telemetry/lib/events");
const { fireAndForget } = require("./lib/telemetry/lib/emit-spawn");
const { readAiAgent } = require("./lib/telemetry/lib/agent-info");
const {
  EVENT_COMPLETED,
  EVENT_FEEDBACK,
  FAILURE_STAGES: FAILURE_STAGE_LIST,
  UUID_V4_RE,
  assertSafeFeedbackEvent,
  assertSafeOutgoingEvent,
  isSafeContextToken,
} = require("./lib/audit-telemetry-gate");
const {
  assertFeedbackMatchesReport,
  buildFeedbackPayload,
  readFeedbackFile,
  validateFeedback,
} = require("./lib/audit-feedback");

const PLUGIN_ROOT = path.resolve(__dirname, "..");
const TELEMETRY_DIR = path.join(__dirname, "lib", "telemetry");
const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".power-platform-skills");
const RUN_STATE_VERSION = 1;
const METRICS_SCHEMA_VERSION = 1;
const MAX_STATE_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const UUID_RE = UUID_V4_RE;
const FAILURE_STAGES = new Set(FAILURE_STAGE_LIST);

function parseArgs(argv) {
  const args = {};
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const value = argv[index + 1];
    if (value !== undefined && !value.startsWith("--")) {
      args[token.slice(2)] = value;
      index += 1;
    } else {
      args[token.slice(2)] = true;
    }
  }
  return args;
}

function configDir(env = process.env) {
  return env.POWER_PLATFORM_SKILLS_CONFIG_DIR || DEFAULT_CONFIG_DIR;
}

function runsDir(dir) {
  return path.join(dir, "telemetry", "power-pages", "audit-runs");
}

function statePath(dir, auditRunId) {
  if (!UUID_RE.test(auditRunId)) throw new Error("invalid_run_id");
  return path.join(runsDir(dir), `${auditRunId}.json`);
}

function completionPath(dir, auditRunId) {
  if (!UUID_RE.test(auditRunId)) throw new Error("invalid_run_id");
  return path.join(runsDir(dir), `${auditRunId}.completed`);
}

function readPluginVersion() {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8")
    );
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

function readTelemetryConfig(env = process.env) {
  const ikeyPath =
    env.POWER_PLATFORM_SKILLS_IKEY_JSON ||
    path.join(TELEMETRY_DIR, "ikey.json");
  try {
    const cfg = JSON.parse(fs.readFileSync(ikeyPath, "utf8"));
    return {
      cfg,
      ikeyPath,
      eventStreamName: typeof cfg.event_stream_name === "string" ? cfg.event_stream_name : "",
    };
  } catch {
    return { cfg: null, ikeyPath, eventStreamName: "" };
  }
}

// Repo kill switch, mirroring the shared dispatcher's isDisabledByConfig(): a
// missing/unreadable ikey.json or `"disabled": true` means telemetry is HARD
// OFF, which the shared contract defines as zero side effects (no local mirror,
// no POST). Run-state files live under the telemetry directory, so they must
// not be written either. This is intentionally NOT the user opt-out: an
// opted-out user still gets the local mirror, so run state remains valid there.
function isHardDisabled(telemetry) {
  return !telemetry.cfg || telemetry.cfg.disabled === true;
}

function osFriendlyName(platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "Mac";
  if (platform === "linux") return "Linux";
  return platform;
}

function eventContext(sessionId, eventInfo, outcome, durationMs) {
  const agent = readAiAgent();
  const fields = {
    pluginName: "power-pages",
    pluginVersion: readPluginVersion(),
    sessionId,
    correlationId: crypto.randomUUID(),
    osName: osFriendlyName(process.platform),
    osVersion: os.release(),
    nodeVersion: `v${String(process.versions.node).split(".")[0]}`,
    skillName: "audit-permissions",
    eventInfo,
  };
  // Agent name/version come from host env vars (AI_AGENT_NAME can be any
  // string). Omit them unless they are plain product tokens, so an unusual host
  // value is dropped here instead of making the outbound gate reject the event.
  if (isSafeContextToken(agent.aiAgentName)) fields.aiAgentName = agent.aiAgentName;
  if (isSafeContextToken(agent.aiAgentVersion)) fields.aiAgentVersion = agent.aiAgentVersion;
  if (outcome !== undefined) fields.outcome = outcome;
  if (durationMs !== undefined) fields.durationMs = durationMs;
  return fields;
}

// Builds the single audit-permissions telemetry event. Run start is local state
// only, so the completion event is the only shape this emitter produces.
function buildCompletionEvent(eventStreamName, input) {
  const data = pick(input, [
    "pluginName",
    "pluginVersion",
    "sessionId",
    "correlationId",
    "osName",
    "osVersion",
    "nodeVersion",
    "pacCliVersion",
    "aiAgentName",
    "aiAgentVersion",
    "eventInfo",
    "skillName",
    "outcome",
    "durationMs",
  ]);
  return {
    name: eventStreamName,
    data: {
      eventName: EVENT_COMPLETED,
      eventType: "Trace",
      severity: data.outcome === "failure" ? "Error" : "Info",
      ...data,
    },
  };
}

function dispatch(event, telemetry, env = process.env, emit = fireAndForget, gate = assertSafeOutgoingEvent) {
  // Last line of defense: nothing reaches the shared dispatcher (local mirror
  // or collector) unless the complete event passes the closed outbound schema.
  // Callers also run the gate earlier, before any irreversible state change.
  gate(event);
  emit(event, {
    // The audit completion event intentionally carries no PAC identity. The
    // existing Power Pages resolver therefore selects the configured default region.
    cloud: "",
    configDir: configDir(env),
    fakeProbe: env.POWER_PLATFORM_SKILLS_FAKE_HTTPS || "",
    ikeyJsonPath: telemetry.ikeyPath,
  });
}

function writeState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
}

function readState(filePath) {
  const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const expectedKeys = ["auditRunId", "sessionId", "startedMonotonicNs", "startedAt", "version"];
  const actualKeys = Object.keys(state).sort();
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== [...expectedKeys].sort()[index]) ||
    state.version !== RUN_STATE_VERSION ||
    !UUID_RE.test(state.auditRunId) ||
    !UUID_RE.test(state.sessionId) ||
    typeof state.startedMonotonicNs !== "string" ||
    !/^[0-9]+$/.test(state.startedMonotonicNs) ||
    typeof state.startedAt !== "string"
  ) {
    throw new Error("invalid_run_state");
  }
  return state;
}

function pruneRunState(dir, now = Date.now()) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^[0-9a-f-]+\.(?:json|completed)$/i.test(entry.name)) continue;
    const filePath = path.join(dir, entry.name);
    try {
      if (now - fs.statSync(filePath).mtimeMs > MAX_STATE_AGE_MS) {
        fs.rmSync(filePath, { force: true });
      }
    } catch {
      // State retention is best-effort and cannot affect an audit.
    }
  }
}

function beginRun(options = {}) {
  const env = options.env || process.env;
  // No run id when hard-disabled: the skill then skips completion telemetry
  // entirely, exactly as it does when initialization fails.
  if (isHardDisabled(readTelemetryConfig(env))) return { auditRunId: null, disabled: true };
  const dir = configDir(env);
  const auditRunId = (options.randomUUID || crypto.randomUUID)();
  const sessionId = (options.randomUUID || crypto.randomUUID)();
  const startedMonotonicNs = (options.monotonicNow || process.hrtime.bigint)();
  const state = {
    version: RUN_STATE_VERSION,
    auditRunId,
    sessionId,
    startedAt: new Date(options.wallClockNow ? options.wallClockNow() : Date.now()).toISOString(),
    startedMonotonicNs: startedMonotonicNs.toString(),
  };
  const filePath = statePath(dir, auditRunId);
  writeState(filePath, state);
  pruneRunState(path.dirname(filePath), options.wallClockNow ? options.wallClockNow() : Date.now());
  return { auditRunId };
}

function acquireCompletion(dir, auditRunId) {
  const filePath = completionPath(dir, auditRunId);
  fs.writeFileSync(filePath, "", { encoding: "utf8", flag: "wx", mode: 0o600 });
  return filePath;
}

function durationFromState(state, monotonicNow = process.hrtime.bigint) {
  const elapsedNs = monotonicNow() - BigInt(state.startedMonotonicNs);
  if (elapsedNs < 0n) throw new Error("invalid_duration");
  const elapsedMs = elapsedNs / 1_000_000n;
  return Number(elapsedMs > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : elapsedMs);
}

function successPayload(args) {
  if (!args.data || !args.report) throw new Error("missing_success_input");
  let report;
  try {
    report = validateReport(path.resolve(args.report));
  } catch {
    const error = new Error("report_validation");
    error.failureStage = "report_validation";
    throw error;
  }
  let data;
  let metrics;
  try {
    data = JSON.parse(fs.readFileSync(path.resolve(args.data), "utf8"));
    metrics = deriveAuditMetrics(data);
    validateAuditMetrics(metrics);
  } catch {
    const error = new Error("metrics_validation");
    error.failureStage = "metrics_validation";
    throw error;
  }
  if (
    report.auditRunId !== args.runId ||
    !isDeepStrictEqual(report.findings, data.FINDINGS_DATA) ||
    !isDeepStrictEqual(report.scorecard, data.SCORECARD_DATA)
  ) {
    const error = new Error("report_data_mismatch");
    error.failureStage = "metrics_validation";
    throw error;
  }
  const payload = {
    schemaVersion: METRICS_SCHEMA_VERSION,
    auditRunId: args.runId,
    reportGenerated: true,
    ...metrics,
  };
  validateLifecyclePayload(payload, "success");
  return payload;
}

function failurePayload(runId, failureStage) {
  if (!FAILURE_STAGES.has(failureStage)) throw new Error("invalid_failure_stage");
  const payload = {
    schemaVersion: METRICS_SCHEMA_VERSION,
    auditRunId: runId,
    reportGenerated: false,
    failureStage,
  };
  validateLifecyclePayload(payload, "failure");
  return payload;
}

function validateLifecyclePayload(payload, outcome) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("invalid_lifecycle_payload");
  }
  if (!UUID_RE.test(payload.auditRunId || "") || payload.schemaVersion !== METRICS_SCHEMA_VERSION) {
    throw new Error("invalid_lifecycle_identity");
  }
  if (outcome === "failure") {
    const keys = Object.keys(payload).sort();
    const expected = ["auditRunId", "failureStage", "reportGenerated", "schemaVersion"].sort();
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
      throw new Error("invalid_failure_payload");
    }
    if (payload.reportGenerated !== false || !FAILURE_STAGES.has(payload.failureStage)) {
      throw new Error("invalid_failure_payload");
    }
    return payload;
  }
  if (outcome !== "success" || payload.reportGenerated !== true) {
    throw new Error("invalid_success_payload");
  }
  const {
    auditRunId,
    reportGenerated,
    ...metrics
  } = payload;
  void auditRunId;
  void reportGenerated;
  validateAuditMetrics(metrics);
  return payload;
}

function completeRun(args, options = {}) {
  const env = options.env || process.env;
  const dir = configDir(env);
  if (!UUID_RE.test(args.runId || "")) throw new Error("invalid_run_id");
  // The kill switch can be flipped between start and completion. When it is,
  // discard this run's state and write no completion marker or event.
  if (isHardDisabled(readTelemetryConfig(env))) {
    try {
      fs.rmSync(statePath(dir, args.runId), { force: true });
    } catch {
      // Best-effort cleanup; never affects the audit.
    }
    return { auditRunId: args.runId, disabled: true };
  }
  if (fs.existsSync(completionPath(dir, args.runId))) {
    const error = new Error("already_completed");
    error.code = "EEXIST";
    throw error;
  }
  const state = readState(statePath(dir, args.runId));
  if (state.auditRunId !== args.runId) throw new Error("run_state_mismatch");

  // Validate caller input and compute the duration BEFORE claiming the
  // completion marker. Claiming first would let a mistyped failure stage (or a
  // negative cross-reboot duration) consume the run's single completion slot
  // without emitting a terminal event, so a corrected retry could never record it.
  let outcome = args.outcome;
  let auditPermissions;
  if (outcome === "success") {
    try {
      auditPermissions = successPayload(args);
    } catch (error) {
      outcome = "failure";
      auditPermissions = failurePayload(
        args.runId,
        FAILURE_STAGES.has(error?.failureStage) ? error.failureStage : "metrics_validation"
      );
    }
  } else if (outcome === "failure") {
    auditPermissions = failurePayload(args.runId, args.failureStage);
  } else {
    throw new Error("invalid_outcome");
  }

  const durationMs = durationFromState(state, options.monotonicNow);
  const telemetry = readTelemetryConfig(env);
  const event = buildCompletionEvent(
    telemetry.eventStreamName,
    eventContext(
      state.sessionId,
      { auditPermissions },
      outcome,
      durationMs
    )
  );
  // Run the outbound gate before claiming the single completion slot: a
  // rejected event must not consume the run. dispatch() re-runs the same gate
  // immediately before handing the event to the shared dispatcher.
  assertSafeOutgoingEvent(event);
  acquireCompletion(dir, args.runId);
  dispatch(event, telemetry, env, options.emit);
  try {
    fs.rmSync(statePath(dir, args.runId), { force: true });
  } catch {
    // The completion tombstone still prevents a duplicate terminal event.
  }
  return {
    auditRunId: args.runId,
    durationMs,
    outcome,
    reportGenerated: auditPermissions.reportGenerated,
  };
}

function buildFeedbackEvent(eventStreamName, input) {
  const data = pick(input, [
    "pluginName",
    "pluginVersion",
    "sessionId",
    "correlationId",
    "osName",
    "osVersion",
    "nodeVersion",
    "aiAgentName",
    "aiAgentVersion",
    "eventInfo",
    "skillName",
  ]);
  return {
    name: eventStreamName,
    data: {
      eventName: EVENT_FEEDBACK,
      eventType: "Trace",
      severity: "Info",
      ...data,
    },
  };
}

// Sends the per-issue feedback the user submitted from the report. The file is
// validated against a closed schema and cross-checked against the required
// report it came from before an event is built; the outbound feedback gate runs
// again before dispatch. Each call is one explicit, user-initiated submission.
function submitFeedback(args, options = {}) {
  const env = options.env || process.env;
  const telemetry = readTelemetryConfig(env);
  if (isHardDisabled(telemetry)) return { disabled: true };
  if (!args.file || !args.report) {
    const error = new Error(args.file ? "missing_report" : "missing_feedback_file");
    error.code = "AUDIT_FEEDBACK_INVALID";
    throw error;
  }
  const feedback = validateFeedback(readFeedbackFile(path.resolve(args.file)));
  // The report is required: only the cross-check proves every issue id is the
  // real hash of a finding, so ids and the run id cannot carry arbitrary data.
  let report;
  try {
    report = validateReport(path.resolve(args.report));
  } catch {
    const error = new Error("invalid_feedback:report");
    error.code = "AUDIT_FEEDBACK_INVALID";
    throw error;
  }
  assertFeedbackMatchesReport(feedback, report);
  const auditPermissionsFeedback = buildFeedbackPayload(feedback);
  const event = buildFeedbackEvent(
    telemetry.eventStreamName,
    eventContext(
      (options.randomUUID || crypto.randomUUID)(),
      { auditPermissionsFeedback }
    )
  );
  assertSafeFeedbackEvent(event);
  dispatch(event, telemetry, env, options.emit, assertSafeFeedbackEvent);
  return {
    auditRunId: auditPermissionsFeedback.auditRunId,
    ratedIssueCount: auditPermissionsFeedback.ratedIssueCount,
    upvoteCount: auditPermissionsFeedback.upvoteCount,
    downvoteCount: auditPermissionsFeedback.downvoteCount,
  };
}

function fixedFailure(code) {
  process.stderr.write(`${JSON.stringify({ status: "error", code })}\n`);
  process.exitCode = 1;
}

function main() {
  const args = parseArgs(process.argv);
  try {
    if (args.action === "start") {
      const started = beginRun();
      const output = started.disabled
        ? { status: "disabled" }
        : { status: "started", auditRunId: started.auditRunId };
      process.stdout.write(`${JSON.stringify(output)}\n`);
      return;
    }
    if (args.action === "complete") {
      const result = completeRun({
        runId: args.runId,
        outcome: args.outcome,
        data: args.data,
        report: args.report,
        failureStage: args.failureStage,
      });
      const output = result.disabled ? { status: "disabled" } : { status: "completed", ...result };
      process.stdout.write(`${JSON.stringify(output)}\n`);
      return;
    }
    if (args.action === "feedback") {
      try {
        const result = submitFeedback({ file: args.file, report: args.report });
        const output = result.disabled ? { status: "disabled" } : { status: "submitted", ...result };
        process.stdout.write(`${JSON.stringify(output)}\n`);
      } catch (error) {
        fixedFailure(error && error.code === "AUDIT_FEEDBACK_INVALID" ? "AUDIT_FEEDBACK_INVALID" : "AUDIT_TELEMETRY_FAILED");
      }
      return;
    }
    fixedFailure("AUDIT_TELEMETRY_USAGE");
  } catch (error) {
    const duplicate = error && error.code === "EEXIST" && args.action === "complete";
    fixedFailure(duplicate ? "AUDIT_TELEMETRY_ALREADY_COMPLETED" : "AUDIT_TELEMETRY_FAILED");
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  FAILURE_STAGES,
  beginRun,
  buildCompletionEvent,
  buildFeedbackEvent,
  completeRun,
  durationFromState,
  failurePayload,
  parseArgs,
  pruneRunState,
  submitFeedback,
  successPayload,
  validateLifecyclePayload,
};
