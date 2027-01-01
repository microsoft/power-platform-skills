# Model-apps operations — hosting profile

A sandboxed engine inside a multi-tenant service: no local tools, no disk of its own, no browser, and no durable ownership records yet.

Capabilities supplied by this host: `files`, `environment`, `external`, `browser`, `compiler`, `journal`.

| Operation | What it does | Changes anything | Needs |
|---|---|---|---|
| `spec.validate` | Check an App Spec against the schema and deploy rules, without touching an environment. | no | — |
| `spec.lint` | Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment. | no | `files` when appDir is given |
| `spec.render` | Render an App Spec for review: the whole-app preview, form wireframes, or the design document. | no | `environment` when view is doc and envUrl is given |
| `data.plan` | Preview what adding the spec's sample data would do in the environment now: each table, how its rows are found, and which are there, missing or not decided. Reads only. | no | the host's ports, given with each call |

Decided by this profile but not callable through the engine (a host runs them through a writer of its own; a call is refused `OPERATION_NOT_CALLABLE`):

- `app.build` — later: [later] a hosted build writes to an environment, and hosted writes are not offered yet. Policy only: the engine registers no build operation under this profile, so a call to the engine is refused OPERATION_NOT_CALLABLE; docs/architecture/hosted-operations.md lists what a host needs first, durable hold state included

## `spec.validate`

Check an App Spec against the schema and deploy rules, without touching an environment.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `profile` | `design` \| `plan` \| `deploy` \| `structural` | no | strictness; default plan (deploy also requires every page to be implemented) |

## `spec.lint`

Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment.

Not offered under this profile: `spec.lint.appDir`, when appDir is given — off: [not-hosted] checking page source files reads a folder the caller names; a sandboxed engine has no app folder and must not read one a caller chooses.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json |
| `profile` | string | no | validation strictness: design, plan (default), deploy or structural |
| `appDir` | string | no | the app folder; when given, page source files are checked to exist |

## `spec.render`

Render an App Spec for review: the whole-app preview, form wireframes, or the design document.

Not offered under this profile: `spec.render.envUrl`, when view is doc and envUrl is given — off: [not-hosted] the document's app roles are read from an environment the caller names; a sandboxed engine must not call an environment a caller chooses.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `view` | `app` \| `form` \| `doc` | yes | app (whole-app preview), form (form wireframes) or doc (design document) |
| `entity` | string | no | form view only: the table whose forms to draw (default: every form) |
| `envUrl` | string | no | doc view only: the environment whose app roles to read and label the document with |
| `envLabel` | string | no | doc view only: the environment to label the document with, as text; nothing is read from it |

## `data.plan`

Preview what adding the spec's sample data would do in the environment now: each table, how its rows are found, and which are there, missing or not decided. Reads only.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | object | yes | the App Spec, with its sampleData |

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
- `webResources` — web resources
- `sampleData` — sample records
- `ai` — AI features (Copilot, prompts)
