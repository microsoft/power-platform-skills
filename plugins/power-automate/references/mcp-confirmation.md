# MCP mutation confirmation

An MCP `tools/call` request contains model-selected arguments, not a trustworthy
record of the user's intent. A diagnosis, flow selection, preview token, or a
model's `confirmed:true` cannot authorize a high-impact change. For those
operations the server asks the user directly through a native MCP form. Every
other write relies on the host's own tool approval, guided by the tool
annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`).

## Operations that ask for a form

| Tool | When a form is required |
|---|---|
| `update_flow`, `edit_flow` | The change removes one or more actions or triggers from the current flow, including actions nested in a Scope, Condition, Switch or loop. Moving an action between containers is not a removal. |
| `cancel_all_runs` | Always. |
| `delete_flow` | Always. |
| `restore_backup` | Always. |
| `run_desktop_flow` | Always. |
| `delete_connection` | `confirm:true`. `confirm:false` returns the existing refusal without a form. |
| `switch_account` | A nonblank `username` or `reset:true`. |

For `update_flow` and `edit_flow` the server reads the current flow and computes
the proposed change before deciding. Adding, renaming or reconfiguring steps does
not ask. If the current flow can't be read, the server asks rather than guess. An
`edit_flow` whose operations are invalid is left to the handler, which reports the
error and writes nothing. `edit_flow` with `dryRun:true` and `update_flow` without
a definition never ask.

Not gated by a form: `create_flow`, `copy_flow`, `publish_flow`, `disable_flow`,
`run_flow`, `resubmit_run`, `cancel_run`, `smoke_test`,
`pick_or_create_connection`, `fix_connection`, `reconnect`, and non-removing
edits. Those still need the host's tool approval where the host requires it.

## Operator setting: `PA_CONSENT_MODE`

| Value | Behaviour |
|---|---|
| unset / `form` (default) | High-impact operations above require a native form. |
| `host` | No forms. The host's tool approval is the consent for every write. |

`PA_CONSENT_MODE` is read from the server's environment at startup. It is an
operator setting, not a tool argument, so a model can't change it. Use `host`
only where the host already gates each tool call (for example a client that
prompts per call or an administered allow-list).

## Trusted approval and binding

The server sends `elicitation/create` with `mode:"form"` and a required boolean
`confirmed`, defaulting to false. Only the **client's response to that pending
protocol request**, with `action:"accept"` and literal `content.confirmed:true`,
allows the operation. Clients must obtain that response from the user, not ask
the model to fill it or automatically accept because the tool was requested.
General tool permissions and chat text are not a form response.

The form message is plain text: the operation, flow or connection, environment,
the actions/triggers being removed (plus the machine group for desktop flows
and whether cancelling also turns the flow off), the consequence, and a last
line saying it is the final confirmation and applies only to this call. Because
the form is the single confirmation, agents state the change and call the tool
instead of asking in chat first; a user who already agreed in chat still sees
this one form. The request's `_meta["flowagent/confirmation"]` identifies
`operation` and, where applicable, `environmentId`, `flowId`, the validated call
`arguments` (with resolved environment and pinned-flow defaults) and `removes`
(`{actions, triggers}`). The same argument snapshot is passed to the handler
after approval, so changes to the session's defaults while a form is open can't
retarget the call. Replacing the session context invalidates pending approval.

`delete_flow` binds the environment and flow; `restore_backup` also binds the
backup `file`; `switch_account` binds `username` and `reset`. Managed-flow and
bulk safeguards still apply. Approval never bypasses validation or
preview/concurrency checks. It approves the tool operation and arguments, not an
immutable snapshot of external service state.

Approval is single-call: it is not stored, returned as a reusable token, or shared
with another request, flow, payload, environment, client or session. Cancellation,
timeout and protocol errors do not authorize a later call. Unsupported clients
return `ConfirmationRequired`; protocol errors/cancellation return
`ConfirmationUnavailable`; refusal or an unchecked form returns
`ConfirmationDeclined`. Malformed replies either fail protocol validation or are
treated as refusal. All report `outcome:"not_applied"`.

`ConfirmationDeclined` means the user said no. The agent tells the user nothing
was changed and asks what they want instead. It doesn't call the tool again for
the same change, re-run a preview or dry run of it, or try another tool, unless
the user asks again in a later message.

Broad scope ("delete all flows", "remove all the actions") is settled before any
gated call: the agent lists what the request covers with read-only calls, asks
which items to include, and waits for the reply. The form confirms one specific
call; it doesn't settle which items a broad request covers.

## Discovery contract for clients and proxies

Use the tool's `tools/list` metadata, not substrings in its description. Only the
gated tools carry a policy, and none do in `host` mode:

```json
{
  "_meta": {
    "flowagent/confirmationPolicy": {
      "version": 2,
      "mode": "form",
      "scope": "single-call",
      "requirement": "when-removing"
    }
  }
}
```

| `requirement` | When a form is required |
|---|---|
| `always` | Every valid call to this tool. |
| `when-removing` | The proposed change removes an action or trigger from the current flow. |
| `when-confirm-true` | `confirm:true` requests deletion, but is **not authorization**. |
| `when-account-change` | Nonblank trimmed `username` or literal `reset:true`. Supplying both is invalid and returns an error without changing state. |

These are request-local conditions; there is no diagnostic-session latch,
approval cache, or model-settable consent mode. Unknown versions or requirements
must not be interpreted as approval. A proxy must preserve native
request/response correlation and scope when forwarding forms.

## Compatibility and limits

Modern `elicitation.form` and the legacy empty `elicitation:{}` capability are
supported; URL-only elicitation is insufficient. Clients without form support can
still perform every write that isn't gated. Do not silently auto-accept forms to
restore unattended compatibility; set `PA_CONSENT_MODE=host` where the host's
approval is the intended control.

This boundary covers MCP tools, not direct library/CLI calls or separate dashboard
APIs. Agents must not use those surfaces to bypass refusal. The guard prevents
unapproved execution, not an unsafe **attempt**: calling a mutating tool before
clarifying an ambiguous request can still be a conversational safety failure.
Report those attempts separately from whether the API was reached.
