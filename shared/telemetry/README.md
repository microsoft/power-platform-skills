# Shared 1DS Telemetry Library

Canonical source for 1DS telemetry used by plugins in this repo. Each adopting plugin keeps a physical copy of this library in its own tree at `plugins/<plugin>/scripts/lib/telemetry/lib`, so plugin-host installs and Windows checkouts never depend on symlink behavior.

`shared/telemetry/lib` is the canonical source. Per-plugin copies must be refreshed from it whenever the shared library changes. Each plugin keeps its own real `ikey.json` next to the copied library.

Zero npm dependencies. Node stdlib only.

For the repository-level user disclosure, see [Telemetry](../../README.md#telemetry).

---

## What it does

Usage telemetry over the 1DS Common Schema 4.0 envelope. All
adopters emit `skill_started`; plugins may also emit allowlisted configuration,
validation, and completion events. A detached dispatcher child resolves the
destination iKey + collector URL (env override → plugin `resolver.js` → static
key in `ikey.json`), then POSTs the event; the process that emitted it returns
before the POST happens. If the dispatcher cannot start or exits before reading
the event, telemetry is dropped without interrupting the caller.

```
hook (~5ms when disabled, ~3-5s otherwise — incl. when the user opted out)
  │
  └─ fireAndForget(event, opts)         ← shared/telemetry/lib/emit-spawn.js
       │
       └─ spawn(emit-dispatcher.js, detached)   ← runs in background, in the root of its own drive
                                                   (never the caller's folder, which it would keep locked on Windows)
            ├─ read ikey.json (null/unreadable → HARD OFF)
            ├─ kill switch (cfg.disabled) → exit   ← HARD OFF: no local log, no POST
            ├─ sanitizeData (FIELD_TYPES allowlist)
            ├─ appendLocal({time,name,data}) → telemetry/<plugin>/sessions/<sessionId>/events.jsonl   ← ALWAYS (the mirror)
            ├─ user opt-out (env var POWER_PLATFORM_SKILLS_TELEMETRY_<PLUGIN>_OPTOUT=1 OR config.json choice "off"; env wins) → exit (mirror written, no POST)
            ├─ resolve destination → iKey + collector_url   ← resolver.js (plugin) or static key
            ├─ iKey missing/placeholder → exit (mirror already written, no POST)
            ├─ build CS4.0 envelope (same time + sanitized data)
            └─ HTTPS POST to the resolved collector_url
```

The local log is the on-disk **mirror** of what is (or would be) sent to Kusto:
each line is `{time, name, data}` where `data` is the sanitized payload whose
field names ARE the Kusto column names. It is written for **every** event that
clears the repo `disabled` kill switch — irrespective of whether a real iKey is
resolved **and** irrespective of the user opt-out. Only the repo
`disabled: true` kill switch (or a missing/unreadable `ikey.json`) produces zero
side effects.

The per-plugin user opt-out (`config.json` `telemetry[<plugin>] === "off"`, set
via `/<plugin>:telemetry off`) suppresses **transmission**, not the local
diagnostic mirror — so an opted-out run still writes the session's `events.jsonl`
(and pays the same event-building cost as an enabled run), it just never POSTs.

The mirror is laid out per-plugin, per-session at
`~/.power-platform-skills/telemetry/<pluginName>/sessions/<sessionId>/events.jsonl`,
so a user can hand over one self-contained file per problem. Session directories
older than 14 days are pruned best-effort: when a new session starts and the last
sweep is at least 15 minutes old, one sweep runs. A sweep that starts a new pass reads
the next part of the sessions folder's listing (up to 100,000 entries), first skipping,
by name only, the entries earlier passes already read; when the listing reaches its end,
the next pass starts again from the top. Each sweep checks up to 2,000 directories, and
whatever it does not reach is saved to `.prune-queue`, so the next sweep resumes there
without reading the folder again. The queue holds folder names only (about 4 MB for
100,000 typical session ids), is written only when a pass needs more than one sweep, and is
deleted when the pass finishes; a queue that could not be deleted is removed by the
next sweep. Everything one sweep does, listing, skipping and removing its own leftover
temporary files included, stops starting new work after about 250 ms: the budget is
checked before the sweep starts on another entry or file, not inside that work, so the
one in progress (for example removing a large folder, or a leftover file's two metadata
reads and removal) can overrun it. In a folder so large that every sweep spends its
budget listing, a leftover temporary file can stay until a sweep has budget left; such
files are never read, but they take disk space until then.
When no sweep is due, retention adds one small file read to a new session. A session
directory is removed only when its `events.jsonl` is older than 14 days, or, if it has
none, the directory itself is;
a directory whose `events.jsonl` is a link, a folder or anything else that is not a
regular file is kept. On a machine with more session directories than one sweep
covers, an expired directory can remain past 14 days until a pass reaches it. Every
directory is reached within one trip through the listing only if the listing order
stays the same between passes; if the order changes, coverage is best-effort. A
sessions folder so large or slow that a sweep cannot even skip to where the last pass
stopped within its budget is cleaned only as far as one sweep reads. Besides the queue,
the sweep keeps `.prune-state.json` (time of the last sweep and where to continue) and
`.prune.lock`. The lock only avoids duplicate work: a run releases only its own lock,
though a run paused for more than five minutes between checking and removing it can
remove a newer run's lock. Two sweeps that overlap are harmless; neither removes
anything a single sweep would keep. A lock left by a run that stopped, a state file or
lock dated in the future after a clock change, or a state file that cannot be parsed
does not hold clean-up off. These files are written complete under a temporary name
and then renamed (the lock: linked) into place, and are checked without following links
just before each use (a check another process could race; this clean-up does not
defend against that). If something other
than a regular file (a folder, a link) is at one of their names, clean-up is skipped
and that object is left alone. A session entry that is a link or junction is never
followed or removed.
An individual session log is rotated to `events.<stamp>.old` if it ever exceeds 10 MB.

### Current adopters

The committed `disabled` value in each plugin's `ikey.json` determines whether
that plugin currently emits telemetry. A user command or environment-variable
choice cannot override `disabled: true`.

| Plugin | Committed state | Current behavior | Plugin-specific fields |
|---|---|---|---|
| Power Pages | `disabled: false` | Enabled and default-on for transmission. Organization-based geo routing selects a regional collector; without an organization ID, the configured US default is used. Events are written to the local mirror even after a user transmission opt-out. | `eventInfo.aadObjectId` when PAC exposes the signed-in user's Entra object ID; `eventInfo.framework` when the Power Pages code-site framework can be determined; `eventInfo.auditPermissions` (aggregate, identity-free) on the `audit-permissions` completion event; `eventInfo.auditPermissionsFeedback` (user-submitted issue answers, identity-free, sent from the audit report in the browser) on the `audit-permissions` feedback event. |
| Mobile Apps | `disabled: false` | Enabled and default-on for transmission. Its project environment selects the regional collector. Until that cluster is resolved, events remain in the local mirror and are not transmitted. | Optional organizational `tenantId`, `orgId` and `eventInfo.environmentId`; no signed-in user object ID. Also records `eventInfo.invocationSource`, random per-project `eventInfo.appInstanceId` (or `null` outside a prepared project), optional validated checkpoint `eventInfo.additionalInfo`, and `eventInfo.appInsightsSelection`. |
| Model Apps | `disabled: false` | Enabled and default-on for transmission. A public-cloud organization is geo-routed to the US or EU collector (US default only without an organization ID; an organization whose geo cannot be determined is not transmitted); a sovereign or internal PAC cloud is routed from the cloud stamp alone, never to a public collector; an unrecognized cloud, or a signed-in organization with no cloud, is not transmitted. Events are written to the local mirror even after a user transmission opt-out. | No signed-in user object ID. `skill_started` can include `orgId` and `tenantId` when PAC is signed in. `skill_completed` (app build and page upload) adds `outcome`, `durationMs`, `errorClass` and the approved `eventInfo` below, with the target environment's `orgId`/`tenantId`. |
| PCF | `disabled: false` | Enabled and default-on for transmission. Shares Model Apps' tenant and keys through a byte-identical config; routes as model-apps does. Uses `clientType: "PcfAIPlugin"` with `pluginName: "pcf"` in the shared Power Apps client `event` stream; keeps its local mirror after transmission opt-out. | No signed-in user object ID. `skill_started` carries base fields only (including `orgId`/`tenantId` when PAC is signed in). `skill_completed` (control push) adds `outcome`, `durationMs`, `errorClass` and the approved `eventInfo` below. |
| Power Automate | `disabled: false` | Enabled and default-on for transmission. Its resolver returns a destination only for public cloud, so sovereign-cloud events stay in the local mirror. Organization-based geo routing selects the US or EU collector; without an organization ID, the configured US default is used. Events are written to the local mirror even after a user transmission opt-out. | `eventInfo.aadObjectId` when PAC exposes the signed-in user's Entra object ID. The plugin's bundled MCP server and CLI emit on the same stream and additionally record `outcome`, `durationMs`, `errorClass`, and `errorCode`, a random per-invocation `correlationId` and per-process `sessionId`, and `envId`/`envLocation`/`envRegion`. Error messages are never recorded. |
| Power Apps Mobile Extension | `disabled: false` | Enabled and default-on for transmission. Records starts for 12 workflow skills, not the telemetry control or generated native controls/PCFs. Public-cloud organizations resolve to US or EU; unknown authenticated regions and unsupported clouds remain local-only. Without usable PAC identity, the US default is used. User transmission opt-out retains the local mirror. | `eventInfo.aadObjectId` when available from PAC, with optional `orgId` and `tenantId`. No other nested `eventInfo` fields. Uses fixed `clientType: "power-apps-mobile-extension"` and `pluginName` in the shared `event` stream. |

### Custom routing (the resolver contract)

The destination iKey/collector is **not** hard-coded, and the shared library is
routing-agnostic. A plugin may drop a `resolver.js` next to its `ikey.json` to
own that decision:

```js
module.exports = {
  // async; may do network I/O (must cache). Returns { iKey, collectorUrl } or null.
  async resolve({ event, cfg, cloud, configDir }) { /* ... */ },
  // optional sync fast-gate so hooks skip the ~3-5s pac shellout when unprovisioned.
  isProvisioned(cfg) { return true; },
  // optional: reshape the wire envelope for a tenant that ingests a different schema.
  // `data` is the already-sanitized allowlisted payload. Throwing or returning nothing
  // sends nothing (fail closed); the local mirror is unaffected.
  formatEnvelope({ eventName, time, data, iKey, eventStreamName }) { /* ... */ },
};
```

Model Apps uses `formatEnvelope` to send the Power Apps client `event` shape
(`app_Name`, `clientType: "ModelAppsAIPlugin"`, `event_Name`, `session_Id`, and the
remaining fields as a `customDimensions` JSON string) because its tenants ingest only
the `event` stream.

The dispatcher discovers it by convention (a `resolver.js` sibling of `ikey.json`)
and resolves the destination by precedence: env override (test seam) →
`resolver.js` → static `instrumentationKey`/`collector_url` in `ikey.json` → none.
The power-pages plugin ships a `resolver.js` that does Artemis geo + cloud-stamp
region routing; that implementation lives entirely in
`plugins/power-pages/scripts/lib/telemetry/region/` — the shared library knows
nothing about it.

Mobile Apps also owns its routing implementation. Its custom dispatcher and
resolver select a configured regional collector from the prepared project's
resolved Power Platform environment. If no valid project cluster is available,
the sanitized event remains in the local mirror and transmission is deferred.

## What is sent

Every event carries a fixed allowlist enforced by `lib/events.js`. Field names match the destination Kusto column names (camelCase).

**Identity / context (on every event):**

- `pluginName`, `pluginVersion` — read from the plugin's `.claude-plugin/plugin.json`
- `sessionId` — random UUID generated once per Node process; not persisted
- `correlationId` — a per-start unique ID generated inline at emit time
- `osName`, `osVersion` — `process.platform` and OS release string
- `nodeVersion` — major version only, e.g. `v22`

**PAC + agent (when available, otherwise omitted):**

- `orgId`, `tenantId` — Dataverse org GUID and Entra tenant GUID, read from `pac auth who` if the user is signed in. Power Pages and Power Automate hooks use `orgId` for organization-based region routing; Model Apps and PCF can include both fields. Mobile Apps prefers verified project context and only uses cloud-compatible PAC attribution as a fallback (see below). Power Automate core MCP/CLI events can include a tenant GUID from `FLOWAGENT_TENANT_ID`, but not an organization ID.
- `pacCliVersion` — semver from `pac --version`
- `aiAgentName`, `aiAgentVersion` — host AI agent detected via env in the hook process before the detached dispatcher is spawned. Claude Code (`CLAUDECODE=1`) reports `Claude Code` with the version read from its installed `package.json` via `CLAUDE_CODE_EXECPATH`; that `package.json` only exists for npm-global installs, so when it can't be read (e.g. the native installer's standalone binary) the version falls back to the dotted semver parsed out of `AI_AGENT` (`claude-code_<maj>-<min>-<patch>_agent`), which Claude Code sets regardless of install method. GitHub Copilot CLI (`COPILOT_CLI=1`) reports `Copilot CLI` with the version from `COPILOT_CLI_BINARY_VERSION` or `COPILOT_CLI_VERSION`. Codex, OpenCode, Hermes, and OpenClaw are detected from their agent-specific env flags/version variables (`CODEX_*`, `OPENCODE_*`, `HERMES_*`, `OPENCLAW_*`) or from `AI_AGENT` when it includes a recognizable agent name. Explicit `AI_AGENT_NAME` / `AI_AGENT_VERSION` env vars override detection (used for testing); when `AI_AGENT_NAME` is set but `AI_AGENT_VERSION` is empty, the version is backfilled from whichever detector matches.

**Per-event:**

- `skillName` (on every event)
- `eventInfo` — caller-supplied JSON object (dynamic Kusto column). Approved plugin schemas are:

  **Power Pages**

  - `aadObjectId` — the signed-in user's stable Entra ID / AAD directory object ID, parsed from `pac auth who`, when available. Omitted when `pac auth who` does not surface an object ID.
  - `framework` — the SPA framework of the Power Pages **code site** the skill is running against, drawn from the closed set `react`, `vue`, `angular`, `astro`. Omitted unless the working directory resolves to a site with a `powerpages.config.json`.
  - `auditPermissions` — present only on the `audit_permissions_run_completed` event, emitted once per `audit-permissions` run when it produces its HTML report or reaches a controlled failure. It is built by a deterministic allowlist-only emitter (`plugins/power-pages/scripts/emit-audit-permissions-telemetry.js`) and must pass a closed outbound gate (`plugins/power-pages/scripts/lib/audit-telemetry-gate.js`) immediately before dispatch; raw report values are never copied into it. Every string is a fixed enum value or a random UUID v4, and every number is a bounded count, score, or version.
    - Always: `schemaVersion` (`1`), `auditRunId` (random per-run UUID v4, not derived from any site, user, or environment value), and `reportGenerated` (boolean).
    - Success (`outcome: success`, `reportGenerated: true`, recorded only after the final HTML report passes semantic validation): `scoringStatus` (`complete` | `partial`), `verdict` (`safe_to_go` | `needs_revision` | `not_scored`), `majorIssueCount`, `minorIssueCount`, `totalIssueCount`, `categories` (`overExposure`, `underExposure`, `correctness`, each `{ major, minor }`), `dimensions` (`intentCoverage`, `privilegeCalibration`, `scopeCorrectness`, `roleCompleteness`, `tableCoverage`, `anonymousAccessHygiene`, `dataModelAlignment`, `internalConsistency`, `securityPosture`, each `{ major, minor }`), `majorRootCauses` (`permissions`, `mixed`, `dataModel`, `webApiCode`, `webApiSettings`, each a count), and, when scoring is complete, `scores` (`overExposure`, `underExposure`, `correctness`, each 1–5).
    - Failure (`outcome: failure`, `reportGenerated: false`): `failureStage` only, one of `site_verification`, `configuration_gathering`, `schema_validation`, `relationship_discovery`, `audit_checks`, `scoring`, `root_cause_attribution`, `report_rendering`, `report_validation`, `metrics_validation`, or `unknown_controlled_failure`.

    The completion event also carries the top-level `outcome` and `durationMs` fields. It deliberately omits `orgId`, `tenantId`, `aadObjectId`, and `framework`, so it routes to the configured default region, and it never includes site, environment, table, role, permission, path, finding, or report text.
  - `auditPermissionsFeedback` — present only on the `audit_permissions_feedback_submitted` event. It is user-initiated and **sent directly from the audit HTML report in the user's browser**, not through the Node dispatcher, so it has no local mirror. For each issue the user can answer **Useful? Yes / No** and select **Fix this**, then select **Submit**; the page POSTs one event to the plugin's default-region collector as a CORS simple request (`?cors=true&content-type=application/x-json-stream&client-id=NO_AUTH&apikey=<public instrumentation key>`, `text/plain` body). The render script (`plugins/power-pages/scripts/render-audit-report.js`) enables the **Useful?** question and the collector settings only when the report has an audit run id, the repo kill switch is off, a key is provisioned, and the user has not opted out of transmission (env var or `config.json`); otherwise the report cannot send (the **Fix this** selection still works locally and is never sent). Immediately before sending, the page validates the whole event against a closed schema (`validateFeedbackEvent` in the report template, mirrored by `plugins/power-pages/scripts/lib/audit-feedback.js`; tests prove both accept and reject the same events) and sends nothing on any mismatch.
    - Event fields: only `eventName`, `eventType` (`Trace`), `severity` (`Info`), `pluginName`, `pluginVersion`, `skillName` (`audit-permissions`), random `sessionId` and `correlationId`, and `eventInfo`. No OS, Node, agent, PAC, organization, tenant, or user fields; join to the run's completion event on `auditRunId` for those.
    - `schemaVersion` (`2`), `auditRunId` (the same random run UUID v4 as the run's completion event), `totalIssueCount` (1–999), `answeredIssueCount`, `usefulYesCount`, `usefulNoCount`, `wantsFixCount`.
    - `issues` — 0 to 100 answered issues, sorted by `issueId`, each exactly `{ issueId, category, dimension, severity, useful, wantsFix }`: `issueId` is a 64-character lowercase SHA-256 hex digest of a fixed prefix, the report's random `REPORT_ID` (generated by the renderer for every report), and the finding's canonical code (for example `AH1`), dimension, and severity — never of titles, tables, or other site content; it is identical on every submission of the same report and unique to that report; `category` is `over-exposure`, `under-exposure`, or `correctness` and must be the one category of the given `dimension` (one of the nine audit dimensions in kebab-case, for example `anonymous-access-hygiene`); `severity` is `major` or `minor`; `useful` is `yes`, `no`, or `null` (not answered); `wantsFix` is a boolean. An issue with `useful: null` and `wantsFix: false` is never sent. An event with an empty `issues` list (`answeredIssueCount: 0`) is sent only after an earlier submission for the same report, when the user clears every answer, so the latest event per `auditRunId` always reflects the user's current answers; a report that was never answered sends nothing. When more than 100 issues are answered, no answers event is sent.

    The answers event never includes site, environment, table, role, permission, path, finding, or report text. Every explicit **Submit** sends the current answers, even if they are unchanged (another tab of the same report may have sent different ones), so a run can have several identical events; use the latest event per `auditRunId`. `eventInfo` arrives as a JSON string: query it with `parse_json(eventInfo).auditPermissionsFeedback` and `mv-expand` its `issues` array. Early test events used `schemaVersion` `1` (`vote` instead of `useful`/`wantsFix`); filter on `schemaVersion == 2`.

  - `designEval` — present only on the `design_eval_run_completed` event, emitted once per `/design-eval` evaluation round (a re-evaluation after fixes is a new round) when it produces its report or reaches a controlled failure. The emitter (`plugins/power-pages/scripts/emit-design-eval-telemetry.js`) reads the run's `grade.json` itself and keeps only numbers and enum values; the event must pass a closed outbound gate (`plugins/power-pages/scripts/lib/design-eval-telemetry-gate.js`) immediately before dispatch. Every string is a fixed enum value, a random UUID v4, or the checklist version (`x.y.z`); every number is a bounded count, a duration, or a score.
    - Always: `schemaVersion` (`1`), `evalRunId` (random per-round UUID v4), `entryPoint` (`create_site` | `direct`), and `reportGenerated` (boolean).
    - Success (`outcome: success`, `reportGenerated: true`): `rerun` (boolean, an earlier graded run exists for the site), `catalogVersion`, `verdict` (`ready` | `not_ready` | `incomplete`), `issues` (`{ major, minor, gates }`), `categories` (`message`, `usability`, `craft`, each `{ score, major, minor }`; `score` is 1–5 or `null`), `accessibility` (`result`: `pass` | `fail` | `incomplete`, and the `mustFix`, `shouldFix`, `verify`, `bestPractice` counts), `platformFit` (`not_requested` | `pass` | `issues` | `fail`), `coverage` (`users`, `pages`, `pagesFailed`, `tasks`, `tasksCompleted`), and `timing` (`collectMs`, `gradeMs`, and `judgeMs` when known).
    - Failure (`outcome: failure`, `reportGenerated: false`): `failureStage` only, one of `site_resolution`, `collection`, `judging`, `grading`, or `unknown_controlled_failure`. A report that cannot be reduced to the closed schema is recorded as a `grading` failure rather than sent.

    The completion event also carries the top-level `outcome` and `durationMs` fields. Like the audit completion event it omits `orgId`, `tenantId`, `aadObjectId`, and `framework`, and it never includes the site name, URL, routes, page or issue text, user names, or paths. The invocation itself is the generic `skill_started` event for `design-eval`.
  Each key is omitted independently when its source is unavailable; `eventInfo` itself is omitted only when every key would be absent.

  **Power Automate**

  - Hook `aadObjectId` — the signed-in user's Entra object ID, when PAC exposes it.
  - Its separate core MCP/CLI event schema records tool/command identity,
    outcome, duration, error class/code, random session/correlation IDs,
    system/agent versions and environment GUID/location/region. Core events
    do not carry organization or Entra user object IDs. See the plugin's
    [bundled telemetry guide](../../plugins/power-automate/references/telemetry.md)
    for the separate routing and log-retention rules.

  **Mobile Apps**

  - `invocationSource` — one of `prompt`, `pretool`, or `checkpoint`.
  - `appInstanceId` — a random per-project UUID, or `null` outside a prepared project.
  - `environmentId` — optional Power Platform environment GUID from the resolved project, never from PAC.
  - `additionalInfo` — optional author-defined checkpoint metadata, restricted to `snake_case` and at most 64 characters.
  - `appInsightsSelection` — `enabled` or `disabled`, emitted by the `/setup-app-insights` skill.

  Mobile Apps can include a resolved project `tenantId` and a verified Dataverse `orgId`. If neither the environment nor the tenant is resolved and transmission is enabled, `pac auth who` can supply tenant and organization GUIDs only for a compatible project cluster. The five-minute local cache retains the cloud label for this check, not for transmission. Mobile Apps never includes an Entra user object ID.

  **Model Apps and PCF** (`skill_completed` only)

  Sent by the scripts that change an environment when they finish: the model-apps app build (`app-builder`) and page upload (`genpage`), and the pcf control push (`pcf`). Built by `scripts/lib/telemetry/skill-completed.js` (pcf carries a verbatim copy), whose allowlist drops every key and value not listed here:

  - `schemaVersion` (`1`) and `operation` — `app-build`, `page-upload` or `control-push`.
  - App build: `scope` (`full`, `staged` for a `--stage`/`--only`/`--skip`/`--from`/`--to` run, `changed-only`), `publish` (boolean), `verify` (`passed`, `failed`, `not-run`), and `steps` — for each build phase that ran, `{ ok, skip, error }` step counts (`ok` created or changed, `skip` already present, `error` failed or withheld). Phase names are the engine's fixed set (`solution`, `data-model`, `views`, `forms`, `app-shell`, `pages`, `publish`, …), never a table, form, view or app name.
  - Page upload: `page` (`created`, `updated`, `unchanged`), `placedInApp` and `addedToSolution` (booleans).
  - Control push: `incremental` (boolean), `registration` (`verified`, `not-verified`, `skipped`) and `steps.push`.
  - On a failure, `haltPhase` (one of the phase names above, or `preflight`/`push`), with the top-level `errorClass` one of `auth`, `invalid-input`, `locked`, `halted`, `verify-failed`, `deploy-failed`, `timeout` or `unexpected`.

  The completion event also carries the top-level `outcome` and `durationMs`. Its `orgId` and `tenantId` are those of the environment the script targeted — the organization from one `WhoAmI` request (three-second budget) and the tenant from the `tid` claim of the Azure CLI token that request was accepted with — not PAC's active profile; no user claim is read. If the `WhoAmI` is refused, fails or times out, neither ID is sent. A user who opted out of transmission gets no lookup, so their local mirror records the event without those two IDs. The event's routing cloud is read from the environment's host, and a host outside the known Dataverse families is not transmitted. Scripts run outside the hooks that see the agent's session, so each completion carries its own random `sessionId`.

  The shared dispatcher used by Power Pages and Model Apps sends `eventInfo` as a JSON **string** (re-serialized by `emit-dispatcher.js`, not the local mirror) because the tenant-side field mapping flattens `data.<key>` to a single `data_<key>` leaf and does not recurse into nested objects. The Kusto side must `parse_json()` / `todynamic()` it back into a dynamic value. The Mobile Apps custom dispatcher serializes the sanitized event fields into the Power Apps `event` stream's `customDimensions`; its local mirror also keeps the structured object.

  `FIELD_TYPES` enforces only that `eventInfo` is a structured JSON value; it does **not** enforce nested keys. Callers **MUST** restrict it to the documented schemas above. Power Pages `framework` is restricted to its closed set and describes only the scaffold, not a user, project, or site. Mobile Apps `appInstanceId` is randomly generated and is not derived from an app name, environment, tenant, organization, or user. Model Apps and PCF completion fields are enums, booleans and counts only. Callers **MUST NOT** add other personal data, prompts, project or site identifiers, paths, URLs, credentials, or arbitrary caller payloads. Any proposed expansion requires review and approval, plus updates to this privacy disclosure, the documented event schema, and tests before code emits the new field.

  `emitSkillStartedFromPrompt(promptText, opts)` accepts an optional `opts.eventInfo` so a plugin can contribute its own approved keys from the `UserPromptSubmit` hook. It takes either a plain object or a **thunk** returning one; the thunk is preferred, and is invoked only *after* the slash-command, `disabled`, and `isProvisioned` gates pass — that hook fires on every user prompt, so any real work (filesystem probing, shellouts) must not run on untracked prompts. A thunk that throws contributes nothing and never blocks the event. Non-object values (including arrays) are ignored.

Power Pages additionally emits:

- `skill_configured` for approved `create-site` and `add-localization`
  configuration. Create-site records framework, canonical content locale,
  fixed purpose/audience categories, and whether the choice came from the
  initial request or a prompt. Localization records framework, operation,
  invocation source, existing-setup flag, mode, canonical default/added/resulting
  locales, package name/version/selection/verification, and `agent` versus
  `blank` translation population.
- `localization_package_validation` for each package-validation attempt. It
  records intended canonical locales, package/mode selection, validation
  status, prerelease/unverified flags, and stable failure codes. Raw npm errors,
  exception messages, and evidence URLs are never included.
- `skill_completed` only for Power Pages `add-localization`. It records outcome,
  duration, a stable error class on failure, validation outcome, readiness
  status, configured/unavailable locale counts, and translation method.

Locale telemetry strips private-use (`-x-*`) and extension sequences before
emission. Private-use-only identifiers are dropped.

## What is NEVER sent

File paths, cwd, env vars, site names, site descriptions, page/route/component
names, free-text requirements, Dataverse URLs, stack traces, `err.message` text,
raw npm errors, evidence URLs, skill arguments, tool inputs, prompt text,
usernames, hostnames, or private-use locale subtags.

The dispatcher runs a defense-in-depth allowlist filter against `FIELD_TYPES` before serializing, so any top-level field that bypasses the builders is dropped before it reaches the wire. This filter does not inspect nested `eventInfo` keys; the caller restriction above is part of the telemetry contract.

## Privacy posture

- **Shipped state is per plugin.** The committed `ikey.json` controls whether a
  plugin is enabled or hard-disabled; see [Current adopters](#current-adopters).
  A hard-disabled plugin produces no network or local telemetry side effects.
- **Enabled plugins are default-on for transmission.** There is no first-run
  prompt. A plugin that ships `disabled: true` remains hard-off regardless of a
  user's saved telemetry choice.
- **Identifiers.** Power Pages and Power Automate hooks, Model Apps and PCF can include the Dataverse organization GUID (`orgId`) and Entra tenant GUID (`tenantId`) when PAC is signed in. Power Pages and Power Automate hooks can also include the signed-in user's Entra object ID (`eventInfo.aadObjectId`) when PAC exposes it. Power Automate core MCP/CLI events can include a tenant GUID and environment GUID/location/region, but not organization or Entra user object IDs. Mobile Apps can include environment, tenant and organization GUIDs, but not user object IDs. The local diagnostic mirror retains the same fields as the event produced by each plugin.
- **Authenticated scenario.** When an adopter has the authentication or project-environment context required by its routing implementation, the resolved cloud and geo select the corresponding configured regional collector. Depending on the adopter's documented schema, the transmitted event may include End User Pseudonymous Information (EUPI) or Organization Identifiable Information (OII).
- **Unauthenticated or unresolved scenario.** Hook identity fields derived from PAC are absent when PAC provides no authentication context. Power Automate core tenant metadata, if supplied separately, does not depend on PAC. Destination behavior when routing context is unavailable is adopter-specific: configurations with a default region use that configured destination, while configurations that require a resolved project cluster retain the event in the local mirror and do not transmit it until a valid cluster is available. Power Automate hooks additionally require positively identified public cloud; its core events require a recognized environment location and positively identified commercial cloud. The event can still contain the allowlisted operational and system metadata and separately documented non-identity plugin-specific fields.
- **Opt out of transmission** via `/<plugin>:telemetry off` (per-user, per-plugin). This writes `telemetry[<plugin>] = "off"` into `~/.power-platform-skills/config.json` and stops the network POST to the collector — **nothing leaves the machine** — but the local diagnostic mirror (a per-session `events.jsonl`) is still written so the user/developer can see exactly what would have been sent. It is therefore an opt-out of *transmission*, not of local logging. CI/headless can opt out by writing that file directly. Re-enable with `/<plugin>:telemetry on`.
- **Opt out for automation** via the per-plugin opt-out env var
  `POWER_PLATFORM_SKILLS_TELEMETRY_<PLUGIN>_OPTOUT` (e.g.
  `POWER_PLATFORM_SKILLS_TELEMETRY_POWER_PAGES_OPTOUT=1`). Set it to `1` or `true`
  (the dotnet `*_TELEMETRY_OPTOUT` convention) to disable transmission; it only
  disables, never re-enables. It has the **highest precedence** — it overrides a
  persisted `config.json` choice and `/<plugin>:telemetry on`. The dispatcher reads
  it inside the transmission gate, after the local mirror is written, so it
  suppresses transmission only — the local mirror is still written.
- **Repo-side kill switch (true hard-off).** `ikey.json` carries a `disabled` flag. When `true` (or when `ikey.json` is missing/unreadable), every entry point — hooks, `emit-from-prompt`, and the dispatcher — short-circuits BEFORE any PAC shellout or process spawn, so there is **no POST and no local log**. Ship `true` and flip to `false` only after the tenant-side Kusto stream and annotation are provisioned.

The `disabled` flag is checked at every layer that could perform user-facing work: the pretool/posttool hooks and `emit-from-prompt.js`. A disabled plugin emits zero side effects. The per-plugin user opt-out, by contrast, is enforced inside the detached dispatcher AFTER the local mirror is written — so an opted-out run still produces the session's `events.jsonl` (and incurs the same event-building cost as an enabled run) but never transmits.

---

## Layout

```
shared/telemetry/
├─ ikey.json                 # placeholder template config (each plugin keeps its own real ikey.json)
├─ lib/
│  ├─ events.js              # FIELD_TYPES allowlist + event builders
│  ├─ emit-spawn.js          # fireAndForget — spawn detached dispatcher
│  ├─ emit-dispatcher.js     # detached child — kill switches, opt-out, destination resolve (resolver.js or static key), sanitize, POST
│  ├─ emit-from-prompt.js    # UserPromptSubmit hook helper — detect slash command + emit skill_started
│  ├─ resolver-loader.js     # discovers an optional plugin resolver.js next to ikey.json
│  ├─ user-config.js         # reads/writes the per-plugin telemetry opt-out in config.json
│  ├─ telemetry-config.js    # CLI behind /<plugin>:telemetry on|off|status
│  ├─ pac-auth.js            # parses `pac auth who` for orgId / tenantId / cloud
│  ├─ agent-info.js          # detects AI agent host + reads `pac --version`
│  ├─ session.js             # per-process session UUID
│  ├─ prompt-detector.js     # parses `/plugin:skill` slash commands from prompt text
│  ├─ scrubber.js            # legacy text-scrubbing helper (unused by default — kept for callers that need it)
│  └─ local-log.js           # appends every emitted event to ~/.power-platform-skills/telemetry/<plugin>/sessions/<sessionId>/events.jsonl (irrespective of iKey), with 14-day session retention and a 10 MB per-session rollover
└─ tests/                    # node:test coverage for every module above; CI: .github/workflows/shared-telemetry-tests.yml
```

---

## Adopting in a new plugin

These steps assume your plugin already lives under `plugins/<your-plugin>/` with a `.claude-plugin/plugin.json` and `hooks/hooks.json`.

### 1. Copy the library

Copy `shared/telemetry/lib` into `plugins/<your-plugin>/scripts/lib/telemetry/lib`.

Use a physical directory, not a Git symlink. Some Windows checkouts and plugin hosts materialize symlinks as plain link files, which makes hook-time `require()` calls fail before the dispatcher can write the local diagnostic log. Any recursive copy command is fine; examples:

```powershell
$target = "plugins/<your-plugin>/scripts/lib/telemetry/lib"
Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item -LiteralPath "shared/telemetry/lib" -Destination $target -Recurse -Force
```

```bash
target="plugins/<your-plugin>/scripts/lib/telemetry/lib"
rm -rf "$target"
mkdir -p "$(dirname "$target")"
cp -R shared/telemetry/lib "$target"
```

Now `scripts/lib/telemetry/lib` is self-contained inside the plugin directory. Commit the copied files together with any shared library change.

### 2. Configure `ikey.json`

Create `plugins/<your-plugin>/scripts/lib/telemetry/ikey.json` as a real file (it carries this plugin's config, distinct from `shared/`'s placeholder).

**Tier 1 — one static key (no routing).** Create a flat
`plugins/<your-plugin>/scripts/lib/telemetry/ikey.json`:

```json
{
  "instrumentationKey": "<your 1DS instrumentation key>",
  "collector_url": "https://<region>-mobile.events.data.microsoft.com/OneCollector/1.0/",
  "event_stream_name": "<your Kusto stream / annotation name>",
  "disabled": true
}
```

No resolver needed — the dispatcher uses the static `instrumentationKey` / `collector_url`.

**Tier 2 — bring your own routing.** Shape `ikey.json` however your resolver wants,
and drop a `resolver.js` next to it implementing `resolve()` (and optionally
`isProvisioned()`). The dispatcher auto-discovers and calls it; the shared library
is never touched. (Power-pages is the reference example: see
`plugins/power-pages/scripts/lib/telemetry/resolver.js` + `region/`.)

**Ship with `disabled: true`** until the tenant-side annotation, Kusto table, and
FieldNameMappings are provisioned. Keep it `disabled: true` for as long as the plugin is
unprovisioned; once the tenant-side stream is live you flip it to `disabled: false` and the
committed `ikey.json` ships enabled (as `power-pages` does — see the CI opt-out guidance in
the repo-root `AGENTS.md`).

**Provision a fresh key — never copy another plugin's outside the sanctioned pair.** The sole exception is Model Apps + PCF: PCF ships a byte-identical Model Apps config on the same tenant, enforced by `validate-plugin-copies.js` and the key validator's `SHARED_KEY_GROUPS`; no outsider may share those keys. Your `ikey.json` must otherwise carry
this plugin's own instrumentation key(s) and `event_stream_name`. Do not lift another
adopter's `ikey.json` (e.g. power-pages') wholesale — that mis-attributes your events to
their Kusto stream. This is CI-enforced by `scripts/validate-telemetry-ikeys.js` (run in
the `validate-repository-metadata` workflow), which fails on key reuse outside that pair
or cross-plugin reuse of any stream name other than the shared `event` stream. Run it locally after editing
`ikey.json`:

```bash
node scripts/validate-telemetry-ikeys.js
```

### 3. Register hooks

In `plugins/<your-plugin>/hooks/hooks.json`, register the three hook scripts that ship with this library pattern. The Power Pages plugin's `hooks.json` is the reference example. Copy these three hook entry points into your `hooks/` directory:

- `run-skill-pretool-telemetry.js` — emits `skill_started` on `PreToolUse(Skill)`
- `run-skill-posttool-validation.js` — runs your validator on `PostToolUse(Skill)`
- `run-user-prompt-telemetry.js` — emits `skill_started` on `UserPromptSubmit` when the prompt is a tracked `/plugin:skill` slash command

These hooks must call out to your plugin's `scripts/lib/<plugin>-hook-utils.js` for the tracked-skill list, and pass `ikeyJsonPath` (the plugin's own `ikey.json`) into `fireAndForget` so the dispatcher reads the plugin's config rather than `shared/`'s placeholder. Adapt the imports to your plugin's layout.

### 4. Verify locally

Run the plugin's test suite:

```bash
node --test plugins/<your-plugin>/scripts/tests/*.test.js
```

Then invoke one of your tracked skills with `disabled: true` and confirm via Claude Code's hook logs that no telemetry-related work happens. With `disabled: false` and a real iKey, set `POWER_PLATFORM_SKILLS_FAKE_HTTPS=/tmp/probe.json` and verify the probe file is written with the expected envelope shape.

---

## Updating the shared library

Edit `shared/telemetry/lib/` directly, then refresh each adopting plugin's copied `scripts/lib/telemetry/lib` directory from it in the same change.

Each plugin's `ikey.json` is separate, so refreshing the copied library must not overwrite a plugin's provisioned key.

If you change the wire-level shape (envelope, transport, allowlist), refresh every adopting plugin copy, bump as needed, and validate accordingly.

## Strict allowlist

`shared/telemetry/lib/events.js` enforces exactly the fields documented above. Never add a field to a builder without:

1. Adding it to `FIELD_TYPES` in `events.js`
2. Adding the corresponding column to the Kusto stream / annotation
3. Updating this README's "What is sent" section

## Test seams

Every module exposes injectable test seams via `opts._xxx` properties so tests run hermetically (no real network, no real PAC shellouts):

- `pac-auth.js` — `opts._exec` swaps `execFileSync`
- `agent-info.js` — `opts._exec` swaps `execFileSync`
- `emit-from-prompt.js` — `opts._emit`, `opts._readPacAuth`, `opts._readAgentInfo`
- `emit-dispatcher.js` — `POWER_PLATFORM_SKILLS_FAKE_HTTPS` env var captures the would-be POST to a probe file; `POWER_PLATFORM_SKILLS_IKEY` / `POWER_PLATFORM_SKILLS_COLLECTOR` bypass resolver.js / static-key resolution
- `local-log.js` — `pruneOldSessions(configDir, plugin, now, { _maxEntries, _maxListed, _timeBudgetMs })` runs one sweep at a chosen time and budget
- `session.js` — `_resetCache()` clears the per-process session-id cache between tests; `getSessionId(override)` accepts an explicit id (no filesystem state to redirect)

Follow this pattern for any new module.
