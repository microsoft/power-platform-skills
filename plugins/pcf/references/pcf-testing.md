# PCF testing

PCF work is done only when the evidence matches the claim. Build-green is useful; it is not proof that the control imports, binds or renders in the target host.

Sources: [debugging custom controls](https://learn.microsoft.com/en-us/power-apps/developer/component-framework/debugging-custom-controls), [best practices](https://learn.microsoft.com/en-us/power-apps/developer/component-framework/code-components-best-practices), [paging](https://learn.microsoft.com/en-us/power-apps/developer/component-framework/reference/paging), [refresh](https://learn.microsoft.com/en-us/power-apps/developer/component-framework/reference/dataset/refresh), [solution checker](https://learn.microsoft.com/en-us/power-apps/maker/data-platform/use-powerapps-checker).

## Evidence levels

| Level | Meaning | Typical proof |
| --- | --- | --- |
| `built` | Production build completed locally. | `pcf-build.js` or equivalent production build output. |
| `gated` | All `pcf-gates.js` gates passed, including manifest, host, source, lint, unit tests and the production build. | `pcf-gates.js` JSON or test output. |
| `registered` | Dataverse has the expected custom control and manifest version. | Registration read-back after push/import. |
| `bound(draft)` | Draft form or grid metadata contains the expected binding. | `verify-pcf.js` draft read. |
| `bound(published)` | Published metadata contains the expected binding. | Published layer read after publish. |
| `runtime-verified` | The target host loaded the control and the required user journey worked. | Browser/Playwright/manual smoke with outcome recorded. |

If a run stops at metadata, report `runtime-not-checked`. Do not round it up.

`verify-pcf.js` treats `clients` as the required client set to prove. Omitted clients default to web, but an explicit empty or whitespace-only intent client list is invalid because it cannot prove control identity or parameter binding for any client.

`verify-pcf.js` reports a value held under a credential's name (`apiKey`, `apiKeys`, `subscription_key`, `sharedKey`, `sasToken`, `clientSecret`, `privateKeyPem`, `refreshtoken`, `key1`, `connectionString`) by name and presence: a static parameter, a data-set member, or a control's own parameter (with anything nested in it) or attribute reads `<redacted>`, and so does such a value nested under a parameter with an ordinary name. A bound parameter under such a name shows its column only when the value can be a column's logical name (lower-case letters, digits and `_`); anything else there reads `<redacted>`. To check such a value, pass the expected one with `--param name=static:<value>` or in the intent and read the `PCF_BIND_PARAM_MISMATCH` finding. An invalid `--param` is reported by its name (`invalid --param 'apiKey'`), or by its number among the `--param` flags when it has no name (`invalid --param 2`), never by its content. `pcf-inventory.js` and `pcf-push.js` report a member the service answered under such a name the same way. In the TEXT of what a service, `pac` or a build log said, a credential is replaced only where it stands in one of these shapes. `pcf-inventory.js` and `verify-pcf.js`: a JWT (`<redacted-jwt>`); an `Authorization` header with `Bearer`, `Basic`, `Negotiate`, `NTLM`, `PoP`, `SharedAccessSignature` or `SharedKey`, and an `Authorization` or `Proxy-Authorization` header with a generated value after any other scheme or none; a connection string's secret (`AccountKey=<redacted>`, `;Password=<redacted>`); a URL's `sig=<redacted>`; a credential in its issuer's own format (an Entra client secret, an Azure key or Azure DevOps token, an npm or GitHub token, the password of `https://user:<password>@host`) wherever it stands, and a long opaque run (24 characters or more with both cases and three groups of digits, or 32 hexadecimal digits) after `client_secret`, `client_assertion`, `access_token`, `refresh_token` or `id_token`, in any spelling (`--clientSecret`, `"accessToken":`); and in what says why something failed (`error`, the `reason` of `whereUsed`, stderr, and everything `pac` and the build print that `pcf-push.js` reports) any value assigned to one of those names, however short (`client_secret=<redacted>`), unless it is no value (`client_secret=undefined`, `client_secret: required`, `${SECRET}`), and a generated value (8 characters or more that change between small letters, capitals and digits, or 32 hexadecimal digits) after `password`, `pwd`, `api_key` or `subscription-key`, a header's list of parameters (`Authorization: Digest username=…, response=…`) and what is left of a value a service masked in part. All three commands, on everything they write: the value right after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` (in any letter case), when it is 20 or more base64 characters (16 or more for a signature); two such values that touch read as one `<redacted>`. `pcf-push.js` also applies its older substitutions to each line and reason it reports — it shortens a URL to its host and replaces the word after `password`, `pwd`, `client_secret`, `access_token`, `refresh_token`, `id_token`, `sig` and `authorization` — and prints `<token>` where the other two print `<redacted>` for a connection string's secret. Do not rely on this for everything. `pcf-inventory.js` and `verify-pcf.js` print these as they are (the older substitutions of `pcf-push.js` still withhold some of them, such as `password: hunter2`): a value after a label (`AccountKey: <key>`, `Storage Account Key: <key>`, `password: hunter2`); a quoted member inside a text (`"accountKey": "<key>"`, `{"password": "letmein"}`); a key under any other name (`AZURE_STORAGE_ACCOUNT_KEY=<key>`, `--account-key=<key>`, `--account-key <key>`, `;Key=<key>`, `key1=<key>`); a short value, a word or an identifier after any other name, and after `client_secret` and its like in a row of data; a signature whose parameter name is percent-encoded (`s%69g=`), or is not in lower case and stands after `&&` or `;`; a short word after an `Authorization` scheme not listed above (`Custom letmein`) and a signature an escape separates from `SharedKey <account>:`; a value on the line after its name; and an opaque value under a name that says nothing (`<settings static="true">…</settings>`). Three more cases to know. A longer value that holds the access token the command itself is using — `Bearer <more><that token><more>` — has the token replaced by `<token>`. Characters around `<token>` may remain if they do not themselves match the grammar. The token is taken out first (for a refused request, before the command is even given the text). `pcf-push.js` prints the credentials after `Authorization: Basic` (its own substitution replaces the word `Basic`), and it reads a failed publish with the shared grammar but a line of `pac`'s output or of the build log with its own substitutions first — so `Server=x;Password=two words <key>;…` reads `Password=<redacted>;…` in `publishRetryError` and `Password=<redacted> words <key>;…` in `stdout`, `stderr` and `logTail`. A where-used reason is cut to 200 characters: obtained tokens are checked before the cut; additional shape reading happens afterward. So a JWT the cut falls inside can leave its first characters. A push result or receipt whose finished JSON repeats a member name is withheld whole. Inventory and verify perform this final check only when the finished text contains one of the three names followed by `=`. When the stream step is skipped, the duplicate-name check is skipped on stdout; the receipt check still runs. `{"ok":false,"error":"pcf: a result could not be read for credentials as the structure it is, so it was withheld whole"}` stands in its place and the exit status is what it would have been. The three patterns are applied to stdout and stderr by a last step the command puts on the two streams when it starts (the stream step). When the output guard's module was already loaded before the command's entry (a preload), the three patterns — and a push's structure by name on stdout — are not applied to the two streams: what is written there is what was written without the step. The receipt step still applies. The check assumes the same module instance and an intact module cache; a guard from another copy of the module cannot be detected. The stream step covers this process's stdout and stderr as Node made them, or with `write` replaced before the command started by a function on an assignable or configurable property, read with the stream's effective default encoding. Any other alteration of the two streams before the command started (a non-configurable `write` that is not a writable data property, a writer that splits or re-encodes what it is given, a replaced stream object that is no Writable, a module cache that was edited) is outside the step: there, what is written is what the guards and that altered stream make of it, and the receipt step still applies. If `write` is neither assignable nor configurable, the step is not put on that stream and nothing is thrown. A text the command cannot check for its own access token is replaced by `[output withheld: it could not be checked for an access token]`. In the other direction, 20 or more letters after `AccountKey=` are replaced whatever they are (`AccountKey=ContosoStorageAccountKeyValue`), and so is a fragment that looks like a query (`#chapter?SIG=InstallQuickStart`). `obj/pcf-push-build.log` is the build's own file and keeps whatever the build wrote, and the other pcf commands apply only the shared shape rule. Treat such output and that file as possibly sensitive before sharing them.

## Test pyramid

### Unit tests

Unit tests cover pure rendering, parsing, adapters and state transitions without depending on the PCF host.

- Test missing parameter objects, `security.readable=false`, `security.editable=false`, null values and permission failures.
- Test two instances on one page: no shared singleton state or duplicate ids.
- Test current-record recipes with missing `entityId` as an unsaved-record disabled state.
- For lookup outputs, assert the `LookupValue[]` shape, and an empty array `[]` as the clear value: `undefined` reads as no new value and can leave the previous lookup in place.
- For grid customizers, assert renderers return elements or `null`/`undefined`, and never mutate grid data.

### Harness tests

The browser harness is fast for visual and input iteration. Learn documents important limitations: WebAPI, paging, sorting, filtering, complex datatypes, model-driven field security, selection and navigation can be missing or throw in the harness: [debugging](https://learn.microsoft.com/en-us/power-apps/developer/component-framework/debugging-custom-controls#common-limitations-when-using-the-test-harness).

Use harness tests for:

- Initial rendering and null-first states.
- Basic input/output flow.
- CSS containment and resizing smoke.
- Keyboard and accessible names.

Do not delete deployed-only code merely to satisfy harness limitations.

### Deployed smoke

Run deployed smoke when behavior depends on Dataverse, model-driven forms, published metadata, Pages, Web API, security or dataset paging.

The Pages guard check is a conservative static heuristic over source text, not a JavaScript parser. It recognizes `context` or context-named variables/fields (`_context`, `ctx`, `pcfContext`, ...), including `this._context` and `props.context`. Any value under such a name is treated as the context, except a function- or block-local `const` bound to an object literal that holds only literals, nested such literals and functions whose body at most returns such a value, and that is used only to call those functions through its own keys, as in `function render() { const ctx = { device: { captureImage() { return 1; } } }; ctx.device.captureImage(); }`. A literal whose functions run or return anything else, or that is passed, aliased, changed, declared at the top of a file, or in a file using `eval` or `with`, keeps the name rule (fail closed). Calls must be in the true-branch `if` block of a positive method-level guard; calls after early-return guards and calls in `else` branches are reported by design. This is a deliberate fail-closed limit: code that runs between such a check and the call, such as a later operand of the same condition, a helper, `Object.assign` or an alias, can remove the method in a way the analyzer cannot see. Rewrite `if (typeof context.device?.captureImage !== 'function') return; context.device.captureImage();` as a positive guard block: `if (typeof context.device?.captureImage === 'function') { context.device.captureImage(); }`. Proofs cover recognized nested callbacks with root-free heads that do not rebind the guarded name. Shadowing blocks inherited proofs; writing to the guarded name or a protected prefix in a form the analyzer recognizes before the call ends the proof, even in nested functions and classes. This static heuristic can miss unusual write forms. Detected calls it cannot prove guarded and unrecognized forms of guards are reported rather than assumed safe (fail closed). If the analyzer or lexer cannot finish a file, the combined gate reports one `PCF_CODE_UNPARSEABLE` warning per file and treats that file's detected Pages API calls as unguarded. After a lexer failure, calls inside comments or strings may also be reported conservatively. Calls through parenthesized receivers, template-literal member names without substitutions and dispatch through `.call`, `.apply`, `.bind` or `Reflect.apply` are detected like direct calls, also when a file falls back. A known limit, in the safe direction: after an optional call with type arguments, as in `factory?.<T>(context.device).captureImage()`, the parenthesis is still read as a grouped receiver, so that call is reported as a Pages call (an over-report, never a missed call). Dynamic computed member names, including template-literal member names with a substitution, aliasing such as `const d = context.device; d.captureImage()`, and other dynamic dispatch (a comma group such as `(0, context.device.captureImage)()`, or the method passed to another function) may evade detection, so runtime verification on the target Power Pages site stays required.

Recommended smoke assertions:

- Control loads without console errors.
- Existing record renders the current value.
- New unsaved record shows an intentional disabled or empty state.
- Save → reload round-trips bound output.
- A user without field/table permission sees the expected safe state.
- Two instances on the same form do not interfere.
- For Pages, permitted and denied web roles behave differently as expected. This release supports Power Pages only for standard field controls: the form-field journey and the standalone Liquid journey (`{% codecomponent %}`), both guided. Dataset controls on Pages (form sub-grid and list) are not supported in this release. Do not run sub-grid or list paging and selection as a Pages test.

## Dataset-specific tests

Dataset controls need additional coverage because paging and refresh mistakes are common.

| Case | Expected behavior |
| --- | --- |
| Loading | Shows a loading state while dataset data is unavailable. |
| Empty | Shows an empty state without throwing. |
| Error | Shows a recoverable error state; no refresh loop. |
| Next/previous page | Calls one paging method at a time. Learn says paging calls do not support parallel execution. |
| Sort/search/filter change | Resets intentionally and tells the user when the current page changes. |
| Refresh | Uses `refresh()` only on explicit changes; remembers that refresh resets to page 1. |

## Accessibility checks

- Keyboard path reaches every interactive element.
- Focus is visible and trapped only when a modal pattern requires it.
- Inputs have accessible names.
- Color is not the only status signal.
- High contrast and reduced motion are considered for custom visuals.
- RTL layout is tested when the control renders text, icons or directional layouts.

## Performance checks

- Production bundle size is under the policy threshold.
- `updateView` does not issue repeated network calls for unchanged inputs.
- Web API calls use `$select` and page/cap results rather than reading whole tables.
- Dataset refresh is serialized and explicit.
- The control disposes external handlers in `destroy`.

## Captured-agent corpus for skill evals

The first `/pcf` eval corpus should include captured projects from:

1. Fresh control creation.
2. Repair of a seeded broken project.
3. Version migration.
4. A Power Pages incompatibility request.

Each capture should preserve the prompt, intent, plan, gates, produced project and final evidence level. Scrub environment names, tenant ids, user names and internal paths before committing fixtures.

## Reporting template

When finishing a PCF run, report:

- Host(s) and control identity.
- Version and dependency baseline.
- Evidence level reached.
- Gates run and result.
- Deploy target only as a placeholder or user-confirmed public-safe label.
- Runtime checks performed or explicitly `runtime-not-checked`.
- Inventory warning: where-used output is registered solution dependencies only — not proof of Liquid or text references; an empty result is not "safe to delete".
