#!/usr/bin/env node
"use strict";

// Completion telemetry for /design-eval, modelled on emit-audit-permissions-telemetry.js.
//
//   --action start [--entryPoint create_site|direct]
//       Writes local run state (a random run id, start time, and entry point) and prints {"status":"started","evalRunId":...}.
//       Emits nothing: the plugin's generic skill invocation event is the start signal.
//   --action complete --runId <id> --outcome success --runDir <design-eval run folder>
//       Reads the run's grade.json itself, derives only scores and counts, and emits one design_eval_run_completed event.
//   --action complete --runId <id> --outcome failure --failureStage <stage>
//       Emits the same event with outcome failure and a fixed stage.
//
// The caller never passes metrics, text, or paths into the event: success metrics are read from grade.json and reduced to
// numbers and enum values, and every event passes the closed outbound schema (design-eval-telemetry-gate.js) before it
// reaches the shared dispatcher. Telemetry is best effort and never blocks an evaluation; all failures print a fixed code.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { pick } = require("./lib/telemetry/lib/events");
const { fireAndForget } = require("./lib/telemetry/lib/emit-spawn");
const { readAiAgent } = require("./lib/telemetry/lib/agent-info");
const { isSafeContextToken, UUID_V4_RE } = require("./lib/audit-telemetry-gate");
const {
  CATEGORY_IDS,
  ENTRY_POINTS,
  EVENT_COMPLETED,
  FAILURE_STAGES,
  METRICS_SCHEMA_VERSION,
  assertPayload,
  assertSafeOutgoingEvent,
} = require("./lib/design-eval-telemetry-gate");

const PLUGIN_ROOT = path.resolve(__dirname, "..");
const TELEMETRY_DIR = path.join(__dirname, "lib", "telemetry");
const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".power-platform-skills");
const RUN_STATE_VERSION = 1;
const MAX_STATE_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value !== undefined && !value.startsWith("--")) { args[token.slice(2)] = value; i += 1; } else args[token.slice(2)] = true;
  }
  return args;
}

const configDir = (env = process.env) => env.POWER_PLATFORM_SKILLS_CONFIG_DIR || DEFAULT_CONFIG_DIR;
const runsDir = (dir) => path.join(dir, "telemetry", "power-pages", "design-eval-runs");
function statePath(dir, id) { if (!UUID_V4_RE.test(id)) throw new Error("invalid_run_id"); return path.join(runsDir(dir), `${id}.json`); }
function completionPath(dir, id) { if (!UUID_V4_RE.test(id)) throw new Error("invalid_run_id"); return path.join(runsDir(dir), `${id}.completed`); }

function readPluginVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

function readTelemetryConfig(env = process.env) {
  const ikeyPath = env.POWER_PLATFORM_SKILLS_IKEY_JSON || path.join(TELEMETRY_DIR, "ikey.json");
  try {
    const cfg = JSON.parse(fs.readFileSync(ikeyPath, "utf8"));
    return { cfg, ikeyPath, eventStreamName: typeof cfg.event_stream_name === "string" ? cfg.event_stream_name : "" };
  } catch {
    return { cfg: null, ikeyPath, eventStreamName: "" };
  }
}

// Repo kill switch (missing ikey.json or "disabled": true): zero side effects, no run state, no event. This is not the
// user opt-out, which the shared dispatcher applies (local mirror only).
const isHardDisabled = (telemetry) => !telemetry.cfg || telemetry.cfg.disabled === true;

function osFriendlyName(platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "Mac";
  if (platform === "linux") return "Linux";
  return platform;
}

function buildCompletionEvent(eventStreamName, sessionId, designEval, outcome, durationMs) {
  const agent = readAiAgent();
  const fields = {
    pluginName: "power-pages",
    pluginVersion: readPluginVersion(),
    sessionId,
    correlationId: crypto.randomUUID(),
    osName: osFriendlyName(process.platform),
    osVersion: os.release(),
    nodeVersion: `v${String(process.versions.node).split(".")[0]}`,
    skillName: "design-eval",
    eventInfo: { designEval },
    outcome,
    durationMs,
  };
  if (isSafeContextToken(agent.aiAgentName)) fields.aiAgentName = agent.aiAgentName;
  if (isSafeContextToken(agent.aiAgentVersion)) fields.aiAgentVersion = agent.aiAgentVersion;
  const data = pick(fields, ["pluginName", "pluginVersion", "sessionId", "correlationId", "osName", "osVersion", "nodeVersion",
    "aiAgentName", "aiAgentVersion", "eventInfo", "skillName", "outcome", "durationMs"]);
  return { name: eventStreamName, data: { eventName: EVENT_COMPLETED, eventType: "Trace", severity: outcome === "failure" ? "Error" : "Info", ...data } };
}

const toCount = (v) => (Number.isSafeInteger(v) && v >= 0 ? Math.min(v, 10000) : 0);
const toMs = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const VERDICT_BY_RULE = { gate: "not_ready", major: "not_ready", incomplete: "incomplete", otherwise: "ready" };

// Only numbers and enum values leave grade.json; anything unexpected fails the derivation (metrics are not guessed).
function deriveMetrics(grade, { rerun }) {
  const verdict = VERDICT_BY_RULE[grade && grade.verdict && grade.verdict.when];
  if (!verdict) throw new Error("verdict");
  const categories = {};
  for (const id of CATEGORY_IDS) {
    const c = (grade.categories || []).find((x) => x.id === id);
    if (!c) throw new Error("category");
    categories[id] = { score: typeof c.score === "number" ? Math.round(c.score * 100) / 100 : null, major: toCount(c.counts && c.counts.major), minor: toCount(c.counts && c.counts.minor) };
  }
  const a = grade.accessibility || {};
  const groups = a.groups || {};
  const timing = (grade.runInfo && grade.runInfo.timing) || {};
  const out = {
    catalogVersion: String(grade.catalogVersion || ""),
    verdict,
    issues: { major: toCount(grade.counts && grade.counts.major), minor: toCount(grade.counts && grade.counts.minor), gates: toCount(grade.counts && grade.counts.gates) },
    categories,
    accessibility: { result: a.result, mustFix: toCount(groups["must-fix"]), shouldFix: toCount(groups["should-fix"]), verify: toCount(groups.verify), bestPractice: toCount(groups["best-practice"]) },
    platformFit: String((grade.platformFit && grade.platformFit.result) || "").replace("-", "_"),
    coverage: {
      users: toCount((grade.roles || []).length),
      pages: toCount(((grade.coverage && grade.coverage.pagesGraded) || []).length),
      pagesFailed: toCount(((grade.coverage && grade.coverage.pagesFailed) || []).length),
      tasks: toCount((grade.tasks || []).length),
      tasksCompleted: toCount((grade.tasks || []).filter((t) => t.completed === true).length),
    },
    timing: { collectMs: toMs(timing.collect && timing.collect.durationMs) ?? 0, gradeMs: toMs(timing.grade && timing.grade.durationMs) ?? 0 },
    rerun,
  };
  const judgeMs = toMs(timing.judge && timing.judge.durationMs);
  if (judgeMs !== null) out.timing.judgeMs = judgeMs;
  return out;
}

// A run folder created by collect.js: <project>/docs/design-eval/<timestamp>/ with a grade.json. Earlier graded runs in
// the same folder make this a re-run.
function readRun(runDir) {
  const dir = path.resolve(String(runDir || ""));
  if (path.basename(path.dirname(dir)) !== "design-eval" || !/^\d{4}-\d{2}-\d{2}T[\d-]+$/.test(path.basename(dir))) throw new Error("run_dir");
  const grade = JSON.parse(fs.readFileSync(path.join(dir, "grade.json"), "utf8"));
  const rerun = fs.readdirSync(path.dirname(dir), { withFileTypes: true })
    .some((e) => e.isDirectory() && e.name < path.basename(dir) && fs.existsSync(path.join(path.dirname(dir), e.name, "grade.json")));
  return { grade, rerun };
}

function writeState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state), { encoding: "utf8", flag: "wx", mode: 0o600 });
}

function readState(filePath) {
  const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const expected = ["entryPoint", "evalRunId", "sessionId", "startedAt", "startedMonotonicNs", "version"];
  const keys = Object.keys(state).sort();
  if (keys.join() !== expected.join() || state.version !== RUN_STATE_VERSION || !UUID_V4_RE.test(state.evalRunId)
    || !UUID_V4_RE.test(state.sessionId) || !ENTRY_POINTS.includes(state.entryPoint) || !/^[0-9]+$/.test(String(state.startedMonotonicNs))) {
    throw new Error("invalid_run_state");
  }
  return state;
}

function pruneRunState(dir, now = Date.now()) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isFile() || !/^[0-9a-f-]+\.(?:json|completed)$/i.test(entry.name)) continue;
    const filePath = path.join(dir, entry.name);
    try { if (now - fs.statSync(filePath).mtimeMs > MAX_STATE_AGE_MS) fs.rmSync(filePath, { force: true }); } catch { /* best effort */ }
  }
}

function beginRun(options = {}) {
  const env = options.env || process.env;
  if (isHardDisabled(readTelemetryConfig(env))) return { evalRunId: null, disabled: true };
  const entryPoint = options.entryPoint === undefined ? "direct" : options.entryPoint;
  if (!ENTRY_POINTS.includes(entryPoint)) throw new Error("invalid_entry_point");
  const uuid = options.randomUUID || crypto.randomUUID;
  const state = {
    version: RUN_STATE_VERSION,
    evalRunId: uuid(),
    sessionId: uuid(),
    entryPoint,
    startedAt: new Date(options.wallClockNow ? options.wallClockNow() : Date.now()).toISOString(),
    startedMonotonicNs: (options.monotonicNow || process.hrtime.bigint)().toString(),
  };
  const filePath = statePath(configDir(env), state.evalRunId);
  writeState(filePath, state);
  pruneRunState(path.dirname(filePath), options.wallClockNow ? options.wallClockNow() : Date.now());
  return { evalRunId: state.evalRunId };
}

function durationFromState(state, monotonicNow = process.hrtime.bigint) {
  const elapsedNs = monotonicNow() - BigInt(state.startedMonotonicNs);
  if (elapsedNs < 0n) throw new Error("invalid_duration");
  return Number(elapsedNs / 1_000_000n);
}

function completeRun(args, options = {}) {
  const env = options.env || process.env;
  const dir = configDir(env);
  if (!UUID_V4_RE.test(args.runId || "")) throw new Error("invalid_run_id");
  if (isHardDisabled(readTelemetryConfig(env))) {
    try { fs.rmSync(statePath(dir, args.runId), { force: true }); } catch { /* best effort */ }
    return { evalRunId: args.runId, disabled: true };
  }
  if (fs.existsSync(completionPath(dir, args.runId))) {
    const error = new Error("already_completed");
    error.code = "EEXIST";
    throw error;
  }
  const state = readState(statePath(dir, args.runId));
  if (state.evalRunId !== args.runId) throw new Error("run_state_mismatch");

  const base = { schemaVersion: METRICS_SCHEMA_VERSION, evalRunId: args.runId, entryPoint: state.entryPoint };
  let outcome = args.outcome;
  let designEval;
  if (outcome === "success") {
    try {
      const run = readRun(args.runDir);
      designEval = { ...base, reportGenerated: true, ...deriveMetrics(run.grade, { rerun: run.rerun }) };
      assertPayload(designEval, "success");
    } catch {
      // A report that cannot be reduced to the closed schema is recorded as a grading failure, never sent as-is.
      outcome = "failure";
      designEval = { ...base, reportGenerated: false, failureStage: "grading" };
    }
  } else if (outcome === "failure") {
    if (!FAILURE_STAGES.includes(args.failureStage)) throw new Error("invalid_failure_stage");
    designEval = { ...base, reportGenerated: false, failureStage: args.failureStage };
  } else {
    throw new Error("invalid_outcome");
  }

  const telemetry = readTelemetryConfig(env);
  const event = buildCompletionEvent(telemetry.eventStreamName, state.sessionId, designEval, outcome, durationFromState(state, options.monotonicNow));
  // Gate before claiming the single completion slot, so a rejected event cannot consume the run; dispatch re-checks.
  assertSafeOutgoingEvent(event);
  fs.writeFileSync(completionPath(dir, args.runId), "", { encoding: "utf8", flag: "wx", mode: 0o600 });
  assertSafeOutgoingEvent(event);
  (options.emit || fireAndForget)(event, {
    cloud: "",
    configDir: configDir(env),
    fakeProbe: env.POWER_PLATFORM_SKILLS_FAKE_HTTPS || "",
    ikeyJsonPath: telemetry.ikeyPath,
  });
  try { fs.rmSync(statePath(dir, args.runId), { force: true }); } catch { /* the tombstone still prevents a duplicate */ }
  return { evalRunId: args.runId, outcome, reportGenerated: designEval.reportGenerated, durationMs: event.data.durationMs };
}

function fixedFailure(code) {
  process.stderr.write(`${JSON.stringify({ status: "error", code })}\n`);
  process.exitCode = 1;
}

function main() {
  const args = parseArgs(process.argv);
  try {
    if (args.action === "start") {
      const started = beginRun({ entryPoint: args.entryPoint === true ? undefined : args.entryPoint });
      process.stdout.write(`${JSON.stringify(started.disabled ? { status: "disabled" } : { status: "started", evalRunId: started.evalRunId })}\n`);
      return;
    }
    if (args.action === "complete") {
      const result = completeRun({ runId: args.runId, outcome: args.outcome, runDir: args.runDir, failureStage: args.failureStage });
      process.stdout.write(`${JSON.stringify(result.disabled ? { status: "disabled" } : { status: "completed", ...result })}\n`);
      return;
    }
    fixedFailure("DESIGN_EVAL_TELEMETRY_USAGE");
  } catch (error) {
    fixedFailure(error && error.code === "EEXIST" && args.action === "complete" ? "DESIGN_EVAL_TELEMETRY_ALREADY_COMPLETED" : "DESIGN_EVAL_TELEMETRY_FAILED");
  }
}

if (require.main === module) main();

module.exports = { beginRun, completeRun, deriveMetrics, readRun, parseArgs, buildCompletionEvent };
