# Flow Definition Reference

## Required Structure

```json
{
  "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
  "contentVersion": "1.0.0.0",
  "parameters": {
    "$authentication": { "defaultValue": {}, "type": "SecureObject" },
    "$connections": { "defaultValue": {}, "type": "Object" }
  },
  "triggers": { ... },
  "actions": { ... }
}
```

## Common Triggers

**Manual (Button)** - instant flows and child flows called by "Run a Child Flow"
```json
{ "type": "Request", "kind": "Button", "inputs": { "schema": { "type": "object", "properties": { "name": { "type": "string", "title": "Name" } }, "required": ["name"] } } }
```

**Power Apps (V2)** - canvas and model-driven apps
```json
{ "type": "Request", "kind": "PowerAppV2", "inputs": { "schema": { "type": "object", "properties": { "recordId": { "type": "string", "title": "RecordId" } }, "required": ["recordId"] } } }
```

Trigger inputs are declared only under `inputs.schema.properties`; there is no
`inputs.parameters`. An action can read `triggerBody()?['name']` only when
`name` is declared there. To return a value to a parent flow or an app, end with
`{ "type": "Response", "kind": "PowerApp", "inputs": { "statusCode": 200, "body": { ... }, "schema": { ... } } }`.
`PowerAppV2` is a trigger kind only; the legacy `PowerApp` trigger kind is for
existing flows an app already calls.

**Recurrence (Scheduled)**
```json
{ "type": "Recurrence", "recurrence": { "frequency": "Day", "interval": 1 } }
```

**HTTP Request**
```json
{ "type": "Request", "kind": "Http", "inputs": { "schema": { "type": "object", "properties": { ... } } } }
```

**Dataverse row added, modified or deleted** (`shared_commondataserviceforapps`, `SubscribeWebhookTrigger`)
```json
{
  "type": "OpenApiConnectionWebhook",
  "inputs": {
    "host": { "apiId": "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps", "operationId": "SubscribeWebhookTrigger", "connectionName": "shared_commondataserviceforapps" },
    "parameters": {
      "subscriptionRequest/message": 7,
      "subscriptionRequest/entityname": "account",
      "subscriptionRequest/scope": 4
    }
  }
}
```
This is a webhook trigger: the type is `OpenApiConnectionWebhook` (not
`OpenApiConnection` or `OpenApiConnectionNotification`) and the fields are
flattened `subscriptionRequest/<field>` keys, not a nested object. `message`,
`entityname` and `scope` are required (`validate_flow` reports each missing one).
`message` and `scope` are integers from system option sets on the Callback Registration table,
so they are the same in every environment:

| `subscriptionRequest/message` (Change type) | `subscriptionRequest/scope` |
| --- | --- |
| 1 Added, 2 Deleted, 3 Modified, 4 Added or Modified, 5 Added or Deleted, 6 Modified or Deleted, 7 Added or Modified or Deleted | 1 User, 2 Business Unit, 3 Parent: Child Business Unit, 4 Organization |

Use these numbers directly. The designer lists the same values through `invoke_operation`
`GetOptionSetMetadata` with `{"entityName": "callbackregistration", "attributeMetadataId":
"58bac6af-4394-424f-bbc8-e64843941942", "type": "Picklist"}` (message) and `GetScopeFilters`
with `{"entityName": "<table logical name>"}` (scope); other parameters fail.

- Read the change type with `triggerOutputs()?['body/SdkMessage']` (`Create`, `Update` or `Delete`).
  The other trigger outputs depend on the table.
- `subscriptionRequest/filteringattributes` (comma-separated column names) applies to
  updates only; lookup columns are not supported, and an always-present column such as the
  primary key makes it fire on every update. `subscriptionRequest/filterexpression`
  (OData, e.g. `statecode eq 0`) is evaluated after the save.
- One row updated several times can run the flow once per update, even when no value changed.
- Registering the trigger needs create, read, write and delete rights on the Callback
  Registration table, and `subscriptionRequest/runas` needs the act-on-behalf-of privilege.
  1:N and N:N relationship changes do not trigger it.
- A saved and enabled flow does not prove the trigger fires. Say the event is unverified until a
  real row change starts a run.

## Action Template (OpenApiConnection)

```json
{
  "type": "OpenApiConnection",
  "inputs": {
    "parameters": { "param1": "value1" },
    "host": {
      "apiId": "/providers/Microsoft.PowerApps/apis/shared_teams",
      "operationId": "PostMessageToConversation",
      "connectionName": "shared_teams"
    }
  },
  "runAfter": {}
}
```

**Nested parameters use slash-path keys, flattened at every level.** Fields
inside an operation's body (or other object parameters) are written as flat keys
joined with `/`, each holding a string or scalar, e.g.
`"parameters": { "body/recipient": "@triggerBody()?['email']", "body/messageBody": "Hi" }`
for a chat, or `"body/recipient/groupId"` and `"body/recipient/channelId"` for a
Teams channel post. Do not nest them as `"body": { "recipient": ... }`
(`nested-body-parameter`) or put an object under a slash key
(`slash-path-object-value`); `validate_flow` warns on both.
`get_operation_details` lists `flattenedKeys` when the schema is static and sets
`dynamicSchema` when the fields depend on other parameter values.

For dynamic parameters, `get_operation_details` also returns `dynamicResolvers`,
keyed by the original `x-ms-dynamic-values`, `x-ms-dynamic-list`,
`x-ms-dynamic-tree`, `x-ms-dynamic-schema` or `x-ms-dynamic-properties` extension.
These retain the resolver operation IDs, dependency mappings, result paths and
tree open/browse contracts. The existing `dynamicValues`, `dynamicTree` and
`dynamicSchema` fields remain boolean capability flags; they are not resolver
instructions. List-only pickers also set `dynamicValues`. Use the declared
resolver metadata rather than guessing an operation name, and resolve its
required dependencies first. `invoke_operation` accepts only operations declared
by these dynamic extensions in the connector's Swagger, including
`x-ms-dynamic-properties`; arbitrary connector actions remain blocked.

## Other Action Types

- `Compose`: `{ "type": "Compose", "inputs": "<expression>" }`
- `Http`: `{ "type": "Http", "inputs": { "method": "GET", "uri": "..." } }`
- `If`: `{ "type": "If", "expression": { ... }, "actions": { ... }, "else": { "actions": { ... } } }`
- `Foreach`: `{ "type": "Foreach", "foreach": "@...", "actions": { ... } }`
- `Response`: `{ "type": "Response", "inputs": { "statusCode": 200, "body": "@..." } }`

## AI Builder Prompt Action ("Run a prompt")

Uses Copilot credits. The `recordId` points to a saved `msdyn_aiconfiguration` record (a prompt you've created in AI Builder). The connector is Dataverse (`shared_commondataserviceforapps`) with the virtual operation `aibuilderpredict_customprompt`.

```json
{
  "type": "OpenApiConnection",
  "inputs": {
    "parameters": {
      "recordId": "<msdyn_aiconfiguration GUID>",
      "item/source": "{\"consumptionSource\":\"PowerAutomate\",\"partnerSource\":\"AIBuilder\",\"consumptionSourceVersion\":\"Flow\",\"partnerSourceVersion\":\"<flow-id>\"}"
    },
    "host": {
      "apiId": "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps",
      "operationId": "aibuilderpredict_customprompt",
      "connectionName": "shared_commondataserviceforapps"
    }
  },
  "runAfter": {},
  "metadata": {
    "flowSystemMetadata": {
      "portalOperationId": "aibuilderpredict_customprompt",
      "portalOperationGroup": "aibuilder",
      "portalOperationApiDisplayNameOverride": "AI Builder",
      "portalOperationIconOverride": "https://content.powerapps.com/resource/makerx/static/pauto/images/designeroperations/aibuilderIcon2026.8e878397.png",
      "portalOperationBrandColorOverride": "#0A76C4",
      "portalOperationApiTierOverride": "Standard"
    }
  }
}
```

**Key details:**
- `recordId` — GUID of the AI configuration (prompt), NOT the AI model. Query: `GET /api/data/v9.2/msdyn_aiconfigurations?$filter=contains(msdyn_name,'<prompt name>')&$select=msdyn_aiconfigurationid,msdyn_name`
- `item/source` — consumption tracking JSON. `partnerSourceVersion` should be the flow's own ID (set after creation via `edit_flow`).
- `metadata.flowSystemMetadata` — required for the designer to render the action correctly as "AI Builder" instead of generic Dataverse.
- Output path: `outputs('Run_a_prompt')?['body/responsev2/predictionOutput/text']`
- Uses Dataverse connection (`shared_commondataserviceforapps`), counts as **Standard** tier (credits consumed from tenant Copilot pool).

### Inline Prompt (PerformBoundActionWithOrganization / QuickTest)

Alternative pattern where the prompt text is defined inline in the flow (not saved to AI Builder). More complex but doesn't require a pre-created prompt:

```json
{
  "type": "OpenApiConnection",
  "inputs": {
    "parameters": {
      "organization": "https://<org>.crm.dynamics.com/",
      "entityName": "msdyn_aiconfigurations",
      "actionName": "Microsoft.Dynamics.CRM.QuickTest",
      "recordId": "<msdyn_aiconfiguration GUID>",
      "item/version": "2.0",
      "item/requestv2": {
        "@@odata.type": "#Microsoft.Dynamics.CRM.expando",
        "$customConfig": {
          "@@odata.type": "#Microsoft.Dynamics.CRM.expando",
          "prompt@odata.type": "#Collection(Microsoft.Dynamics.CRM.expando)",
          "prompt": [
            { "@@odata.type": "#Microsoft.Dynamics.CRM.expando", "type": "literal", "text": "Your instruction here\n\n" },
            { "@@odata.type": "#Microsoft.Dynamics.CRM.expando", "type": "dynamic", "text": "@triggerBody()['input']" }
          ],
          "definitions": {
            "@@odata.type": "#Microsoft.Dynamics.CRM.expando",
            "output": { "@@odata.type": "#Microsoft.Dynamics.CRM.expando", "formats@odata.type": "#Collection(String)", "formats": ["text"] }
          },
          "version": "GptDynamicPrompt-2",
          "modelParameters": {
            "@@odata.type": "#Microsoft.Dynamics.CRM.expando",
            "modelType": "gpt-4o-mini",
            "gptParameters": { "@@odata.type": "#Microsoft.Dynamics.CRM.expando", "temperature": 0.2 }
          },
          "settings": { "@@odata.type": "#Microsoft.Dynamics.CRM.expando", "recordRetrievalLimit": 30 }
        }
      },
      "item/source": "{ \"consumptionSource\": \"Api\", \"partnerSource\": \"PowerAutomate\", \"consumptionSourceVersion\": \"GptApiClient\"}"
    },
    "host": {
      "apiId": "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps",
      "operationId": "PerformBoundActionWithOrganization",
      "connectionName": "shared_commondataserviceforapps"
    },
    "retryPolicy": { "type": "none" }
  },
  "runAfter": {}
}
```

**Inline prompt details:**
- `prompt` array: mix of `literal` (static text) and `dynamic` (expressions) segments
- `modelParameters.modelType`: `"gpt-4o-mini"`, `"gpt-4o"`, `"claude-3-opus"`, etc.
- `recordId` here points to the `GptPromptEngineering` model (`msdyn_aimodel`), which you can find via: `GET /api/data/v9.2/msdyn_aimodels?$filter=msdyn_name eq 'GptPromptEngineering model'`
- Requires `organization` parameter (Dataverse instance URL)

## Expression Syntax

- String interpolation: `@{triggerBody()?['name']}`
- Functions: `concat()`, `formatDateTime()`, `utcNow()`, `body('<action>')`, `outputs('<action>')`
- Null handling: `coalesce()`, `if()`, `equals()`
- Connection ref: `@parameters('$connections')['shared_teams']['connectionId']`
- Action references use the action's **key**, with underscores for spaces:
  `body('Get_items')`, not `body('Get items')`. `items('<loop>')` must name an
  enclosing Apply to each loop.
- Property names in `?['...']` are case-sensitive and must match the output
  schema exactly.
- Only functions in the
  [workflow expression function reference](https://learn.microsoft.com/azure/logic-apps/expression-functions-reference)
  exist. There is no `padLeft`, `toString`, `isNull` or `now`; use
  `formatNumber`, `string`, `equals(x, null)` and `utcNow`. An unknown function
  is accepted on save and fails the run with `InvalidTemplate`. Use
  `get_expression_help` to check a name.
- `Initialize variable` is only valid at the top level of the flow, never inside
  a Scope, Condition, Switch or loop
  ([Logic Apps variables](https://learn.microsoft.com/azure/logic-apps/logic-apps-create-variables-store-values#initialize-variable)).
  Initialize at the top level and use `Set variable` / `Append to ...` inside
  the container.
- A flow saved as **Stopped** skips the service's start-time checks, so an
  invalid reference or nested variable only fails later when the flow is turned
  on or runs. Run `validate_flow` before saving.

## Validation Rules (checked by `validate-flow`)

1. Declare both `$authentication` and `$connections` in `parameters`
2. Use `"type": "OpenApiConnection"` (NOT `ApiConnection`)
3. Do NOT add `"authentication"` to action inputs (auto-injected by PA)
4. `host.connectionName` must match a key in connection references
5. `runAfter` must reference existing sibling action names
6. No `@odata.bind` parameter names outside Dataverse connector actions
   (`shared_commondataserviceforapps` or `shared_commondataservice`, identified by `host.apiId`);
   Dataverse binding keys must have a nonempty name and no path after the suffix
7. `Initialize variable` only at the top level (`initialize-variable-nested`)
8. Every expression function exists (`expression-unknown-function`)
9. `body()`/`outputs()`/`actions()`/`result()` name an existing action or the
   trigger, and `items()`/`iterationIndexes()` name a loop (`expression-unknown-action`)

## Dynamic Parameters

Parameters may have annotations from the connector swagger:
- `dynamicValues` — valid values from calling another operation (dropdown)
- `dynamicTree` — tree browser with `open`/`browse` operations (file picker)
- `dynamicSchema` — schema determined dynamically (varies by selection)

Use `get-connector`, then `invoke-operation` or `resolve-params` to resolve these.

### Dataverse lookup bindings

Dataverse create/update row actions can expose lookup parameters such as
`item/parentcustomerid_account@odata.bind`. Values can be expressions; validation
does not rewrite them. Activity-party arrays can also contain bindings, for
example `item/activitypointer_activity_parties` with objects containing
`partyid@odata.bind` and `participationtypemask`. Use the names and
structure from the resolved schema for the action and table.

`validate_flow` is offline. For schema validation, use `get_operation_details`
to find the `item` dynamic resolver and its dependency mappings, then call
`invoke_operation` with the selected table and other required dependencies.
Extract the resolved JSON Schema for the `item` object from the resolver result;
do not use the boolean `dynamicSchema` flag or the unresolved resolver metadata.
Pass it to `validate_flow` as `bindingSchemas`, keyed by the full action path:

```json
{
  "actions.Add_row": {
    "connector": "shared_commondataserviceforapps",
    "operation": "CreateRecord",
    "entityName": "contacts",
    "complete": true,
    "schema": {
      "type": "object",
      "properties": {
        "parentcustomerid_account@odata.bind": { "type": "string" }
      }
    }
  }
}
```

This is an illustrative schema, not evidence that a specific table exposes that
field. Include `organization` when the action has that parameter. Set `complete`
to `true` only when the resolved schema is complete for this connector,
operation, table and organization in the target environment and connection;
the offline validator cannot independently check its provenance. Use `false`
when the response is partial or its completeness is unknown. A missing, incomplete, mismatched, unresolved or
unsupported schema produces an `odata-bind-unverified` warning, not proof the
binding is correct. A name absent from a complete, matching schema produces
`odata-bind-unknown`. A `valid: true` result can still contain warnings: resolve
or explicitly report them.

`preflight_flow` and `edit_flow` also accept `bindingSchemas`; pass the same
schemas for an edit preview and apply. Edit results report unverified bindings
even when they already existed. `create_flow` and `update_flow` have no supplied
schema and report their own unverified bindings in `validationWarnings` after
saving; a separate schema-backed validation is still required. Validation does
not check that a related row exists or that the flow will run successfully.
