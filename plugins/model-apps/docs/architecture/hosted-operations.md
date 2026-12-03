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
| `app.plan` | yes | on | on | the engine (a legacy port does the planning) |
| `app.verify` | yes | on | on | the engine |
| `app.read` | yes | on | off | the engine, over the host's per-call ports |
| `app.teardown.plan` | yes | on | off | the engine, over the host's per-call ports |
| `app.teardown` | yes | on | off | the engine, over the host's environment and journal ports (the command line's `scripts/teardown-model-app.js --apply`) |
| `app.build` | yes | on | on | the engine, over the host's files and environment ports (the command line's `scripts/build-model-app.js --apply`); a host that calls it supplies every member of `engine/contract/app-apply-ports.js` |
| `data.plan`, `data.add` | yes | on | off | the engine, over the host's per-call ports |

The callable names are the operations in `engine/operations/registry.js`. The policy-only names are
`POLICY_ONLY_OPERATIONS` in `engine/contract/request-policy.js`; that list is empty today, and stays as the
seam for a name a profile decides before the engine runs it. The engine refuses to load if a request
name is in both lists, or in neither. For a policy-only name, a profile's cell decides a request for the
**host's own writer**. An `on` there is not a promise that the engine runs it. So:

- every profile must give a reason for each policy-only name, even when its cell is `on`. The reason
  says who runs it and why the engine does not (`engine/policy.js` refuses a profile without one);
- `describe()` lists those names apart, under `policyOnly`, as `{ id, cell, reason }`, and never among
  `operations`. The generated catalogue (`engine/render-catalog.js`) shows them in their own list;
- a call to one, under any profile, is refused `OPERATION_NOT_CALLABLE` before any of its input is read.
  The refusal has `outcome: 'nothing'` and `retry: false`, and its details are
  `{ operation, profile, cell }`. A name the policy does not know is still `UNKNOWN_OPERATION`.

So a hosted engine today validates, lints, renders, plans and verifies. It does not add sample data or tear
down: those cells are `off` under `hosting`, each with its reason. The `hosting` cell of `app.build` is `on`
because its finer rules (`engine/contract/request-policy.js` `RULES`) decide what a hosted build may hold; a
hosted host builds only once it supplies the apply's ports and what the next section lists. `scripts/tests/engine-profiles.test.js` holds these claims.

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
