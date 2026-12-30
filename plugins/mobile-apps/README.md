# Power Apps Standalone App Template

This template is an Expo, React Native, and TypeScript starter for building a standalone mobile app that connects to Power Platform data through `@microsoft/power-apps-native-host`.

## Requirements

- Node.js 24 LTS.
- npm 10 or newer.
- The Power Apps Mobile Preview app from the Apple App Store or Google Play.

## Setup

**Building native mobile apps with Power Platform is in Private Preview; do not use this in production.**

Have questions or feedback? Join the [Native Apps Office Hours](OFFICE_HOURS.md).

Start from the Power Platform mobile app template, then use the mobile-app
skill to generate the app plan, data model, screens, native capabilities, and
connector wiring.

1. **Create your app:**

    ```sh
    npx @microsoft/power-apps-native-template@latest ./my-mobile-app && npm ci --prefix ./my-mobile-app
    ```

    Replace `my-mobile-app` with your new app folder name. Run this from its
    parent folder in Bash, Command Prompt, or PowerShell 7+.

    <details>
    <summary>Use a specific template version</summary>

    Replace `latest` with the version you need, for example:

    ```sh
    npx @microsoft/power-apps-native-template@0.1.4 ./my-mobile-app && npm ci --prefix ./my-mobile-app
    ```

    Use this instead of the `@latest` command.

    </details>

2. **Open the app and enable the mobile-app skill:**

    Open **my-mobile-app** in VS Code, then
    [install mobile-app](https://vscode.dev/redirect?url=vscode%3A%2F%2Fchat-plugin%2Finstall%3Fsource%3Dmicrosoft%252Fpower-platform-skills%26plugin%3Dmobile-app).
    Confirm the install prompts and start a new Copilot chat. Skip installation
    if the plugin is already enabled.

    <details>
    <summary>Other plugin installation options</summary>

    If the VS Code link is unavailable, follow the
    [VS Code plugin installation guide](https://code.visualstudio.com/docs/agent-customization/agent-plugins#install-a-plugin-from-a-marketplace).
    It covers **Chat: Open Customizations**, marketplace setup, and the
    `chat.plugins.enabled` setting.

    For GitHub Copilot CLI:

    ```sh
    copilot plugin marketplace add microsoft/power-platform-skills
    copilot plugin install mobile-app@power-platform-skills
    ```

    For Claude CLI:

    ```sh
    claude plugin marketplace add microsoft/power-platform-skills
    claude plugin install mobile-app@power-platform-skills --scope user
    ```

    Restart the agent host after installation.

    </details>

    <details>
    <summary>Advanced: release inspection and agent-managed acquisition</summary>

    Agents keep the creation skill's verified release selection and separate
    acquisition/installation approval gates; the terminal shortcut is not an
    instruction to bypass them. Developers do not need to run the helper sequence
    below for the quickstart.

    Set `PLUGIN_ROOT` to the absolute installed plugin directory reported by the
    host, without assuming a cache layout. Inspect available channels if needed:

    ```sh
    export PLUGIN_ROOT='/absolute/path/to/installed/mobile-app'
    npm view @microsoft/power-apps-native-template dist-tags --json
    ```

    Select an exact version. After approving acquisition and dependency installation,
    run this guarded sequence from the intended parent directory:

    ```sh
    node "${PLUGIN_ROOT}/scripts/resolve-mobile-release.js" --template-version "<exact-template-version>" &&
    node "${PLUGIN_ROOT}/scripts/mobile-template-lifecycle.js" acquire \
      --template-version "<exact-template-version>" --destination ./my-mobile-app &&
    cd -- ./my-mobile-app &&
    npm ci
    ```

    `${PLUGIN_ROOT}` is the installed mobile-app plugin directory. Acquisition
    and dependency installation require approval. The helper checks the exact
    package version, integrity, and compatibility manifest and never overwrites
    a non-empty target. A failed resolution, acquisition or directory change stops
    before installation. Use existing npm user/environment authentication; it
    does not provision registry credentials.

    **Package compatibility:** the helpers inspect published host/template metadata
    and the immutable template lock, not a manually populated skills release list.
    They check exact package integrity, native requirements and dependency
    inventory. Missing/unfinalized published contracts remain blockers. Player
    and Wrap availability are reported separately; npm publication does not
    establish either. Do not substitute a Git branch or bundled snapshot.
    See [the lifecycle contract](shared/references/mobile-release-lifecycle.md).

    The former local diagnostic artifact mode is retired. Missing published
    packages block creation/adoption; there is no Git, bundled-template or local
    archive fallback. Existing offline profiles and data remain app-owned.
    Versioned offline SDK contracts and native files are checked against the
    published host and the SDK archive's contract and artifact inventory, verified
    with the immutable template lock's integrity. This is not an offline
    synchronization or database-upgrade test.

    </details>

3. **Start building in Copilot Chat:**

    ```text
    /create-mobile-app
    ```

    Describe the app you want to build; the skill guides you through the setup.
    New screens use Tamagui Tailwind in either build order, without a styling
    prompt. Creation needs a published template that includes `@tamagui/tailwind`;
    editing or upgrading an existing app does not convert its screens to Tailwind.
    The screen plan can replace an untouched starter Home. If you brought your
    own template or edited Home, you can keep it or approve replacing the file you reviewed.

    The template includes this host package and the required Expo / React Native
    runtime dependencies. The skill updates the app in place as it designs and
    generates the mobile experience.

    When prompted to sign in, use credentials for the tenant where the Dataverse
    environment belongs.

4. Select or create the Microsoft Entra app registration.

    `/create-mobile-app` uses your Azure CLI sign-in to list all app registrations
    that Microsoft Graph allows you to read in the selected environment's tenant.
    Registrations passing every applicable native runtime permission check appear first, and
    the rest remain available through pagination. Each choice shows only a short
    client-ID prefix and either `✓ All required permissions configured` or
    `✗ Missing required permissions`. The full client ID and missing-permission
    details are shown after selection.
    Discovery is best-effort: if Azure CLI,
    Microsoft Graph, tenant validation, or permission checking fails, the skill
    immediately falls back to asking for the app registration client ID and
    continues with its permission check marked unavailable.

    To create a registration or repair one whose permissions are incomplete,
    open the Power Apps Wrap page for the selected environment:

    ```text
    https://make.powerapps.com/environments/<environment-id>/wraps#create-app-registration
    ```

    The Wrap experience configures the native registration, flags missing
    permissions, and offers one-click repair. Do not add redirect URIs or API
    permissions manually. Some repairs and consent operations require an Azure
    tenant admin.

    If the app was created without a client ID, run
    `/set-app-registration-native` later from the app folder. It provides the
    same discovery and verification flow before writing `auth.config.json`.

    ### Required API permissions

    The read-only checker validates the native runtime profile. The baseline is
    Dynamics CRM `user_impersonation` plus Power Platform API
    `PowerApps.Apps.Read`. Apps using Power Platform connectors additionally
    require Azure API Connections `Runtime.All` and the Power Platform API
    `Connectivity.Connectors.Read`, `Connectivity.Connections.Read`,
    `Connectivity.Connections.Write`, and
    `Connectivity.Connections.UserConsent` scopes. The checker does not require
    unrelated Wrap packaging permissions. Platform redirects, packaging
    permissions, third-party-app allowlisting, and admin consent are finalized
    in Wrap.

5. Start mobile app:

    `/create-mobile-app` starts Metro with the template-owned `npm run dev`.
    npm runs the app's declared `predev` command first. The published template's
    `predev` generates connector schemas; type-checking is a separate
    `npm run type-check` command. Inspect the app's scripts rather than assuming
    `predev` performs both checks or rewriting its command.
    The template's Metro config delegates sanitized logging to the native host package, which writes `.powernative/metro-logs/`,
    so `/debug-app` works after switching between VS Code, Copilot CLI, and
    Claude Code without asking for a terminal ID.

    To start Metro manually instead, run the command below from the app directory.
    Manual starts and `/debug-app` use the same `.powernative` log source.

    ```bash
    npm run dev
    ```

    The Metro config removes sensitive lines before writing logs. The complete
    `.powernative/` folder is ignored by the template's `.gitignore`.

6. Preview the app by scanning the QR code with the Power Apps Mobile Preview app

    - App store: https://apps.apple.com/us/app/power-apps-developer/id6753083462
    - Play store: https://play.google.com/store/apps/details?id=com.microsoft.PreviewApp

## License and notices

This template is provided under the license in `LICENSE`.

The mobile-app plugin is stored in `plugins/mobile-apps` in the `power-platform-skills` marketplace. It works with GitHub Copilot in VS Code and Claude Code.

## Updating an existing app

> **Upgrading from an older template (`mobile-app` `0.x`):** Starting in `1.0.0`, this plugin no longer bundles a local `template/` folder — new apps always come from `@microsoft/power-apps-native-template` on npm. If you already have an app created from an older template release, open that app folder in Copilot Chat and run **`/check-updates`** to migrate safely to the latest published template and host without re-scaffolding or losing your screens.

`/check-updates` **offers to update** a verified native release as a unit:
template migrations, host, Expo/React Native, native inventory, and matching
bases/players. It checks for stale templates even when the host was already
updated and supports same-template host repair. It previews every migration in
a disposable copy, then asks separately before applying the full reviewed
chain. Customer code, settings, local changes, and instruction files are preserved.
Failed checks trigger diagnosis, suggested fixes and minimal app-code repairs in
the test copy, preserving functionality. Repairs are tested and included in your
approval before application.

Managed/native packages are never offered as unrelated npm bumps. Pure-JS
dependencies retain individual approval, validation, rollback, and direct-advisory
auditing. Unsupported metadata, unavailable releases, package defects without a
safe app-level fix, and unsafe recovery still block the affected upgrade. Required
checks cannot be bypassed and dependencies are never patched. See
[the lifecycle contract](shared/references/mobile-release-lifecycle.md).

When an old app has no supported migration, retain the original app and report
the missing route. Do not run the new-project CLI over it, replace its root
configuration wholesale, or rewrite its protected compatibility IDs.

## Existing native controls

When a verified release includes `@microsoft/power-apps-native-controls`,
`/add-native` routes PDF viewing, pen capture, and geolocation to its public
`/pdf`, `/pen`, and `/geolocation` subpaths. Older releases use only the leaf
APIs their binary actually ships; installing the aggregate is not a binary
upgrade. Barcode is not an aggregate subpath.

The template owns the dependency; a compatible host owns plugin registration.
Merely adding the package does not grant runtime permissions or start tracking.
Existing Android library declarations can remain even for unused controls.
This workflow uses a fixed-capability base, not per-customer optional-permission
selection during wrapping. Different declarations require another verified base.

## Hello world — your first run

After the prereq sanity check passes:

```text
> /create-mobile-app build me a small notes app
```

Expected: first one setup question (name, environment, look, and the features for a short prompt), then a build-order question that shows the brief. With **Screens first** (recommended), one screen-list approval follows, then your first screen runs in the build plan's phone about five minutes after the prompt, before any table or connector exists; after you confirm it, the design system, data model, and connections are added. With **Data model first**, ~6 prompts (wizard + gates) approve the architecture, data model, and screens up front, then ~5 minutes of scaffolding, table creation, and parallel screen builds. Either way, the end state is a working Notes app with a project-local Metro session ready to scan and debug. Pass `--screens-first` or `--data-model-first` to skip the question.

If creation stops, explicitly ask to continue that creation. The skill checks
the [memory bank](#glossary), saved build-plan progress, and current artifacts,
then confirms the unfinished phase and continues in the build order it started with.
A plan written before app initialization
is not a completed app. Opening an existing app or asking for a feature change
does not automatically resume creation, even if a memory bank exists.

## Quick examples

The plugin is conversational: slash commands are optional when the agent host
loads the app guidance and advertises the matching skills. Describe the task
naturally, such as "Add signature capture", "Connect a data source", or "Upgrade
this app's dependencies". The agent selects the most specific matching skill by
description and supported scope, then invokes it after any required entry
consent rather than asking you to repeat the prompt as a command.

The intent table in the generated app guidance is examples, not a closed
allowlist. Future or custom skills advertised by your host are eligible too.
An ambiguous scope prompts clarification; a missing plugin requires approval
before installation or enabling. Opening the folder alone starts nothing, and
`edit-app` is not the default for every request. Existing approval gates and
fresh-template safeguards still apply.

There is no extra approval just to select or load a clearly matching skill.
Approvals cover the work: integration scope/cost, Dataverse schema/data changes,
installations, native builds, and deployment. Dataverse workflows validate the
app root and selected environment/tenant, inspect existing inventory, and show
the proposed changes before mutation approval. Missing skills or unresolved
targets block that work instead of falling back to ad-hoc commands. Approval to
install a plugin never authorizes its Dataverse changes; current approvals are
reused only for the same target and scope.

Five typical flows:

### 1. Create a new app from a one-liner

```text
> /create-mobile-app I want a field inspection app where technicians log site visits with photos, GPS location, and notes
```

What happens: the skill first asks one **setup question** (~30s) — the app name, environment, look, and, for a short prompt, the features to build. It then shows the brief and asks for a **build order**; choosing one confirms the brief, and typing a change revises it. Both orders make the same app; they differ in what you see first. Pass `--screens-first` or `--data-model-first` to skip the question.
An app whose data all comes from connectors (SharePoint, SQL, and so on) is not asked: it builds data model first, because its screens need the connector's real data rather than samples.

**Screens first (recommended)** - watch your screens get built and run live in the build plan's phone within minutes, then make them real:
1. **Scaffold** — validates the prepared template folder and runs `pa app init` while the screens are planned
2. **Screen graph gate** — approve the screen list, navigation, and the data each screen shows
3. **Live preview gate** — all screens are built in parallel on realistic sample data and run live in the build plan's phone frame (`npm run dev`, no sign-in), the first one a few minutes after your prompt; pick the app registration it signs in with and scan the QR code to try them on your phone too, ask for changes, and confirm
4. **Design system** — brand inputs (logo, brand doc, website, or free-text) → cost picker → style picker; the live preview restyles itself
5. **Architecture and data model gates** — native capabilities, connectors, and the data platform, then the Dataverse model, all derived from the screens you approved
6. **Make it real** — Dataverse tables, native capabilities, and connectors (sign-in is re-checked for any connector permissions), then the app's data layer is switched from sample data to the real sources without touching the screens; a phone that scanned the code reloads onto live data, and the build plan's phone switches to the QR code
7. **Dev server** — the Metro session that has served the preview since the start keeps running; scan the QR with your native dev client and use `/debug-app` against its persisted sanitized log

Your first screen runs in the build plan's phone about five minutes after the prompt, not counting the time you spend answering; the rest of the build happens after you confirm the screens.

**Data model first** - approve the architecture and data model up front, then build the screens on real data:
1. **Plan preview** — a rough estimate of tables, screens, and time from the confirmed brief, with a last chance to edit the brief or abort
2. **Industry confirmation** — only fires if the inference is shaky (your description matched multiple industries, or none)
3. **Up to 4 approval gates** — data platform + native capabilities + connectors → Dataverse model when selected → screen graph → screen specs (reviewed in markdown before code is written)
4. **Design system** — brand inputs (logo, brand doc, website, or free-text) → cost picker → style picker → component reference sheet → branded screen previews
5. **Scaffold + build** — validates the prepared template folder, runs `pa app init`, verifies installed dependencies, generates schemas, builds Dataverse tables, wires connectors, spawns N parallel screen-builders for the TSX
6. **Dev server** — the plugin starts a portable Metro session; scan the QR with your native dev client and use `/debug-app` against its persisted sanitized log

End state: a working app you can iterate on with hot reload.

The build and edit plan pages automatically check for new progress and reload only when the plan changes, so the live preview in the build plan's phone keeps its place.
They keep checking while they wait for your answer and through long steps, and update as soon as you come back to the page.
They hold an update while you are using the page, and skip that wait once you have switched to another app such as the terminal.
If your browser blocks the check, the pages fall back to reloading on a timer, which pauses while waiting for your input or after 30 reloads without a progress change; reload the browser to resume.

### 2. Add Dataverse tables to an existing app

```text
> /add-dataverse I need an Asset table with name, serial number, and a lookup to an existing Account
```

Or paste an ER diagram (image / Mermaid / text). For an existing app, this first
asks whether to integrate through `/edit-app`, do data-only work, or cancel.
Full integration approves the schema delta and affected screens together.
The data-model-architect checks reuse vs extend vs create before the Dataverse
leaf applies approved operations and regenerates services.

### 3. Add a native capability

```text
> /add-native camera
```

On an existing app, `/add-native` first asks whether to do implementation-only
work, full app integration, or cancel. Only full integration invokes `/edit-app`,
which resolves how the camera will be used, updates the Native Capabilities and
Screens plan, and asks about retention only when needed. It then generates the supported
wrappers/helpers and integrates the approved screen flow. Dataverse schema
changes are conditional, not required for every capture. Native modules must
already ship in the template; no native dependency or permission-config edits.

For other capabilities (only those actually shipped by the template):
```text
> /add-native document-picker   # expo-document-picker wrapper
> /add-native secure-store      # expo-secure-store wrapper
> /add-native file-system       # expo-file-system wrapper
> /add-native sharing           # expo-sharing wrapper
> /add-native haptics           # expo-haptics impact, selection, and notification wrapper
> /add-native push-notifications  # Firebase Cloud Messaging registration + the app's Firebase client files
> /add-native scheduled-notifications  # notifications at times the app defines (due dates, appointments, daily check-ins), scheduled on the device
```

`/add-native` uses capabilities shipped with the app's runtime. It does not install missing native modules or fake support; if the relevant package is absent, it adds a transparency note and stops for that capability. For example, push notifications require `@react-native-firebase/app`, `@react-native-firebase/messaging`, and `expo-notifications`; an app whose release lacks them needs `/check-updates` to move it to a verified release that includes them.

For a third-party SDK, use `/add-native-library` with its official documentation link. Already shipped libraries use `/add-native`; additional native code needs a custom build. Later edits reuse approved wrappers. If a Host upgrade includes the library, `/check-updates` proposes cleanup of redundant custom setup for your approval.

**Power Apps Mobile Preview and Wrap stop working for this project after adding custom native code.** You own native builds, signing and distribution. You need a Mac with Xcode for iOS development and distribution; a signed distribution IPA may require macOS CI/CD.

### 4. Add a connector

```text
> /add-sharepoint                # SharePoint Online lists / documents
> /add-connector                 # any other Power Platform connector
```

On an existing app, these entry points ask before invoking the fuller, more
costly `/edit-app` workflow. Choose implementation-only work, full integration,
or cancel. Full integration clarifies the operation and consuming screens,
approves the Connectors delta, generates services with `pa app add data-source`,
and wires the intended behavior. Teams/email actions and profile lookups
do not automatically create a Dataverse model. SQL/Excel/SharePoint tables
also stay in the connector plan unless Dataverse storage is separately required.

Choose implementation-only in that question, or use `--implementation-only` (for example,
`/add-native secure-store --implementation-only`) or explicitly request only a
wrapper/service registration. The skill keeps applicable plan entries current,
but leaves screens unchanged and reports that integration was not performed.
When the change is already part of an approved creation/edit workflow, the
extra entry question is skipped. This choice runs before costly app scans or
planners and does not replace mutation/removal approval.

### Data-source planning, refresh, and retirement

Use `/setup-datamodel` or `/add-dataverse` to review and approve a data change.
Add `--plan-only` to preview it without changing the app or its data.

For existing sources, use the dedicated refresh/removal operation:

```text
> /add-dataverse --refresh --data-source-name <registered-name>
> /add-connector --refresh --data-source-name <registered-name>
> /add-sharepoint --remove --data-source-name <registered-name>
```

Refresh updates an existing source without adding it again. Removal stops if
app code still uses the source and never deletes server tables, records, lists,
or connections. For a fully integrated removal, `/edit-app` updates the approved
consumers before retiring their data sources. Offline-profile changes require
separate approval. Cloud-flow integration is not supported.

### 5. Iterate on the generated app after the fact

```text
> /edit-app "Improve the search screen to make it easier to use on mobile"
> /deploy                        # build, stage web/native artifacts, then confirm and push
> /open-wrap-url --app-id <id> --env-id <env-id>   # open make.powerapps.com Wrap page for this app
> /preview-screens               # browser preview of generated screens (no Metro needed)
> /list-connections              # diagnostic when a service call returns 401
> /check-updates                 # ordered dependency updates
> /report-issue                  # copy-paste-ready GitHub issue body
```

Use `/edit-app` for post-generation improvements. Users can invoke it directly
or ask naturally, for example, "This app already exists; add an asset detail
screen." For a natural-language existing-app feature request, the generated app
guidance asks whether the user wants **Implementation only**, **Full app
integration**, or **Cancel**. Full integration invokes `/edit-app` with the
original request; it does not merely recommend the command or ask the user to
repeat the prompt. Reported failures still go to `/debug-app`, dependency or
template upgrades go to `/check-updates`, and small app-owned fixes remain
small.

A fresh starter is not an already-generated app. Native-control requests such
as "Add signature capture" use `/add-native` and its standalone prerequisites;
they do not automatically start `/edit-app` or full app creation. An existing
app with a missing plan is not considered fresh and must not be re-scaffolded.

`/edit-app` first inspects the existing app and asks only for missing intent
details (which screen, table, scanned field, launch point, brand source, etc.).
Then it updates `native-app-plan.md` when the request changes the plan, applies
the generated app edits, runs the relevant verification, updates
`memory-bank.md`, and regenerates `preview.html` when UI changed. You do not
need to manually run `npm run generate-schemas`,
`npx --no-install tsc --noEmit`, or `/preview-screens` after each edit unless
you are doing diagnostics outside the skill.

Common follow-ups:

| Prompt | What `/edit-app` does |
|---|---|
| "Improve the search screen for mobile" | Re-plans/rebuilds the affected search or list screen, then previews. |
| "Add loading, empty, and error states" | Updates the screen spec and TSX state handling, then type-checks. |
| "Add a detail screen for the selected record" | Updates navigation contracts, creates the detail route, and updates the source screen navigation. |
| "Update the design to match branding" | Runs the design refresh/reskin path, rebuilds affected screens when layout grammar changes, then previews. |
| "Add a form to create a new Dataverse record" | Updates plan/data needs, builds the form route and create payload, and verifies generated services. |
| "Add barcode scanning and use the scan value to search" | Adds the native scanner wrapper if supported, updates screen flow, and rebuilds affected screens. |
| "Add a new requirement with a new screen" | Determines whether the feature needs data model, connector, native, or design changes, applies those first, then plans/builds the new screen. |
| "Add a new data source" | Routes through Dataverse, SharePoint, or the generic connector flow, regenerates services, and rebuilds screens only if the request includes UI. |
| "Generate a new static preview" | Runs the preview path without changing source unless the app is stale. |

Example edit flows:

| User prompt | If intent is missing, `/edit-app` asks | Then it runs |
|---|---|---|
| `/edit-app "Add loading, empty and error states to the list screen"` | Which list screen, unless only one exists; whether to improve existing states or add missing ones | Existing screen inspection, screen spec update if needed, targeted TSX rebuild, `tsc`, screen validators |
| `/edit-app "Add a detail screen for the selected record"` | Source list/search screen, table/service, fields/actions, route style | Screen-plan delta, route/layout update, Generated Services snapshot, detail skeleton, detail + source screen builders, route check |
| `/edit-app "Add a form to create a new record in Dataverse"` | Table, required/editable fields, launch point, after-save behavior, lookup/file/image fields | Data-model update via `/add-dataverse` if needed, schema generation, form skeleton, form + parent screen builders, create-payload validation |
| `/edit-app "Add barcode scanning and use the scanned value to search records"` | Scanner location, scanned value meaning, table/service/field to search, no/multiple-match behavior | `/add-native barcode-scanner`, data-model update if target field is missing, scanner/search screen rebuild, static gates, optional `/debug-app` handoff if you report a symptom |
| `/edit-app "Update the design to better match company branding"` | Brand source and scope: palette, typography, components/density, or full reskin | `/design-system --refresh` or `--reskin`, affected screen rebuild when layout grammar changes, style sweep, preview |

## Commands

**For an app problem, try `/debug-app` before reporting an issue.** It can
distinguish local setup/configuration problems from app-code or package defects
and collect useful evidence without assuming a Microsoft package is broken.

```text
/debug-app startup "npm run dev fails before the QR appears"
/debug-app "QR won't open the app"
/debug-app "orders screen is empty"
```

If diagnostics cannot resolve the issue, use `/report-issue` with the sanitized
findings and original reproduction steps. Do not include raw logs or credentials.
A confirmed package defect should be reported rather than patched locally.
This is a recommended first step, not a barrier to an explicit issue-report
request; plugin installation/loading failures may need reporting before any
app-level skill can run.

For startup or QR-opening failures, use `/debug-app startup "<symptom>"` even
when no native app is loaded. It inspects installation/lock consistency, relevant
Node requirements, installed versions, and package entry points before proposing
a repair. Restoring the same locked dependencies and restarting Metro each need
explicit approval; upgrades remain outside this workflow. A successful install
is not an app fix: the original startup or device symptom must be verified.
`--no-fix` performs inspection only. Creation offers this same startup path if
its `npm run dev` launch fails; it does not start indefinite runtime monitoring.

The inspector checks static metadata, not every possible startup cause. When
those checks do not explain the symptom, diagnosis follows the original error
into relevant app scripts/configuration or reports the missing evidence. Clean
metadata alone never means the app is healthy.

| Command | Status | Description |
| --- | --- | --- |
| `/create-mobile-app` | ✅ v0 | Orchestrator — acquires an exact reviewed immutable template into a new/empty folder after approval, or validates an existing fresh installed app against its release, and separately approves installation. Then asks for a build order: screens first (recommended) plans and builds the screens on sample data and shows them in a live web preview before architecture and data model planning, while data model first approves the architecture, data model, and screens up front. Either way it runs the resolved `pa app init`, verifies environment/auth setup, then applies data/native/connectors, builds screens and starts the dev server. Missing release evidence blocks creation. |
| `/set-app-registration-native` | ✅ v0 | Auth helper — discovers tenant-visible app registrations, checks the applicable native runtime permission profile, opens the environment-specific Wrap page for creation or repair, and writes the selected client ID to `auth.config.json`. |
| `/add-dataverse` | ✅ v0 | Add Dataverse — connect to existing tables, or create / extend tables in Tier 0 → N order via the Dataverse Web API, then generate TS services. Accepts ER diagrams via image / Mermaid / text, or spawns the data-model-architect agent. |
| `/setup-datamodel` | ✅ v0 | Plan and approve a scoped Dataverse/connector change. Choose data-only work or full `/edit-app` integration; `--plan-only` returns a proposal without applying it. |
| `/add-connector` | ✅ v0 | Generic connector — runs `pa app add data-source` for any first-party or custom connector |
| `/add-native` | ✅ v0 | Add a supported native capability/control (camera, image-picker, barcode/QR scanner, document-picker, PDF viewer/report, pen/signature, push and scheduled notifications, secure-store, file-system, sharing, haptics, etc.) — resolves the app-matched reviewed native inventory and installed closure, then writes typed wrappers under `src/native/`. The newest bundled template is not the allowlist; missing native support requires a coordinated release, not an independent package install. |
| `/add-native-library` | Preview | Integrate an explicitly approved third-party native SDK in a customer-built app without Power Apps Mobile Preview or Wrap. |
| `/list-connections` | ✅ v0 | Finds or creates a Power Platform connection ID, or resolves a solution connection reference, for `pa app add data-source`. Use when adding non-Dataverse connectors or re-binding after a 401. |
| `/edit-app` | ✅ v0 | Post-generation app editor — updates affected sections of `native-app-plan.md`, applies Dataverse/native/design/connector changes, rebuilds affected screens, runs verification, updates `memory-bank.md`, and regenerates `preview.html` when UI changed. `--plan-only` preserves the old docs-only behavior. |
| `/debug-app` | ✅ v0 | Diagnoses install/startup/QR failures before an app is loaded, then monitors live sanitized `.powernative` logs for runtime or silent failures. Same-lock restoration and Metro restart require explicit approval; it does not upgrade dependencies. `startup` returns without the runtime monitor; `--no-fix` stays non-mutating. |
| `/setup-app-insights` | ✅ v0 | Configure optional customer-owned Application Insights telemetry — discover or accept an existing Azure resource and wire `app.json` → `expo.extra.appInsightsConfig` + `PowerAppsProvider`, change the resource, or disable it. Off by default; invoking it is the opt-in. Also delegated to by `/edit-app`. Never provisions Azure resources or stores the connection string. |
| `/check-updates` | ✅ v0 | Offers a coordinated verified native release/template upgrade or host repair, then individually approved JS-only updates and direct-advisory auditing. Full-chain preview, explicit application approval, validation, and rollback; never independent native bumps. |
| `/deploy` | ✅ v0 | Run the app's package-owned web/native bundle commands, stage their complete outputs in the configured upload directory, then confirm `pa app push` to the env in `power.config.json`. **Does not** drive `expo run:ios` or `expo run:android` (out of scope for v0). |
| `/open-wrap-url` | ✅ v0 | Opens the Wrap URL in browser for an app ID using `https://make.powerapps.com/environments/<envID>/wrap?mobileAppId=<appID>`. Requires both `--app-id` and `--env-id` (the environment GUID, or `Default-<tenant GUID>` for a default environment). |
| `/report-issue` | ✅ v0 | Read-only diagnostic — collects env / Expo / Node versions, project context, recent errors, and renders a copy-paste-ready GitHub issue body. Sanitizes secrets. |
| `/telemetry` | ✅ v0 | Enable, disable, or show the per-user Mobile Apps telemetry transmission preference. |
| `/design-system` | ✅ v0 | End-to-end design system — collects brand inputs (logo, brand doc, website, free text, canvas app, code app, Figma), runs a 3-style visual picker, writes `brand/design-system.md` + `brand/tokens.ts`, renders branded screen previews (skipped inside `/create-mobile-app`, whose live preview restyles instead). Auto-invoked at Step 9 of `/create-mobile-app`; also standalone. |
| `/preview-screens` | ✅ v0 | Renders generated TSX screens as a browser-viewable HTML preview (no Metro needed). Uses Tamagui → HTML mapping. |
| `/add-datasource` | ✅ v0 | Intent-aware entry point for data/action integrations; asks full `/edit-app` integration vs implementation-only, then uses the approved Dataverse/SharePoint/connector leaf. |
| `/add-sharepoint`, `/add-teams`, `/add-office365`, `/add-excel`, `/add-onedrive`, `/add-azuredevops` | 🟡 v1 | Pre-filled wrappers around `/add-connector` |
| `/setup-offline-profile` | 🟡 v0.1 | Create a Dataverse Mobile Offline Profile for the app's tables. One consolidated configuration questionnaire (no per-step approval clicks), schema+screen-aware architect proposal, single `accept` confirm. Writes `offline-profile.json`; never mutates `power.config.json`. The bundled offline package is consumed by the native host for local storage, queued synchronization, reconnect handling, and status UX, so the skill configures the host runtime instead of generating duplicate app-owned offline infrastructure. Offered explicitly by `/create-mobile-app` after Dataverse materialization; connectivity wording in the initial prompt does not auto-enable it. Also runs standalone on existing apps. |
| `/enable-tables-offline` | 🟡 v0.1 | Pre-flight pass — flip `IsAvailableOffline` + `ChangeTrackingEnabled` on selected tables' EntityMetadata, then `PublishAllXml`. Idempotent. Mostly a no-op for fresh scaffolds since `/add-dataverse` Step 5b now sets these flags at create time; primary use case is fixing legacy / imported tables. |
| `/assign-offline-profile` | 🟡 v0.1 | Bind users / teams to a Mobile Offline Profile via `usermobileofflineprofilemembership` / `teammobileofflineprofilemembership` rows. Without this, the profile exists but no one's app uses it. Accepts `--user <upn>`, `--team <name>`, `--me`, `--all-app-users`, `--unassign-*` flags. |
| `/edit-offline-profile` | 🟡 v0.1 | Change ONE aspect of an existing profile (table scope, sync frequency, column list, name/description) without re-running the full wizard. Mirrors the `/edit-app` gated edit pattern. Accepts `--rename`, `--table X --scope`, `--table X --sync`, `--table X --columns add:/remove:/reset` flags. |
| `/add-table-to-offline-profile` | 🟡 v0.1 | Add ONE new table to an existing profile (typically after running `/add-dataverse` to extend the data model). Auto-enables table prereqs; single scope-picker question; POST item + PATCH selectedcolumns + publish. `--all-new` for bulk-adding every manifest table not yet in the profile. |
| `/preview-offline-scope` | 🟡 v0.1 | Read-only diagnostic. Per-table row count + cache-size estimate + sync-cost forecast. Useful before `/assign-offline-profile` (so users don't get surprised by data caps) and after `/edit-offline-profile` to gauge impact. Wraps `verify-offline-profile.js` with row-count probes. |

## Agents

| Agent | Role |
| --- | --- |
| `native-app-planner` | Planner — derives native capabilities, connectors, and the data platform from the approved screens (architecture gate), then conditionally coordinates the data-model architect (data model gate) |
| `data-model-architect` | Read-only — discovers Dataverse, scores reuse / extend / create, returns an ER section |
| `screen-planner` | Read-only — picks navigation pattern, designs per-screen specs |
| `preview-screen-builder` | Mutation — writes ONE preview screen from the approved screen graph, fast, runs N in parallel |
| `screen-builder` | Mutation — writes or upgrades ONE TSX file per assigned screen to the full design and accessibility checklist, runs N in parallel |
| `offline-profile-architect` | Read-only — proposes per-table row scope, relationships, selected columns, sync frequency; returns `_offline_section.md` for `/setup-offline-profile` to embed in `native-app-plan.md` |

## Telemetry and privacy

The Mobile Apps plugin sends usage and measured workflow telemetry to Microsoft by default. Events can include skill and checkpoint names, plugin/agent/OS/Node versions, random app/run/span/event IDs, measured durations, outcomes, retry attempts, and fixed error classifications. A resolved project can supply Power Platform environment and Entra tenant IDs. A verified Dataverse operation can also supply the organization ID.

Events never include Entra user/object IDs, Dataverse user IDs, prompts, arguments, tool inputs, business records, document contents, file paths, cwd, app/site names, URLs, credentials, usernames, email addresses, hostnames, or raw error descriptions. Organization and environment identifiers are identifying metadata, not anonymous user counts. The same field filtering applies before local logging and transmission.

If neither the environment nor the tenant is resolved, the dispatcher can use tenant and organization IDs from `pac auth who` only when transmission is enabled and the PAC cloud matches the project's telemetry destination. PAC never selects the destination. The dispatcher caches only the validated GUIDs, cloud label and expiration locally for five minutes. It checks the IDs before local logging and again before transmission, including replay. Missing, unknown or incompatible clouds leave PAC IDs out of the event.

Prompt and Skill-tool hooks remain legacy activity observations and can both fire for one visible command. Measured metrics use schema-v2 lifecycle records with explicit run/span IDs instead. A missing terminal event remains incomplete; it is not inferred from a hook return. Each measured run returns a Support ID that can be included in an issue report without exposing project content.

Control the per-user transmission preference with:

```text
/mobile-app:telemetry status
/mobile-app:telemetry off
/mobile-app:telemetry on
```

`off` stops network transmission but retains the sanitized local diagnostic mirror under `~/.power-platform-skills/telemetry/mobile-app/sessions/<sessionId>/events.jsonl`. Private lifecycle state is retained separately under `~/.power-platform-skills/telemetry/mobile-app/runs/` for support reports and cross-process timing; it contains generated IDs, registered skill/checkpoint names, fixed states, and timestamps, never prompts or command content. Automation can force transmission off with `POWER_PLATFORM_SKILLS_TELEMETRY_MOBILE_APP_OPTOUT=1`; this overrides the saved preference and `on`.

## Known blockers

## See also

- [`@microsoft/power-apps-native-template`](https://www.npmjs.com/package/@microsoft/power-apps-native-template) — published npm starter template acquired by `/create-mobile-app` (upgrade older apps with `/check-updates`)
- [Expo docs](https://docs.expo.dev/)
- [Power Apps developer docs](https://learn.microsoft.com/en-us/power-apps/developer/)
