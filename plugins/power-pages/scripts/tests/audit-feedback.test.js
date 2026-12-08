"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

const {
  FEEDBACK_KIND,
  MAX_RATED_ISSUES,
  assertFeedbackMatchesReport,
  buildFeedbackPayload,
  issueHash,
  orderFindings,
  validateFeedback,
  validateFeedbackPayload,
} = require("../lib/audit-feedback");
const {
  EVENT_FEEDBACK,
  assertSafeFeedbackEvent,
  assertSafeOutgoingEvent,
} = require("../lib/audit-telemetry-gate");
const { buildFeedbackEvent, submitFeedback } = require("../emit-audit-permissions-telemetry");

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const SCRIPT_PATH = path.join(__dirname, "..", "emit-audit-permissions-telemetry.js");
const SECRET = "SITE_SECRET_contoso_staff";
const TEMPLATE_PATH = path.join(__dirname, "..", "..", "skills", "audit-permissions", "assets", "audit-report.html");

// FINDINGS_DATA order is deliberately mixed so the major-first numbering matters.
function findings() {
  return [
    {
      id: "IS1",
      severity: "minor",
      dimension: "internal-consistency",
      title: `Missing plan for ${SECRET}`,
      reasoning: "r",
      fix: "f",
    },
    {
      id: "AH1",
      severity: "major",
      dimension: "anonymous-access-hygiene",
      title: `Public read of ${SECRET}`,
      table: SECRET,
      reasoning: "r",
      fix: "f",
      rootCause: "permissions",
      rootCauseReason: "x",
    },
    {
      id: "TC1",
      severity: "minor",
      dimension: "table-coverage",
      title: "Unused permission",
      reasoning: "r",
      fix: "f",
    },
  ];
}

function scorecard() {
  return {
    categories: [
      { name: "Over-Exposure (Security)", score: 4.21 },
      { name: "Under-Exposure (Usability & Coverage)", score: 4.8 },
      { name: "Correctness (Validity & Alignment)", score: 4.8 },
    ],
    verdictReason: "Needs revision due to major issues such as public read access.",
    reportPaths: [],
  };
}

const ID_AH1 = () => issueHash(RUN_ID, findings()[1]);
const ID_IS1 = () => issueHash(RUN_ID, findings()[0]);
const ID_TC1 = () => issueHash(RUN_ID, findings()[2]);

function feedback(overrides = {}) {
  return {
    kind: FEEDBACK_KIND,
    schemaVersion: 1,
    auditRunId: RUN_ID,
    totalIssueCount: 3,
    issues: [
      { issueId: ID_TC1(), category: "under-exposure", dimension: "table-coverage", severity: "minor", vote: "down" },
      { issueId: ID_AH1(), category: "over-exposure", dimension: "anonymous-access-hygiene", severity: "major", vote: "up" },
    ],
    ...overrides,
  };
}

function makeTempDir(t, { disabled = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-feedback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ikeyPath = path.join(dir, "ikey.json");
  fs.writeFileSync(
    ikeyPath,
    JSON.stringify({
      disabled,
      event_stream_name: "PagesAIPluginEvent",
      instrumentationKey: "test-key",
      collector_url: "https://example.invalid/OneCollector/1.0/",
    }),
    "utf8"
  );
  return {
    dir,
    env: {
      POWER_PLATFORM_SKILLS_CONFIG_DIR: dir,
      POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath,
      POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT: "1",
    },
  };
}

function writeJson(dir, name, value) {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, JSON.stringify(value), "utf8");
  return filePath;
}

function writeReport(dir, auditRunId = RUN_ID, reportFindings = findings()) {
  const filePath = path.join(dir, "permissions-audit.html");
  fs.writeFileSync(
    filePath,
    '<!doctype html><html><body><div id="summaryBox">Public data. Needs revision.</div><script>\n' +
      `const FINDINGS = ${JSON.stringify(reportFindings)};\n` +
      "const INVENTORY = [];\n" +
      `const SCORECARD = ${JSON.stringify(scorecard())};\n` +
      `const AUDIT_RUN_ID = ${JSON.stringify(auditRunId)};\n` +
      "</script></body></html>",
    "utf8"
  );
  return filePath;
}

function feedbackEvent(payload = buildFeedbackPayload(feedback())) {
  return buildFeedbackEvent("PagesAIPluginEvent", {
    pluginName: "power-pages",
    pluginVersion: "1.0.0",
    sessionId: SESSION_ID,
    correlationId: "33333333-3333-4333-8333-333333333333",
    osName: "Mac",
    osVersion: "25.0.0",
    nodeVersion: "v22",
    skillName: "audit-permissions",
    eventInfo: { auditPermissionsFeedback: payload },
  });
}

// Loads the report's own issueHash()/sha256Hex() so the browser and Node
// implementations are proven to agree.
function templateHash() {
  const html = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const block = html.match(/\/\/ BEGIN issue-hash\n([\s\S]*?)\/\/ END issue-hash/);
  assert.ok(block, "template has an issue-hash block");
  const context = { TextEncoder };
  vm.runInNewContext(`${block[1]}\nthis.sha256Hex = sha256Hex; this.issueHash = issueHash;`, context);
  return context;
}

test("orders issues major first, keeping FINDINGS_DATA order within each severity", () => {
  assert.deepEqual(orderFindings(findings()).map((finding) => finding.id), ["AH1", "IS1", "TC1"]);
});

test("issue ids are deterministic SHA-256 hashes of non-identifying values only", () => {
  const finding = findings()[1];
  const expected = crypto
    .createHash("sha256")
    .update(`power-pages-audit-permissions-issue/v1\n${RUN_ID}\nAH1\nanonymous-access-hygiene\nmajor`)
    .digest("hex");
  assert.equal(issueHash(RUN_ID, finding), expected);
  assert.equal(issueHash(RUN_ID, { ...finding }), expected, "same report, same id on every submission");
  assert.equal(issueHash(RUN_ID, { ...finding, title: "changed", table: "other" }), expected, "content is not hashed");
  assert.notEqual(issueHash("44444444-4444-4444-8444-444444444444", finding), expected, "ids are scoped to a run");
  assert.notEqual(issueHash(RUN_ID, { ...finding, severity: "minor" }), expected);
  const ids = findings().map((item) => issueHash(RUN_ID, item));
  assert.equal(new Set(ids).size, ids.length);
});

test("the report's SHA-256 matches Node crypto, including padding edges and Unicode", () => {
  const { sha256Hex, issueHash: reportIssueHash } = templateHash();
  const inputs = ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(1000), "héllo ✓ 日本 🚀"];
  for (const input of inputs) {
    assert.equal(sha256Hex(input), crypto.createHash("sha256").update(input, "utf8").digest("hex"), `length ${input.length}`);
  }
  for (const finding of findings()) {
    assert.equal(reportIssueHash(RUN_ID, finding), issueHash(RUN_ID, finding));
    assert.equal(reportIssueHash(null, finding), issueHash(null, finding));
  }
});

test("accepts a valid feedback file and builds a sorted, counted payload", () => {
  const payload = buildFeedbackPayload(validateFeedback(feedback()));
  assert.deepEqual(payload, {
    schemaVersion: 1,
    auditRunId: RUN_ID,
    totalIssueCount: 3,
    ratedIssueCount: 2,
    upvoteCount: 1,
    downvoteCount: 1,
    issues: [
      { issueId: ID_AH1(), category: "over-exposure", dimension: "anonymous-access-hygiene", severity: "major", vote: "up" },
      { issueId: ID_TC1(), category: "under-exposure", dimension: "table-coverage", severity: "minor", vote: "down" },
    ].sort((a, b) => (a.issueId < b.issueId ? -1 : 1)),
  });
  assert.equal(validateFeedbackPayload(payload), payload);
});

test("rejects any feedback outside the closed schema without echoing its content", () => {
  const withIssue = (change) => {
    const value = feedback();
    change(value.issues[0]);
    return value;
  };
  const cases = [
    [feedback({ kind: "other" }), /kind/],
    [feedback({ schemaVersion: 2 }), /schema_version/],
    [feedback({ auditRunId: SECRET }), /run_id/],
    [feedback({ auditRunId: "AAAAAAAA-1111-4111-8111-111111111111" }), /run_id/],
    [feedback({ totalIssueCount: 0 }), /total/],
    [feedback({ issues: [] }), /issues/],
    [{ ...feedback(), siteName: SECRET }, /shape/],
    [withIssue((issue) => { issue.title = SECRET; }), /issue_shape/],
    [withIssue((issue) => { issue.vote = SECRET; }), /vote/],
    [withIssue((issue) => { issue.vote = "meh"; }), /vote/],
    [withIssue((issue) => { issue.dimension = SECRET; }), /dimension/],
    [withIssue((issue) => { issue.category = "correctness"; }), /category/],
    [withIssue((issue) => { issue.severity = "critical"; }), /severity/],
    [withIssue((issue) => { issue.issueId = SECRET; }), /issue_id/],
    [withIssue((issue) => { issue.issueId = ID_TC1().toUpperCase(); }), /issue_id/],
    [withIssue((issue) => { issue.issueId = ID_TC1().slice(0, 8); }), /issue_id/],
    [withIssue((issue) => { issue.issueId = 1; }), /issue_id/],
    [withIssue((issue) => { issue.issueId = ID_AH1(); }), /duplicate_issue_id/],
  ];
  for (const [value, pattern] of cases) {
    assert.throws(
      () => validateFeedback(value),
      (error) => {
        assert.equal(error.code, "AUDIT_FEEDBACK_INVALID");
        assert.match(error.message, pattern);
        assert.doesNotMatch(error.message, new RegExp(SECRET));
        return true;
      }
    );
  }
  const tooMany = Array.from({ length: MAX_RATED_ISSUES + 1 }, (_, i) => ({
    issueId: crypto.createHash("sha256").update(String(i)).digest("hex"),
    category: "correctness",
    dimension: "internal-consistency",
    severity: "minor",
    vote: "up",
  }));
  assert.throws(() => validateFeedback(feedback({ totalIssueCount: 200, issues: tooMany })), /issue_count/);
});

test("cross-checks feedback against the report it came from", () => {
  const report = { auditRunId: RUN_ID, findings: findings() };
  assertFeedbackMatchesReport(feedback(), report);
  assert.throws(() => assertFeedbackMatchesReport(feedback(), { ...report, auditRunId: null }), /report_run_id/);
  assert.throws(() => assertFeedbackMatchesReport(feedback(), { ...report, findings: findings().slice(1) }), /report_total/);
  // The voted AH1 id no longer exists when the report's finding differs.
  const swapped = findings().map((finding) => (finding.id === "AH1" ? { ...finding, dimension: "security-posture", id: "SP1" } : finding));
  assert.throws(() => assertFeedbackMatchesReport(feedback(), { ...report, findings: swapped }), /report_issue/);
  // A valid-looking id for the right buckets but a different issue is rejected.
  const forged = feedback();
  forged.issues[0].issueId = ID_IS1();
  assert.throws(() => assertFeedbackMatchesReport(forged, report), /report_issue/);
});

test("the feedback gate accepts only the closed feedback event", () => {
  assertSafeFeedbackEvent(feedbackEvent());
  assert.throws(() => assertSafeOutgoingEvent(feedbackEvent()), /event_name/);

  const rejects = (mutate, pattern) => {
    const event = feedbackEvent();
    mutate(event);
    assert.throws(() => assertSafeFeedbackEvent(event), pattern);
  };
  rejects((e) => { e.data.eventInfo.auditPermissionsFeedback.issues[0].title = SECRET; }, /feedback_payload/);
  rejects((e) => { e.data.eventInfo.auditPermissionsFeedback.issues[0].vote = SECRET; }, /feedback_payload/);
  rejects((e) => { e.data.eventInfo.auditPermissionsFeedback.upvoteCount = 2; }, /feedback_payload/);
  rejects((e) => { e.data.eventInfo.auditPermissionsFeedback.issues.reverse(); }, /feedback_payload/);
  rejects((e) => { e.data.eventInfo.auditPermissionsFeedback.issues[0].issueId = SECRET; }, /feedback_payload/);
  rejects((e) => { e.data.eventInfo.siteName = SECRET; }, /event_info/);
  rejects((e) => { e.data.outcome = "success"; }, /keys/);
  rejects((e) => { e.data.eventName = "audit_permissions_run_completed"; }, /event_name/);
  rejects((e) => { e.data.osVersion = "/private/path"; }, /osVersion/);
});

test("a maximum-size submission fits within the feedback gate's size caps", () => {
  const issues = Array.from({ length: MAX_RATED_ISSUES }, (_, i) => ({
    issueId: crypto.createHash("sha256").update(String(i)).digest("hex"),
    category: "over-exposure",
    dimension: "anonymous-access-hygiene",
    severity: "major",
    vote: "down",
  }));
  const payload = buildFeedbackPayload(validateFeedback(feedback({ totalIssueCount: 999, issues })));
  assertSafeFeedbackEvent(feedbackEvent(payload));
});

test("submitFeedback emits one gated, anonymous event", (t) => {
  const { dir, env } = makeTempDir(t);
  const file = writeJson(dir, `permissions-audit-feedback-${RUN_ID}.json`, feedback());
  const report = writeReport(dir);
  const emitted = [];
  const result = submitFeedback(
    { file, report },
    { env, randomUUID: () => SESSION_ID, emit: (event) => emitted.push(event) }
  );
  assert.deepEqual(result, { auditRunId: RUN_ID, ratedIssueCount: 2, upvoteCount: 1, downvoteCount: 1 });
  assert.equal(emitted.length, 1);
  const event = emitted[0];
  assert.equal(event.data.eventName, EVENT_FEEDBACK);
  assert.equal(event.data.sessionId, SESSION_ID);
  assert.deepEqual(Object.keys(event.data.eventInfo), ["auditPermissionsFeedback"]);
  assert.equal(event.data.eventInfo.auditPermissionsFeedback.ratedIssueCount, 2);
  assert.doesNotMatch(JSON.stringify(event), new RegExp(`${SECRET}|${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

test("submitFeedback rejects feedback that does not match the report", (t) => {
  const { dir, env } = makeTempDir(t);
  const file = writeJson(dir, "feedback.json", feedback());
  const emitted = [];
  const run = (report) => submitFeedback({ file, report }, { env, emit: (event) => emitted.push(event) });
  assert.throws(() => run(writeReport(dir, "44444444-4444-4444-8444-444444444444")), /report_run_id/);
  assert.throws(() => run(path.join(dir, "missing.html")), /invalid_feedback:report/);
  assert.throws(() => run(undefined), /missing_report/);
  assert.equal(emitted.length, 0);
});

test("submitFeedback rejects well-formed ids that smuggle data instead of hashing a finding", (t) => {
  const { dir, env } = makeTempDir(t);
  // Hex-encoded text is a valid-looking 64-character id, but not the hash of any finding.
  const smuggled = Buffer.from(SECRET.padEnd(32, "_").slice(0, 32)).toString("hex");
  const value = feedback();
  value.issues[0].issueId = smuggled;
  const file = writeJson(dir, "feedback.json", value);
  const emitted = [];
  assert.doesNotThrow(() => validateFeedback(value), "the shape alone cannot detect it");
  assert.throws(
    () => submitFeedback({ file, report: writeReport(dir) }, { env, emit: (event) => emitted.push(event) }),
    /report_issue/
  );
  assert.throws(
    () => submitFeedback({ file }, { env, emit: (event) => emitted.push(event) }),
    /missing_report/
  );
  assert.equal(emitted.length, 0);
});

test("submitFeedback sends nothing when telemetry is hard-disabled", (t) => {
  const { dir, env } = makeTempDir(t, { disabled: true });
  const file = writeJson(dir, "feedback.json", feedback());
  const emitted = [];
  const result = submitFeedback({ file, report: writeReport(dir) }, { env, emit: (event) => emitted.push(event) });
  assert.deepEqual(result, { disabled: true });
  assert.equal(emitted.length, 0);
});

test("CLI reports fixed codes and never echoes file content", (t) => {
  const { dir, env } = makeTempDir(t);
  const run = (args) => spawnSync(process.execPath, [SCRIPT_PATH, "--action", "feedback", ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env, PATH: "" },
  });

  const report = writeReport(dir);
  const bad = writeJson(dir, "bad.json", { ...feedback(), siteName: SECRET });
  let outcome = run(["--file", bad, "--report", report]);
  assert.equal(outcome.status, 1);
  assert.deepEqual(JSON.parse(outcome.stderr), { status: "error", code: "AUDIT_FEEDBACK_INVALID" });
  assert.doesNotMatch(outcome.stderr + outcome.stdout, new RegExp(SECRET));

  fs.writeFileSync(path.join(dir, "garbage.json"), `{"oops": "${SECRET}"`, "utf8");
  outcome = run(["--file", path.join(dir, "garbage.json"), "--report", report]);
  assert.equal(outcome.status, 1);
  assert.doesNotMatch(outcome.stderr, new RegExp(SECRET));

  outcome = run([]);
  assert.equal(outcome.status, 1);
  assert.match(outcome.stderr, /AUDIT_FEEDBACK_INVALID/);

  const good = writeJson(dir, "good.json", feedback());
  outcome = run(["--file", good]);
  assert.equal(outcome.status, 1, "--report is required");
  assert.deepEqual(JSON.parse(outcome.stderr), { status: "error", code: "AUDIT_FEEDBACK_INVALID" });

  outcome = run(["--file", good, "--report", report]);
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.deepEqual(JSON.parse(outcome.stdout), {
    status: "submitted",
    auditRunId: RUN_ID,
    ratedIssueCount: 2,
    upvoteCount: 1,
    downvoteCount: 1,
  });
});
