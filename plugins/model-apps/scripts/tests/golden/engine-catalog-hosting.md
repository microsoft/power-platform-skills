# Model-apps operations — hosting profile

A sandboxed engine inside a multi-tenant service: no local tools, no disk of its own, no browser, and no durable ownership records yet.

Capabilities supplied by this host: `files`, `environment`, `external`, `browser`, `compiler`, `journal`.

| Operation | What it does | Changes anything | Needs |
|---|---|---|---|
| `spec.validate` | Check an App Spec against the schema and deploy rules, without touching an environment. | no | — |
| `spec.lint` | Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment. | no | `files` when appDir is given |
| `spec.render` | Render an App Spec for review: the whole-app preview, form wireframes, or the design document. | no | `environment` when view is doc and envUrl is given |
| `app.plan` | Plan a build of an App Spec (dry run): list what would be created or changed, without changing anything. | no | `files`; `environment` when the plan is live (options.livePlan is not false) |
| `app.verify` | Verify a deployed app against its App Spec: report what is present, missing or could not be checked. | no | `environment`; `files` |
| `solution.provision` | Create a Dataverse solution under a named publisher, or the environment's default publisher. | yes | `environment` |
| `app.list` | List the model-driven apps of the environment, drafts included, with whether each is published and has unpublished changes. | no | `environment` |
| `solution.addPage` | Add an app, its generative pages and their connection references to an unmanaged solution. | yes | `environment` |
| `dataverse.request` | Send one Dataverse Web API request to a path under the Web API root, and answer its status and data. | yes | `environment` |

Decided by this profile but not callable through the engine (a host runs them through a writer of its own; a call is refused `OPERATION_NOT_CALLABLE`):

- `app.build` — on: policy only: the engine registers no build operation, so this cell decides a build request for a host's own writer, and a call to the engine is refused OPERATION_NOT_CALLABLE. A host enables hosted builds only once it supplies what docs/architecture/hosted-operations.md lists, durable hold state included
- `app.teardown` — off: policy only, and off: a teardown deletes the app and what it owns; the apply has not been verified against a live environment through a hosted transport, and offering it is its own reviewed change
- `data.plan` — on: policy only: the engine registers no data-stage operation, so this cell decides a sample-data plan for a host's own writer, and a call to the engine is refused OPERATION_NOT_CALLABLE
- `data.add` — on: policy only: the engine registers no data-stage operation, so this cell decides a sample-data apply for a host's own writer, and a call to the engine is refused OPERATION_NOT_CALLABLE. A host enables it only once it supplies what docs/architecture/hosted-operations.md lists

## `spec.validate`

Check an App Spec against the schema and deploy rules, without touching an environment.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `profile` | `design` \| `plan` \| `deploy` \| `structural` | no | strictness; default plan (deploy also requires every page to be implemented) |

## `spec.lint`

Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment.

Not offered under this profile: `spec.lint.appDir`, when appDir is given — off: checking page source files reads a folder the caller names; a sandboxed engine has no app folder and must not read one a caller chooses.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json |
| `profile` | string | no | validation strictness: design, plan (default), deploy or structural |
| `appDir` | string | no | the app folder; when given, page source files are checked to exist |

## `spec.render`

Render an App Spec for review: the whole-app preview, form wireframes, or the design document.

Not offered under this profile: `spec.render.envUrl`, when view is doc and envUrl is given — off: the document's app roles are read from an environment the caller names; a sandboxed engine must not call an environment a caller chooses.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `view` | `app` \| `form` \| `doc` | yes | app (whole-app preview), form (form wireframes) or doc (design document) |
| `entity` | string | no | form view only: the table whose forms to draw (default: every form) |
| `envUrl` | string | no | doc view only: the environment whose app roles to read and label the document with |

## `app.plan`

Plan a build of an App Spec (dry run): list what would be created or changed, without changing anything.

Every App Spec feature the spec uses must be allowed (see the feature list below).

Not offered under this profile: `app.plan.changedOnly`, when changedOnly is true — later: the changed-only fast path compares against a snapshot in the app workspace, which a sandboxed engine does not have.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec, migrated to schemaVersion 2 |
| `env` | string | yes | the environment URL the plan is for |
| `workspaceDir` | string | yes | the app workspace (baseline and snapshots are read from it, never written by a plan) |
| `languageCode` | any | no | an explicit authoring language (LCID), when given |
| `changedOnly` | boolean | no | plan the changed-only fast path |
| `acknowledgeQuarantined` | string | no | the --acknowledge-quarantined-configuration value: the quarantine ids the maker accepts, as given |
| `options` | object | yes | the build options of a dry run (phases, livePlan, approvals …), a closed list; apply is absent or false |

## `app.verify`

Verify a deployed app against its App Spec: report what is present, missing or could not be checked.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `env` | string | yes | the environment URL to verify |
| `specPath` | string | yes | where the spec was read from; relative content paths resolve against its folder |
| `workspaceDir` | string | yes | the app workspace whose baseline and managed bindings are read |
| `languageCode` | any | no | the authoring language the build used (LCID), when given |
| `inspectComponents` | boolean | no | also inspect command-bar controls |

## `solution.provision`

Create a Dataverse solution under a named publisher, or the environment's default publisher.

| Input | Type | Required | Description |
|---|---|---|---|
| `uniqueName` | string | yes | the solution's unique name: a letter, then letters, digits or underscores |
| `friendlyName` | string | yes | its display name |
| `description` | string | no | its description (default: "<friendlyName> (created by Power Platform model-apps)") |
| `version` | string | no | its version (default 1.0.0.0) |
| `publisherUniqueName` | string | no | the publisher to make it under (default: the environment's default publisher) |

## `app.list`

List the model-driven apps of the environment, drafts included, with whether each is published and has unpublished changes.

| Input | Type | Required | Description |
|---|---|---|---|
| `search` | string | no | keep only the apps whose name or unique name holds this text, in any letter case |

## `solution.addPage`

Add an app, its generative pages and their connection references to an unmanaged solution.

| Input | Type | Required | Description |
|---|---|---|---|
| `solutionUniqueName` | string | yes | the unmanaged solution to add to |
| `appId` | string | no | the app module to add first (with its required components); none adds only the pages and references |
| `pageIds` | array | yes | the generative pages (uxagentproject ids) to add |
| `connectionRefs` | array | yes | the connection references (logical names) the pages are bound through |

## `dataverse.request`

Send one Dataverse Web API request to a path under the Web API root, and answer its status and data.

| Input | Type | Required | Description |
|---|---|---|---|
| `env` | string | yes | the Dataverse environment origin (https://<org>.crm.dynamics.com): the one the host is bound to |
| `method` | string | yes | the HTTP method, upper case (GET, POST, PATCH, PUT, DELETE) |
| `path` | string | yes | the path under /api/data/v9.2/, with its query |
| `body` | any | no | the JSON body, or null for none |
| `includeHeaders` | boolean | no | answer the response headers too |
| `timeout` | number | no | the request timeout in milliseconds (the port's default when absent) |
| `confirm` | boolean | no | true to send a DELETE: one is refused without it |

## App Spec features allowed

- `schemaVersion` — App Spec schema version
- `minimumPluginVersion` — lowest plugin release the spec needs
- `languageCode` — authoring language of the labels
- `solution` — the solution and publisher the app lives in
- `app` — the model-driven app record
- `appShell` — navigation (site map) and app shell
- `design` — design contract (theme, branding)
- `personas` — personas, their jobs and security roles
- `roleGrants` — privileges granted to existing security roles
- `entities` — tables and columns
- `globalChoices` — global choices
- `relationships` — table relationships
- `forms` — main and quick-create forms
- `views` — views
- `charts` — charts
- `dashboards` — dashboards
- `businessRules` — business rules
- `businessProcessFlows` — business process flows
- `commands` — command bar buttons
- `commandStates` — command visibility and enable rules
- `webResources` — web resources
- `sampleData` — sample records
- `ai` — AI features (Copilot, prompts)
