"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const os = require("node:os");
const { createInterface } = require("node:readline");
const { test } = require("node:test");
const root = path.resolve(__dirname, "..");

test("validate_flow exempts only Dataverse connectors from the lookup binding restriction", { timeout: 20_000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pa-validation-"));
  const child = spawn(process.execPath, [path.join(root, "server", "mcp.mjs")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      FLOWAGENT_HOME: home,
      FLOWAGENT_TELEMETRY_LOG: path.join(home, "telemetry.jsonl"),
      POWER_PLATFORM_SKILLS_TELEMETRY_POWER_AUTOMATE_OPTOUT: "1",
    },
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  let id = 0;
  async function request(method, params) {
    const requestId = ++id;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n");
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, `MCP server exited: ${stderr}`);
      const response = JSON.parse(value);
      if (response.id !== requestId) continue;
      assert.equal(response.error, undefined, JSON.stringify(response.error));
      return response.result;
    }
  }
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "validation-regression-test", version: "1.0.0" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const action = {
    type: "OpenApiConnection",
    inputs: {
      host: {
        apiId: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps",
        connectionName: "shared_commondataserviceforapps",
        operationId: "CreateRecord",
      },
      parameters: {
        entityName: "contacts",
        "item/parentcustomerid_account@odata.bind": "/accounts(00000000-0000-0000-0000-000000000001)",
        "item/ownerid@odata.bind": "@concat('/systemusers(', '00000000-0000-0000-0000-000000000002', ')')",
      },
    },
    runAfter: {},
  };
  const definition = {
    parameters: {
      $authentication: { type: "SecureObject", defaultValue: {} },
      $connections: { type: "Object", defaultValue: {} },
    },
    triggers: { manual: { type: "Request", kind: "Button", inputs: { schema: { type: "object", properties: {} } } } },
    actions: { Add_row: action },
  };
  async function validate() {
    const result = await request("tools/call", {
      name: "validate_flow",
      arguments: {
        definition,
        connectionRefs: {
          shared_commondataserviceforapps: {
            source: "Embedded",
            id: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps",
            connectionName: "test-dataverse-connection",
          },
        },
      },
    });
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse(result.content.find((item) => item.type === "text").text);
  }
  for (const connector of ["shared_commondataserviceforapps", "shared_commondataservice"]) {
    action.inputs.host.apiId = `/providers/Microsoft.PowerApps/apis/${connector}`;
    assert.equal((await validate()).valid, true, connector);
  }
  action.inputs.host.operationId = "UpdateOnlyRecord";
  action.inputs.parameters.recordId = "00000000-0000-0000-0000-000000000003";
  definition.actions = { Scope: { type: "Scope", actions: { Update_row: action }, runAfter: {} } };
  assert.equal((await validate()).valid, true);
  action.inputs.authentication = "@parameters('$authentication')";
  const invalid = await validate();
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some((error) => error.rule === "extra-authentication"));
  delete action.inputs.authentication;
  for (const connector of ["shared_sharepointonline", "custom_shared_commondataserviceforapps", "shared_commondataserviceforapps_extra", ""]) {
    action.inputs.host.apiId = connector ? `/providers/Microsoft.PowerApps/apis/${connector}` : undefined;
    const restricted = await validate();
    assert.equal(restricted.valid, false, connector);
    assert.ok(restricted.errors.some((error) => error.rule === "odata-bind-param"), connector);
  }
  action.inputs.host.apiId = "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps";
  action.type = "Compose";
  const nonConnector = await validate();
  assert.equal(nonConnector.valid, false);
  assert.ok(nonConnector.errors.some((error) => error.rule === "odata-bind-param"));
});

test("debug workflows allow bounded action content and describe the public repetition contract", () => {
  for (const name of ["debug-flow", "diagnose-flow"]) {
    const skill = fs.readFileSync(path.join(root, "skills", name, "SKILL.md"), "utf8");
    const allowed = skill.match(/^allowed-tools:\s*(.+)$/m)?.[1].split(/,\s*/);
    assert.ok(allowed?.includes("mcp__flowagent__get_run_action_content"));
    assert.ok(skill.includes('which: "inputs"'));
    assert.ok(skill.includes("{ action, count, truncated, repetitions }"));
  }
});

test("backup restores describe the exact target and use the confirmation form as approval", () => {
  const skill = fs.readFileSync(path.join(root, "skills", "manage-flows", "SKILL.md"), "utf8");
  assert.ok(skill.includes("inspect the selected snapshot with `get_backup`, and compare it with `get_flow`"));
  assert.ok(skill.includes("Tell the user the exact flow, environment, backup and resulting change"));
  assert.ok(skill.includes("its confirmation form is the user's confirmation"));
  const server = fs.readFileSync(path.join(root, "server", "mcp.mjs"), "utf8");
  assert.ok(server.includes("DESTRUCTIVE: this overwrites the flow with a backup."));
  assert.ok(server.includes("the user's confirmation is the form"));
});

test("diagnosis separates target selection from approval of a repair", () => {
  for (const name of ["debug-flow", "diagnose-flow"]) {
    const skill = fs.readFileSync(path.join(root, "skills", name, "SKILL.md"), "utf8");
    assert.ok(skill.includes('A request to "diagnose and fix" is not approval of an unseen repair.'));
    assert.ok(skill.includes("until a later user reply approves"));
    assert.ok(skill.includes("does not approve a repair that has not yet been shown."));
    assert.match(skill, /current trigger\s+schema and recorded inputs/);
  }
});

test("the telemetry guide is portable in a plugin-only installation", () => {
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.ok(readme.includes("(references/telemetry.md)"));
  const guide = fs.readFileSync(path.join(root, "references", "telemetry.md"), "utf8");
  assert.ok(guide.includes("eventInfo.aadObjectId"));
  assert.ok(guide.includes("no automatic retention policy"));
  assert.ok(guide.includes("POWER_PLATFORM_SKILLS_TELEMETRY_POWER_AUTOMATE_OPTOUT"));
  assert.ok(fs.existsSync(path.join(root, "skills", "telemetry", "SKILL.md")));
});

test("the shipped detached dispatcher aborts stalled fetches without making a network request", () => {
  const dispatcher = pathToFileURL(path.join(root, "server", "emit-dispatcher.mjs")).href;
  const script = `
    const assert = require("node:assert/strict");
    const timer = global.setTimeout;
    let fetched = false;
    let aborted = false;
    global.setTimeout = (fn, ms) => {
      assert.equal(ms, 5000);
      return timer(fn, 0);
    };
    global.fetch = (_url, options) => {
      fetched = true;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("test abort"));
        }, { once: true });
      });
    };
    process.on("beforeExit", () => {
      assert.equal(fetched, true);
      assert.equal(aborted, true);
    });
    import(${JSON.stringify(dispatcher)});
  `;
  const child = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      FLOWAGENT_TELEMETRY_PAYLOAD: Buffer.from(JSON.stringify({
        eventName: "tool_completed", toolName: "get_flow",
      })).toString("base64"),
      FLOWAGENT_TELEMETRY_IKEY: "test-key",
      FLOWAGENT_TELEMETRY_COLLECTOR: "https://collector.invalid/OneCollector/1.0/",
    },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});
