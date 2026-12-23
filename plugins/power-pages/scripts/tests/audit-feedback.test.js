"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const {
  CATEGORY_OF_DIMENSION,
  MAX_ANSWERED_ISSUES,
  issueHash,
  orderFindings,
  resolveFeedbackConfig,
  validateFeedbackConfig,
  validateFeedbackEvent,
} = require("../lib/audit-feedback");

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const REPORT_ID = "55555555-5555-4555-8555-555555555555";
const SECRET = "SITE_SECRET_contoso_staff";
const TEMPLATE_PATH = path.join(__dirname, "..", "..", "skills", "audit-permissions", "assets", "audit-report.html");
const IKEY = "0123456789abcdef0123456789abcdef-11111111-2222-4333-8444-555555555555-0001";
const CONFIG = {
  collectorUrl: "https://us-mobile.events.data.microsoft.com/OneCollector/1.0/",
  iKey: IKEY,
  eventStream: "PagesAIPluginEvent",
  pluginVersion: "3.1.2",
};

// FINDINGS_DATA order is deliberately mixed so the major-first order matters.
function findings() {
  return [
    { id: "IS1", severity: "minor", dimension: "internal-consistency", title: `Missing plan for ${SECRET}`, reasoning: SECRET, fix: SECRET },
    { id: "AH1", severity: "major", dimension: "anonymous-access-hygiene", title: `Public read of ${SECRET}`, table: SECRET,
      permission: SECRET, details: `/private/${SECRET}`, reasoning: SECRET, fix: SECRET, rootCause: "permissions", rootCauseReason: SECRET },
    { id: "TC1", severity: "minor", dimension: "table-coverage", title: "Unused permission", reasoning: "r", fix: "f" },
  ];
}

function issue(finding, useful, wantsFix) {
  return {
    issueId: issueHash(REPORT_ID, finding),
    category: CATEGORY_OF_DIMENSION[finding.dimension],
    dimension: finding.dimension,
    severity: finding.severity,
    useful,
    wantsFix,
  };
}

function validEvent() {
  const [is1, ah1, tc1] = findings();
  const issues = [issue(ah1, "yes", true), issue(is1, "no", false), issue(tc1, null, true)]
    .sort((a, b) => (a.issueId < b.issueId ? -1 : 1));
  return {
    ver: "4.0",
    name: "PagesAIPluginEvent",
    time: "2026-12-09T12:28:51.893Z",
    iKey: "o:0123456789abcdef0123456789abcdef",
    data: {
      eventName: "audit_permissions_feedback_submitted",
      eventType: "Trace",
      severity: "Info",
      pluginName: "power-pages",
      pluginVersion: "3.1.2",
      sessionId: "22222222-2222-4222-8222-222222222222",
      correlationId: "33333333-3333-4333-8333-333333333333",
      skillName: "audit-permissions",
      eventInfo: { auditPermissionsFeedback: {
        schemaVersion: 2, auditRunId: RUN_ID, totalIssueCount: 3, answeredIssueCount: 3,
        usefulYesCount: 1, usefulNoCount: 1, wantsFixCount: 2, issues,
      } },
    },
  };
}

// Every way a site value or an unexpected shape could reach the event.
function rejectionCases() {
  const cases = [];
  const add = (label, mutate) => { const e = validEvent(); mutate(e); cases.push([label, e]); };
  const p = (e) => e.data.eventInfo.auditPermissionsFeedback;
  add("extra envelope key", (e) => { e.siteName = SECRET; });
  add("extra data key", (e) => { e.data.siteName = SECRET; });
  add("extra eventInfo key", (e) => { e.data.eventInfo.site = SECRET; });
  add("extra payload key", (e) => { p(e).siteName = SECRET; });
  add("extra issue key", (e) => { p(e).issues[0].title = SECRET; });
  add("text as issue id", (e) => { p(e).issues[0].issueId = SECRET; });
  add("short issue id", (e) => { p(e).issues[0].issueId = p(e).issues[0].issueId.slice(0, 8); });
  add("uppercase issue id", (e) => { p(e).issues[0].issueId = p(e).issues[0].issueId.toUpperCase(); });
  add("text as useful answer", (e) => { p(e).issues[0].useful = SECRET; });
  add("boolean as useful answer", (e) => { p(e).issues[0].useful = true; });
  add("text as wantsFix", (e) => { p(e).issues[0].wantsFix = SECRET; });
  add("string as wantsFix", (e) => { p(e).issues[0].wantsFix = "true"; });
  add("unanswered issue", (e) => { const i = p(e).issues.find((x) => x.useful === "no"); i.useful = null; p(e).usefulNoCount = 0; });
  add("old vote field", (e) => { p(e).issues[0].vote = "up"; });
  add("schema version 1", (e) => { p(e).schemaVersion = 1; });
  add("text as dimension", (e) => { p(e).issues[0].dimension = SECRET; });
  add("array dimension", (e) => { const i = p(e).issues[0]; i.dimension = [i.dimension]; });
  add("wrong category for dimension", (e) => { const i = p(e).issues[0]; i.category = i.category === "correctness" ? "over-exposure" : "correctness"; });
  add("unknown severity", (e) => { p(e).issues[0].severity = "critical"; });
  add("unsorted issues", (e) => { p(e).issues.reverse(); });
  add("duplicate issue", (e) => { p(e).issues[1] = { ...p(e).issues[0] }; });
  add("wrong useful count", (e) => { p(e).usefulYesCount = 2; });
  add("wrong fix count", (e) => { p(e).wantsFixCount = 3; });
  add("text as run id", (e) => { p(e).auditRunId = SECRET; });
  add("non-v4 run id", (e) => { p(e).auditRunId = "AAAAAAAA-1111-4111-8111-111111111111"; });
  add("too few total issues", (e) => { p(e).totalIssueCount = 2; });
  add("issues not a list", (e) => { p(e).issues = {}; });
  add("empty issues with non-zero counts", (e) => { p(e).issues = []; });
  add("text as event name", (e) => { e.data.eventName = SECRET; });
  add("text as plugin version", (e) => { e.data.pluginVersion = `/private/${SECRET}`; });
  add("text as session id", (e) => { e.data.sessionId = SECRET; });
  add("other skill", (e) => { e.data.skillName = "create-site"; });
  add("text as stream name", (e) => { e.name = `${SECRET} x`; });
  add("full key in envelope", (e) => { e.iKey = IKEY; });
  add("non-ISO time", (e) => { e.time = "yesterday"; });
  add("serialized eventInfo", (e) => { e.data.eventInfo = JSON.stringify(e.data.eventInfo); });
  add("too many issues", (e) => {
    const issues = Array.from({ length: MAX_ANSWERED_ISSUES + 1 }, (_, i) => ({
      issueId: crypto.createHash("sha256").update(String(i)).digest("hex"),
      category: "correctness", dimension: "internal-consistency", severity: "minor", useful: "yes", wantsFix: true,
    })).sort((a, b) => (a.issueId < b.issueId ? -1 : 1));
    Object.assign(p(e), { totalIssueCount: 200, issues, answeredIssueCount: issues.length,
      usefulYesCount: issues.length, usefulNoCount: 0, wantsFixCount: issues.length });
  });
  return cases;
}

// Loads named BEGIN/END blocks of the report template into one VM context.
function templateBlocks(...names) {
  const html = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const context = vm.createContext({ TextEncoder });
  for (const name of names) {
    // Windows checkouts can end `// BEGIN issue-hash` with CRLF instead of LF.
    const block = html.match(new RegExp(`// BEGIN ${name}\\r?\\n([\\s\\S]*?)// END ${name}`));
    assert.ok(block, `template has a ${name} block`);
    vm.runInContext(block[1], context);
  }
  return { html, context };
}

test("orders issues major first, keeping FINDINGS_DATA order within each severity", () => {
  assert.deepEqual(orderFindings(findings()).map((finding) => finding.id), ["AH1", "IS1", "TC1"]);
});

test("issue ids are deterministic SHA-256 hashes of the report id and non-identifying values", () => {
  const finding = findings()[1];
  const expected = crypto
    .createHash("sha256")
    .update(`power-pages-audit-permissions-issue/v2\n${REPORT_ID}\nAH1\nanonymous-access-hygiene\nmajor`)
    .digest("hex");
  assert.equal(issueHash(REPORT_ID, finding), expected);
  assert.equal(issueHash(REPORT_ID, { ...finding, title: "changed", table: "other" }), expected, "content is not hashed");
  assert.notEqual(issueHash("44444444-4444-4444-8444-444444444444", finding), expected, "ids are scoped to a report");
  assert.throws(() => issueHash(null, finding), /REPORT_ID/, "a report id is required");
  assert.throws(() => issueHash(SECRET, finding), /REPORT_ID/);
});

test("the report's SHA-256 matches Node crypto, including padding edges and Unicode", () => {
  const { context } = templateBlocks("issue-hash");
  const inputs = ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(1000), "héllo ✓ 日本 🚀"];
  for (const input of inputs) {
    assert.equal(context.sha256Hex(input), crypto.createHash("sha256").update(input, "utf8").digest("hex"));
  }
  for (const finding of findings()) {
    assert.equal(context.issueHash(REPORT_ID, finding), issueHash(REPORT_ID, finding));
  }
});

test("the Node event schema accepts a valid event and rejects everything else", () => {
  assert.doesNotThrow(() => validateFeedbackEvent(validEvent()));
  for (const [label, event] of rejectionCases()) {
    assert.throws(
      () => validateFeedbackEvent(event),
      (error) => error.code === "AUDIT_FEEDBACK_INVALID" && !error.message.includes(SECRET),
      label
    );
  }
});

test("the report's in-page validator matches the Node schema case for case", () => {
  const { context } = templateBlocks("feedback-validator");
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(FEEDBACK_CATEGORY_OF)", context)), { ...CATEGORY_OF_DIMENSION });
  // Parse inside the VM so the event's objects belong to the page's realm, as in a browser.
  const run = (event) => {
    try {
      vm.runInContext("validateFeedbackEvent(JSON.parse(__e))", Object.assign(context, { __e: JSON.stringify(event) }));
      return "ok";
    } catch (e) {
      return e.message.includes(SECRET) ? "leak" : "rejected";
    }
  };
  assert.equal(run(validEvent()), "ok");
  for (const [label, event] of rejectionCases()) {
    assert.equal(run(event), "rejected", label);
  }
});

// Runs the report's own answer/event code (everything from the issue-hash
// block up to rendering) in a VM, without a DOM.
function reportLogic(feedbackConfig, auditRunId = RUN_ID, reportFindings = findings()) {
  const html = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const script = html.match(/\/\/ BEGIN issue-hash\r?\n[\s\S]*?(?=\/\/ Render findings)/)[0];
  const context = vm.createContext({
    TextEncoder,
    FINDINGS: reportFindings,
    AUDIT_RUN_ID: auditRunId,
    REPORT_ID,
    FEEDBACK_CONFIG: feedbackConfig,
    window: { crypto: { randomUUID: () => crypto.randomUUID() } },
  });
  vm.runInContext(script, context);
  return context;
}

test("the event the report builds carries only answers and passes both validators", () => {
  const context = reportLogic(CONFIG);
  const [is1, ah1, tc1] = findings();
  const event = vm.runInContext(
    `setAnswer(${JSON.stringify(issueHash(REPORT_ID, ah1))}, { useful: "yes", fix: true });
     setAnswer(${JSON.stringify(issueHash(REPORT_ID, is1))}, { useful: "no", fix: false });
     setAnswer(${JSON.stringify(issueHash(REPORT_ID, tc1))}, { useful: null, fix: true });
     JSON.stringify(validateFeedbackEvent(buildFeedbackEvent()))`,
    context
  );
  const plain = JSON.parse(event);
  assert.doesNotThrow(() => validateFeedbackEvent(plain));
  assert.doesNotMatch(JSON.stringify(plain), new RegExp(`${SECRET}|private|Public read|Unused permission|${IKEY}`));
  const payload = plain.data.eventInfo.auditPermissionsFeedback;
  assert.equal(payload.schemaVersion, 2);
  assert.deepEqual(
    [payload.answeredIssueCount, payload.usefulYesCount, payload.usefulNoCount, payload.wantsFixCount],
    [3, 1, 1, 2]
  );
  assert.equal(plain.iKey, "o:0123456789abcdef0123456789abcdef");
});

test("the fix request lists selected issues in report order with short ids", () => {
  const context = reportLogic(null, null);
  assert.equal(vm.runInContext("FEEDBACK_ENABLED", context), false, "no telemetry without a config");
  assert.equal(vm.runInContext("FIX_ENABLED", context), true, "fixing works without telemetry");
  const [is1, ah1, tc1] = findings();
  const text = vm.runInContext(
    `setAnswer(${JSON.stringify(issueHash(REPORT_ID, tc1))}, { useful: null, fix: true });
     setAnswer(${JSON.stringify(issueHash(REPORT_ID, ah1))}, { useful: null, fix: true });
     setAnswer(${JSON.stringify(issueHash(REPORT_ID, is1))}, { useful: null, fix: false });
     fixRequestText()`,
    context
  );
  assert.equal(text, `Fix selected issues: #${issueHash(REPORT_ID, ah1).slice(0, 8)}, #${issueHash(REPORT_ID, tc1).slice(0, 8)}`);
  assert.doesNotMatch(text, new RegExp(SECRET));
});

test("resolveFeedbackConfig follows the plugin's telemetry switches", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-feedback-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ikeyPath = path.join(dir, "ikey.json");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir);
  const writeIkey = (overrides = {}) => fs.writeFileSync(ikeyPath, JSON.stringify({
    event_stream_name: "PagesAIPluginEvent", disabled: false, default_region: "us",
    regions: { us: { instrumentation_key: IKEY, collector_url: CONFIG.collectorUrl } }, ...overrides,
  }));
  const env = (extra = {}) => ({ POWER_PLATFORM_SKILLS_IKEY_JSON: ikeyPath, POWER_PLATFORM_SKILLS_CONFIG_DIR: configDir, ...extra });

  writeIkey();
  const config = resolveFeedbackConfig({ env: env() });
  assert.deepEqual({ ...config, pluginVersion: "x" }, { ...CONFIG, pluginVersion: "x" });
  assert.equal(resolveFeedbackConfig({ env: env({ POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT: "true" }) }), null);
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ telemetry: { "power-pages": "off" } }));
  assert.equal(resolveFeedbackConfig({ env: env() }), null, "config.json opt-out");
  fs.rmSync(path.join(configDir, "config.json"));
  writeIkey({ disabled: true });
  assert.equal(resolveFeedbackConfig({ env: env() }), null, "kill switch");
  writeIkey({ regions: { us: { instrumentation_key: "", collector_url: CONFIG.collectorUrl } } });
  assert.equal(resolveFeedbackConfig({ env: env() }), null, "unprovisioned");
  writeIkey({ regions: { us: { instrumentation_key: IKEY, collector_url: "http://evil.example/collect" } } });
  assert.equal(resolveFeedbackConfig({ env: env() }), null, "non-Microsoft collector");
  fs.writeFileSync(ikeyPath, "{not json");
  assert.equal(resolveFeedbackConfig({ env: env() }), null, "unreadable config");
});

test("validateFeedbackConfig accepts only Microsoft https collector settings", () => {
  assert.equal(validateFeedbackConfig(null), null);
  assert.deepEqual(validateFeedbackConfig(CONFIG), CONFIG);
  const bad = [
    { ...CONFIG, extra: 1 },
    { ...CONFIG, collectorUrl: "http://us-mobile.events.data.microsoft.com/OneCollector/1.0/" },
    { ...CONFIG, collectorUrl: "https://evil.example/OneCollector/1.0/" },
    { ...CONFIG, collectorUrl: "https://microsoft.com.evil.example/" },
    { ...CONFIG, iKey: SECRET },
    { ...CONFIG, eventStream: "a b" },
    { ...CONFIG, pluginVersion: "../../x" },
  ];
  for (const config of bad) assert.throws(() => validateFeedbackConfig(config));
});

test("resolve-fix-selection maps a pasted fix request back to findings", (t) => {
  const { resolveFixSelection } = require("../../skills/audit-permissions/scripts/resolve-fix-selection");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-selection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reportPath = path.join(dir, "permissions-audit.html");
  const scorecard = {
    categories: [
      { name: "Over-Exposure (Security)", score: 4.21 },
      { name: "Under-Exposure (Usability & Coverage)", score: 4.8 },
      { name: "Correctness (Validity & Alignment)", score: 4.8 },
    ],
    verdictReason: "Needs revision due to major issues such as public read access.",
    reportPaths: [],
  };
  fs.writeFileSync(reportPath,
    '<!doctype html><html><body><div id="summaryBox">Public data. Needs revision.</div><script>\n' +
    `const FINDINGS = ${JSON.stringify(findings())};\n` +
    "const INVENTORY = [];\n" +
    `const SCORECARD = ${JSON.stringify(scorecard)};\n` +
    `const AUDIT_RUN_ID = ${JSON.stringify(RUN_ID)};\n` +
    `const REPORT_ID = ${JSON.stringify(REPORT_ID)};\n` +
    "const FEEDBACK_CONFIG = null;\n" +
    "</script></body></html>");
  const [, ah1, tc1] = findings();
  const ahShort = issueHash(REPORT_ID, ah1).slice(0, 8);
  const tcFull = issueHash(REPORT_ID, tc1);
  const result = resolveFixSelection(reportPath, `Fix selected issues: #${ahShort}, #${tcFull}, #${ahShort}, #deadbeef`);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.selected.map((s) => s.id), ["AH1", "TC1"]);
  assert.deepEqual(result.unknown, ["deadbeef"]);
  assert.equal(result.selected[0].table, SECRET, "the local resolver returns full finding details for the agent");
  assert.equal(resolveFixSelection(reportPath, `fix selected issues: #${ahShort.toUpperCase()}`).selected[0].id, "AH1");
});

test("extractFixSelection keeps only the fix line and normalizes it", () => {
  const { extractFixSelection } = require("../../skills/audit-permissions/scripts/resolve-fix-selection");
  const clipboard = `password=${SECRET}\nFix selected issues: #51DDDC96,  89158378 , #ab12cd34ef\nmore ${SECRET}`;
  assert.equal(extractFixSelection(clipboard), "Fix selected issues: #51dddc96, #89158378, #ab12cd34ef");
  assert.equal(extractFixSelection(`just ${SECRET} and #51dddc96`), null, "ids outside the fix line are ignored");
  assert.equal(extractFixSelection(""), null);
  assert.equal(extractFixSelection(null), null);
});

test("resolve-fix-selection CLI resolves a pasted message and never reads the clipboard", (t) => {
  const { spawnSync } = require("node:child_process");
  const script = path.join(__dirname, "..", "..", "skills", "audit-permissions", "scripts", "resolve-fix-selection.js");
  assert.doesNotMatch(fs.readFileSync(script, "utf8"), /\b(?:pbpaste|Get-Clipboard|xclip|xsel|wl-paste|child_process|clipboardy|readText)\b/i,
    "the resolver must not read the clipboard or spawn processes");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-paste-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reportPath = path.join(dir, "permissions-audit.html");
  fs.writeFileSync(reportPath,
    '<!doctype html><html><body><div id="summaryBox">Public data. Needs revision.</div><script>\n' +
    `const FINDINGS = ${JSON.stringify(findings())};\n` +
    "const INVENTORY = [];\n" +
    `const SCORECARD = ${JSON.stringify({
      categories: [
        { name: "Over-Exposure (Security)", score: 4.21 },
        { name: "Under-Exposure (Usability & Coverage)", score: 4.8 },
        { name: "Correctness (Validity & Alignment)", score: 4.8 },
      ],
      verdictReason: "Needs revision due to major issues such as public read access.",
      reportPaths: [],
    })};\n` +
    `const AUDIT_RUN_ID = ${JSON.stringify(RUN_ID)};\n` +
    `const REPORT_ID = ${JSON.stringify(REPORT_ID)};\n` +
    "const FEEDBACK_CONFIG = null;\n" +
    "</script></body></html>");
  let n = 0;
  const run = (selection) => {
    const file = path.join(dir, `selection-${n++}.txt`);
    fs.writeFileSync(file, selection, "utf8");
    return spawnSync(process.execPath, [script, "--report", reportPath, "--selection-file", file], { encoding: "utf8" });
  };
  const ah = issueHash(REPORT_ID, findings()[1]).slice(0, 8);
  // A pasted message with surrounding text: only the fix line is used.
  let outcome = run(`here you go deadbeef00\nFix selected issues: #${ah}\nthanks`);
  assert.equal(outcome.status, 0, outcome.stderr);
  const result = JSON.parse(outcome.stdout);
  assert.deepEqual(result.selected.map((s) => s.id), ["AH1"]);
  assert.deepEqual(result.unknown, [], "hex outside the fix line is ignored");

  outcome = run("Fix selected issues: #deadbeef");
  assert.equal(outcome.status, 1);
  assert.equal(JSON.parse(outcome.stderr).code, "NO_MATCHING_ISSUES", "a selection from another report does not match");

  outcome = spawnSync(process.execPath, [script, "--report", reportPath, "--from-clipboard"], { encoding: "utf8" });
  assert.equal(outcome.status, 1, "--from-clipboard is not supported");
  assert.match(outcome.stderr, /Usage/);
});

test("fix selections never resolve against a different report, even without a run id", (t) => {
  const { resolveFixSelection } = require("../../skills/audit-permissions/scripts/resolve-fix-selection");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-collision-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scorecard = {
    categories: [
      { name: "Over-Exposure (Security)", score: 4.21 },
      { name: "Under-Exposure (Usability & Coverage)", score: 5 },
      { name: "Correctness (Validity & Alignment)", score: 5 },
    ],
    verdictReason: "Needs revision due to major issues such as public read access.",
    reportPaths: [],
  };
  // Same canonical finding (AH1, major, anonymous-access-hygiene) on different tables, no run id.
  const write = (name, reportId, table) => {
    const file = path.join(dir, name);
    const finding = { id: "AH1", severity: "major", dimension: "anonymous-access-hygiene", title: `Public read of ${table}`,
      table, reasoning: "r", fix: "f", rootCause: "permissions", rootCauseReason: "x" };
    fs.writeFileSync(file,
      '<!doctype html><html><body><div id="summaryBox">Public data. Needs revision.</div><script>\n' +
      `const FINDINGS = ${JSON.stringify([finding])};\n` +
      "const INVENTORY = [];\n" +
      `const SCORECARD = ${JSON.stringify(scorecard)};\n` +
      "const AUDIT_RUN_ID = null;\n" +
      `const REPORT_ID = ${JSON.stringify(reportId)};\n` +
      "const FEEDBACK_CONFIG = null;\n" +
      "</script></body></html>");
    return { file, finding };
  };
  const older = write("older.html", "66666666-6666-4666-8666-666666666666", "contoso_staff");
  const newer = write("newer.html", "77777777-7777-4777-8777-777777777777", "contoso_invoice");
  const olderId = issueHash("66666666-6666-4666-8666-666666666666", older.finding).slice(0, 8);
  assert.notEqual(olderId, issueHash("77777777-7777-4777-8777-777777777777", newer.finding).slice(0, 8));
  const selection = `Fix selected issues: #${olderId}`;
  assert.deepEqual(resolveFixSelection(older.file, selection).selected.map((s) => s.table), ["contoso_staff"]);
  const againstNewer = resolveFixSelection(newer.file, selection);
  assert.equal(againstNewer.selected.length, 0, "an old selection is rejected by a newer report");
  assert.deepEqual(againstNewer.unknown, [olderId]);
});

test("resolve-fix-selection accepts full issue titles copied from the report, never partial ones", (t) => {
  const { scoreFromIssues } = require("../lib/audit-report-validation");
  const { resolveFixSelection } = require("../../skills/audit-permissions/scripts/resolve-fix-selection");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-titles-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const minor = (id, dimension, title) => ({ id, severity: "minor", dimension, title, reasoning: "r", fix: "f" });
  const reportFindings = [
    { id: "SP1", severity: "major", dimension: "security-posture", title: "Customers can read internal agent notes on their tickets",
      table: "csp_casecomment", reasoning: "r", fix: "f", rootCause: "mixed", rootCauseReason: "x" },
    minor("PC1", "privilege-calibration", "Unused permission"),
    minor("PC2", "privilege-calibration", "Unused permission on the staff table"),
    minor("IS1", "internal-consistency", "Feedback deadbeef faced config drift"),
    minor("IS2", "internal-consistency", "Duplicate title here"),
    minor("IS3", "internal-consistency", "Duplicate title here"),
    minor("IS4", "internal-consistency", "No plan"),
  ];
  const reportPath = path.join(dir, "permissions-audit.html");
  fs.writeFileSync(reportPath,
    '<!doctype html><html><body><div id="summaryBox">Agent notes are exposed. Needs revision.</div><script>\n' +
    `const FINDINGS = ${JSON.stringify(reportFindings)};\n` +
    "const INVENTORY = [];\n" +
    `const SCORECARD = ${JSON.stringify({
      categories: [
        { name: "Over-Exposure (Security)", score: scoreFromIssues(1, 2) },
        { name: "Under-Exposure (Usability & Coverage)", score: 5 },
        { name: "Correctness (Validity & Alignment)", score: scoreFromIssues(0, 4) },
      ],
      verdictReason: "Needs revision due to major issues such as customers reading internal agent notes.",
      reportPaths: [],
    })};\n` +
    `const AUDIT_RUN_ID = ${JSON.stringify(RUN_ID)};\n` +
    `const REPORT_ID = ${JSON.stringify(REPORT_ID)};\n` +
    "const FEEDBACK_CONFIG = null;\n" +
    "</script></body></html>");
  const resolve = (text) => resolveFixSelection(reportPath, text);
  const ids = (r) => r.selected.map((s) => s.id);

  let r = resolve("Please fix:  CUSTOMERS can read   internal agent notes on their tickets.");
  assert.deepEqual(ids(r), ["SP1"]);
  assert.equal(r.selected[0].matchedBy, "title");
  assert.equal(r.status, "ok");

  r = resolve("Unused permission on the staff table\nCustomers can read internal agent notes on their tickets");
  assert.deepEqual(ids(r), ["SP1", "PC2"], "multiple titles, in report order; the longer title wins over the shorter one inside it");

  r = resolve("Unused permission");
  assert.deepEqual(ids(r), ["PC1"]);

  r = resolve("fix the internal notes problem and the agent notes one");
  assert.deepEqual(ids(r), [], "descriptions in the user's own words do not match");
  r = resolve("Customers can read internal agent notes");
  assert.deepEqual(ids(r), [], "partial titles do not match");

  r = resolve("Feedback deadbeef faced config drift");
  assert.deepEqual(ids(r), ["IS1"]);
  assert.deepEqual(r.unknown, [], "hex-looking words inside a title are not treated as ids");

  r = resolve("No plan");
  assert.deepEqual(ids(r), ["IS4"], "a short title matches as a whole line");
  r = resolve("Please fix these:\n- No plan.\n2) Unused permission");
  assert.deepEqual(ids(r), ["PC1", "IS4"], "bullets, numbering, and trailing punctuation are allowed around a whole-line title");
  r = resolve("we have no plan yet");
  assert.deepEqual(ids(r), [], "a short title inside prose does not match");

  r = resolve("Duplicate title here");
  assert.deepEqual(ids(r), []);
  assert.deepEqual(r.ambiguous, ["Duplicate title here"]);

  const sp1 = issueHash(REPORT_ID, reportFindings[0]).slice(0, 8);
  r = resolve(`#${sp1} and also Unused permission`);
  assert.deepEqual(r.selected.map((s) => [s.id, s.matchedBy]), [["SP1", "id"], ["PC1", "title"]]);
});

test("an empty replacement event is valid in both validators", () => {
  const event = validEvent();
  Object.assign(event.data.eventInfo.auditPermissionsFeedback, {
    issues: [], answeredIssueCount: 0, usefulYesCount: 0, usefulNoCount: 0, wantsFixCount: 0,
  });
  assert.doesNotThrow(() => validateFeedbackEvent(event));
  const { context } = templateBlocks("feedback-validator");
  assert.doesNotThrow(() => vm.runInContext("validateFeedbackEvent(JSON.parse(__e))", Object.assign(context, { __e: JSON.stringify(event) })));
});

test("clearing every answer after a submission sends an empty replacement; untouched reports never send", () => {
  const context = reportLogic(CONFIG);
  const state = () => JSON.parse(vm.runInContext("JSON.stringify(answersState())", context));
  const ah1 = JSON.stringify(issueHash(REPORT_ID, findings()[1]));
  assert.equal(state().unsent, false, "nothing to send before any answer");
  vm.runInContext(`setAnswer(${ah1}, { useful: "yes", fix: false })`, context);
  assert.equal(state().unsent, true);
  vm.runInContext("sentSignature = answersSignature()", context);
  assert.deepEqual([state().unsent, state().sent], [false, true], "already sent");
  vm.runInContext(`setAnswer(${ah1}, { useful: null, fix: false })`, context);
  assert.equal(state().unsent, true, "cleared answers must replace the earlier event");
  const event = JSON.parse(vm.runInContext("JSON.stringify(validateFeedbackEvent(buildFeedbackEvent()))", context));
  assert.deepEqual(event.data.eventInfo.auditPermissionsFeedback.issues, []);
  assert.equal(event.data.eventInfo.auditPermissionsFeedback.answeredIssueCount, 0);
  vm.runInContext("sentSignature = answersSignature()", context);
  assert.equal(state().unsent, false, "the empty replacement is sent only once");
});

test("more than 100 answered issues skips telemetry but keeps the fix request", () => {
  const many = Array.from({ length: MAX_ANSWERED_ISSUES + 1 }, (_, i) =>
    ({ id: `IS${i + 1}`, severity: "minor", dimension: "internal-consistency", title: `Issue ${i + 1}`, reasoning: "r", fix: "f" }));
  const context = reportLogic(CONFIG, RUN_ID, many);
  vm.runInContext("ORDERED.forEach(f => setAnswer(ID_OF.get(f), { useful: 'yes', fix: true }))", context);
  const state = JSON.parse(vm.runInContext("JSON.stringify(answersState())", context));
  assert.deepEqual([state.tooMany, state.unsent], [true, false], "telemetry is skipped");
  const text = vm.runInContext("fixRequestText()", context);
  assert.match(text, /^Fix selected issues: #[0-9a-f]{8}(, #[0-9a-f]{8}){100}$/, "all 101 issues are still in the fix request");
});

test("--ids-only keeps report discovery from matching a title in the wrong report", (t) => {
  const { spawnSync } = require("node:child_process");
  const { resolveFixSelection } = require("../../skills/audit-permissions/scripts/resolve-fix-selection");
  const script = path.join(__dirname, "..", "..", "skills", "audit-permissions", "scripts", "resolve-fix-selection.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-ids-only-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { scoreFromIssues } = require("../lib/audit-report-validation");
  const write = (name, reportId, table) => {
    const finding = { id: "TC1", severity: "major", dimension: "table-coverage", title: "Missing read permission",
      table, reasoning: "r", fix: `Grant read on ${table}`, rootCause: "permissions", rootCauseReason: "x" };
    const file = path.join(dir, name);
    fs.writeFileSync(file,
      '<!doctype html><html><body><div id="summaryBox">Reads fail. Needs revision.</div><script>\n' +
      `const FINDINGS = ${JSON.stringify([finding])};\n` +
      "const INVENTORY = [];\n" +
      `const SCORECARD = ${JSON.stringify({
        categories: [
          { name: "Over-Exposure (Security)", score: 5 },
          { name: "Under-Exposure (Usability & Coverage)", score: scoreFromIssues(1, 0) },
          { name: "Correctness (Validity & Alignment)", score: 5 },
        ],
        verdictReason: "Needs revision due to major issues such as a missing read permission.",
        reportPaths: [],
      })};\n` +
      "const AUDIT_RUN_ID = null;\n" +
      `const REPORT_ID = ${JSON.stringify(reportId)};\n` +
      "const FEEDBACK_CONFIG = null;\n" +
      "</script></body></html>");
    return { file, finding, reportId };
  };
  const older = write("older.html", "88888888-8888-4888-8888-888888888888", "contoso_staff");
  const newer = write("newer.html", "99999999-9999-4999-8999-999999999999", "contoso_invoice");

  // Titles are not report-scoped: both reports resolve the same pasted title.
  assert.deepEqual(resolveFixSelection(older.file, "Missing read permission").selected.map((s) => s.table), ["contoso_staff"]);
  assert.deepEqual(resolveFixSelection(newer.file, "Missing read permission").selected.map((s) => s.table), ["contoso_invoice"]);

  // Discovery mode ignores titles, so the newest-first search cannot pick the wrong report by title.
  assert.deepEqual(resolveFixSelection(newer.file, "Missing read permission", { idsOnly: true }).selected, []);

  // Copied IDs still resolve, and only against their own report.
  const olderId = issueHash(older.reportId, older.finding).slice(0, 8);
  const message = `Fix selected issues: #${olderId}`;
  assert.deepEqual(resolveFixSelection(newer.file, message, { idsOnly: true }).unknown, [olderId]);
  assert.deepEqual(resolveFixSelection(older.file, message, { idsOnly: true }).selected.map((s) => s.table), ["contoso_staff"]);

  // CLI flag.
  let n = 0;
  const run = (file, text) => {
    const selectionFile = path.join(dir, `selection-${n++}.txt`);
    fs.writeFileSync(selectionFile, text, "utf8");
    return spawnSync(process.execPath, [script, "--report", file, "--selection-file", selectionFile, "--ids-only"], { encoding: "utf8" });
  };
  let outcome = run(newer.file, "Missing read permission");
  assert.equal(outcome.status, 1);
  assert.equal(JSON.parse(outcome.stderr).code, "NO_MATCHING_ISSUES");
  outcome = run(older.file, message);
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.deepEqual(JSON.parse(outcome.stdout).selected.map((s) => s.table), ["contoso_staff"]);
});

test("every explicit Submit sends a fresh snapshot, so another tab's submission is never left as the latest", () => {
  const tabA = reportLogic(CONFIG);
  const tabB = reportLogic(CONFIG);
  const ah1 = JSON.stringify(issueHash(REPORT_ID, findings()[1]));
  const shouldSend = (tab) => vm.runInContext("shouldSendAnswers()", tab);
  const markSent = (tab) => vm.runInContext("sentSignature = answersSignature()", tab);

  assert.equal(shouldSend(tabA), false, "an untouched report sends nothing");
  vm.runInContext(`setAnswer(${ah1}, { useful: "yes", fix: false })`, tabA);
  assert.equal(shouldSend(tabA), true);
  markSent(tabA); // A submits Yes
  vm.runInContext(`setAnswer(${ah1}, { useful: "no", fix: false })`, tabB);
  markSent(tabB); // B submits No: the latest event is now No
  assert.equal(shouldSend(tabA), true, "A's next Submit resends Yes even though A's answers look unchanged");
  const event = JSON.parse(vm.runInContext("JSON.stringify(validateFeedbackEvent(buildFeedbackEvent()))", tabA));
  assert.deepEqual(event.data.eventInfo.auditPermissionsFeedback.issues.map((i) => i.useful), ["yes"]);

  vm.runInContext(`setAnswer(${ah1}, { useful: null, fix: false })`, tabA);
  assert.equal(shouldSend(tabA), true, "after a submission, clearing every answer sends an empty replacement");
  assert.equal(shouldSend(reportLogic(null)), false, "nothing is sent when telemetry is off");
});

test("Submit stays enabled for a previously submitted empty snapshot", () => {
  const tabA = reportLogic(CONFIG);
  const tabB = reportLogic(CONFIG);
  const ah1 = JSON.stringify(issueHash(REPORT_ID, findings()[1]));
  const enabled = (tab) => vm.runInContext("submitEnabled()", tab);
  const markSent = (tab) => vm.runInContext("sentSignature = answersSignature()", tab);

  assert.equal(enabled(tabA), false, "an untouched report has nothing to submit");
  vm.runInContext(`setAnswer(${ah1}, { useful: "yes", fix: false })`, tabA);
  markSent(tabA);
  vm.runInContext(`setAnswer(${ah1}, { useful: null, fix: false })`, tabA);
  markSent(tabA); // A submits an empty replacement
  vm.runInContext(`setAnswer(${ah1}, { useful: "no", fix: false })`, tabB);
  markSent(tabB); // B submits No: the latest event is now B's
  assert.equal(enabled(tabA), true, "A can resubmit its empty snapshot");
  assert.equal(vm.runInContext("shouldSendAnswers()", tabA), true, "button and send use the same rule");
  assert.equal(enabled(reportLogic(null)), false, "with telemetry off and no fix selected there is nothing to submit");
});

test("resolve-fix-selection reads pasted text from a file, so shell syntax is neither expanded nor run", (t) => {
  const { spawnSync } = require("node:child_process");
  const { scoreFromIssues } = require("../lib/audit-report-validation");
  const script = path.join(__dirname, "..", "..", "skills", "audit-permissions", "scripts", "resolve-fix-selection.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-fix-shell-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "PWNED");
  const titles = [
    "Missing $expand read permission",
    "Grant `whoami` style access to contacts",
    `Escalation reads $(touch ${marker}) everywhere`,
  ];
  const reportFindings = titles.map((title, i) => ({ id: `TC${i + 1}`, severity: "minor", dimension: "table-coverage", title, reasoning: "r", fix: "f" }));
  const reportPath = path.join(dir, "permissions-audit.html");
  fs.writeFileSync(reportPath,
    '<!doctype html><html><body><div id="summaryBox">Reads fail. Safe to go.</div><script>\n' +
    `const FINDINGS = ${JSON.stringify(reportFindings)};\n` +
    "const INVENTORY = [];\n" +
    `const SCORECARD = ${JSON.stringify({
      categories: [
        { name: "Over-Exposure (Security)", score: 5 },
        { name: "Under-Exposure (Usability & Coverage)", score: scoreFromIssues(0, 3) },
        { name: "Correctness (Validity & Alignment)", score: 5 },
      ],
      verdictReason: "Only minor issues, such as missing read permissions, are present.",
      reportPaths: [],
    })};\n` +
    "const AUDIT_RUN_ID = null;\n" +
    `const REPORT_ID = ${JSON.stringify(REPORT_ID)};\n` +
    "const FEEDBACK_CONFIG = null;\n" +
    "</script></body></html>");
  const selectionFile = path.join(dir, "selection.txt");
  fs.writeFileSync(selectionFile, titles.join("\n"), "utf8");
  const outcome = spawnSync(process.execPath, [script, "--report", reportPath, "--selection-file", selectionFile], { encoding: "utf8" });
  assert.equal(outcome.status, 0, outcome.stderr);
  assert.deepEqual(JSON.parse(outcome.stdout).selected.map((s) => s.id), ["TC1", "TC2", "TC3"], "titles with $, backticks, and $( ) match verbatim");
  assert.equal(fs.existsSync(marker), false, "nothing in the pasted text is executed");

  const inline = spawnSync(process.execPath, [script, "--report", reportPath, "--selection", titles[0]], { encoding: "utf8" });
  assert.equal(inline.status, 1, "inline --selection is not accepted");
  assert.match(inline.stderr, /--selection-file/);
  const missing = spawnSync(process.execPath, [script, "--report", reportPath, "--selection-file", path.join(dir, "nope.txt")], { encoding: "utf8" });
  assert.equal(JSON.parse(missing.stderr).code, "INVALID_SELECTION_FILE");
});
