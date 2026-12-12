# Model-apps operations — local profile

A maker or developer on their own machine with the plugin, pac and az: everything the CLIs do today.

Capabilities supplied by this host: `files`, `environment`, `external`, `browser`, `compiler`, `journal`.

| Operation | What it does | Changes anything | Needs |
|---|---|---|---|
| `spec.validate` | Check an App Spec against the schema and deploy rules, without touching an environment. | no | — |
| `spec.lint` | Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment. | no | `files` when appDir is given |
| `spec.render` | Render an App Spec for review: the whole-app preview, form wireframes, or the design document. | no | `environment` when view is doc and envUrl is given |
| `app.plan` | Plan a build of an App Spec (dry run): list what would be created or changed, without changing anything. | no | `files`; `environment` when the plan is live (options.livePlan is not false) |
| `app.build` | Build an App Spec into an environment (apply): create or update what app.plan lists. | yes | `files`; `environment` |
| `app.verify` | Verify a deployed app against its App Spec: report what is present, missing or could not be checked. | no | `environment`; `files` |
| `app.read` | Read a deployed model-driven app back into an App Spec, and publish it with its page tree into the output folder. | files in the output folder | the host's ports, given with each call |
| `app.teardown.plan` | Preview a teardown: list what removing an App Spec's app would delete, reading the environment and changing nothing. | no | the host's ports, given with each call |
| `app.teardown` | Tear down an App Spec's app: delete what the spec declares from the environment, in dependency-safe order. | yes | `environment`; `journal` |
| `data.plan` | Preview the sample-data steps a build would run: securing the seeded columns, then each table's rows and how many. | no | `environment` |
| `data.add` | Insert the spec's sample rows, parents first; a keyed group finds its rows already there and inserts only the missing ones. | yes | `environment` |
| `data.fix` | Repair existing rows in bulk: plan a change (read only), apply or resume an approved plan, or revert an applied one. | yes | `environment`; `files`; `journal` |
| `solution.provision` | Create a Dataverse solution under a named publisher, or the environment's default publisher. | yes | `environment` |
| `app.list` | List the model-driven apps of the environment, drafts included, with whether each is published and has unpublished changes. | no | `environment` |
| `ai.preflight` | Report which AI features are ready in the environment (or for one app), each feature's effective setting, and the admin actions for the ones that are off. | no | `environment` |
| `page.sharedCheck` | Name the other apps whose navigation shows a page, and say whether the user has confirmed an edit may reach every one of them. | no | `environment` |
| `page.baseCheck` | Compare a local page file with the page deployed and the base marker recorded beside the file. | no | `environment`; `files` |
| `table.lookupMetadata` | Read the lookup columns of tables, each with its complete target set and the concrete paths a page can filter a target through. | no | `environment` |
| `app.commandStates` | List the modern command buttons of an app's tables, each with its stored state and whether a row-state edit may change it. | no | `environment` |
| `connector.describe` | Read what a connector offers: its operations, one operation's parameters and response, or a tabular connector's columns. | no | `environment` |
| `connection.list` | List the environment's connections and connection references, connections already bound by a reference first. | no | `environment` |
| `customApi.list` | List the Custom APIs a generative page can bind to: Global ones and those bound to the given tables, with their declared parameter kinds. | no | `environment` |
| `language.list` | List the languages the environment has provisioned, with culture code, English name and text direction, and its base language. | no | `environment` |
| `table.list` | List the tables of the environment, or the ones a search names (by substring, or exactly by logical name), optionally only the custom or the standard ones. | no | `environment` |
| `solution.inspect` | Inspect a solution, read-only: its names, version, managed state and publisher, and optionally the artifacts the SDK can read of it, by kind. | no | `environment` |
| `spec.writeDoc` | Write the design document of an App Spec file (model-app-plan.md) beside it, or to the path the caller names. | no | `files`; `environment` when envUrl is given |
| `promotion.plan` | Plan promoting an app's solution package from a source environment to a target one, read-only: ready, refused (with every refusal) or unknown. Never applies it. | no | `environment`; `files` |
| `solution.addPage` | Add an app, its generative pages and their connection references to an unmanaged solution. | yes | `environment` |
| `dataverse.request` | Send one Dataverse Web API request to a path under the Web API root, and answer its status and data. | yes | `environment` |
| `dataverse.read` | Send one Dataverse Web API GET of a target the model-app download reads, once, and answer its status and data. | no | `environment` |
| `solution.settings` | Write a solution package's deployment-settings template, or import a package with a settings file applied. | yes | `environment`; `files` |
| `dataverseOperation.list` | List the built-in Dataverse operations (WhoAmI, RetrieveVersion) a generative page may bind, from the reviewed catalogue. | no | — |
| `connectionReference.create` | Create, or find and keep, a Dataverse connection reference (by logical name) for a connector, optionally bound to a connection and added to a solution. | yes | `environment` |
| `entities.provision` | Provision Dataverse tables, columns, choices, keys, relationships and sample rows from a provisioning document, or plan them (a dry run). | yes | `environment` when apply is true |
| `app.create` | Create a model-driven app that opens on the given generative pages, add it, its site map and its pages to a solution, and publish it when asked. | yes | `environment` |
| `page.upload` | Create, update or complete a generative page from its source file, publish it unless it is a draft, place it in an app's navigation when asked, and add it to a solution. | yes | `environment`; `files` |
| `page.command` | Run one page command: list, download or describe pages, place a page in an app's navigation or take it out, delete a page, or prepare its compiler refresh. | yes | `environment`; `files` when the verb is download, types, prepare-compiler-refresh |
| `configuration.recover` | Inspect, prepare or resolve the recovery of an interrupted default configuration create recorded in an app workspace; reads the environment with GETs only. | yes | `environment` |

## `spec.validate`

Check an App Spec against the schema and deploy rules, without touching an environment.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `profile` | `design` \| `plan` \| `deploy` \| `structural` | no | strictness; default plan (deploy also requires every page to be implemented) |

## `spec.lint`

Validate and lint an App Spec (schema errors first, then authoring advice), without touching an environment.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json |
| `profile` | string | no | validation strictness: design, plan (default), deploy or structural |
| `appDir` | string | no | the app folder; when given, page source files are checked to exist |

## `spec.render`

Render an App Spec for review: the whole-app preview, form wireframes, or the design document.

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |
| `view` | `app` \| `form` \| `doc` | yes | app (whole-app preview), form (form wireframes) or doc (design document) |
| `entity` | string | no | form view only: the table whose forms to draw (default: every form) |
| `envUrl` | string | no | doc view only: the environment whose app roles to read and label the document with |

## `app.plan`

Plan a build of an App Spec (dry run): list what would be created or changed, without changing anything.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec, migrated to schemaVersion 2 |
| `env` | string | yes | the environment URL the plan is for |
| `workspaceDir` | string | yes | the app workspace (baseline and snapshots are read from it, never written by a plan) |
| `languageCode` | any | no | an explicit authoring language (LCID), when given |
| `changedOnly` | boolean | no | plan the changed-only fast path |
| `acknowledgeQuarantined` | string | no | the --acknowledge-quarantined-configuration value: the quarantine ids the maker accepts, as given |
| `options` | object | yes | the build options of a dry run (phases, livePlan, approvals …), a closed list; apply is absent or false |

## `app.build`

Build an App Spec into an environment (apply): create or update what app.plan lists.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec, migrated to schemaVersion 2 |
| `env` | string | yes | the environment URL the build applies to |
| `workspaceDir` | string | yes | the app workspace (journal, baseline, snapshot and lease are kept in it) |
| `languageCode` | any | no | an explicit authoring language (LCID), when given |
| `changedOnly` | boolean | no | apply through the changed-only fast path |
| `acknowledgeQuarantined` | string | no | the --acknowledge-quarantined-configuration value: the quarantine ids the maker accepts, as given |
| `options` | object | yes | the build options of an apply (phases, approvals …), a closed list; apply is true |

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

## `app.read`

Read a deployed model-driven app back into an App Spec, and publish it with its page tree into the output folder.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `app` | string | yes | the app to read: its id (GUID), its unique name, or an unambiguous display name |
| `languageCode` | any | no | the language (LCID) to read the navigation titles in; else the one the earlier spec pins, else the environment's base language |
| `allowLossy` | boolean | no | publish a spec that drops sitemap subareas it could not round-trip |
| `resetPageKeys` | boolean | no | give a fresh key to each page the earlier spec keys ambiguously |
| `includeCapabilities` | boolean | no | also read the app's capabilities (its theme among them) |
| `includeManaged` | boolean | no | also restore what the host's managed binding store proves (the explicit managed download; a local host only) |

## `app.teardown.plan`

Preview a teardown: list what removing an App Spec's app would delete, reading the environment and changing nothing.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec as read from app-spec.json (a legacy spec is migrated first) |

## `app.teardown`

Tear down an App Spec's app: delete what the spec declares from the environment, in dependency-safe order.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | any | yes | the App Spec, as the command line read and migrated it |
| `options` | any | no | { apply, allowDestructive, workspaceDir, env, engineRoute, tally }: what to do, where, and how the host prints |

## `data.plan`

Preview the sample-data steps a build would run: securing the seeded columns, then each table's rows and how many.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | object | yes | the App Spec, without its sampleData (the rows are read through environment.sampleRows) |
| `dataModelInRun` | boolean | no | true when the build's data-model phase runs before this one (it then secures the seeded columns itself) |

## `data.add`

Insert the spec's sample rows, parents first; a keyed group finds its rows already there and inserts only the missing ones.

Every App Spec feature the spec uses must be allowed (see the feature list below).

| Input | Type | Required | Description |
|---|---|---|---|
| `spec` | object | yes | the App Spec, without its sampleData (the rows are read through environment.sampleRows) |
| `dataModelInRun` | boolean | no | true when the build's data-model phase runs before this one (it then secures the seeded columns itself) |

## `data.fix`

Repair existing rows in bulk: plan a change (read only), apply or resume an approved plan, or revert an applied one.

| Input | Type | Required | Description |
|---|---|---|---|
| `verb` | string | yes | plan \| apply \| resume \| revert |
| `appDir` | string | yes | the app folder the plan is recorded under (<appDir>/.data-fix/<planId>/) |
| `planId` | string | no | apply, resume, revert: the plan id `plan` answered |
| `approve` | string | no | apply, resume: the plan digest the maker approved; revert: the revert digest its review answered |
| `appUniqueName` | string | no | the app whose build lease the writes run under |
| `workspaceDir` | string | no | the workspace of that app's build lease |
| `options` | any | no | { batchSize, maxThrottleWaitMs } |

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

## `ai.preflight`

Report which AI features are ready in the environment (or for one app), each feature's effective setting, and the admin actions for the ones that are off.

| Input | Type | Required | Description |
|---|---|---|---|
| `app` | string | no | the unique name of the app whose app-scope settings are read beside the environment's |

## `page.sharedCheck`

Name the other apps whose navigation shows a page, and say whether the user has confirmed an edit may reach every one of them.

| Input | Type | Required | Description |
|---|---|---|---|
| `pageId` | string | yes | the page (a GUID) the edit is uploaded to |
| `appId` | string | yes | the app (a GUID) the edit is made from, never named as another app |
| `confirmed` | array | yes | the unique names of the apps the user confirmed the change may reach (none is an empty list) |

## `page.baseCheck`

Compare a local page file with the page deployed and the base marker recorded beside the file.

| Input | Type | Required | Description |
|---|---|---|---|
| `pageId` | string | yes | the deployed page (uxagentproject id) the file is a copy of |
| `appId` | string | yes | the app the page is updated through |
| `file` | string | yes | the local page file, as the caller named it (its marker is beside it) |

## `table.lookupMetadata`

Read the lookup columns of tables, each with its complete target set and the concrete paths a page can filter a target through.

| Input | Type | Required | Description |
|---|---|---|---|
| `tables` | array | yes | the logical names of the tables to read, at least one, each read once |

## `app.commandStates`

List the modern command buttons of an app's tables, each with its stored state and whether a row-state edit may change it.

| Input | Type | Required | Description |
|---|---|---|---|
| `app` | string | yes | the app's unique name |
| `entity` | string | no | one table's logical name, in any letter case; without it, every table of the app |
| `location` | string | no | only the buttons of one bar: MainTab, HomeTab, ContextualTab |

## `connector.describe`

Read what a connector offers: its operations, one operation's parameters and response, or a tabular connector's columns.

| Input | Type | Required | Description |
|---|---|---|---|
| `form` | string | yes | the question: operations, operation, table |
| `connector` | string | yes | the connector's short name (shared_office365users) or its full API id |
| `connectionId` | string | yes | the connection's id, as list-connections prints it |
| `operation` | string | no | the operation id (form operation only) |
| `dataset` | string | no | the dataset (form table only, with table) |
| `table` | string | no | the table (form table only, with dataset) |

## `connection.list`

List the environment's connections and connection references, connections already bound by a reference first.

| Input | Type | Required | Description |
|---|---|---|---|

## `customApi.list`

List the Custom APIs a generative page can bind to: Global ones and those bound to the given tables, with their declared parameter kinds.

| Input | Type | Required | Description |
|---|---|---|---|
| `entities` | array | no | the page's tables (logical names) whose entity-bound APIs are listed too; none = Global APIs only |

## `language.list`

List the languages the environment has provisioned, with culture code, English name and text direction, and its base language.

| Input | Type | Required | Description |
|---|---|---|---|

## `table.list`

List the tables of the environment, or the ones a search names (by substring, or exactly by logical name), optionally only the custom or the standard ones.

| Input | Type | Required | Description |
|---|---|---|---|
| `terms` | array | no | search terms; each keeps the tables whose logical, schema or display name contains it (any letter case); none = every table |
| `exact` | boolean | no | with terms: only the tables whose logical name IS a term, and `missing` names the terms with no table |
| `type` | `custom` \| `standard` \| `all` | no | custom, standard or all (the default) |

## `solution.inspect`

Inspect a solution, read-only: its names, version, managed state and publisher, and optionally the artifacts the SDK can read of it, by kind.

| Input | Type | Required | Description |
|---|---|---|---|
| `solution` | string | no | the solution's unique name or id |
| `includeArtifacts` | boolean | no | also list the artifacts the SDK can read of it, by kind, and what it could not read |

## `spec.writeDoc`

Write the design document of an App Spec file (model-app-plan.md) beside it, or to the path the caller names.

| Input | Type | Required | Description |
|---|---|---|---|
| `specFile` | string | yes | the App Spec file (app-spec.json), as a path the host resolves from its working folder |
| `out` | string | no | where to write the document (default: model-app-plan.md beside the spec) |
| `envUrl` | string | no | the environment whose app roles to read and label the document with |

## `promotion.plan`

Plan promoting an app's solution package from a source environment to a target one, read-only: ready, refused (with every refusal) or unknown. Never applies it.

| Input | Type | Required | Description |
|---|---|---|---|
| `package` | string | no | the solution package (.zip) to promote, as the files port names it |
| `app` | string | no | the unique name of the app the package carries |
| `mode` | string | no | managed or unmanaged |
| `settings` | string | no | a deployment settings JSON file (the solution's settings template, its values filled in) |
| `requirements` | string | no | a JSON file holding the requirements list |
| `acknowledgeNonAtomicImport` | boolean | no | the maker accepts that the native import is not atomic |
| `overwriteUnmanagedCustomizations` | boolean | no | plan the import to overwrite unmanaged customizations |
| `publishWorkflows` | boolean | no | plan the import to publish workflows |
| `publishApp` | boolean | no | plan publishing the app |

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
| `method` | string | yes | the HTTP method (GET, POST, PATCH, PUT, DELETE), read in upper case |
| `path` | string | yes | the path under /api/data/v9.2/, with its query |
| `body` | any | no | the JSON body, or null for none |
| `includeHeaders` | boolean | no | answer the response headers too |
| `timeout` | number | no | the request timeout in milliseconds (the port's default when absent) |
| `confirm` | boolean | no | true to send a DELETE: one is refused without it |

## `dataverse.read`

Send one Dataverse Web API GET of a target the model-app download reads, once, and answer its status and data.

| Input | Type | Required | Description |
|---|---|---|---|
| `env` | string | yes | the Dataverse environment origin (https://<org>.crm.dynamics.com): the one the host is bound to |
| `path` | string | yes | the path under /api/data/v9.2/, with its query: a target the model-app download reads, never $batch |
| `includeHeaders` | boolean | no | answer the response headers too |
| `timeout` | number | no | the request timeout in milliseconds (the port's default when absent) |

## `solution.settings`

Write a solution package's deployment-settings template, or import a package with a settings file applied.

| Input | Type | Required | Description |
|---|---|---|---|
| `command` | `template` \| `import` | yes | template: write the settings file of a package; import: import a package with a settings file |
| `env` | string | no | the environment's origin (https://<org>.crm.dynamics.com); a template without it is made offline by pac |
| `solution` | string | no | template: the unique name of the solution to export from env |
| `packagePath` | string | no | the solution package (.zip): template reads it, import imports it |
| `outPath` | string | no | template: the file the settings template is written to |
| `force` | boolean | no | template: replace a file already at outPath |
| `settingsPath` | string | no | import: the deployment-settings file to apply |

## `dataverseOperation.list`

List the built-in Dataverse operations (WhoAmI, RetrieveVersion) a generative page may bind, from the reviewed catalogue.

| Input | Type | Required | Description |
|---|---|---|---|

## `connectionReference.create`

Create, or find and keep, a Dataverse connection reference (by logical name) for a connector, optionally bound to a connection and added to a solution.

| Input | Type | Required | Description |
|---|---|---|---|
| `env` | string | yes | the environment's origin (https://<org>.crm.dynamics.com) |
| `logicalName` | string | yes | the connection reference's logical name — its identity |
| `connectorId` | string | yes | the connector's API id, e.g. /providers/Microsoft.PowerApps/apis/shared_sharepointonline |
| `connectionId` | string | no | an existing connection to bind it to now; none leaves the binding as it is |
| `displayName` | string | no | the display name it is created with, or updated to |
| `solution` | string | no | the unique name of the solution it is created in, or added to |
| `authorized` | array | no | the consent keys for destructive changes (configurationAuthorizationKeys), e.g. rebinding it to another connection |

## `entities.provision`

Provision Dataverse tables, columns, choices, keys, relationships and sample rows from a provisioning document, or plan them (a dry run).

| Input | Type | Required | Description |
|---|---|---|---|
| `document` | any | no | the provisioning document: { solution, entities, relationships?, globalChoices?, sampleData?, languageCode? } |
| `apply` | boolean | no | write; without it the plan only (a dry run) |
| `sampleData` | boolean | no | also create the document's sample rows |
| `languageCode` | any | no | the label language (LCID) to write in, when given |

## `app.create`

Create a model-driven app that opens on the given generative pages, add it, its site map and its pages to a solution, and publish it when asked.

| Input | Type | Required | Description |
|---|---|---|---|
| `env` | string | yes | the environment's origin (https://<org>.crm.dynamics.com) |
| `name` | string | yes | the app's display name (at most 100 characters) |
| `solution` | string | yes | the unique name of an existing unmanaged solution the app, its site map and its pages join |
| `pageIds` | array | yes | the generative pages' ids, at least one, in the navigation's order |
| `uniqueName` | string | no | the app's unique name; derived from the name when not given |
| `description` | string | no | the app's description (at most 2000 characters) |
| `publish` | boolean | no | publish the app; without it the app is left unpublished |

## `page.upload`

Create, update or complete a generative page from its source file, publish it unless it is a draft, place it in an app's navigation when asked, and add it to a solution.

| Input | Type | Required | Description |
|---|---|---|---|
| `env` | string | yes | the environment's origin (https://<org>.crm.dynamics.com) |
| `codeFile` | string | yes | the page's source file (.tsx) |
| `compiledCodeFile` | string | no | not accepted: given at all, the upload is refused, because the page is compiled from the TypeScript in codeFile that the Griffel check reads |
| `appId` | string | no | the app the page is placed in, and whose pages lease the upload runs under |
| `pageId` | string | no | the page to update, or to complete when an earlier upload left it unfinished |
| `name` | string | no | the page's name |
| `nameFile` | string | no | a file holding the page's name |
| `dataSources` | string | no | the tables the page reads, comma-separated logical names |
| `clearDataSources` | boolean \| string | no | an update leaves the page reading no table: on for true or 'true'; false, 'false' or any other text is off |
| `prompt` | string | no | the prompt the page was made from |
| `promptFile` | string | no | a file holding the prompt |
| `agentMessage` | string | no | the agent's message about the page |
| `agentMessageFile` | string | no | a file holding the agent's message |
| `model` | string | no | the model id recorded with the page |
| `connectors` | string | no | a file holding the page's connector bindings, a JSON array |
| `actions` | string | no | a file holding the page's action bindings, a JSON array |
| `addToSitemap` | boolean \| string | no | place the page in the app's navigation: on for true or 'true'; false, 'false' or any other text is off |
| `overwriteDeployed` | boolean \| string | no | an update replaces a deployed page that changed since the base marker: on for true or 'true'; false, 'false' or any other text is off |
| `solution` | string | no | the unique name of the solution the page joins |
| `appDir` | string | no | the app's folder: its workspace holds the lease, the managed fence and the turn records |
| `draft` | boolean \| string | no | save the page (and its placement) without publishing it: on for true or 'true', off for false or 'false'; any other value is refused |
| `turnId` | string | no | the caller-held turn a retried upload resumes |

## `page.command`

Run one page command: list, download or describe pages, place a page in an app's navigation or take it out, delete a page, or prepare its compiler refresh.

| Input | Type | Required | Description |
|---|---|---|---|
| `verb` | `list` \| `download` \| `types` \| `add-to-app` \| `remove-from-app` \| `delete` \| `prepare-compiler-refresh` | yes | the command |
| `args` | object | yes | the command's arguments as the command line hands them on (scripts/genpage.js parseCommand); types takes its detail word, and the backend level detailLevel when given. Each command's are checked before anything is read, sent or leased (engine/features/pages/page-commands.js commandArgsProblems) |

## `configuration.recover`

Inspect, prepare or resolve the recovery of an interrupted default configuration create recorded in an app workspace; reads the environment with GETs only.

| Input | Type | Required | Description |
|---|---|---|---|
| `command` | `inspect` \| `prepare` \| `resolve` | yes | the command |
| `appDir` | string | no | the command line's --app-dir |
| `specFile` | string | no | the command line's --spec |
| `workspace` | string | no | the command line's --workspace |
| `env` | string | no | the command line's --env |
| `unit` | string | no | the command line's --unit |
| `resolution` | string | no | the command line's --resolution |
| `approvalToken` | string | no | the command line's --approval-token |
| `acceptCurrentPrivateState` | `true` | no | the command line's --accept-current-private-state, given bare |
| `acknowledgeUnknownDispatch` | `true` | no | the command line's --acknowledge-unknown-dispatch, given bare |
| `quarantineId` | string | no | the command line's --quarantine-id |
| `deploymentSettings` | string | no | the command line's --deployment-settings |
| `languageCode` | string | no | the command line's --language-code |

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
- `fieldSecurityProfiles` — field security profiles (who may read or change secured columns)
- `globalChoices` — global choices
- `relationships` — table relationships
- `forms` — main and quick-create forms
- `views` — views
- `charts` — charts
- `dashboards` — dashboards
- `businessRules` — business rules
- `businessProcessFlows` — business process flows
- `duplicateDetectionRules` — duplicate detection rules
- `commands` — command bar buttons
- `commandStates` — command visibility and enable rules
- `webResources` — web resources
- `pages` — generative pages
- `sampleData` — sample records
- `ai` — AI features (Copilot, prompts)
- `environmentVariables` — environment variables (protected configuration)
- `connectionReferences` — connection references (protected configuration)
- `customApis` — Custom APIs (protected configuration)
- `configurationIdentity` — identity of protected configuration items
- `createIdentity` — deterministic ids for created components
- `forms.declared` — managed form layouts (reconcile: declared)
- `dashboards.declared` — managed dashboards (reconcile: declared)
- `businessRules.declared` — managed business rules (reconcile: declared)
- `businessProcessFlows.declared` — managed business process flows (reconcile: declared)
- `views.declared` — managed views (reconcile: declared)
- `charts.declared` — managed charts (reconcile: declared)
- `webResources.declared` — managed web resource content (reconcile: declared)
- `commands.managed` — managed command bars (keyed commands)
- `webResources.script` — web resources a browser can run as code (script, HTML, XSL, SVG, XML)
- `forms.events` — form event handlers
