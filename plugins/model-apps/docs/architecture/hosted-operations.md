# Hosted operations: what a host can call today

The engine (`engine/`) is one portable library that two hosts embed: the command line on a maker's machine
(the `local` profile) and a sandboxed service (the `hosting` profile). A profile decides every *request
name* the policy knows (`engine/contract/request-policy.js` `REQUEST_OPERATIONS`). Not every such name is
an operation the engine runs. This page says which ones are, and what a host must supply before the others
can be enabled.

## Callable, and policy only

| Name | Callable through the engine | `local` | `hosting` | Who runs it today |
|---|---|---|---|---|
| `spec.validate`, `spec.lint`, `spec.render` | yes | on | on | the engine |
| `app.plan` | yes | on | later | the engine, over the host's `files` port (and its `environment` port for a live plan); under `hosting`, refused by its cell |
| `app.verify` | yes | on | later | the engine, over the host's `environment` and `files` ports; under `hosting`, refused by its cell |
| `app.read` | yes | on | later | the engine, over the host's per-call ports; under `hosting`, refused by its cell |
| `app.teardown.plan` | yes | on | off | the engine, over the host's per-call ports |
| `app.teardown` | yes | on | off | the engine, over the host's environment and journal ports (the command line's `scripts/teardown-model-app.js --apply`) |
| `app.build` | under `local` yes; under `hosting` **no — policy only** | on | later | under `local`, the engine over the host's files and environment ports (the command line's `scripts/build-model-app.js --apply`); under `hosting`, nothing: a call is refused `OPERATION_NOT_CALLABLE` |
| `data.plan`, `data.add` | yes | on | off | the engine, over the host's per-call ports |

The callable names are the operations in `engine/operations/registry.js`. The policy-only names are
`POLICY_ONLY_OPERATIONS` in `engine/contract/request-policy.js` (none today), plus, per profile, the registered
operations that profile still keeps policy only (`policyOnlyIn`: `app.build` under `hosting`). The engine refuses to load if a request
name is in both lists, or in neither. For a policy-only name, a profile's cell decides a request for the
**host's own writer**. An `on` there is not a promise that the engine runs it. So:

- every profile must give a reason for each policy-only name, even when its cell is `on`. The reason
  says who runs it and why the engine does not (`engine/policy.js` refuses a profile without one);
- `describe()` lists those names apart, under `policyOnly`, as `{ id, cell, reason }`, and never among
  `operations`. The generated catalogue (`engine/render-catalog.js`) shows them in their own list;
- a call to one, under any profile, is refused `OPERATION_NOT_CALLABLE` before any of its input is read.
  The refusal has `outcome: 'nothing'` and `retry: false`, and its details are
  `{ operation, profile, cell }`. A name the policy does not know is still `UNKNOWN_OPERATION`.

So a hosted engine today validates, lints and renders, and nothing else. Every other hosting cell is
`later` or `off`, the general Web API request (`dataverse.request`) and the reads included. The read-only
Web API request (`dataverse.read`: one GET, sent once, of a target the model-app download reads, never a
`$batch`, under the bound environment) is `later`, and the two App Spec facets that put a maker's code into the
app, web resources a browser can run as code (`webResources.script`: every type but a style sheet or a raster
image) and form event handlers (`forms.events`), are `later` while `webResources` and `forms` keep their own cells. Each reason of an
operation, variant or App Spec feature cell that is not `on` starts with its class, so a refusal says whether
the gap is planned or deliberate: `[later]` (offered once what the reason names exists; a `later` cell always
has this tag), `[admin]` (an administrator's task), `[pro-dev]` (a developer's tool), `[not-hosted]`
(meaningless in a sandbox) or `[service]` (the service owns it, as it owns creating the solution an app is
built into). `engine/policy.js` refuses to load a profile in which such a reason has no tag; a rule's reason
says why the rule is on and carries none. `engine/tests/hosted-scope.test.js` pins one row per hosting cell;
`engine/tests/hosted-boundary.test.js` proves, on the shipped engine and its profiles, that nothing a hosted
engine admits sends a write, a `$batch` or a staging commit; `scripts/tests/engine-profiles.test.js` holds the
claims above. The engine also refuses to load a profile whose `name` is not the name it is registered under
(`engine/profiles/index.js`).

The `hosting` profile turns on seven rules, all `off` under `local`. Two of them exist for hosting only:
`noAssignment` refuses a persona's or a field security profile's `assignTo` (`HOSTED_ASSIGNMENT_UNSUPPORTED`),
because who holds a role is the environment administrator's decision; `chartMeasurePrimaryCount` refuses a
chart whose `measure` is not a count (`HOSTED_CHART_MEASURE_UNSUPPORTED`), because a chart's series is its
table's primary key. Rules are checked for every operation that carries an App Spec, apart from the three
authoring ones (validate, lint, render); under `hosting` every such operation is `later` or `off`, so today
neither of the two fires on any operation a hosted engine admits. A refusal names the App Spec section and
index it is about (`personas`, `fieldSecurityProfiles` or `charts`), and the safe projection a hosted caller
receives keeps that section.

## Ports are inert declarations

A host hands the engine its ports as objects whose members are the host's functions. Reading a port, or
one of its members, is a declaration: it must run no host code and have no effect. Only a call does
something. `engine/tests/refusal-before-send.test.js` proves this for the memory host's ports, and
`scripts/tests/refusal-before-send.test.js` for the Node host's: reading every member leaves an empty
effect log.

The engine does not rely on it to say what a failed run changed, because it cannot check it: a getter or
a Proxy's trap runs the host's code on a read, and asking whether a member is one (its descriptor) is
itself a trap a Proxy answers.

## What a failure says it changed

The outcome of a failed run is decided in one place, `conclude` in `engine/create-with-profile.js`,
after the last host code the run calls — the SDK's error projector included. Two rules decide it:

| Path | Outcome | What proves it |
|---|---|---|
| the failure states `nothing` or `partial` by the engine's own mechanisms: a refusal, the operation's read-only kind, the operation's own statement of what it left (a command's printed outcome, an upload that wrote nothing) | that statement, as before | the operation's and the engine's code, unchanged by this rule |
| the failure states `unknown`, or states nothing | `nothing` if the run read no member of, and called no function of, the host's ports, services, token source or SDK; otherwise `unknown` | the run's own contact flag, set by the one layer every such read and call goes through (`pinPorts`, the token source, the native opener, the SDK projector, the functions a run is handed as facts) |

The second row only ever turns an `unknown` into a `nothing`, and only on the engine's own record: nothing a
host says is that record. The first row is the engine as it was: what it said before, including what an
operation passes on from its host (a page command's printed outcome, a lease refused before it called back),
it still says.
One answer that said `nothing` now says `unknown`, decided only from a fact the engine itself holds of the
run: `spec.writeDoc` when its write of the document RETURNED and the run then fails, for example
`IDENTITY_CHANGED`. The operation declares the `wrote` view and calls it once `writeSafe` returns; from then
on the dispatcher treats the run as one that mutates. A write that throws is answered as before: the engine
cannot tell a write that throws after saving from one refused before writing (a read-only file, a folder as
the target), and a writer that saves and then throws breaks the files port's contract. For the same reason
`prepare-compiler-refresh` answers every check of its output as before: the files port does not say whether
`outputFolder` created the folder or found it there, so asking for it is no fact that the run changed anything.

An error a host throws is read and written exactly as before — the same members, the same marks, in the
same order — so a frozen error, a Proxy that revokes itself, or the same error thrown again in a later run
is answered as it was. A page command states `nothing` by marking the error its host threw, as before, so an
error that cannot be marked (frozen, sealed or not extensible) states nothing and answers `unknown`, as it did.
`engine/tests/no-contact-nothing.test.js` drives every operation of the catalogue through its refusals, with
every host and SDK access recorded, and holds that a `nothing` comes either with an empty recording or as
one of the pinned runs of the operations' own statements (`fixtures/no-contact-stated.json`, pinned per
operation, ground and code to the exact input and refusal, and to the diagnostics level and hooks of each run).
`engine/tests/thrown-error-access.test.js` makes every error a host function throws a recording Proxy and pins,
for every run of the catalogue and of the calls it cannot reach, each access the engine makes to it
(`fixtures/thrown-error-access.json`, recorded on the engine before this correction).
The claim is about what the engine and its host did:
the caller's own code — traps on the request object it passes (a Proxy passed as the request) and the hooks
it hands (`enabledKinds`, `onWarning`) — is not host contact, and is not counted.

## Before a host enables writes

Before a host can make `app.build` or `data.add` callable, it needs more than the ports a plan uses.

- **Its writer.** The writer must run through host-independent ports, not through the command line's entry
  scripts.
- **Durable ownership records.** These are the binding store that proves which components the app owns. The
  profile's `reasons` name each feature that waits on them.
- **A transport that sends each create once.** A row create (forms, views, dashboards) or a bulk insert
  (`CreateMultiple`, the sample rows) whose answer is lost is never sent again
  (`engine/transport/answer-evidence.js` `isRowCreate`, `isBulkCreate`). That uncertainty must reach the
  caller as a final stop. A whole-run retry must not replay it.
- **Durable hold state.** When a write's outcome is in doubt, the build holds the publish that would
  follow it. For example, the default-view enrichment of a table holds that table's publish
  (`engine/features/views/default-view-enrich-step.js`). The hold lives in the invocation's publication
  barrier. It outlives that invocation only when the host supplies the `holds` port. On the command line
  that port is the workspace's `default-view-holds.json`. Without it, the next invocation does not know
  about the hold. It enriches the table again and publishes the write that is in doubt. Measured with a
  fake SDK that answers typed outcomes, the enrichment calls and publishes were 1/0 and 1/0 within one
  invocation, then 2/1 on a fresh one. A host that enables hosted builds must therefore supply durable
  hold state, keyed to the app and its environment, that every later build and teardown reads. If it
  cannot, it must keep the affected write and its publish disabled until the doubt is resolved.
