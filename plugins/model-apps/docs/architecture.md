# Model Apps Plugin — Architecture

The **wiring / flow reference** for both skills, as one page of ASCII diagrams. They are two
**independent** flows, documented here in order — `/genpage` (page generation) below, then
`/app-builder` (intent → whole model-driven app via the headless `cds-maker-sdk`). Neither is a
stage of the other; document order is not a pipeline. For **per-component behavioral specs**, the canonical file tree, conventions, and
build/test, see [`../AGENTS.md`](../AGENTS.md). The App Spec contract is
[`../references/app-spec-schema.md`](../references/app-spec-schema.md); the app-builder skill is
[`../skills/app-builder/SKILL.md`](../skills/app-builder/SKILL.md); the capabilities doc/TODO is
[`app-builder-capabilities.md`](app-builder-capabilities.md). The measured map of today's code layers and
the architecture ratchet tests are in [`architecture/`](architecture/README.md).

## /genpage — high-level flow

```
                      User invokes /genpage
                              │
                              v
                  ┌────────────────────────┐
                  │   skills/genpage/      │
                  │   SKILL.md             │   <-- orchestrator
                  │   (the "skill")        │
                  └────────────┬───────────┘
                               │
            ┌──────────────────┼──────────────────────────────┐
            v                  v                              v
   ┌────────────────┐  ┌────────────────┐          ┌────────────────────┐
   │ genpage-       │  │ genpage-       │          │ genpage-           │
   │ planner        │  │ entity-builder │          │ page-builder       │
   │ (Task agent)   │  │ (Task agent)   │          │ (Task agent — N×)  │
   └────────────────┘  └────────────────┘          └────────────────────┘
            │                  │                              │
            │                  v                              │
            │      ┌────────────────────────┐                 │
            │      │  scripts/ (Node CLIs)  │                 │
            │      │  check-auth.js         │                 │
            │      │  provision-entities.js │                 │
            │      │ provision-solution.js  │                 │
            │      │  dataverse-request.js  │                 │
            │      │  host/entity-provision │                 │
            │      │  engine provision-input│                 │
            │      └─────────────┬──────────┘                 │
            │                    │                            │
            │                    v                            │
            │      ┌────────────────────────┐                 │
            │      │  host/dataverse-auth.js │                 │
            │      │  (az + Web API HTTP)   │                 │
            │      └────────────────────────┘                 │
            │                                                 │
            └──────────────── genpage-plan.md ────────────────┘
                              (machine-readable contract)
```

The orchestrator dispatches planner/builder work via `Task` and waits for the agent
to return, rather than reimplementing it. The one documented exception is the
**single-page fast path** (SKILL Phase 5b): when the plan has exactly one page, the
orchestrator inlines the page-builder workflow instead of paying for a subagent.
The plan document is the contract either way: the planner writes it; subsequent
phases (and other agents) read it.

## /genpage — edit flow

```
                      User invokes /genpage (edit intent)
                              │
                              v
                  ┌────────────────────────┐
                  │   skills/genpage/      │
                  │   SKILL.md             │
                  │   edit-flow.md         │   <-- loaded conditionally
                  └────────────┬───────────┘
                               │
                       apps.js list
                       genpage.js list
                       genpage.js download
                               │
                               v
                  ┌────────────────────────┐
                  │  <working-dir>/        │
                  │   <page-id>/page.tsx   │
                  │   <page-id>/config.json│
                  │   <page-id>/prompt.txt │
                  └────────────┬───────────┘
                               │
                               v
                  ┌────────────────────────┐
                  │ genpage-edit-planner   │   <-- Task agent
                  │ (writes               │       reads downloaded artifacts
                  │  genpage-edit-plan.md) │
                  └────────────┬───────────┘
                               │
                               v
                  Orchestrator applies edits inline (Edit tool)
                  on <working-dir>/<page-id>/page.tsx
                               │
                               v
                  genpage-upload.js --page-id ...
```

## /genpage — working directory layout

Every `/genpage` run creates a kebab-case working directory with this layout:

```
<working-dir>/
  package.json              <-- Phase 0.5  (generate-page-manifest.js)
  genpage.d.ts              <-- Phase 0.5  (ambient Xrm + window cache types)
  genpage-plan.md           <-- Phase 1    (planner writes; contract for later)
  entity-creation-log.md    <-- Phase 2b   (if entities created)
  RuntimeTypes.ts           <-- Phase 4    (genpage.js types)
  <page>.tsx                <-- Phase 5    (page-builder writes; one per page)
  workflow-log.md           <-- written incrementally across all phases
```

The deployed artifact is just `<page>.tsx`. Everything else is local-dev
scaffolding that helps the developer keep iterating without re-running the
full skill.

## /genpage — the plan document as a contract

The planner writes `genpage-plan.md` once. Every later phase reads it; nothing
else passes state.

Key sections the orchestrator and other agents rely on:

| Section | Read by | Purpose |
|---------|---------|---------|
| `## Environment` (Solution + Publisher Prefix) | entity-builder, orchestrator (Phase 6) | Solution scoping + prefix construction; the solution the new app and every page this run creates join |
| `## Entity Creation Required` | orchestrator (Phase 2 gate) + entity-builder | Whether to invoke entity-builder; what to create |
| `## Existing Entities` | orchestrator (Phase 4) | Which entities feed `genpage.js types` |
| `## Pages` | orchestrator (Phase 5) | How many builders to dispatch; target filenames |
| `## Per-Page Specifications` | each page-builder | Each builder reads ONLY its own page's spec |
| `## Relevant Samples` | each page-builder | Closest-match sample to read for structural reference |
| `## Localization` | page-builder | Whether to load `references/localization.md` |

The schema is enforced by `references/plan-schema.md` and validated by
`evals/model-apps/genpage/run-layer-1.js`.

## /app-builder — build pipeline

Intent → deployed model-driven app. The **authoring flow runs in the main conversation loop** (not a
`Task` subagent — headless agents can't reach the user for `AskUserQuestion` / plan mode), then a
deterministic, idempotent, narrated SDK build. Create and **edit share one path**.

```
                     User invokes /app-builder
                              │
                              v
              ┌────────────────────────────┐   STAGE: author  (main loop)
              │ Phase 1 — authoring        │   references/authoring-flow.md
              │  env select (pac auth/org) │   DESIGN-ONLY: App Spec in confirmed
              │  L(a0): personas + jobs    │   levels — no .tsx emitted here.
              │  L(a):  data model         │   → early + full spec-lint gates
              │  L(b):  artifacts +        │   → plan-mode approval (single build gate)
              │    page-intents + design   │   → write-app-spec-doc.js renders the
              │  L(c):  access (privs)     │     readable model-app-plan.md
              └──────────────┬─────────────┘
                             │  app-spec.json (machine contract) + model-app-plan.md
                             │
                             v
              ┌────────────────────────────┐   STAGE: data  (engine run 1)
              │ Data pre-build             │   build-model-app.js --stage data --apply
              │  solution + data-model     │   → tables exist for type-gen
              │  (NOT sample-data yet)     │   16 phases unchanged; this run covers:
              │                            │     solution · data-model
              └──────────────┬─────────────┘
                             │
                             v
              ┌────────────────────────────┐   STAGE: generate-pages  (main loop + agents)
              │ Generate pages             │   genpage.js types → RuntimeTypes.ts
              │  genpage.js types +        │   write-page-plan.js projects the spec into
              │  write-page-plan.js +      │   app-builder-page-plan.md (NOT genpage-plan.md —
              │  page-builder agents       │   that name is /genpage's own state)
              │  (Task — parallel)         │   PAGEREF_<key> for cross-page nav; the durable
              │                            │   <app>_pagemanifest carries semantics
              └──────────────┬─────────────┘
                             │  promote-intent-pages.js: all-or-nothing intent → tsx
                             v
   ┌───────────────────────────────────────────────────────────────────┐
   │ Full idempotent build  build-model-app.js --apply --verify        │  STAGES: ui · app · publish · verify
   │  (engine run 2 — full; rediscovers data-model, then continues)   │
   │  16 phases:                                                        │
   │    solution · data-model · sample-data                (data)      │
   │    web-resources · views · charts · forms ·                       │
   │    business-rules · business-process-flows ·                      │
   │    commands · dashboards                               (ui)        │
   │    app-shell · pages [upload + PAGEREF_ resolve +                  │
   │      sitemap finalize] · ai-features · security       (app)       │
   │    publish                                             (publish)   │
   │  bounded parallelism; emits [n/total] events + BuildHalt gate     │
   │  --verify: auto-reconciles spec vs deployed after apply           │
   └──────────────┬────────────────────────────────────────────────────┘
                  │  ALL Dataverse access via the vendored headless SDK
                  v          scripts/vendor/cds-maker-sdk.v2.core.cjs (through scripts/host/sdk-bundle.js)
   ┌────────────────────────┐   (metadata cached under <app-folder>/.maker-workspace/)
   │ Verify & iterate       │   STAGE: verify — verify-model-app.js re-checks
   │                        │   (read-only; non-zero on anything missing)
   └────────────────────────┘

   Edit  = same path:  download-model-app.js  pulls a deployed app → editable spec → re-run full build
                       (sitemap-authoritative enumeration: MEMBERSHIP = app sitemap GenPageId set;
                        each page's pageId kept in the downloaded spec — edit-snapshot;
                        fetches <app>_pagemanifest fail-closed, reverse-normalizes PAGEREF_ placeholders;
                        recovers the app's real unmanaged solution, excluding Active/Default/Basic).
   Cleanup =           teardown-model-app.js  reverse-of-build, classifier-safe, dry-run by default
                       (skips restricted system solutions Active/Default/Basic — never 400s on them).
```

**Stage → engine-phase legend:**

| Stage | Executes in | Engine phases |
|---|---|---|
| **author** | main loop | *(none — design-only)* |
| **data** | run 1 (schema) + run 2 (rows) | `solution` · `data-model` (run 1); `sample-data` (run 2) |
| **generate-pages** | main loop + agents | *(none — writes .tsx files)* |
| **ui** | run 2 | `web-resources` · `views` · `charts` · `forms` · `business-rules` · `business-process-flows` · `commands` · `dashboards` |
| **app** | run 2 | `app-shell` · `pages` · `ai-features` · `security` |
| **publish** | run 2 | `publish` |
| **verify** | run 2 or standalone | *(reconcile pass)* |

`--stage <data|ui|app|publish>` on `build-model-app.js` maps a stage to its phase range.
**Apply-safe only for `data`** — the full build (run 2) is always a full idempotent run, not a
`--from/--to` range.

**Safety:** destructive ops fail-closed without `--allow-destructive` (`op-diff.js`).
`--non-interactive`/autopilot mode suppresses prompts only — it never bypasses safety gates.
The durable `<app>_pagemanifest` web resource carries page semantics across download and rebuild.

**Existing button state (`commandStates[]`, run 2 only):** a full build with `--publish` reads every
declared command row and checks its exact approvals in the earliest preflight, before the first write;
the `commands` phase re-reads each row and sends one conditional flag-only update per changed row
(`host/command-state-run.js`); the existing before-app table publication (`publishTablesBeforeApp`)
also names each declared table, and the run succeeds only when that publication is seen to cover the
latest row write. No SDK push and no publish request of its own is added. Exactly `--stage data` leaves
command states alone; any other partial apply is refused before it reads.

**One apply at a time (build lease):** each `--apply` run — the data pre-build (run 1), the full build
(run 2) and a `--changed-only` apply — holds the app's build lease in its workspace
(`<workspace>/app-build.<hash>.lock`, `host/app-operation-lease.js`) from before its auth check to its
result: a second apply of the same app in that workspace stops at once with `build-locked`, before it
reads or writes anything. Page generation between run 1 and run 2 holds no lease; run 2 takes a new one
and rediscovers state. Inside run 2 the pages phase also holds the two pages locks
(`app-pages.<hash>.lock` and the legacy `pages-<spelling>.lock`). A teardown `--apply`, the `prepare`
and `resolve` commands of `configuration-recovery.js` and a standalone page edit (`genpage.js add-to-app` /
`remove-from-app`, the placing `genpage-upload.js`) hold the same lease, so none of them overlaps an apply
of the app; download and `apps.js` take none, and builds in different workspaces are not excluded.

**Three-authority page identity (pages phase):** generative-page management consults three
authorities — all matching by id, never by display name:
(1) **IDENTITY** — the `<app>_pagemanifest` (`key → pageId`); a downloaded spec's own
`pages[].pageId` outranks it. (2) **EXISTENCE** — the environment's page list through the SDK (every page, drafts included; no `--app-id`): decides create-vs-reuse; enables crash-safe convergence (a page present in the env
after a crash is reused, never re-created). (3) **MEMBERSHIP** — the app's sitemap `GenPageId`
set, read via `fetchSitemap` (`engine/features/app/sitemap-pages.js`, fail-closed and discriminated: a
valid-but-page-less sitemap is `{ ok:true, ids:[] }`; a missing component or unreadable XML is
`{ ok:false, reason }` — never collapsed to empty). Membership alone drives placement, download
enumeration, and verify. The build halts on safety violations (`pages-removed`,
`pages-shared-across-apps`, `pages-identity-conflict`, `pages-manifest-corrupt`,
`pages-existence-failed`, `pages-sitemap-read-failed`, `pages-shared-check-failed`) rather than
proceeding with potentially wrong state. See
[`references/app-spec-schema.md`](../references/app-spec-schema.md) → `## pages[]`.

The plugin owns **judgment** (spec validation, choice/status resolution, candidate selection, prompt
authoring); the vendored SDK owns the **deterministic Dataverse mechanics** (create/query/delete,
`seedRecordGraph`, `enrichDefaultViews`, AI settings/row-summaries, artifact resolve/cascade). Each
script's behavioral spec is in [`../AGENTS.md`](../AGENTS.md); the App Spec shape is
[`../references/app-spec-schema.md`](../references/app-spec-schema.md).

## Raw POST retries

The raw request entry - `scripts/host/dataverse-auth.js` `dataverseRequest`, the command line's
`dataverse-request.js`, and the port behind `solution.addPage` - decides what each governed POST attempt
leads to with one rule: `rawRequestRules` in `engine/transport/answer-evidence.js`. The other port is the
in-memory one the test suite uses (`evals/model-apps/suite/engine/tests/helpers/memory-environment.js`).
Both ports use the same decision function. It caches each fact path it requests.

**Why a POST is not simply sent again.** A POST creates or runs something. Once it may have reached the
service, only a complete answer says what it did. A gateway's 502, 503 or 504, a reset, a timeout, or an
answer cut off can each sit in front of a create that committed, and sending the same request again
makes a second row (or runs the action twice). So, apart from the existing 401 refresh policy, a governed
POST is retried only on evidence it was not sent, was refused before execution, or was rolled back, and
only while an attempt remains:

| Answer to a POST | What happens |
|---|---|
| Evidence that the request never left (a not-sent stamp) | Sent again only while an attempt remains, and not when the invocation itself ended (cancelled, or past its deadline): every later send would end the same way. Otherwise reported as an error ("Request failed:" and the failure's words, passed through the token scrubber), and not sent again |
| HTTP 401 | Retried with a fresh token only when refresh is enabled and an attempt remains; otherwise the 401 is returned. This is the existing refresh policy, not proof that the request did not run |
| HTTP 429 from the [service protection limits](https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations) whose `Retry-After` asks for a wait | Sent again after a wait only while an attempt remains (the documented refusal to start a request); on the last attempt, returned as the result, its body (and its headers, when requested) passed through the token scrubber |
| HTTP 500 that is the service's own SQL deadlock victim (rolled back) | Sent again after a wait only while an attempt remains; on the last attempt, returned as the result, its body (and its headers, when requested) passed through the token scrubber |
| Any other failure, or any other 5xx, after the POST may have left | Stopped as an unknown outcome: not sent again, and the error names a read that settles it, or says no single read can |
| Any other complete answer (408, 425, a customization lock's 429, a 4xx) | Returned as the result (a non-success answer's body, and its headers when requested, passed through the token scrubber) |

The read named for an unknown outcome comes from fixed templates chosen by the shape of the path sent,
never from the response body, the query or the answer.

The one POST that keeps the older retry loop is the root
[`AddSolutionComponent`](https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/addsolutioncomponent)
action (what `solution.addPage` sends): adding a component that is already in the solution changes
nothing, so sending it again is safe. Every other method keeps the older loop too.

**The order an attempt's facts are read in.** The rule asks for each fact in this order, and only while
it can still change the outcome:

| Fact | What it is |
|---|---|
| `evidence`, `evidence.status`, `evidence.phase`, `evidence.kind`, `evidence.cause` | The port's private stamp: whether there is one, and its fields |
| `error`, `incompleteResponse`, `statusCode` | The answer's shape |
| `data`, then `data.error` (`data.Error` for a 500 whose `error` is not an object) and its code; a 500's message only for the generic SQL error code | The body as the port reads it, for a 429 or 500 that may be sent again: its envelope, code and message, nothing else |
| `retryAfter` | The `Retry-After` values the socket captured privately: `[]` for a captured 429 with none, undefined when there was no capture |
| `headers`, its keys, the key that names `Retry-After` (and its first item) | Otherwise the public headers' field of that name, its first value |
| `now` | The host's time, read only for a date that can be a real one |

An attempt ends in one of four answers; `sent` is false only for an attempt proved never to have left:

- `{ act: 'retry', waitMs, refresh }`: send again after `waitMs`, with a fresh token when `refresh` is set.
  The rule answers it only while an attempt remains.
- `{ act: 'return' }`: hand the answer back.
- `{ act: 'fail' }`: report the failure as an error, its words passed through the token scrubber (a request proved never sent, and not sent again).
- `{ act: 'unknown', words }`: stop; the POST may have been applied, and `words` say so and name a read that settles it, or say no single read can.

Facts are read through `factsOf(supply)`. `supply(name)` is asked for a fact the first time it is
needed, and its value (`undefined`, or a throw kept as unreadable) answers later asks for that fact. Values
inside a fact are cached by fact path, so a value reached by two different paths is read once for each:

- `fact.at(name, key, ...)` reads one key of the value before it (undefined when that value is not an object).
- `fact.keysOf(name, ...)` reads an object's own enumerable keys.
- `fact.kept(name)` answers a fact a port hands back.
- `fact.copy(...)` builds a plain copy of a value from those same reads (an array by its `length` and
  indexes, an object by its keys).

`kept` and `copy` re-throw what a read threw. Both ports use the same decision function. It caches each fact path it requests.

**Retry-After.** The value is read as
[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110#field.retry-after) defines it: delay-seconds, or an
[HTTP-date](https://www.rfc-editor.org/rfc/rfc9110#http.date), either an IMF-fixdate or one of the two
obsolete forms a recipient must also read:

```
Retry-After: 20
Retry-After: Wed, 30 Sep 2026 10:00:20 GMT        IMF-fixdate
Retry-After: Wednesday, 30-Sep-26 10:00:20 GMT    rfc850-date: the two-digit year is the next year ending so
                                                  (from now), unless that is more than 50 years ahead:
                                                  then the century before
Retry-After: Wed Sep 30 10:00:20 2026             asctime-date (UTC); a one-digit day is led by a space
```

A date must match one of these forms exactly, with names case-sensitive, and be a real date on its
weekday. `23:59:60` (a leap second) is a valid second; `:60` anywhere else is not. Delay-seconds asks
for a wait when any digit is not 0, however long it is. Any other text (an ISO date, a zone other than
GMT, a signed or decimal number) asks for no wait. Only spaces and tabs around the value are trimmed.
The rule asks for the clock only for a date that can be a real one.
## Eval suite

### /genpage — 3-layer suite

Three layers, graded against captured fixtures:

```
fixtures/<eval-id>-<slug>/
  *.tsx               <-- Layer 2 grades these (code assertions)
  workflow-log.md     <-- Layer 1 grades this (workflow assertions)
  genpage-plan.md     <-- Layer 1 grades this (plan-schema + Environment)
  entity-creation-log.md  <-- Layer 1 grades this (prefix discipline)
```

Layer 1 (`run-layer-1.js`) and Layer 2 (`run-layer-2.js`) emit TAP v13. Both
runners are stateless — they read fixtures, grep + structural-check, write
results. CI can run both in seconds. Layer 3 (UX rubric) stays manual.

See `evals/model-apps/genpage/EVAL_GUIDE.md` for the full grading flow.

### /app-builder — offline structural harness

A data-driven, **offline** eval harness under `evals/model-apps/app-builder/`
(sibling of `genpage/`). It grades **structural per-stage facts** — not `.tsx`
snapshots — using the plugin's own pure primitives and requires no live env.

```
evals/model-apps/app-builder/
  evals.json                     <-- data-driven cases + per-stage assertions
  fixtures/<n>-<slug>/
    app-spec.json                <-- the spec under test
  lib/
    fixture-loader.js            <-- loads each fixture's app-spec.json
    facts.js                     <-- per-stage fact computation (schema-facts.js etc.)
    assertions.js                <-- assertion text → check function registry
  run-app-builder.js             <-- TAP v13 runner (run from repo root)
  EVAL_GUIDE.md                  <-- grading guide (companion to genpage/EVAL_GUIDE.md)
  tests/
    facts.test.js                <-- offline unit tests
    run-app-builder.test.js      <-- e2e harness tests
```

Per-stage oracles: `author` (`validateAppSpec`+`lintAppSpec`), `plan` (`planFor`),
`data` (`schema-facts.js` — normalized tables/columns/relationships), `ui`
(view/chart/form intent facts), `app` (`appDef` sitemap facts + nav graph),
`verify` (`verifySpec` reconcile). Run from the repo root:

```bash
node evals/model-apps/app-builder/run-app-builder.js
```

See [`evals/model-apps/app-builder/EVAL_GUIDE.md`](../../../evals/model-apps/app-builder/EVAL_GUIDE.md)
for the full grading flow.
