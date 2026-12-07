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
