# Setup-time authentication governance preflight

Run the initial gate after provider selection, before any IdP app-registration
walkthrough, provisioning, or auth changes. Reuse that result during generation
and run a fresh check immediately before deployment, as described in Check lifecycle.
It is not a visitor-side runtime filter and does not invoke or re-enable the
disabled `manage-governance` skill. The checker uses the shared API client
directly. Target resolution and inventory use shared scripts, without importing
archived governance modules.

## Target and command

**Workforce Microsoft Entra ID is exempt.** The built-in `entra-id` provider,
using the legacy `Authentication/OpenIdConnect/AzureAD/*` settings, is independent
of authentication governance. For workforce Entra-only setup, skip this gate
and its later rechecks, governance inventory/host resolution, and governance-only
tenant/Azure CLI prerequisites. Preserve the existing Entra settings and normal
auth service, claims mapping, login UI, and role-based UI behavior. Other setup
prerequisites and consent still apply.

The checker also accepts `--providers entra-id` without target IDs or CLI
authentication. It returns `allowed: true`, `status: "enabled"`, and no policy
reads; this expresses eligibility, not verification of a governance policy.
For mixed selections, include `entra-id` alongside the governed provider keys;
only governed providers contribute required policies, and all target/authentication
guards below still apply. Microsoft Entra External ID is a separate customer
identity option and remains governed as `oidc`.

### Governed-provider prerequisites and recovery

Initial deployment uploads the site's code/metadata and provides the local
`.powerpages-site` files. It does **not** by itself establish activation.
Activation provisions the runtime host; governance reads target that host's
`portalId`, not the Dataverse `websiteRecordId`.

For both scopes, confirm the intended environment using the normal environment
confirmation/selection flow (`pac auth who`, or `pac org list` and an approved
`pac org select --environment "<ID_OR_URL>"`). Confirm the expected owning tenant
GUID from environment metadata or explicit user input. Do not infer it from the
current Azure CLI account. Never switch accounts or environments automatically.

The resolver below verifies account, bearer-token tenant, environment, and cloud
before inventory reads. It compares the confirmed environment URL with the active
PAC environment and rechecks its environment ID/cloud, including when no activation
receipt exists. A mismatch returns `conflict`. Missing PAC/Azure CLI sign-in returns `unavailable` for
both prospective scopes: offer sign-in recovery but permit local preparation
only. Azure account/token tenant mismatch returns `unavailable` with reason
`AuthenticationTenantMismatch`, permitting local preparation only and no inventory
or governance requests. Environment/cloud mismatches remain `conflict`, even when
Azure authentication also mismatches; malformed credentials remain conflicts.
The resolver verifies the active PAC destination before returning local-only
permission. Correct Azure sign-in and rerun before remote IdP changes or deployment;
the direct policy checker still rejects mismatched authentication.
Use `az login --allow-no-subscriptions` only as a
fallback for accounts without a subscription. Never expose tokens.

Workforce Entra-only setup skips this entire governance-specific prerequisite
and recovery section; it still requires the ordinary deployed-site/web-role
prerequisites of `setup-auth`.

### Confirm the target

Run the tested resolver once instead of writing inline inventory/retry code:

```text
node "${PLUGIN_ROOT}/scripts/check-activation-status.js" --governance --projectRoot "<PROJECT_ROOT>" --tenantId "<TENANT_ID>" --envId "<ENV_ID>" --environmentUrl "<ENV_URL>"
```

Supply `--websiteUrl "<KNOWN_SITE_URL>"` when independently known. The resolver
reads the local project identity and `docs/alm/last-activate.json`, validates any
successful receipt, and returns one outcome. A valid receipt from another
environment is inapplicable: ignore its host, URL, and activation status, and
resolve the confirmed destination through fresh inventory. It must not block an
intentional environment change. Conflicting evidence for the selected environment
still stops. Older receipts need no new fields:
without `websiteHostId`, host resolution uses complete inventory automatically.
When an aligned receipt supplies a host ID, the resolver verifies the destination
website record without a mandatory inventory read. A portal-policy 404 explicitly
reporting a missing website still stops; never reinterpret a stale receipt's host as an environment target.

Inventory lives in `scripts/lib/portal-inventory.js`, with normalized
`portals[].portalId`, `websiteRecordId`, and `websiteUrl`. It validates both
identity aliases, rejects conflicting values, and follows validated query
cursors through all pages. Partial/error results never establish absence.
The resolver requires a website record ID from local metadata, not a PAC
site-name match. Name-derived IDs return `unavailable` for local preparation only
until the record ID is independently confirmed in the project metadata.
Complete verified absence plus destination verification selects environment
scope without asking the user to reconstruct history; conflicting successful
activation evidence still stops. An unreachable URL never proves absent activation.

| Resolver outcome | Required action |
|---|---|
| `portal` (exit 0) | Run portal governance with the returned runtime `portalId` and separate `websiteRecordId` |
| `environment` (exit 0) | Run environment governance with `--scope environment`, no portal ID; absence and destination were verified, with no conflicting activation evidence |
| `unavailable` (exit 2) | Warn once and permit local preparation only; stop upload and remote IdP changes |
| `conflict` (exit 1) | Stop and obtain target clarification; never choose a host or override a mismatch |

Both resolved outcomes still require the policy checker; target resolution itself
is not policy approval. Never activate a site automatically. If activation is
explicitly requested, rerun the resolver after it completes.

### Discovery unavailable: local preparation only

The resolver returns `status: "unverified"`, `allowed: false`, `canContinue: true`,
and `continuation: "local-only"` for `unavailable`, with a sanitized reason.
This includes missing login or Azure account/token tenant mismatch in either
scope, unavailable inventory, or missing
identity evidence. It does not rewrite a checker response. Do not invoke the
checker with missing/guessed IDs or select environment scope because discovery
failed. The script retries only clearly transient inventory failures, at most
three total attempts with 500 ms/1000 ms waits, discarding incomplete pages.
Permissions, malformed results, and invalid pagination are not retried.

Show this warning once before continuing, without raw bodies or credentials:

> We couldn't resolve the site's runtime host, so authentication governance could not be verified. Local IdP settings and auth-code generation will continue. Administrator policies may prevent sign-in from working. The target will be checked again before deployment.

For `AuthenticationTenantMismatch`, also show the resolver's sanitized sign-in
message so the user knows why verification was deferred. Do not switch accounts
automatically or use the mismatched credentials for remote requests.

This permits only approved local settings/code/UI generation and non-mutating
guidance. Defer remote IdP changes, do not invent missing provider values, and
never downgrade a verified restriction, target conflict, or checker's
`canContinue: false` to local-only permission.

On deployment, discard the initial local-only continuation and rerun the resolver
after final environment selection. Only `portal` or `environment`, followed by
a fresh checker result with batch `canContinue: true`, permits upload through the
existing consent. `unavailable` or `conflict` always stops upload. A previously
activated target needs a trusted host; destination verification alone is not
sufficient. Preserve local artifacts and defer remote IdP changes; deployment
consent does not waive this guard. Failed host discovery is not a policy-read
failure. Apply actual checker results unchanged.

Run from the project's signed-in PAC environment:

```text
node "${PLUGIN_ROOT}/scripts/check-auth-governance.js" --tenantId "<TENANT_ID>" --envId "<ENV_ID>" --portalId "<HOST_ID>" --websiteRecordId "<WEBSITE_RECORD_ID>" --providers "facebook,google"
```

For a confirmed never-provisioned target, use the same validated environment and
owning tenant without inventing a host ID:

```text
node "${PLUGIN_ROOT}/scripts/check-auth-governance.js" --scope environment --tenantId "<TENANT_ID>" --envId "<ENV_ID>" --websiteRecordId "<WEBSITE_RECORD_ID>" --providers "facebook,google"
```

Environment scope is explicit; omitting a portal ID in the default portal scope
is an input error, not an automatic fallback. Do not select environment scope for
an existing but unresolved, stopped, deleted, or unreachable host. Supplying a
host ID together with environment scope is rejected.

The checker requires the expected owning tenant and verifies GUIDs plus
tenant/environment/cloud alignment. The optional
record ID rejects accidentally passing that ID as the host ID; it does not
replace the receipt or inventory identity checks. It resolves the normal PAC/Azure CLI context once,
never the governance helper's implicit TIP context.

Before governance reads, the checker compares the confirmed owner with both
`context.tenantId` and the bearer token's `tid`, using the existing tenant reader.
This is a local routing guard, not token signature verification; the API still
authenticates the token. Missing ownership, an unavailable authenticated/token
tenant, or a mismatch returns `allowed: false`, `status: "unverified"`, and CLI
exit 2 with zero governance requests. Missing expected ownership also skips CLI
context resolution. Malformed/zero expected tenant GUIDs are invalid input
(exit 3). Sign in to the expected tenant and retry; no automatic account switch,
policy writes, or fallback tenant is permitted.

Map workforce Microsoft Entra ID -> `entra-id` (no required policies),
Facebook -> `facebook`, Google -> `google`, Microsoft Account -> `microsoft`,
configured OIDC providers (including Microsoft Entra External ID) -> `oidc`,
SAML2 -> `saml`, WS-Federation -> `ws-federation`, local authentication -> `local`.
Do not classify an arbitrary OIDC provider as `entra-id` merely because its
issuer is Microsoft. Microsoft Account OAuth is also distinct from workforce
Entra ID. Do not alter Power Pages' internal-only Entra fallback.

Check every provider being configured, regenerated, or newly surfaced, including
existing providers in keep-only/keep-and-add mode. Leave unrelated retained
providers and their settings untouched.

## Check lifecycle

A normal governed-provider setup run has **two check points**:

1. **Initial check:** After selecting all providers, before provider-specific
   walkthroughs, IdP provisioning, or any auth code/UI/settings changes. The
   smart-inference, keep-only, and normal selection paths share this same initial
   check; do not run it twice when they converge.
2. **Deployment check:** After deployment consent, pass the complete provider
   selection and activation/target context to `/deploy-site`. After its final
   environment confirmation and before upload, run a fresh preflight against
   that deployment target. Never reuse the initial result for deployment.
   If the user does not deploy, no deployment check is needed.

At both check points, use portal scope when a host is resolved and environment
scope only for a confirmed never-provisioned target. If the site has since been
activated, resolve its host and run the live portal check before upload.
A changed environment or uncertain activation history requires fresh target
resolution. Never reuse an environment-scope result after activation.
Activation remains optional.
When discovery is unavailable, follow the explicit local-only/deployment rules
above instead of inventing a checker result. A local-only result never authorizes
IdP provisioning or upload and must not be reused as deployment approval.

Retain the initial result in the current run's conversation context, together
with its confirmed owning tenant, environment, host/website-record identity,
account/cloud context, governance scope and activation history, selected provider instances, and normalized checker
provider keys. Retain `canContinue`, `allowed`, and the warning as well; a
warning-based continuation must never become verified approval when reused.
Do not persist tokens, create an on-disk cache, or reuse results across
independent setup runs.

**Reuse, not reread:** IdP provisioning, auth-service generation (Phase 3),
login/registration UI generation (Phase 5), and site-settings creation (Phase 8.1)
reuse the initial result. Do not repeat inventory, CLI authentication resolution,
or policy reads solely because a phase changes, a consent prompt is answered,
or an ordinary pause/resume occurs. Existing provisioning and settings consent
remain mandatory.
If the initial result has `continuation: "local-only"`, reuse it only for local
generation and non-mutating guidance; defer remote IdP provisioning. Retain its
discovery warning just like an unavailable-read warning. Do not repeatedly prompt
or retry merely because a generation phase changes.

**Invalidate before further affected work** when activation status changes or when the target, owning tenant,
account/cloud context, or selected provider instances change. Reconfirm the
target as needed and run a new initial check for the complete revised selection;
do not apply an earlier provider's approval to a newly added provider. On resume,
reuse only when the earlier result and its unchanged context are reliably
retained; if the result or context is missing or uncertain, recheck instead.
Do not resolve CLI authentication again just to support normal phase transitions.
Workforce Entra-only setup remains exempt from both check points.

For actual checker calls at either check point or an invalidation recheck, apply the same bounded retries
and batch `canContinue` decision below. If a deployment check stops, preserve all
earlier local artifacts and report what was already changed, plus any earlier
IdP provisioning. Do not deploy, automatically roll back, or claim that the
whole run made no changes. These checks reduce interruption risk; they do not
make the complete setup transactional.

## Reads and decisions

Every unique required policy uses `request()` from
`scripts/lib/power-platform-api.js` with `method: 'GET'`, an explicit validated
normal CLI context, and path `/websites/{portalId}/governance/{policy}` for an
existing host or `/governance/{policy}` for a confirmed never-provisioned host.
The shared client adds the API version and authenticates the request:

```http
GET {cloudApiHost}/powerpages/environments/{envId}/websites/{portalId}/governance/{policy}?api-version=2022-03-01-preview
```

The server resolves portal inclusion/exclusion. For environment scope, the direct
GET uses the same base URL without `/websites/{portalId}`; do not invoke archived
`getEnv`/`getDetails` wrappers or fetch membership lists.

| Environment response | Never-provisioned host |
|---|---|
| `All` / `AllSites` | Enabled |
| `Exclude` and supported Exclude aliases | Enabled; the future host is not already excluded |
| `Include` and supported Include aliases | Disabled; the future host is not already included |
| `None` | Disabled |
| HTTP 404 | Unverified warning with `ReadUnavailable`; the setting may never have been configured |
| Unknown/missing values or unexpected envelopes | Non-continuable verification error |

These membership-free rules apply only to genuinely never-provisioned hosts,
not existing hosts whose ID was lost or whose lookup failed. Scope strings are
trimmed and case-insensitive. All required reads start in parallel, with shared
parents read once per batch and no persistent cache.

| Provider | Required portal policies |
|---|---|
| Microsoft Entra ID (built-in workforce) | None; independent of authentication governance |
| Facebook | External Auth + OAuth + Facebook OAuth |
| Google | External Auth + OAuth + Google OAuth |
| Microsoft Account | External Auth + OAuth + Microsoft OAuth |
| OIDC (including Microsoft Entra External ID) | External Auth + OIDC |
| SAML | External Auth + SAML |
| WS-Federation | External Auth + WS-Federation |
| Local login | External Auth + Local Login |

In portal scope, verified approval requires boolean `true` (or text `true`, ignoring case and
surrounding whitespace) for every requirement. Boolean `false`/text `false`
(also case-insensitive) is disabled. Other
response shapes and read failures remain **unverifiable**, never converted to
enabled or disabled. Setup continuation is a separate decision (`canContinue`).
The existing governance reference describes the
single-boolean contract. A commercial-cloud read-only retest on 2026-11-07,
authenticated to the confirmed owning tenant, successfully read External Auth,
OAuth, and Facebook as enabled and reconfirmed the exact host/website-record
pair through inventory. An earlier probe using a different Azure CLI tenant
returned HTTP 404 for the same routes and failed inventory discovery. Confirm
the owning tenant as well as the environment before interpreting read errors;
an environment match alone does not establish tenant alignment. Do not broaden
the parser or switch APIs to manufacture an allowed result.

Read JSON `allowed`, `canContinue`, `status`, `providers`, and `message`.
Display the batch `message` so a provider-level warning cannot hide a known
restriction elsewhere in the batch. Exit 0/`allowed: true` means verified approval
(or workforce Entra exemption). Exit 1/`blocked` lists disabled requirements.
Exit 2/`unverified` retains verification failures and any known restrictions;
inspect `canContinue` rather than stopping solely on the exit code.
Exit 3 means invalid input or an unexpected execution failure, not an
administrator restriction. Stop setup, correct the input or execution problem,
and retry; there is no policy decision to reuse.

### Unavailable reads: retry, warn, and continue

The checker retries each transient read independently, at most **three total
attempts**, waiting **500 ms** and **1000 ms** before the retries. This applies
to network/timeout failures (HTTP status 0), HTTP 429, and HTTP 5xx except 501.
Shared parent policies are still read once per batch, apart from these bounded
retries; successful reads are not repeated. Authentication is resolved once.
HTTP 403, 404, 405, and 501 are not automatically retried.

| Result | Setup behavior |
|---|---|
| All requirements verified enabled | `allowed: true`, `canContinue: true`; continue through normal consent |
| Only unavailable reads: 403, 405, 501, environment-policy 404, portal-policy 404 without an explicit missing-website message, or exhausted transient failures | `status: "unverified"`, `allowed: false`, `canContinue: true`; show the warning and automatically continue setup |
| Any verified disabled requirement, even alongside unavailable reads | `canContinue: false`; stop the entire selected batch |
| Checker context/tenant/environment/cloud errors, missing ownership, 401, portal-policy 404 explicitly reporting a missing website, malformed responses, or other unclassified failures | `canContinue: false`; stop and correct the cause |

Unavailable-read diagnostics use `error.code: "ReadUnavailable"`. Default
authentication options are allowed by the documented product behavior, but an
environment-policy 404 is not a verified policy response: warn and continue
without claiming approval. For portal-policy 404, the message
`Website with the given id does not exist` (ignoring case and whitespace)
means the website was not found and remains non-continuable. Other portal-policy
404s warn as unverified; they do not prove a policy was never configured or
authorize environment fallback. This distinction does not assume live verification
of an untouched portal-policy 404.
Do not retry by switching accounts, using admin credentials, or changing
the target. A malformed response/envelope or unclassified thrown error is not
proof of a network outage and does not permit continuation.

For **checker responses** at every preflight and recheck, when batch `canContinue: true` but
`allowed: false`, show its warning before proceeding: governance could not be
verified, setup is continuing without treating the policies as enabled, and
Power Pages runtime governance still applies. Configured sign-in methods may
not work. Do not add a separate continuation prompt; all existing provisioning,
settings-review, and deployment consent remains required. This behavior applies
to walkthroughs, local generation, settings, and deployment, not just Phase 2.1.
Do not describe warning-based continuation as verified governance approval.

### User-facing blocked message

Start every blocked preflight, including late rechecks, with this exact message:

> Your administrator has restricted the use of [authentication Protocol/Provider] for this website. Contact your administrator if you need this setting enabled.

Replace the placeholder with the disabled protocol/provider label(s), not
enabled parent options or unverified requirements. Keep the wording unchanged.
Do not append policy-state summaries, portal/environment details, admin links,
or configuration navigation unless the user explicitly asks for those details.
The structured checker result retains policy states and target IDs for
diagnostics; omitting them from the message does not change the governance gate.
When disabled policies and verification failures coexist, show the approved
restriction sentence for known disabled labels first, followed by separate
verification-error guidance; the result remains `unverified`. Denied batch
messages must omit enabled-provider success messages, regardless of provider
order. Use unique disabled labels across the batch so shared parents appear
only once, while retaining every provider's structured diagnostics.

Only if the user requests configuration guidance: for commercial cloud, link to
https://admin.powerplatform.microsoft.com/manage/portals/settings. If the deep
link redirects, the navigation is **Manage > Products > Power Pages > Settings >
Authentication**. For other clouds, use the tenant's verified admin-center URL
when available, otherwise the documented entry point https://aka.ms/ppac;
do not invent sovereign-cloud deep links.

Example when only OIDC is disabled:

> Your administrator has restricted the use of OpenID Connect protocol for this website. Contact your administrator if you need this setting enabled.
>
> No identity provider settings or custom login page changes have been made in this run.

For other providers or multiple disabled requirements, substitute **all and only**
the disabled labels into the approved message. Keep policy keys and enabled
requirements in the structured diagnostics rather than the default message.
Do not describe unknown responses as disabled. An allowed policy
permits maker configuration; it does not create or configure the IdP.

The example's no-change statement applies only when this run has made no
changes. After a late blocker, disclose earlier local artifacts and say that the
read-only recheck made no additional changes. For an `unverified` result, retain
the checker's verification diagnostics and corrective sign-in/target/network
guidance; never suggest enabling a policy as a substitute for verification.

Navigation and site-targeting behavior:
https://learn.microsoft.com/power-pages/security/external-auth-control#configure-authentication-governance-controls

Stop the entire selected batch before mutation when batch `canContinue: false`,
including any known disabled policy or non-continuable verification failure.
Never silently remove providers, partially configure the allowed
subset, delete existing settings, enable governance, or offer an override.
The user may explicitly revise the selection; then rerun the initial gate.
Follow Check lifecycle for result reuse, context invalidation, and the fresh
deployment check; do not introduce additional per-phase checks.
If earlier stages already changed files, report those changes accurately;
the check's no-change statement applies only to the read-only checker.

## Importable function

`scripts/check-auth-governance.js` exports `checkAuthGovernance({ tenantId, envId,
portalId?, scope?, websiteRecordId?, providers, context? })` for detailed diagnostics.
Scope defaults to `portal` and requires a host ID. `scope: "environment"` requires
confirmed absence of a provisioned host and no portal ID. Governed results include
the selected scope and a null `portalId` for environment-level checks.
Use the batch `canContinue` and `message` to implement warning-and-continue,
not `allowed` alone: continuable outages remain unverified, not approved.
No API bodies, tokens, or raw exceptions are included in its output.
