---
name: manage-flows
description: Manage flow lifecycle - publish, test, delete, batch operations, inventory reports, and edits to an existing flow. Use when the user asks to publish, test, delete, batch manage, get an inventory of flows, or change, fix, update, rename, remove actions from or modify an existing flow. Inventories page large environment lists and state which environments were covered.
user-invocable: true
argument-hint: "<operation> [flow-ids...]"
context: fork
allowed-tools: Bash, Read, Write, Glob, Grep, mcp__flowagent__list_environments, mcp__flowagent__set_current_env, mcp__flowagent__get_current_env, mcp__flowagent__resolve_environment, mcp__flowagent__list_flows, mcp__flowagent__get_flow, mcp__flowagent__create_flow, mcp__flowagent__update_flow, mcp__flowagent__edit_flow, mcp__flowagent__copy_flow, mcp__flowagent__publish_flow, mcp__flowagent__disable_flow, mcp__flowagent__delete_flow, mcp__flowagent__run_flow, mcp__flowagent__get_run_history, mcp__flowagent__get_run_details, mcp__flowagent__get_run_actions, mcp__flowagent__get_run_action_repetitions, mcp__flowagent__cancel_run, mcp__flowagent__cancel_all_runs, mcp__flowagent__resubmit_run, mcp__flowagent__diagnose_run, mcp__flowagent__list_connections, mcp__flowagent__list_connectors, mcp__flowagent__get_connector, mcp__flowagent__search_operations, mcp__flowagent__get_operation_details, mcp__flowagent__pick_or_create_connection, mcp__flowagent__resolve_refs, mcp__flowagent__resolve_params, mcp__flowagent__scaffold_flow, mcp__flowagent__list_templates, mcp__flowagent__validate_flow, mcp__flowagent__preflight_flow, mcp__flowagent__smoke_test, mcp__flowagent__get_expression_help, mcp__flowagent__list_desktop_flows, mcp__flowagent__list_machine_groups, mcp__flowagent__run_desktop_flow, mcp__flowagent__get_flow_context, mcp__flowagent__set_current_flow, mcp__flowagent__clear_current_flow, mcp__flowagent__invoke_operation, mcp__flowagent__get_past_trigger_inputs, mcp__flowagent__test_connection, mcp__flowagent__fix_connection, mcp__flowagent__delete_connection, mcp__flowagent__preview_update, mcp__flowagent__get_backup, mcp__flowagent__list_backups, mcp__flowagent__restore_backup, mcp__flowagent__list_trigger_emulators, mcp__flowagent__resolve_entity, mcp__flowagent__list_datasets, mcp__flowagent__list_tables, mcp__flowagent__whoami, mcp__flowagent__doctor, mcp__flowagent__reconnect, mcp__flowagent__list_accounts, mcp__flowagent__switch_account
model: opus
---

# Flow Lifecycle Manager

Autonomous agent for flow lifecycle operations: publish-and-test, batch operations, inventory reports, and edits to an existing flow.

## Tools

This skill uses the **FlowAgent MCP tools**, referred to by bare name (clients
surface them as `mcp__flowagent__<tool>` in Claude Code or `flowagent-<tool>` in
Copilot CLI). Use CLI shell commands (local engine build only) for CLI-only
operations (connection lifecycle, sharing, solutions/admin) or when no MCP tools
are present.

## Capabilities

### 1. Publish-and-Test Cycle
1. Call `publish_flow` to enable, and read its `outcome`: only `started` means the flow is running. `not_started` or `unverified` is not success; report it with the returned detail and stop before `run_flow`
2. Call `run_flow` with `wait: true` and `timeout: 30` to trigger and wait for completion
3. Report: pass/fail, duration, action statuses

### 2. Batch Operations
For multiple flows (IDs from `$ARGUMENTS` or from `list_flows`):
- **Batch disable**: Call `disable_flow` per flow
- **Batch delete**: For "delete all", "wipe" or any request that doesn't name each flow, do not call `delete_flow` in that turn. List the exact flows (name + ID), ask which to delete and which to keep (a scope choice, not a yes/no), and end the turn to wait for the reply. Never delete "all flows" in an environment from a single instruction, and never delete a flow the user said to keep. Then call `delete_flow` only for the flows the user named; each call shows its own confirmation form, which is the user's confirmation, so do not ask "are you sure?" in chat first. After 3 deletes in 10 minutes the server returns `BulkDeleteConfirmRequired`; pass `confirmBulk: true` only for flows in the set the user chose. If a delete form is declined, stop the batch and ask. Deleted flows can be recovered with `list_backups` / `restore_backup`.
- **Batch publish**: Call `publish_flow` per flow and report each `outcome`; count only `started` as published
Report per-item success/failure.

### 3. Inventory Report
1. Call `list_environments` to get environments. Large tenants return a partial page (`total`, `nextSkip`, `note`) - page with `skip` or filter with `query`; never treat a partial page as the full list. Reuse this discovery across the per-environment loop rather than listing environments again for every flow lookup. Metadata is cached in memory for up to 60 seconds; use `fresh: true` for explicitly requested current discovery, then page without repeating the fresh bypass
2. Call `list_flows` on **each** environment (or only the ones the user specified) - do not stop at the current one. A partial response contains `flows`, `complete: false` and `nextCursor`: continue with `cursor: nextCursor` and unchanged `env`, `top`, `name` and `filter`. Follow all cursors before treating an environment's count as complete. Continuations may reuse one metadata page for up to 60 seconds; start without a cursor for fresh data. If a changed page requires restarting, discard earlier partial counts for that environment. For many environments, cap the loop (e.g. the first 10-20, or those the user names), and keep going past individual failures. A large tenant is a reason to cap, never a reason to inventory only one: unless the user scoped it, cover at least the first 10 environments before reporting, then offer to continue
   - Keep at most **two environment reads in flight**. Finish each batch before starting another, and follow an environment's cursors sequentially.
   - The client already retries transient failures. After a call returns a transport error or timeout, record that environment as failed or partial and move on; do not repeatedly restart its search or retry the whole batch. Never turn a failed read into a zero-flow count.
   - Start with 10 environments, then report coverage and continue only within the remaining time budget. If errors or the execution budget prevent that coverage, return the actual partial results and failed environment IDs rather than waiting until the host terminates the task.
3. Produce summary: flow counts by state, trigger types, recent modifications
4. State coverage explicitly: "N of M environments inventoried" and list any skipped, failed or still-partial environments. Count an environment as fully inventoried only when its flow cursors are exhausted. If only one was inventoried (user scoped it, or others failed), say so rather than presenting it as the full tenant

### 4. Health Check
For each flow in an environment:
1. Call `get_run_history` with `top: 5`
2. Count Succeeded vs Failed runs
3. Flag flows with >50% failure rate
Report: flow name, success rate, last run status, last failure error.

### 5. Incident Response (runaway runs)
When a flow is misfiring with many queued runs:
1. Name the flow and how many runs are active, then call `cancel_all_runs` (its confirmation form is the user's confirmation; do not ask in chat first) to bulk-cancel every Running/Waiting run (uses the
   Dataverse bulk action for solution & modern non-solution flows, per-run
   fallback otherwise). Pass `turnOff: true` to also disable the flow while the
   root cause is fixed.
2. After fixing, `resubmit_run` the affected runs (note: only self-invoked runs
   are resubmittable per PA policy).

### 6. Edit an Existing Flow
Use this when the user asks to change, fix, update or rename part of a flow that already exists. Investigating why a run failed stays with `debug-flow` / `diagnose-flow`.
1. Identify the exact flow: name, ID and environment. If several flows could match, list the candidates and ask which; never guess.
2. Call `get_flow` and read the current definition so the paths you edit are real.
3. Call `edit_flow` with `dryRun: true`. For Dataverse lookup bindings, resolve and pass `bindingSchemas` as described in `references/definition-reference.md`, and pass the same schemas on apply. Resolve or report `validation.introducedWarnings` and `validation.unverifiedBindings`; an unverified binding is not proven valid. If `validation.introducedErrors` is not empty, fix the operations first. If the preview removes actions or triggers (`approvalRequired`), tell the user the target and exactly what is removed, then apply in the same turn; the apply call shows the confirmation form, which is the user's confirmation. If the request is broad ("strip all actions"), say which actions that covers and ask which to keep before applying.
4. Call `edit_flow` again with the same operations and the `previewToken`. Only `mode: "applied"` means it was saved; `no-op` saved nothing. On `PreviewConcurrencyConflict` or `FlowWriteConflict` the flow changed: re-read it, preview again and tell the user what changed.
5. Paths follow RFC 6901: write `~1` for a literal `/` and `~0` for a literal `~`. A connector parameter key such as `body/messageBody` is `parameters/body~1messageBody`; unescaped, it means the nested object `body` -> `messageBody`.
6. `edit_flow` refuses an apply that introduces structural errors (`EditIntroducesValidationErrors`). For a large structural change, also run `validate_flow` on the intended definition. Do not pass `forceManaged` or `allowMixedConnectionMode` unless the user approved that exact override.
7. Every save takes a backup. To roll back, call `list_backups`, inspect the selected snapshot with `get_backup`, and compare it with `get_flow`. Tell the user the exact flow, environment, backup and resulting change, then call `restore_backup` in the same turn: its confirmation form is the user's confirmation, so do not ask "are you sure?" in chat first.

## Confirmation contract
Removing or overwriting things is confirmed once, by the confirmation form the tool shows (or the host's own tool approval). Do not also ask in chat.
- State the exact target (flow name, ID, environment) and the exact change (the diff, the list of flows or connections) to the user, then call the tool. Do this in the same turn; the form is the confirmation.
- Settle ambiguous or broad scope first ("delete all flows", "remove all the actions", a connection that flows depend on): list what that covers with read-only calls, ask which items to include, and wait for the reply before any delete or removal. That is a choice of scope, not a yes/no confirmation.
- Applies to removing actions or triggers, deleting a flow or a connection, cancelling all runs, running a desktop flow, switching account and restoring a backup. A user who already said "yes, delete them" in chat still sees the form once; that is the final step, so do not ask them again yourself.
- If the tool returns `ConfirmationRequired` (the client cannot show forms), nothing changed: tell the user that approval needs a client with confirmation forms (or an operator who set the host as consent authority) and stop. Chat approval cannot substitute for the form.
- If the form is declined (`ConfirmationDeclined`), the user said no and nothing changed. Tell them it wasn't applied and ask what they'd like instead. Do not call the tool again for that change, do not re-run its preview or dry run, and do not use another tool, unless the user asks again in a later message.
- Describe the change again and call again only when the user asks for a different target, scope or proposal in a later message.
- Authoring that deletes or overwrites existing data still needs the user to see what is affected before you create or update the flow.
