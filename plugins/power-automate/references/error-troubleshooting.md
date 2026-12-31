# Common API Errors & Fixes

> **Note:** These shell commands require a local engine build. If you installed this as a plugin, use the MCP tools instead — they cover the same operations.

| Error | Cause | Fix |
|-------|-------|-----|
| `500 NullReferenceException` | Missing `$authentication` parameter | Add `parameters` block with `$authentication` and `$connections` |
| `InvokerConnectionOverrideFailed` | Used `"source": "Invoker"` | Change to `"source": "Embedded"` in connection refs |
| `WorkflowRunActionInputsInvalidProperty` | Included `"authentication"` in action inputs | Remove it — PA auto-injects on save |
| `InvalidTemplate` / parameter not declared | Missing parameter declaration | Declare `$authentication` and `$connections` in definition |
| `DirectApiRequestHasMoreThanOneAuthorization` | Added auth header to SAS URL | Don't add `Authorization` header to SAS URLs |
| `ConnectionNotFound` / `AuthorizationFailed` | Expired or deleted connection | Re-authorize: `create-connection --env=$ENV --connector=<name>` |
| `ExpressionEvaluationFailed` | Bad expression or null reference | Check expression syntax, add `coalesce()` for nullable values |
| `ActionTimedOut` | Action exceeded timeout | Add retry policy or increase timeout |
| `triggerBody() returns null` | Used management API trigger (not callback) | Use `--body=@file` with `run-flow` (auto-uses callback URL) or explicit `--no-callback` |
| `DirectApiAuthorizationRequired` / `MisMatchingOAuthClaims` | Ran a gated trigger **with a body** over the SAS callback. Six kinds are gated (`PowerApp`, `PowerAppV2`, `Button`, `ApiConnection`, `PowerPages`, `Skills`), plus any trigger with `type: "Manual"`. That transport requires SAS *and* an OAuth token identifying the Logic Flows runtime, which a delegated user token cannot present, and enforcement is on in every production cloud. | Not fatal. `run_flow` delivers inputs over the **Logic Flows connector runtime** instead, which does accept a delegated user token. Only surfaced as `DirectApiTriggerInputsUnsupported` if the connector also refuses — see the next row. |
| `DirectApiTriggerInputsUnsupported` | The Logic Flows connector refused the run. Measured causes: you do not hold the ACL on that flow's Logic Flows connection (403 `Permission denied due to missing connection ACL`), the trigger is disabled or the flow is stopped (400 `WorkflowTriggerIsNotEnabled`), or the flow id does not exist (404). | The 403 is a **per-flow access** problem, not a trigger-kind limitation — every gated kind, `Skills` included, runs fine on a flow you own. Ask the owner to share the flow, or run it from the app or agent that owns it. Start the flow if it is stopped. Otherwise use `get-past-trigger-inputs` + `resubmit-run`. |
| `TriggerInputMissing` | The trigger body is missing keys listed in the trigger schema `required[]` | The error lists the missing keys and expected shape; pass them via `--body=@file`. Applies to **every** trigger kind, including `PowerApps` / `PowerAppsV2`: the connector does not validate required inputs itself (it returns `202` with nulls), so the check must happen client-side. |
| `InvalidEnvironmentId` | An environment id that is not a GUID (e.g. a display name or a slug) was passed to `--env` | Pass the environment **id**, not its name: `list-environments` shows the GUID. `Default-<tenantGuid>` is also accepted. Previously this produced an opaque `ENOTFOUND` on `*.environment.api.powerplatform.com`. |
| `ENOTFOUND *.environment.api.powerplatform.com` | Almost always a malformed environment id (see above); occasionally a network/proxy block | Run `doctor`. If the id is a bare tenant GUID, use `Default-<tenantGuid>` instead. |
| `PROXY_407` | The proxy requires sign-in. Node sends only a username and password included in the proxy URL; it can't sign in with Kerberos or NTLM. | Use `HTTPS_PROXY=http://user:password@host:port` if the proxy accepts that, otherwise a local authenticating proxy helper approved by IT, or an exception for the Power Platform hosts. |
| `PROXY_403` | The proxy blocked the host | Ask the network team to allow https://learn.microsoft.com/power-automate/ip-address-configuration. |
| `REQUEST_CANCELLED` | The connection was dropped before a response; behind a proxy, usually a rejected tunnel | Run `doctor` and read the **network** check. |
| Works in the browser, fails here with `ECONNREFUSED`, `ETIMEDOUT` or `ENOTFOUND` on a corporate network | Node doesn't use the system proxy or PAC script, and ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` is set (Node 22.21+ or 24+) | Install Node.js 24 LTS, set `HTTPS_PROXY`, `NO_PROXY` and `NODE_USE_ENV_PROXY=1`, restart the agent host, and confirm with `doctor`. See the setup skill's "Corporate network or proxy" section. |
| `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` / `SELF_SIGNED_CERT_IN_CHAIN` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | A security appliance is re-signing HTTPS traffic with a company certificate Node doesn't trust | Set `NODE_USE_SYSTEM_CA=1` (Node 24.6+ or 22.19+) to use the OS certificate store, or `NODE_EXTRA_CA_CERTS` to the company CA `.pem`. |
| `EnvironmentAccessDenied` / `ServiceToServiceEnvironmentNotFound` on a Flow, Dataverse, Graph, or API Hub request | Identity or access problem on the Azure CLI-backed request path | Run `whoami` and confirm the active Azure CLI account. If it is wrong, use `az login` or `az account set`, then `reconnect` to clear stale tokens. If it is correct, investigate resource access. `switch_account` does not change the Azure CLI identity. |
| The same errors on a Connectivity connection-management request | Identity or access problem on the separate MSAL-backed request path | Run `list_accounts` to inspect the effective Connectivity identity. If it is wrong, use `switch_account`; if it is correct, investigate environment/connection permissions. `reconnect` clears credentials but does not grant access. |
| Calls still succeed as the *old* account after `az login` | Stale disk token entry | Fixed: cache entries are now stamped with the active `az` identity and are rejected on mismatch. If you still see it, run `reconnect`. |
| `az` account looks right but FlowAgent disagrees | `AZURE_CONFIG_DIR` points at a different CLI profile | `whoami` reports the profile directory in use; `doctor` flags a custom `AZURE_CONFIG_DIR`. |
| `token-cache-clear-failed` | An explicit credential reset could not enumerate or delete cache files | Read the failed path in the error, close competing processes or fix directory permissions, then retry `reconnect` or `switch_account`. A persisted account preference alone does not mean credentials were reset. |
| `auth-reset-required` | A token request crossed an account-reset boundary, or an earlier reset failed | Retry after the reset finishes. If cleanup failed, correct its reported cause and complete a new reset first; the provider will not silently reuse stale credentials. |
| `DataversePickerUnavailable` / `DataverseLogicalNamesUnavailable` | The selected picker schema or logical-name metadata is unavailable | Inspect `get_operation_details` and `resolve_params` for the same environment, connection and organization. This is not evidence that the table is absent. |
| `DataverseDiscoveryIncomplete` / `DataverseDiscoveryChanged` | Table discovery is incomplete or changed between related reads | Retry with the intended organization and a working connection. Do not infer absence, uniqueness, or a need to recreate a table. |
| `ResponseTooLarge` | The response cannot fit without losing data | No partial success payload is returned. Use `resolve_params` filtering/paging, or `get_flow` with a supported `properties.definition...` path. |
| `DiscoveryChanged` | A discovery cursor was used with different arguments or the catalog changed | Restart without `cursor`, then keep the environment, connector, operation, connection, inputs, parameter and query unchanged across pages. |
| `DynamicPickerContinuationUnsupported` | An upstream continuation changes the authenticated origin/picker path, or an opaque token has no unambiguous schema-declared paging parameter | Do not infer absence. Use the connector's documented scoped discovery operation; the client will not guess a token binding or forward credentials to another origin. |
| `DynamicPickerPaginationLimit` / `DynamicPickerPaginationLoop` | Service discovery exceeded a bound or repeated a continuation | Narrow the connector inputs or investigate the upstream paging response. No complete catalog is returned for a failed collection. |
| `OperationDiscoveryUnavailable` | The per-environment PPAPI endpoint needed by operation search/schema discovery is unavailable | Check the environment ID, configured cloud and network/DNS access. These operations have no classic Flow RP fallback implemented in this client. |
| `UnsupportedCloudConfiguration` with `PA_CLOUD=dod` | No explicit DoD Flow token audience was configured | Set `PA_FLOW_RESOURCE` to an operator-verified audience. DoD has no guessed built-in Flow audience. |
| Machine-group calls return `400` on `$select` | Old builds selected a non-existent `grouptype` column | Fixed — the real column is `flowgrouptype` (label `flowgrouptypename`). Rebuild/update the plugin. |

## Auth and identity diagnostics

FlowAgent uses Azure CLI for Flow, Dataverse and Graph calls, and a separate
MSAL sign-in for Connectivity. A mismatch can surface as a permission or
environment error. These tools distinguish the effective identity from the
inventory of historical cached accounts:

Determine the failed request's auth path first; the error code alone does not
identify which account needs attention. `switch_account` changes only the
Connectivity preference, not the Azure CLI account.

| Tool | Use it when |
|------|-------------|
| `whoami` | Shows the active `az` account, CLI profile dir, cloud, token identity and `effectiveConnectivityIdentity`. `connectivityIdentity` remains the full cached-account inventory. |
| `reconnect` | After `az login` / `az account set` switched accounts, or when a stale token is causing 401/403. Clears cached tokens and re-acquires. |
| `doctor` | Full checklist, including effective Connectivity username and tenant versus `az`. Different users within one tenant fail this check; inactive cache entries alone do not. |
| `list_accounts` | Lists cached accounts separately from `effectiveConnectivityIdentity`, plus the stored preference and effective `nextSignIn` settings. Acquires no token. |
| `switch_account` | Clears the cached sign-in and saves the username preference the user chose; with no `username` it changes nothing and returns the cached accounts to choose from (ask the user). `reset:true` clears the preference. Check `preferencePersisted` and `nextSignIn` before assuming the requested account will be targeted. |

Interactive selection follows `PA_LOGIN_HINT`, then the stored preference,
then `PA_NO_ACCOUNT_PICKER`, then the default picker. Environment overrides
still apply after `switch_account` or `reconnect`; reconnect preserves the
stored preference.
Reset is awaited before reacquisition. `reconnect` clears all Azure CLI resource
tokens, including Graph, API Hub and Dataverse, rather than only the Flow token.
The returned counts describe files actually removed. Failed credential removal
is reported as an error and must not be interpreted as a completed account switch.

## Saving and publishing flows

Every failed save reports whether it changed anything: `outcome` is
`not_applied`, `partially_applied` or `unknown`. Read it before retrying.

| Code | Meaning | What to do |
|------|---------|------------|
| `FlowWriteConflict` | The solution flow's workflow row changed after the preview (or since it was read). Nothing was written. | Re-read the flow, run `preview_update` again, and re-apply only if the change is still intended. |
| `FlowWritePreconditionRejected` | Dataverse rejected the exact `If-Match` ETag, but readback still reports that same version. An intervening edit is not confirmed. No retry was sent. | Do not remove `If-Match` or retry automatically. Investigate workflow-table concurrency with the environment administrator or Microsoft support; retain `clientRequestId` for correlation. |
| `ConcurrencyNotEnforced` | A previewed write was refused because the workflow table does not enforce optimistic concurrency, so the preview's row binding cannot be honoured. Nothing was written. | Re-run `update_flow` **without** a `previewToken` (an unconditional write, reported with a warning), after confirming no one else is editing the flow. |
| `ConnectionReferenceUpdateUnsupported` | A solution flow stores its connection references in the saved definition. The edit uses a connector the stored flow does not bind, or rebinds one (`unboundKeys` lists them). Nothing was written. | Add or rebind the connection in the flow designer, then edit the rest. `allowMixedConnectionMode` saves the definition but cannot write the mapping, and says so in `warnings`. |
| `FlowWriteRejectedReferenceDrift` | The service rejected the save, but the flow's connection references differ from before (`referenceDrift` lists `removed`, `added`, `changed`). Outcome is `partially_applied`. The client does not restore them. | Use `list_backups` and `restore_backup` to recover the earlier definition, then re-check the connections. |
| `FlowWriteOutcomeUnknown` | The request may or may not have been applied (timeout, dropped connection, failed readback). `route` is `dataverse` or `power-automate`; `clientRequestId` correlates the attempt. The write is never replayed through another route. | `get_flow` to compare against what you sent before retrying. |
| `PreviewConcurrencyConflict` | The flow changed after `preview_update`, or the previewed row is not the row being written. | Call `preview_update` again against the current flow. |
| `EditIntroducesValidationErrors` | `edit_flow` would add structural validation errors the flow did not have before (`validationErrors` lists them). Nothing was written (`outcome: not_applied`). Only newly introduced errors block; existing ones do not. | Fix the operation (a `dryRun` shows the same list under `validation.introducedErrors`). If the finding is a false positive, confirm with `validate_flow` and save through `update_flow`. |

`ConfirmationRequired`, `ConfirmationUnavailable`, and `ConfirmationDeclined`
mean a high-impact operation (removing flow steps, cancelling every run, deleting
a flow or connection, restoring a backup, running a desktop flow, or switching
account) was not approved through the MCP client's confirmation form. Nothing
was changed. Stop rather than using another tool or shell command to perform the
same operation. For `ConfirmationDeclined` the user said no: tell them nothing
changed and ask what they want instead; don't re-call the tool, re-run a preview
or dry run of the same change, or ask them to approve it again. For
`ConfirmationRequired` and `ConfirmationUnavailable`, an interactive client with
form-elicitation support is required;
tool arguments cannot substitute for approval, and neither can chat approval. Tell the user nothing changed and that a client with confirmation forms is needed; do not ask them to confirm in chat and retry. Other writes rely on the host's
own tool approval and do not ask for a form. Read-only previews and diagnosis
remain available. See [the confirmation contract](mcp-confirmation.md) for exact
coverage and the operator setting `PA_CONSENT_MODE=host`.

`publish_flow` returns an `outcome` too: `started`, `not_started` or
`unverified` (the state could not be read back). The service accepting the
request is not proof the flow is running; trust `started` only, and in the CLI a
non-started result exits non-zero. A failed Dataverse activation fallback is
reported together with the original error rather than replacing it.

`edit_flow` paths follow RFC 6901: write `~1` for a literal `/` and `~0` for a
literal `~` in a key (for example `actions/Post/inputs/parameters/body~1messageBody`).
An unescaped `body/messageBody` addresses the nested object `body` →
`messageBody`; the error for a missing path says when a flattened key would
have matched.

## Dataverse row trigger registration

The Dataverse "When a row is added, modified or deleted" trigger registers a
callback when the flow is saved or turned on. Typical problems:

| Symptom | Cause | What to do |
|---------|-------|------------|
| `validate_flow` reports `webhook-trigger-type-mismatch` | The trigger type is `OpenApiConnection` or `OpenApiConnectionNotification`. | Use `OpenApiConnectionWebhook`. |
| `dataverse-trigger-missing-parameter` or `dataverse-trigger-nested-request` | `subscriptionRequest` message, entityname or scope is absent, or is nested instead of flattened. | Use flat `subscriptionRequest/message`, `/entityname` and `/scope` keys. |
| Save or enable fails with an authorization error on the callback registration | The connection's user lacks create, read, write and delete rights on the Callback Registration table (and act-on-behalf-of when `runas` is set). | Ask an admin to grant the privilege, or use a connection owned by a user who has it. |
| Flow is enabled but never runs | A `filteringattributes` or `filterexpression` that never matches, a lookup column in `filteringattributes`, or a 1:N/N:N relationship change. | Loosen the filter and make a real row change; do not report the trigger as working until a run appears. |

## Dataverse discovery and complete responses

`resolve_entity` uses the Dataverse operation's schema-driven `entityName`
picker. For a selected organization, pass
`dependencies: {"organization": "https://contoso.crm.dynamics.com"}` along with
the intended environment and existing connection. When omitted, the organization
is discovered from that environment's linked Dataverse instance, rather than
assuming a generic connection has an organization bound to it. Logical names, connector
values and display labels are matched without guessing plural forms; the
returned value is the connector's value, which may differ from the logical name.
Raw metadata paths accept the service's camelCase keys when the connector schema
declares the corresponding PascalCase paths.
Authorization, malformed-response and incomplete-discovery errors are tool
errors, not `not-found`.

To inspect a large picker through MCP, use `resolve_params` with
`parameter: "entityName"`, an optional `query`, and `pageSize` from 1 to 500.
Use `operation: "ListRecordsWithOrganization"` and
`currentInputs: {"organization": "https://contoso.crm.dynamics.com"}` when
selecting an organization. Repeat the same request with `_page.nextCursor`
as `cursor` until `_page.hasMore` is false.

Supported service continuations are retrieved before local response paging:
HTTPS next links must keep the authenticated origin and picker path, and opaque
tokens must map to a schema-declared paging parameter (`continuationToken`, or
`pageToken`/`nextPageToken` for a returned `nextPageToken`). Discovery is bounded
to 100 upstream pages, 100,000 values and 10,000,000 serialized characters.
Unsupported continuations and exceeded bounds produce explicit errors instead
of discarding the continuation or reporting a complete first page.

`_page.returned` counts entries in the current response; `_page.available`
counts matching entries observed from the service. `_page.total` is `null`
when discovery is incomplete. `_page.sourceComplete` must be true before
absence can be inferred. `_page.complete` means the current response contains
the entire filtered result, not that the current page is valid; later pages can
therefore have `complete: false` with `hasMore: false`. A requested page can
shrink to keep the returned JSON within the response-size limit.

Small, healthy, unfiltered responses keep their existing envelope. Oversized
results are never sliced into malformed JSON or described as a full result
saved elsewhere.

## Diagnostic Steps

1. **Get recent failed run**:
   ```bash
   node dist/cli.js get-run-history --env=$ENV --flow=$FLOW --top=5
   ```

2. **Get action-level details**:
   ```bash
   node dist/cli.js get-run-actions --env=$ENV --flow=$FLOW --run=$RUN
   ```

3. **Check flow definition**:
   ```bash
   node dist/cli.js get-flow --env=$ENV --flow=$FLOW
   ```

4. **Validate before creating**:
   ```bash
   node dist/cli.js validate-flow --definition=@flow.json --connection-refs=@refs.json
   ```
