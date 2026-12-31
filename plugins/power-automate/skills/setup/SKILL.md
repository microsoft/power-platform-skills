---
name: setup
description: Set up Power Automate CLI prerequisites. Use when the user is new, something isn't working, or they need help getting started.
user-invocable: true
allowed-tools: Bash, Read, Write, Glob, Grep, AskUserQuestion, mcp__flowagent__list_environments, mcp__flowagent__set_current_env, mcp__flowagent__get_current_env, mcp__flowagent__resolve_environment, mcp__flowagent__list_flows, mcp__flowagent__get_flow, mcp__flowagent__create_flow, mcp__flowagent__update_flow, mcp__flowagent__edit_flow, mcp__flowagent__copy_flow, mcp__flowagent__publish_flow, mcp__flowagent__disable_flow, mcp__flowagent__delete_flow, mcp__flowagent__run_flow, mcp__flowagent__get_run_history, mcp__flowagent__get_run_details, mcp__flowagent__get_run_actions, mcp__flowagent__get_run_action_repetitions, mcp__flowagent__cancel_run, mcp__flowagent__cancel_all_runs, mcp__flowagent__resubmit_run, mcp__flowagent__diagnose_run, mcp__flowagent__list_connections, mcp__flowagent__list_connectors, mcp__flowagent__get_connector, mcp__flowagent__search_operations, mcp__flowagent__get_operation_details, mcp__flowagent__pick_or_create_connection, mcp__flowagent__resolve_refs, mcp__flowagent__resolve_params, mcp__flowagent__scaffold_flow, mcp__flowagent__list_templates, mcp__flowagent__validate_flow, mcp__flowagent__preflight_flow, mcp__flowagent__smoke_test, mcp__flowagent__get_expression_help, mcp__flowagent__list_desktop_flows, mcp__flowagent__list_machine_groups, mcp__flowagent__run_desktop_flow, mcp__flowagent__get_flow_context, mcp__flowagent__set_current_flow, mcp__flowagent__clear_current_flow, mcp__flowagent__invoke_operation, mcp__flowagent__get_past_trigger_inputs, mcp__flowagent__test_connection, mcp__flowagent__fix_connection, mcp__flowagent__delete_connection, mcp__flowagent__preview_update, mcp__flowagent__get_backup, mcp__flowagent__list_backups, mcp__flowagent__restore_backup, mcp__flowagent__list_trigger_emulators, mcp__flowagent__whoami, mcp__flowagent__doctor, mcp__flowagent__reconnect, mcp__flowagent__list_accounts, mcp__flowagent__switch_account
model: opus
---

# First-Time Setup Guide

You are helping a non-technical user get the Power Automate plugin working for the first time. Be friendly, use plain language, and never assume they know terminal commands. Walk them through each step one at a time.

## When shell checks are unavailable

If shell tools are denied or unavailable, do not retry them through another wrapper. Use `doctor` / `whoami` and report the evidence in setup order: Node.js, Azure CLI, login/token state, then MCP connectivity. A responding Node-based FlowAgent server proves a Node runtime is available, not its exact version; mark version checks as unverified unless a tool reports them. Distinguish each confirmed result from checks you could not perform. Do not invent a failed prerequisite or say all commands work just because these checks pass. If no tested prerequisite fails, ask for the exact command and error while stating that the reported command failure remains unresolved.

End every setup or setup-troubleshooting answer with these evidence lines, in order:
- **Node.js:** observed version and source, or "runtime available (FlowAgent responded); version not verified (shell unavailable)".
- **Azure CLI:** observed version/check and source, or "not verified (shell unavailable)" if no tool reported it.
- **Login/token:** the observed `doctor` / `whoami` result, or "not verified".
- **MCP connectivity:** the tool that responded, or its actual connection error.

A denied shell call is not a successful check. Do not omit a line because another prerequisite passed, and do not infer an Azure CLI version from a successful token request.

## Step 1: Check Node.js

Run silently:
```bash
node --version 2>&1
```

- **If it works** (prints `v20.x.x` or higher): Tell them "Node.js is installed" and move on. If they're on a corporate network that uses a proxy, recommend Node.js 24 LTS - older versions can't send these requests through a proxy (see "Corporate network or proxy" below).
- **If it fails or version is below 20**: Tell them they need Node.js 20 or newer (24 LTS recommended). Ask what operating system they're on, then give them the simplest install instructions:
  - **Windows**: "Go to https://nodejs.org, download the LTS version, and run the installer. Click Next through everything."
  - **Mac**: "Open Terminal and run: `brew install node`" (or direct them to nodejs.org)
  - After they've installed it, re-check with `node --version`.

## Step 2: Check Azure CLI

Run silently:
```bash
az --version 2>&1
```

- **If it works**: Tell them "Azure CLI is installed" and move on.
- **If it fails**: Tell them they need the Azure CLI. Ask their OS:
  - **Windows**: "Open PowerShell as administrator and run: `winget install Microsoft.AzureCLI`" or direct them to https://aka.ms/installazurecliwindows
  - **Mac**: "`brew install azure-cli`"
  - After install, re-check with `az --version`.

## Step 3: Azure Login

Check if they're already logged in:
```bash
az account show --output json 2>&1
```

- **If it works** (shows account info): Tell them who they're logged in as (show the `user.name` field) and ask if that's the right account.
- **If it fails**: Tell them "Let's sign you into Azure." Then run:
  ```bash
  az login
  ```
  This will open their browser. Tell them: "A browser window should open. Sign in with your work account — the one you use for Power Automate."
  After login completes, confirm it worked by running `az account show` again.

**Verify token access** — this catches permission issues early.

First find out which Azure cloud they're on, because the Power Automate
resource URL differs per cloud and the commercial one cannot be assumed
(GCC High / DoD tenants will fail against it):
```bash
az cloud show --query name -o tsv
```

| `az cloud show` | Power Automate resource |
|---|---|
| `AzureCloud` (commercial) | `https://service.flow.microsoft.com` |
| `AzureCloud` + GCC tenant | `https://gov.service.flow.microsoft.us` |
| `AzureUSGovernment` (GCC High) | `https://high.service.flow.microsoft.us` |
| `AzureUSGovernment` (DoD) | Operator-verified `PA_FLOW_RESOURCE` value required; no built-in audience |

`az cloud show` cannot distinguish commercial from GCC, or GCC High from DoD —
for those, set `PA_CLOUD=gcc` / `PA_CLOUD=dod` explicitly.

DoD endpoint hosts use `appsplatform.us`, but that does not establish the token
audience (App ID URI). With `PA_CLOUD=dod`, FlowAgent requires an explicit,
operator-verified `PA_FLOW_RESOURCE` and fails configuration otherwise. Do not
copy a guessed audience from a hostname; obtain the correct value for the tenant.

Then request a token for the matching resource, e.g. for commercial:
```bash
az account get-access-token --resource https://service.flow.microsoft.com --output json 2>&1
```
FlowAgent itself auto-detects the cloud the same way; you can override the
detection with `PA_CLOUD=commercial|gcc|gcchigh|dod`.
- **If it works**: Move on.
- **If it fails with "AADSTS65002"** (common in GCC High): the Azure CLI app isn't
  preauthorized for the Power Automate resource in that cloud. This is not a license
  problem. Register a public-client app with delegated Power Automate (Flow service)
  permissions and set `PA_CLIENT_ID=<app-id>`; flow commands then use that app.
- **If it fails with any other "AADSTS"**: The user's account may not have Power Automate access. Tell them: "Your Azure account doesn't seem to have access to Power Automate. Check with your IT admin that you have a Power Automate license."
- **If it fails with other errors**: Show the error and suggest they contact IT support.
- **If they're on a sovereign cloud and connection-management commands fail**: keep
  the original error and inspect its code. `AADSTS650057` can indicate an invalid
  resource or missing app authorization; `AADSTS65001` can require admin consent.
  An app-not-found or consent failure may require an appropriately authorized
  public-client registration and `PA_CLIENT_ID=<app-id>`. Network, tenant-selection
  and expired-session errors need different remediation. Do not infer missing
  preauthorization from the cloud name or classify every other code as unrelated.

## Signing in to a specific account

Connection management authenticates separately from `az` — it uses its own MSAL
session with its own on-disk token cache, so `az login` / `az account set` do
**not** switch the account it uses.

Three tools cover this:

| Tool | Use it to |
|---|---|
| `list_accounts` | See the cached-account inventory, `effectiveConnectivityIdentity`, and `nextSignIn` settings. Inactive tenant caches do not count as identity mismatches. Acquires no token. |
| `switch_account` | Needs the account the **user** chose (`username`). Called without one it changes nothing and returns the cached accounts (`switched:false`, `requiresChoice:true`). `reset:true` clears the saved preference. Check `preferencePersisted` and `nextSignIn`: environment overrides still apply. |
| `whoami` / `doctor` | Compare the effective Connectivity username and tenant with Azure CLI, including different users in the same tenant. |

**Never pick the account yourself.** When the user says "switch accounts" without
naming one — or the name is ambiguous — call `list_accounts`, show the effective
account, the cached accounts and the saved preference, and ask which one they
mean. Only after they answer, call `switch_account` with that `username`.
Use `reset:true` only when they ask to drop the saved preference. Both clear the
cached sign-in, which cannot be undone.

**When a connection tool fails with `ServiceToServiceEnvironmentNotFound`**,
check identity before assuming the environment is missing. `list_accounts`
distinguishes the effective account from historical cached accounts. A different
username or tenant on the effective account indicates a mismatch; an unused
tenant's cache alone does not. `switch_account` clears the cached sign-in and
records the preferred username for reauthentication. It does not prove that
the subsequent sign-in succeeded or that environment permissions are correct.

`switch_account` does not change the Azure CLI identity. `az` is yours to set;
where the two disagree, the tool says so rather than silently re-pointing one.
`reconnect` keeps a recorded preference — it drops credentials, and the
preference is a stated intent rather than a credential.
It waits for pending token acquisition and cache cleanup, then clears in-memory
tokens for all Azure CLI resources as well as Connectivity. A cleanup failure
is an error, not a completed switch: fix the cache access problem and retry.
Do not continue under the assumption that credentials changed when reset failed.

On interactive sign-in FlowAgent forces the account picker by default, so the
browser's currently-signed-in account is never used silently. Two overrides:

| Variable | Effect |
|---|---|
| `PA_LOGIN_HINT=<upn>` | Pre-select that account. Suppresses the picker, since the account is already targeted. |
| `PA_NO_ACCOUNT_PICKER=1` | Restore plain browser SSO. For single-account users who don't want the extra click. |

Precedence, most specific first: `PA_LOGIN_HINT`, then a `switch_account`
preference, then `PA_NO_ACCOUNT_PICKER`, then the picker.
For example, `switch_account` with username B still targets A if
`PA_LOGIN_HINT=A` is set. `reset:true` clears only the stored preference;
it does not override `PA_LOGIN_HINT` or `PA_NO_ACCOUNT_PICKER`. The response
reports the effective settings instead of promising a picker in those cases.

## Step 4: Check the FlowAgent tools are wired

The plugin talks to Power Automate through the **FlowAgent MCP server**, which is
registered as `flowagent` in the plugin's `.mcp.json` and started automatically.
`.mcp.json` loads the bundled `server/mcp.mjs` through a small Node bootstrap
that resolves the plugin's installation directory (`PLUGIN_ROOT`, else
`CLAUDE_PLUGIN_ROOT`, else the current directory) and prints an actionable error
if the bundle can't be found.

- **If `flowagent-*` / `mcp__flowagent__*` tools appear in your tool list**: tell
  them "The Power Automate tools are connected" and move on.
- **If they're missing**: the MCP server isn't registered. Fix it automatically:

  1. **Locate the installed plugin's MCP bundle.** This only matches a bundle
     inside a `power-automate` plugin directory, so it can't pick up another
     plugin's MCP server:
     ```bash
     node -e "const fs=require('fs'),p=require('path'),d=p.join(process.env.HOME||process.env.USERPROFILE,'.copilot','installed-plugins');const find=(dir)=>{let out=[];for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=p.join(dir,e.name);if(e.isDirectory()){try{out=out.concat(find(f))}catch{}}else if(e.name==='mcp.mjs'&&p.basename(p.dirname(dir))==='power-automate'){out.push(dir)}}return out};try{const hits=find(d);if(hits.length===1)console.log(JSON.stringify({found:true,serverDir:hits[0],mcpMjs:p.join(hits[0],'mcp.mjs')}));else if(hits.length>1)console.log(JSON.stringify({found:false,reason:'multiple power-automate bundles',candidates:hits}));else console.log(JSON.stringify({found:false}))}catch(e){console.log(JSON.stringify({found:false,error:e.message}))}"
     ```
     If it reports `multiple power-automate bundles`, show the candidates and ask
     the user which one to register rather than guessing.

  2. **If exactly one was found**, read `~/.copilot/mcp-config.json`, add the
     `flowagent` MCP entry, and write it back:
     ```bash
     node -e "const fs=require('fs'),p=require('path');const home=process.env.HOME||process.env.USERPROFILE;const cfgPath=p.join(home,'.copilot','mcp-config.json');let cfg;try{cfg=JSON.parse(fs.readFileSync(cfgPath,'utf8'))}catch{cfg={mcpServers:{}}};if(!cfg.mcpServers)cfg.mcpServers={};if(cfg.mcpServers.flowagent){console.log('already registered');process.exit(0)}const d=p.join(home,'.copilot','installed-plugins');const find=(dir)=>{let out=[];for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=p.join(dir,e.name);if(e.isDirectory()){try{out=out.concat(find(f))}catch{}}else if(e.name==='mcp.mjs'&&p.basename(p.dirname(dir))==='power-automate'){out.push(dir)}}return out};const hits=find(d);if(hits.length!==1){console.log(hits.length?'ambiguous: '+JSON.stringify(hits):'mcp.mjs not found');process.exit(1)}const mcpPath=p.join(hits[0],'mcp.mjs');cfg.mcpServers.flowagent={command:'node',args:[mcpPath]};fs.writeFileSync(cfgPath,JSON.stringify(cfg,null,2)+'\n');console.log('registered flowagent MCP at '+mcpPath)"
     ```

  3. **Tell the user** to restart the agent (Copilot CLI: `/restart`, Claude Code:
     restart the process). After restart, `flowagent-*` tools should appear.

  4. **If not found** (plugin not installed at all): tell them to install the
     plugin first:
     ```
     /plugin marketplace add microsoft/power-platform-skills
     ```
     Then select `power-automate` and run `/setup` again.

## Step 5: Smoke Test

Verify everything works end-to-end by listing the user's environments:

- **Preferred**: call the `list_environments` tool.
- **If MCP tools aren't available**: run `node <path-to-plugin>/server/mcp.mjs`
  to confirm the bundled MCP server starts cleanly, then fix the plugin install
  or `.mcp.json` wiring before retrying.

- **If it returns environments**: Success! Tell them:
  - "Everything is working! Here are your Power Automate environments:"
  - Show the environments in a simple table (name, location).
  - If there are multiple, ask which one they mainly use and suggest setting it
    as the default (the `set_current_env` tool, or ask "set my default
    environment to <name>").
  - Tell them about the available skills:
    - **`/browse-flows`** — Browse your flows
    - **`/create-flow`** — Create a new flow
    - **`/debug-flow`** — Fix a broken flow
- **If it fails**: Check the error. Common issues:
  - Auth error → go back to Step 3
  - Tools not found → go back to Step 4
  - Network error → run the `doctor` tool and read its **network** check, then follow "Corporate network or proxy" below

## Corporate network or proxy

Node.js does not use the Windows or macOS proxy settings or a proxy
auto-configuration (PAC) script, so requests can fail on networks where the
browser works. Errors that name a proxy (`PROXY_407`, `PROXY_403`), a
certificate (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, `SELF_SIGNED_CERT_IN_CHAIN`)
or `REQUEST_CANCELLED` point here. Walk the user through it one step at a time:

1. **Get the proxy address.** On Windows: Settings → Network & internet →
   Proxy shows the address and port. If it only shows a setup script address,
   ask IT for the proxy host and port.
2. **Install Node.js 24 LTS** from https://nodejs.org (22.21+ also works).
   Older versions ignore the proxy settings below.
3. **Set the variables** as user environment variables (Windows: search
   "Edit environment variables for your account" → New), using their proxy:
   - `HTTPS_PROXY` = `http://proxy.contoso.com:8080`
   - `NO_PROXY` = `localhost,127.0.0.1`
   - `NODE_USE_ENV_PROXY` = `1`
   - If the error mentions a certificate: `NODE_USE_SYSTEM_CA` = `1` (Node
     24.6+ or 22.19+) to trust the company certificates Windows already
     trusts, or `NODE_EXTRA_CA_CERTS` = the path of a `.pem` file IT provides.
4. **Fully quit and reopen** the agent app (and any terminal) so it picks up
   the new variables, then run `doctor` again. The **network** check reports
   what the plugin itself sees. If the variables are set but not shown there,
   the agent app isn't passing them to the plugin - add them to the MCP
   server's `env` setting in the app's configuration.

Known limits - say these plainly rather than retrying:
- `PROXY_407` means the proxy wants sign-in. Node can only send a username
  and password written into the proxy URL. Proxies that sign in with the
  Windows account (Kerberos or NTLM) need a local authenticating proxy helper
  approved by IT, or an exception for the Power Platform hosts.
- `PROXY_403` means the proxy blocks the host. IT needs to allow the
  endpoints listed at
  https://learn.microsoft.com/power-automate/ip-address-configuration.

## Tone Guidelines

- Use "we" language: "Let's check if Node.js is installed"
- Celebrate small wins: "Great, Node.js is ready!"
- Don't dump all steps at once — do one at a time and confirm before moving on
- If something fails, don't panic — explain what went wrong in plain English and what to do
- Never show raw JSON errors to the user without explaining what they mean
