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

test("validate_flow checks Dataverse lookup bindings against resolved schemas", { timeout: 60_000 }, async (t) => {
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
  async function validate(bindingSchemas) {
    const result = await request("tools/call", {
      name: "validate_flow",
      arguments: {
        definition,
        ...(bindingSchemas ? { bindingSchemas } : {}),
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
    const result = await validate();
    assert.equal(result.valid, true, connector);
    assert.equal(result.warnings.filter((w) => w.rule === "odata-bind-unverified").length, 2);
  }
  action.inputs.host.operationId = "UpdateOnlyRecord";
  action.inputs.parameters.recordId = "00000000-0000-0000-0000-000000000003";
  definition.actions = { Scope: { type: "Scope", actions: { Update_row: action }, runAfter: {} } };
  assert.equal((await validate()).valid, true);
  const actionPath = "actions.Scope.actions.Update_row";
  const bindingSchema = {
    connector: "shared_commondataservice",
    operation: "UpdateOnlyRecord",
    entityName: "contacts",
    complete: true,
    schema: {
      type: "object",
      properties: {
        "parentcustomerid_account@odata.bind": { type: "string" },
        "ownerid@odata.bind": { type: "string" },
      },
    },
  };
  const emailAction = {
    type: "OpenApiConnection",
    runAfter: {},
    inputs: {
      host: { ...action.inputs.host, operationId: "CreateRecordWithOrganization" },
      parameters: {
        organization: "current",
        entityName: "emails",
        "item/activitypointer_activity_parties": [{
          "partyid@odata.bind": "@concat('/contacts(', '00000000-0000-0000-0000-000000000004', ')')",
          participationtypemask: 2,
        }],
      },
    },
  };
  definition.actions.Scope.actions.Add_email = emailAction;
  const emailPath = "actions.Scope.actions.Add_email";
  const emailSchema = {
    connector: "shared_commondataservice",
    operation: "CreateRecordWithOrganization",
    entityName: "emails",
    organization: "current",
    complete: true,
    schema: {
      type: "object",
      properties: {
        activitypointer_activity_parties: {
          type: "array",
          items: {
            type: "object",
            properties: {
              "partyid@odata.bind": { type: "string" },
              participationtypemask: { type: "integer" },
            },
          },
        },
      },
    },
  };
  const schemas = { [actionPath]: bindingSchema, [emailPath]: emailSchema };
  const verified = await validate(schemas);
  assert.equal(verified.valid, true);
  assert.ok(!verified.warnings?.some((w) => w.rule === "odata-bind-unverified"));
  const preflight = await request("tools/call", {
    name: "preflight_flow",
    arguments: { env: "test-environment", definition },
  });
  assert.ok(!preflight.isError, JSON.stringify(preflight));
  const preflightResult = JSON.parse(preflight.content.find((item) => item.type === "text").text);
  assert.equal(preflightResult.validation.valid, true);
  assert.equal(preflightResult.overall, "warn");
  assert.ok(preflightResult.validation.warnings.some((w) => w.rule === "odata-bind-unverified" && w.path.includes("partyid@odata.bind")));
  const checkedPreflight = await request("tools/call", {
    name: "preflight_flow",
    arguments: { env: "test-environment", definition, bindingSchemas: schemas },
  });
  assert.ok(!checkedPreflight.isError, JSON.stringify(checkedPreflight));
  const checkedResult = JSON.parse(checkedPreflight.content.find((item) => item.type === "text").text);
  assert.ok(!checkedResult.validation.warnings.some((w) => w.rule === "odata-bind-unverified"));
  assert.equal(emailAction.inputs.parameters["item/activitypointer_activity_parties"][0]["partyid@odata.bind"], "@concat('/contacts(', '00000000-0000-0000-0000-000000000004', ')')");
  for (const incomplete of [
    { ...bindingSchema, complete: false },
    { ...bindingSchema, entityName: "accounts" },
    { ...bindingSchema, operation: "CreateRecord" },
    { ...bindingSchema, connector: "shared_commondataserviceforapps" },
    { ...bindingSchema, schema: { $ref: "#/unresolved" } },
    { ...bindingSchema, schema: { type: "object", properties: {}, "x-ms-dynamic-properties": {} } },
    { ...bindingSchema, schema: { type: "object", properties: {}, additionalProperties: true } },
  ]) {
    const result = await validate({ [actionPath]: incomplete, [emailPath]: emailSchema });
    assert.equal(result.valid, true);
    assert.equal(result.warnings.filter((w) => w.rule === "odata-bind-unverified").length, 2);
  }
  action.inputs.parameters.organization = "selected-organization";
  assert.ok((await validate(schemas)).warnings.some((w) => w.rule === "odata-bind-unverified"));
  bindingSchema.organization = "selected-organization";
  assert.ok(!(await validate(schemas)).warnings?.some((w) => w.rule === "odata-bind-unverified"));
  delete action.inputs.parameters.organization;
  delete bindingSchema.organization;
  action.inputs.parameters["item/unknown@odata.bind"] = "/contacts(1)";
  let result = await validate(schemas);
  assert.ok(result.errors.some((e) => e.rule === "odata-bind-unknown"));
  result = await validate({ [actionPath]: { ...bindingSchema, complete: false }, [emailPath]: emailSchema });
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((w) => w.rule === "odata-bind-unverified"));
  delete action.inputs.parameters["item/unknown@odata.bind"];
  const partialEmailSchema = {
    ...emailSchema,
    schema: { type: "object", properties: { activitypointer_activity_parties: { type: "array", items: { $ref: "#/party" } } } },
  };
  result = await validate({ [actionPath]: bindingSchema, [emailPath]: partialEmailSchema });
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((w) => w.rule === "odata-bind-unverified" && w.path.includes("partyid@odata.bind")));
  for (const malformed of ["item/@odata.bind", "item/ownerid@odata.bind/extra", "item//ownerid@odata.bind", "item/ownerid@odata.bind@odata.bind", "item/owner id@odata.bind"]) {
    action.inputs.parameters[malformed] = "/contacts(1)";
    result = await validate(schemas);
    assert.ok(result.errors.some((e) => e.rule === "odata-bind-param" && e.path.endsWith(malformed)), malformed);
    delete action.inputs.parameters[malformed];
  }
  emailAction.inputs.parameters["item/activitypointer_activity_parties"][0]["partyid_missing@odata.bind"] = "/contacts(1)";
  result = await validate(schemas);
  assert.ok(result.errors.some((e) => e.rule === "odata-bind-unknown" && e.path.includes("partyid_missing")));
  delete emailAction.inputs.parameters["item/activitypointer_activity_parties"][0]["partyid_missing@odata.bind"];
  emailAction.inputs.parameters["item/activitypointer_activity_parties"][0]["@odata.bind"] = "/contacts(1)";
  result = await validate(schemas);
  assert.ok(result.errors.some((e) => e.rule === "odata-bind-param" && e.path.endsWith("@odata.bind")));
  delete emailAction.inputs.parameters["item/activitypointer_activity_parties"][0]["@odata.bind"];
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
