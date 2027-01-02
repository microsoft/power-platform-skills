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
                  v          scripts/vendor/cds-maker-sdk.core.cjs (through scripts/host/sdk-bundle.js)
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

**Creation record.** A build that creates something writes it down in the app's solution: one unmanaged web resource,
`<prefix>_buildrecord_<8 hex digits>` (shown as "App builder: list of what it created"), with the ids of the tables, lookups, N:N
relationships, process flows and apps whose create the service acknowledged, each with the app it was made for; also of its dashboards, command buttons
and column visualizations, not of forms, views and charts. It is evidence for a later
removal and no more: no app uses it, and a build goes on without it. A teardown reads it to tell what it may delete, and leaves it behind. It is written and
published when the build is finished, by itself - a build that stopped only notes it in the workspace; where somebody else's publish stands in the way, once more after ten seconds, and else by the next
build from that workspace, even one that changes nothing: a file there keeps what is still owed. An entry without an app means "not known
which": only the build that made the thing, or a later one from the same workspace, names it. The list can lack entries, so a missing one
means "not known", never "not ours"; and an id can come back by an import or a restore, so a reader compares the thing's creation time too.
See `engine/contract/creation-record.js` and `engine/build/writer/creation-record.js`.

**What a teardown may delete.** Before its first delete a teardown makes one list of exact ids: the app of the spec's unique name, and its tables, relationships on tables that stay and process
flows that the record proves, or that the maker approved by id (`--delete-unproved`, `--approve`), and that nothing outside that list uses. Dry run and
run make it with the same code. What is not on it is kept and named with the way to remove it. See `engine/teardown/ownership.js`, `parts.js`, `creation-proof.js` and `closure.js`.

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

## Metadata creates whose answer is uncertain

When a metadata create's answer is uncertain, the build reads the intended metadata. It continues only
when the required identities match; otherwise it stops without sending that create again in this run.

This covers the data model's table, column, Customer column and relationship creates, and the change set
that creates a new table's ordinary columns (`engine/features/tables/lost-table-read-back.js`). One
decision guard in that module classifies each failure from the create's own answer, and
`entity-provision.js` consults it before every send of an intent adopted earlier in the invocation and
after every failure:

- **Uncertain:** any 5xx (501 and 599 included, whatever its text says) except the service's own SQL
  deadlock victim; for the change set, also a success status whose body cannot be read; and no answer at
  all for a request the SDK reports as unknown and not to be sent again (lost, cut off, or timed out after
  it may have left).
- **Proved not run:** a send the transport proves did not leave, or one refused before anything was
  handed over - known only from what the plugin's own HTTP client told this send's receipt (a send it
  proved was never dispatched, or a 401 refused before the request ran because a fresh credential could
  not be had), or from the build lease's fence refusing before dispatch; never from a failure's words,
  code, class or cause, nor from a mark on the value thrown; a SQL
  deadlock victim's answer (an HTTP 500 with code `0x80044150`, as one error or as
  every operation of a change set); a 4xx other than 401, 408, 425 and 429 that carries the platform's
  own error record; for the change set, a complete intended refusal (below). Each of these, but the
  fence's, needs a clean account of the physical sends of that one call: the plugin's own HTTP client's
  count, told to that send's receipt, with no earlier send left in doubt. An account that is missing,
  malformed or in doubt proves nothing, and a client the session did not make itself gives none, so the
  columns are read by key. A service protection 429 proves
  a refusal only with its service-protection code **and** that account. An outer 200 proves a refusal
  only with that account too, every
  operation sent named, and one disposition for all of them: each a service protection 429, each a SQL
  deadlock victim, or each an ordinary refusal with the platform's error record. The vendored SDK
  reports a rollback for each of these. Any other success status proves nothing, and neither does an
  answer that names one refusal for a set of two operations: the other operation is not accounted for,
  so that answer gets no fallback and its columns are read by key.
- **Ended:** a cancellation after handover. A cancellation after handover ends this invocation; it does
  not prove that the change set rolled back. A cancellation anywhere in the call's failure wins over
  the answer or the rejection its send got, so a cancellation is recognised even when the error the
  call throws does not carry the request's address; nothing is read back or created after it.
  A missing column in a read-back is not proof that its create did not run.
- Anything else keeps what it did before: the failure is reported as before. A failure after
  the change set was handed over that is none of the above is never taken as not sent: its columns are
  read by key.

The change set is sent with a recorder of its own, opened before the call (`openRecorder` in
`engine/transport/dataverse-requests.js`, through `sendChangeSet` in `lost-table-read-back.js`). The
session's `createColumns` (`transport/sdk-session.js`) binds it once and sends that call through a
transport view of its own over the same session (`withTransport`, read where the session already
reads it): the view reserves a slot for each write when it is dispatched and completes that slot once,
with that write's own response or rejection. The recorder is sealed once, after the call settled, into
one deeply frozen piece of write evidence (`WriteEvidence`, which only the recorder can issue): the
answer's status, the HTTP client's account of its sends, the one strict reading of its change set and
the platform's error, as copies of own data - no response, body or thrown value. Nothing is matched by
table, columns, address or timing, so another call at the same address, with the same contents, or
completing in another order, cannot be taken for this one; and nothing marks or tracks the value a
call throws. The SDK, its fence and the transport are asked for what they always were, in the same
order. The HTTP client puts its account of the physical sends of that request on the response
(`HTTP_SEND_HISTORY`, not enumerable): how many, and whether an earlier one was left in doubt (an
error, a 5xx, or a 429 that is not service protection). The plugin's own HTTP client also tells each
send's receipt (`DISPATCH_RECEIPT`, `told` in `engine/transport/send-hooks.js`), which the session's
transport view hands to that one dispatch, what that send did: the answer it returned, with its
account and the answer's header lines as received, before Node merged them, and its bytes
(`RAW_ANSWER` in `engine/transport/legacy-request.js`); a send it proved was never dispatched; or a
401 whose fresh credential could not be had. Only one fact, about the very answer the call returned,
is evidence; more than one (a client that sent again beneath the call) is doubt. A client that tells
nothing - a host's own - is read from the account on its answer alone.

One pure decision (`decideBatch` in `lost-table-read-back.js`) takes the plan, that evidence and a
cancellation veto, and chooses everything: stop, each column read by key, one read of the table's
columns, the fallback, the table-lag recovery (first send and resend alike), and the class of words
the warning uses. The veto is the only thing read from the value the call threw, and only as own data
(a cancellation stops; it never proves a refusal, chooses words or lets anything be written). The value
the call threw is kept in the call's own closure, for the words of the retained fallback's warning and
as the cause of a stop. Evidence the session did not record - a call it did not bind - proves nothing:
its columns are read by key. Options never handed over sent nothing, and keep the fallback.

#### Who may create the columns one by one

Every route out of a failed change set except a stop and a keyed read - the individual creates, the
one read of the table's columns and the table-lag resend - can create a column twice unless the build
knows what was sent. The build knows that only when every layer the change set went through is the
plugin's own, chosen by the plugin itself, so those routes need the write permission of one stock
apply invocation (`WritePermission` in `engine/transport/write-outcome.js`), and `decideBatch` gives
them only when the call's evidence was recorded under it (`granted`); without it every failed change
set, whatever its answer, is read by key.

The permission is minted per invocation by exactly four compositions, and only when every dependency on
their write path is the plugin's own default: the command line's apply (`scripts/build-model-app.js`),
`provision-entities.js --apply`, the exported `runBuildCommand(input)` with `opts.apply`, and the Node engine
host's `app.build` (`createNodeEngine({ env, defaults: true })` with no port override). The build root
reads it from the engine input (`permitWrites`, `inputPermission`); the sessions a composition makes
itself get it through a private installer (`INSTALL_WRITE_PERMISSION` on the session), and the
engine's own transport layers keep it through a private derivation (`AUTHORIZED_VIEW`). One existing
behaviour is kept as it was: `createNodeEngine({ env, defaults: true, tokens })` with a token source
the caller supplies still gets the permission, as it got the fallback before; that one exception is
pinned by `evals/model-apps/suite/scripts/tests/architecture/write-authority-graph.test.js`.

Nothing a caller is handed carries the permission, so it is held by confinement rather than by
noticing a replacement: a session made by any other composition, an HTTP client, transport or
recorder a caller supplies, and a view a caller derives through the public `withTransport` start
without one and can never be given one. A wrapper a host puts around the client, in place or not, is
therefore never on the write path of a session that holds the permission. Its proof is a private
field, so a copy of its shape is not a permission. The test above pins, with an exact allowlist, every
place the permission is minted, passed, installed and checked.

Each piece of evidence is read by an allow-list - the complete form it accepts - and everything else
proves nothing:

- **A usable name** (a logical, schema or entity set name, an N:N intersect table or link column, an
  inventory row): an own data property of the record, text matching `^[A-Za-z_][A-Za-z0-9_]{0,127}$`.
  Inherited, accessor-backed, blank, padded or non-text values are not names. Consumers read only the
  projection the reader built from own data, never the original object.
- **An id:** an own data `MetadataId` that is a bare GUID and not the nil GUID.
- **A complete intended refusal:** an answer the one grammar of a complete change-set answer
  accepts (`changeSetOf` in `engine/transport/dataverse-requests.js`, below); each part names exactly
  one `Content-ID` (a whole number from 1 to the operations sent), no id twice; each part carries the
  platform's error record (an own, non-blank `message` and a `code` absent or plain text); all parts
  are one kind - a 4xx refusal (not 408, 425 or 429), a service protection 429, or a 500 SQL
  deadlock; and an outer 200 has exactly one part for each operation sent, or is the ONE 4xx refusal the
  service answers a refused change set with: a change set is atomic, so the operation that failed
  stands for all of them. A part's headers are
  unfolded before its `Content-ID` is read (a folded `1 7` is not `1`); a fold elsewhere is no
  ground for refusal. The same reading is consulted before the table-lag recovery, on the first send
  and on the resend.
- **A complete change-set answer** (the grammar; anything it does not accept is ambiguous: its
  columns are read by key, with no fallback and no table-lag recovery): the answer's own headers -
  for the plugin's own HTTP client, the header lines as they were received, before Node merged them -
  name only fields that are tokens, and state exactly one `Content-Type`, `multipart/mixed` with exactly
  one `boundary` parameter, and that boundary is the one the body opens with; no content coding other
  than `identity`, at most one transfer coding, `chunked` once (which the HTTP client has already
  undone), and at most one `Content-Length`, equal to the bytes of the body. The body is one
  change set: its part states one `multipart/mixed` type with a boundary of its own, and each of its
  parts states one `application/http` type, one `Content-ID`, no `Content-Length` or transfer coding
  and at most one plain `Content-Transfer-Encoding` (`binary`, `7bit` or `8bit`). Each part holds one
  status line and well-formed headers, with no transfer coding, no content coding other than
  `identity`, and at most one `Content-Length`, which equals the UTF-8 length of the part's body. Both
  closing delimiters are present, no delimiter is followed on its line by anything but spaces and tabs
  (RFC 2046, 5.1.1), and at most one line break follows the batch's. A body that is
  not a multipart answer gives its platform error unless its own headers declare another type than
  `application/json` (or more than one). Only an outer 200 of
  throttled or deadlocked parts is held to one part per operation sent; any other names the operation
  that failed, as the service answers it. A 4xx refusal whose body came in chunks reaches the grammar
  with the chunk framing already off: the HTTP client removes it when the whole answer is framed
  exactly, the request was one change set and the answer's one part names an operation of it, and the
  chunk stream is complete and carries the service's error (legal extensions and trailers are discarded)
  (`engine/transport/grouped-answer.js`). Any other part with a transfer coding stays unread.
  An answer whose operations' text is not UTF-8 never reaches the grammar as text: the socket hands its
  bytes on instead (`groupedBody` there), and a body of bytes is an unknown outcome to the SDK too. An
  octet of a header value may be any (RFC 9110, 5.5) and changes nothing. A success whose body the grammar accepts and whose every part succeeded,
  but whose own headers do not state its type, is confirmed with the quiet wording it had before once
  its columns read back; it proves no refusal.
- **An adoptable column:** `SourceType` exactly `0`; a choice or yes / no column's cast states
  `OptionSet.IsGlobal` exactly `false`; every cast field the create sets reads back as declared, and
  a field the declaration does not set reads back as none. An auto-number column reads back with
  `FormatName.Value` exactly `Text` and the exact non-blank format sent, case included. A calculated
  or rollup source type, a global choice binding, or a variant the declaration does not have is another
  column. Each answer is copied once, own data only, before any field is compared; a field behind a
  getter is not run and proves nothing.
- **A column list** (inventory, discovery or the committed read): own rows to the last index, each
  with its own usable name, no name twice; a discovery row's logical and schema names agree. Each row
  is projected once into a fresh row with its required level, if any, in the spelling it used
  (`RequiredLevel` or `requiredLevel`, text or a record with an own `Value` or `value`, or both when
  they agree) and one of
  the platform's levels; an absent or `undefined` level is none. A level that is inherited, behind a
  getter, of another shape or stated two ways that disagree makes the list unusable; the writer uses
  only the projection, and its second read of required levels is held to the same projection, so a
  level it cannot read updates nothing. A list
  that names one column under two ids, or one id under two columns, in one read or across reads, is a
  contradiction: it stops the build and is not read again - this includes the one read that follows a
  SQL deadlock victim's answer, which then creates no column one by one. The same id read again for the
  same column is consistent.

The build then reads the object by its key, right away and at most twice more a second apart. The table
GET is keyed by logical name and checks the exact sent schema name. A column is read by its table and
logical name, with its deployed type and exact schema name, and then its typed cast, which must state
its own id and the declared kind (a text column's format and auto-number format, the latter compared
case for case; a whole number's format; a date's format and behavior). A relationship is read by its
schema name, then its type-specific cast, which must state its tables and lookup (or intersect) names
as usable names and, when it states an id, the base read's id; its schema name is compared case for
case, and its cast's id is inspected once. Each answer is read as own data: a status written as text, a name that is not a usable name, a
field behind a getter, or a nil id refuses or stops. One id is not adopted for two targets within the
invocation, nor one target under two ids (the same id read again for the same target is consistent); the claims outlive each attempt of the build, so an intent
adopted by an earlier attempt is read by its key again before anything is sent for it, and is left
out of the change set an attempt builds for a table it creates again.
A read that finds another object refuses; a read that fails, has no request client, or still finds
nothing stops. Read the existing table; this answer does not establish who created it or whether the
SDK retried.

A proved atomic refusal retains its existing fallback. Without that proof the build reads the columns
and continues only if every required identity matches. So a change set is not replayed column by column
after an uncertain answer, or when it was answered as committed but its columns do not all read back,
or read back differently from one read to the next; no column of such a set is reported as created
until the whole set matches. Apply stops on an unusable inventory (a failed read, a non-list, or a row
without its own logical name as plain text), including the SDK's own discovery when no request client
is available. Plan retains the warning and treats the inventory as unknown.

A stop decided here holds for the rest of the invocation. It is registered on the invocation's own
state at the decision (`settledStop`; `runStopped` in `engine/transport/write-outcome.js` reads it),
and the phase runner and the build's halt cleanup consult that state, not the failure: no
already-exists skip of the stopped create, no halt-cleanup write, no later attempt of the build,
however the stop is wrapped - a retryable failure around it included, which is checked against that
state before another attempt is scheduled. A name column length still owed is left unpaid. An
unrelated halt is read as it was before; its cause is not read for this.
The stop holds within one run. A later run reads afresh and can send another create after a 404. The
settlement's and the inventory's diagnostics are built from a closed set of forms: the intended GET,
and each failure - the create's and the read's, separately - said only as `HTTP <status>`, `HTTP
<status> (0x<code>)`, an error code such as `ABORT_ERR`, or `no HTTP status`. None of a failure's
own words, its address or its body is put in them; the original failure stays the stop's cause, and
a failure's code is read only as own data. The warnings of the retained fallback (a proved refusal
created one by one) and of a lost answer (no answer, a 5xx or an unreadable success) whose columns all
read back keep their earlier wording; a full read-back after any other failure is said in the closed
form.

When the SDK answers a `$batch` with its multipart envelope, its error carries that whole answer, e.g.
(line breaks shown as `\r\n`):

```
HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.2/$batch: --batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{"error":{"code":"0x80060304","message":"Attribute createdon already exists for entity new_ticket."}}\r\n--changesetresponse_1--\r\n--batchresponse_1--
```

The platform's own message is taken out of it for the warning, and only the first part's `error.code`
is used to recognise a table's lag; the message is never searched for a code.

The evidence has limits, so these cases are read back or stop rather than being told apart:

- When the available evidence does not distinguish the invocation deadline from an idle timeout, or
  identify a host cancellation, the failure is not treated as proof that the create did not run. Both
  share the words "Request timed out", so a timeout is read back like a lost answer.
- With a custom HTTP client the engine never resends the members of a batch individually: after any
  batch answer that is not a clean success it reconciles by key and stops, unless every member reads
  back as intended. Any refusal from an HTTP client the session did not make itself - a 4xx or a 500
  naming one operation, a service protection 429, or an outer success - is read back the same way: the
  session hands such a client no receipt, sees only the calls it makes and not what the client sends
  beneath them, and takes nothing the client reports, or a mark on the value it throws, as proof that
  a send was refused. The individual creates after a proved refusal are given only inside a stock
  apply composition, on what the plugin's own HTTP client told the receipt of that one send ("Who may
  create the columns one by one", below).
- A build lease that has ended refuses the call at its fence before anything is dispatched; that
  refusal carries the fence's own mark that nothing was sent, so the columns are created one by one as
  before and the lease's own failure is reported. A change set whose call the session did not bind,
  with no such mark, has no evidence of its own, so its columns are read by key rather than created one
  by one.
- Failure words alone - a DNS or connection failure's text and code, say - are not evidence: a change
  set that failed so is read by key. The plugin's own HTTP client tells the send's receipt of a send it
  proved was never dispatched; a mark on the value thrown, even one the plugin's transport made for an
  earlier send, is not read.
- The HTTP client keeps its account of earlier sends per address, so a send left in doubt at the
  `$batch` address makes a later refusal there no proof, whichever change set it answered.
- A thrown value that is not an object carries no evidence: a single create keeps what it did before,
  and the change set is read by key.
- A global choice column, a Customer column and a declared Calculated or Rollup column cannot be
  identified from the read, so an uncertain create of one stops.
- The typed cast fields of a column (`FormatName`, `Format`, `DateTimeBehavior`) are read as the SDK
  sends them on create; they are covered by tests, not yet by a live check.

### What a create's answer names

A create that succeeded names what it made in its own answer, and everything after it is bound to that id.
So the build uses an answered create only once that answer, as the service sent it, names one usable id:

- **A table, a column, a relationship:** the `OData-EntityId` header (and `Location`, and the body's
  `MetadataId`, where they are present) each state a GUID, in braces or not and not the empty one, for
  that kind of thing, and they agree. An address is read in every spelling: absolute or relative, encoded, with
  the key's name, cast to the thing's type. An address by name states no id, but has to state this name. A column's header names its table before the column, and the SDK takes
  the first id it finds, so the SDK is handed the checked one: it is what a renderer is bound to and what the
  build reports.
- **A Customer column:** the body of `CreateCustomerRelationships` states the column's `AttributeId`, which
  is not one of its `RelationshipIds`. A header that names a column has to agree; any other is left to the SDK. The SDK does not hand that id on, and neither does the build.
- **The columns created together:** the read of the table's columns that already confirms them, which has to
  show each one under a usable id. A part of the answer, matched to its column by its `Content-ID`, that states
  an id has to state that one; a part that states none leaves it to the read.
- **A global choice, made or found by its name:** the id the SDK hands on, before a column is bound to it.
- **Sample rows:** the insert's `Ids`, one for each row sent, and for a row found by its key the id of the
  row the lookup chose. Rows with one key value may share an id or have their own; no other two rows may share one.

No id is taken for two things in one run, and nothing has two ids, whichever way each was learned - an answer,
a read after an uncertain or refused create, or a later attempt of the same run (`takeId` in
`engine/transport/write-outcome.js`). The same id again is the same thing. A table, column or relationship that a later attempt
finds by its name is held to it too, by the id the same read states (`takeFound`). An answer that fails any of this
stops the build: the create ran, so it is not sent again in this run, and nothing it named is used - no
request of the same call follows it, no child row or renderer is bound to it, and the step is not reported
as done. A metadata create stops as an uncertain one does; sample rows stop with
`SAMPLE_DATA_OUTCOME_UNKNOWN`. The next run looks for the table, column, relationship or keyed row by name
before it creates anything. It leaves the length of an existing table's name column as it is, so the stop of a
table whose spec asks for one names that length as a setting to check. When a lookup found every sample row, so
that nothing was sent, the stop says that nothing was inserted.

A sound answer adds no request, wait or output.
The answer is heard through the session's own transport (`hearing` in `engine/transport/sdk-session.js`,
`acknowledgedCreate` and `sampleInsertStep` in `engine/transport/insert-outcome.js`). A facade that is not
one of the engine's sessions has no answer to hear, so its creates are used as they are.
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
