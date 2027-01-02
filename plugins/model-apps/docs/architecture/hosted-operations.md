# Hosted operations: what a host can call today

The engine (`engine/`) is one portable library that two hosts embed: the command line on a maker's machine
(the `local` profile) and a sandboxed service (the `hosting` profile). A profile decides every *request
name* the policy knows (`engine/contract/request-policy.js` `REQUEST_OPERATIONS`). Not every such name is
an operation the engine runs. This page says which ones are, and what a host must supply before the others
can be enabled.

The exact requests, answers, errors and ports of what a host can call are a JSON Schema generated from the engine:
`.github/hosting-package/engine-schema.json` in this repository. A safe answer's lists are whole and the fields it says are always there are
there, or the run has no answer (`engine/contract/result-schema.js`).

## Callable, and policy only

| Name | Callable through the engine | `local` | `hosting` | Who runs it today |
|---|---|---|---|---|
| `spec.validate`, `spec.lint`, `spec.render` | yes | on | on | the engine |
| `app.plan` | yes | on | later | the engine, over the host's `files` port (and its `environment` port for a live plan); under `hosting`, refused by its cell |
| `app.verify` | yes | on | later | the engine, over the host's `environment` and `files` ports; under `hosting`, refused by its cell |
| `app.read` | yes | on | later | the engine, over the host's per-call ports; under `hosting`, refused by its cell |
| `app.teardown.plan` | yes | on | off | under `local`, the engine, over the host's per-call ports; under `hosting`, built and off ("The teardown preview", below) |
| `app.teardown` | yes | on | off | the engine, over the host's environment and journal ports (the command line's `scripts/teardown-model-app.js --apply`) |
| `app.build` | under `local` yes; under `hosting` **no — policy only** | on | later | under `local`, the engine over the host's files and environment ports (the command line's `scripts/build-model-app.js --apply`); under `hosting`, nothing: a call is refused `OPERATION_NOT_CALLABLE` |
| `data.plan` | yes | on | on | under `local`, the engine, from the spec alone; under `hosting`, the engine, reading the environment over the host's invocation ports ("The sample-data plan", below) |
| `data.add` | yes | on | off | the engine, over the host's per-call ports |
| `app.list` | yes | on | later | under `local`, the engine, listing every app over the host's `environment` port; under `hosting`, built to find one app over the host's invocation ports, and refused by its cell ("Finding an app", below) |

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

So a hosted engine today validates, lints and renders a spec, and plans its sample data; nothing else. Every other hosting cell is
`later` or `off`, the general Web API request (`dataverse.request`) and the other reads included. The read-only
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
engine admits sends a write, a `$batch` or a staging commit; `scripts/tests/engine-core/engine-profiles.test.js` holds the
claims above. The engine also refuses to load a profile whose `name` is not the name it is registered under
(`engine/profiles/index.js`).

The `hosting` profile turns on seven rules, all `off` under `local`. Two of them exist for hosting only:
`noAssignment` refuses a persona's or a field security profile's `assignTo` (`HOSTED_ASSIGNMENT_UNSUPPORTED`),
because who holds a role is the environment administrator's decision; `chartMeasurePrimaryCount` refuses a
chart whose `measure` is not a count (`HOSTED_CHART_MEASURE_UNSUPPORTED`), because a chart's series is its
table's primary key. Rules are checked for every operation that carries an App Spec, apart from the three
authoring ones (validate, lint, render); under `hosting` the sample-data plan is the one that is on, and the early
check below lists what they refuse. A refusal names the App Spec section and
index it is about (`personas`, `fieldSecurityProfiles` or `charts`), and the safe projection a hosted caller
receives keeps that section.

## The early check: what this host cannot build, before there is a plan

Under a profile that refuses part of an App Spec, the answer of `spec.validate`, `spec.lint` and `spec.render`
has one more field, `unsupported`: everything in the spec that a build would be refused for, in one list. It is
`[]` when a build would be refused for nothing, and absent under `local`, which refuses nothing. Each item is:

| Field | What it is |
|---|---|
| `kind`, `id` | `feature` and the App Spec feature; `rule` and the rule (`enabledKinds` for a kind the server has not enabled); or `shape` and what is wrong with a part the rules cannot read |
| `code`, `message` | the code and the words a build is refused with; the message says why |
| `path`, `item` | where it is in the App Spec as it was given (`["dashboards", 0]`), and the name the spec gives it, when it has one |
| `count` | how many places the item stands for: 1, unless more than 100 places in one section have the same item, which is then given once, at that section, with the options they share |
| `options` | what the author can do, as `{ action, text }`: `remove`, `change` (another way this host builds) or `local` (build the app with the local skill) |

- **It decides nothing of its own.** `engine/contract/unsupported-items.js` lists the refusals of `judgeSpec`
  (`engine/contract/request-policy.js`), the same judgement a plan or a build is refused by, so the two cannot
  disagree, and a new feature or rule is listed as soon as a profile refuses it.
  `engine/tests/unsupported-items.test.js` holds them together for every feature, rule and kind.
- **It is not part of the verdict.** `ok`, `errors` and `warnings` say whether the spec is valid, as they do
  under `local`. A host that offers a plan or a build looks at `unsupported` as well.
- **It takes nothing out of the spec**, and one entry can be listed more than once, for different reasons: a
  dashboard with `reconcile: "declared"` is both a dashboard and a managed one. Group by `path` to show them together.
- **Each option holds.** Doing what a `remove` or a `change` says takes that refusal away and brings no other, and
  `local` is left out where the command line would stop at the same part (two sample rows with one name, a sum in a
  managed chart). The same test file carries out every option.
- **Pass `enabledKinds`** to these operations as to a build, so that the list knows what this server enabled.
- A spec whose form view cannot be drawn is still refused `SPEC_INVALID`, with no list; `spec.validate` gives both.

`spec.render` also takes `envLabel` on a hosted engine (doc view only, never beside `envUrl`): the environment
to name in the design document, in the words `envUrl` gives it. It is text: no port, token or service is read for it.

## What a finding says

The validator's and the lint's messages quote the App Spec, so a hosted engine never hands them out. Each finding of `errors` and
`warnings` (`spec.validate`, `spec.lint`, `app.plan`), and of a `SPEC_INVALID` or `PLAN_REFUSED` error, says in fixed words what the
command line says in its own:

```json
{ "code": "SPEC_ERROR", "rule": "view.table-unknown", "path": ["views", 1, "entity"],
  "message": "The view is of a table that entities[] does not declare. Name a declared table's schemaName as it is written there, or add the table." }
```

| | |
|---|---|
| `rule` | a stable id of the rule. Left out where the rule is not named yet: `message` is then a general one, and `path` the entry that was checked |
| `path` | where to correct the spec. It has the format's own words where the format has them, indexes, and, for every other key (a table under `sampleData`, a column in a row, a language, a property that is not supported there), that key's position, counted from 0, also when it is spelled as a word the format has elsewhere. Every step but the last is there in the spec. It ends where the place is not known for certain |
| `related` | other places the finding is about, such as the table in `entities` whose rows these are |
| `message` | what is wrong, and what to do. It never holds a name or a value, of the spec or the environment: a host that wants to show one looks it up at `path` |

- **The rule and the place are named where the message is made** (`engine/contract/spec-shape.js` `tag` and `each`), not read out of it, so two
  equal messages about two views are two findings. A run hands the gates a trace in its `facts` (`engine/contract/finding-trace.js`), which keeps what is
  known of each message BESIDE it, at its index in the list, up to the answer. Nothing is ever looked up by a message's text. The command line hands no
  trace, and gets the same messages as before.
- **The words are `engine/contract/finding-rules.js`.** A new message names its rule there. `engine/tests/finding-text.test.js` holds the
  gates to that, with the messages that do not yet in `engine/tests/findings-untagged.json`, and holds every place to its message over the corpus.
- A text no gate of the run made (a build's own refusal, a file check's) has no rule and no place, whatever it starts with, and a message of its own, which
  does not say that the spec is wrong. A verification's findings have a code only.

## The sample-data plan

A hosted `data.plan` answers what adding the spec's sample rows would do in the environment now, by the sample-data step ALONE, as
`data.add` runs it: no table, column or status reason is made first, as a whole build would; a status reason that is there is looked up. It is the same name as the
command line's and another operation: `engine/operations/catalog/data.plan.json` names a `hostedModule`, the file a hosted
engine runs, describes and loads under that name in place of the command line's. Only the public entry, `engine/index.js`, names
the list of such files (`engine/hosted-operations.js`), so the command line cannot load one. The command line's `data.plan` counts the rows
of a spec, asks the environment nothing, and is unchanged.

- **Input:** `{ spec }`, the rows in it. The request policy decides on that spec as for a plan or a build, `enabledKinds` included, so
  every table's rows have a key and are at most 200. The invocation is the one every native operation takes (`ports`, `target`,
  `deadlineMs`, `maxResponseBytes`, and `app`: the app the host opened the plan for, which the spec must name). `describe()` lists it, marked
  `native`, for a host that gave the engine a URL parser and the plugin version; the ports come with each call, and a call without one
  is refused by its name before anything is read.
- **Reads only, and only of what it plans.** It is handed a read session and nothing else, and `engine/transport/data-plan-reads.js` admits
  exactly the reads it makes: the app's solution, the definitions of the tables the spec has sample rows for, whether one of them that came with the
  platform takes rows in bulk, and their sample rows, looked up by the key. The last is admitted only for an entity set and id column that this session was told by a definition read of
  one of those tables. A table takes about a dozen GETs. A plan makes at most 1000, and at most 20 for one table.
- **It agrees with the step.** The key, the rows as they are sent, their parents and the lookup of the rows there are the sample-data step's own
  functions (`engine/build/live-data-plan.js` says which). `scripts/tests/build/data-plan-live.test.js` plans, runs `data.add` on the
  same environment, and holds what it did to the plan: the same inserts, none, or a stop.

| `status` | What it means | `approval` |
|---|---|---|
| `ready` | everything was decided and at least one row is missing | yes |
| `nothing` | every row is there | no |
| `stops` | the step would stop, for certain: a table's `stops` says at what (below) | no |
| `undecided` | something could not be decided, whatever else is known | no |

Each of `tables` has `exists`, `owner` (`app`: the spec makes it and the app's solution holds it, unmanaged; else `other`), `key`, and its
`rows` by position, each `present`, `missing` or `undecided`. A row is `missing` only when the environment answered the whole
lookup and its option values stand. What would stop the step is in the table's `stops`:

| `stops` | |
|---|---|
| `table-missing` | the table is not there |
| `column-not-secured` | a column the spec secures is there, and not secured |
| `rows-refused` | two rows are one under the key, two rows state one id and it is needed for both (one that is there under another id does not need it), their parents go in a circle, or a row refers to a row of a table the step comes to later (two tables that refer to each other), which has no id yet |
| `status-reason` | a row has a `statusReason` that no option of the live table is called: a build of the spec makes it first. It stops the table even when every row is there |
| `bulk-not-supported` | rows have to be added to a table of the platform that does not take them in bulk, as Dataverse's list of messages has it (an appointment or a knowledge article: 400 `0x80040800`). Nothing is asked when every row is there. Take the rows out of the spec |
| `status-inactive` | a row to add would start inactive, which Dataverse refuses for a new row (400 `0x80048408`), with the state sent or without; or it writes `statecode` 1 alone, which Dataverse does not follow and does not refuse: it adds the row as active. Use a reason of the active state, and set the other one afterwards |

A `statusReason` the live table has is planned at its LIVE value and state, whatever the spec says of it, and listed in the table's `statusReasons`
(and in `approval`): `{ reason, label, value, state, differs }`. `differs` names the value or the state the spec's author wrote where it is another one,
with that number (`{ what, spec }`): **show it before the approval**. A value or state the
spec leaves out is no difference. Each reason is resolved once, and the rows, the options and what is shown all use that one answer. It is `undecided` for two
options of that name, one number listed twice, a state the table does not have, or labels answered in part where the row's is on no option in its very
letters. An alternate key over `statuscode` or `statecode` says nothing of the rows, whatever the spec declares: Dataverse makes no such key (400 `0x80040203`). The step reads no reason itself, so a
host that adds the rows hands it these, after planning again: another value, state or label is another approval.

What is not decided is in its `undecided`, as `{ what, why }`:

| `what` | What is then not known |
|---|---|
| `table` | whether it exists, and so everything of it |
| `owner` | whose table it is; its rows are still answered |
| `key` | which column its rows are found by, and so its rows |
| `columns` | whether the columns the spec secures are secured |
| `rows` | which of its rows are there |
| `values` | whether the option values of the rows not there stand; those there are still `present` |

| `why` | |
|---|---|
| `forbidden`, `failed` | the read was answered 401 or 403; or failed in another way |
| `partial` | the answer was not the whole one, or not one the step could match. A next-page link that is not the same lookup, or was followed before, is one: it is not followed. So is a list with fewer rows than it says there are, and a row whose id is all zeros, at which the step would stop. So is a list of columns with an entry that names no column, a column listed twice, or an option without its number or label, or options that go on: the column a row sends a value for may be that one |
| `limit` | it would take more reads than a plan makes |
| `ambiguous` | two rows there could be the one sample row: the step stops at it too |
| `value` | an option value the live table does not have, or has under another option's label, or that is not of the live column's kind (one number for a choice, a list for a multi-select); or a bind the row writes in another case than the spec writes its lookup; or a row of a table of the platform that would start inactive |
| `no-key`, `refused` | nothing says how a row is found; the step refuses the table's rows |
| `no-bulk` | rows have to be added, and nothing shows that the table takes them in bulk, as the step adds them. Every custom table does that is no activity; of a custom activity nothing says so. Of a table that came with the platform Dataverse's list of messages is asked, with one request, and that was not answered |

**`approval` is what an approval is bound to, whole:** the environment, app and solution; for each table its id, entity set, owner and key, the
option values its rows use with their live labels; for each row its key, and either the id it was found under or `renamed`, the values and
parents that would be sent. The engine does not sign it, and it does not name the maker. The host adds its own identity and
expiry, and plans again before it writes: a row added in between is then `present`, and the approval no longer matches.

`renamed` says what the step does with a `missing` row that a build added before and somebody has given another key since. `adopt`: the
row is left as it is and counts as added, rows that refer to it are linked to it, and no new one is made. That is so in every standard
table that is no activity table, where the rows go out under ids made of their keys (`engine/features/tables/keyed-sample-rows.js`). `add`: a
new row is added. `stop`: the row states an id of its own, which is then taken, so the step adds no row of the table and says so. The plan cannot tell whether there is such a row, since it reads rows by their key only, so a host shows this
to the person who approves.

An option renamed in the environment still stands when nothing there says its number is another option's, as in a view filter
(`engine/features/tables/filter-labels.js`); `approval` then has its live label for the maker to see. The plan does not check
that every other column a row fills exists, nor that the account may create rows.

## Finding an app

Built and proved, and closed: its cell is `later` until the contract between the engine and its hosts has it.

A hosted `app.list` finds the one app a person means: `{ app }` is its id, its unique name or its display name. It is another operation
than the command line's of that name, which lists every app and is unchanged (`hostedModule`, as for the sample-data plan above). A list
of every app is not offered here yet: a call without `app` is refused.

- **It is bound to no app.** Every other native operation runs for the app the host opened it for. This one is how a host learns which app
  that is, so its invocation carries no `app`, and one that does is refused. What it finds is an answer, not a permission.
- **Reads only, and only that reference.** `engine/transport/app-find-reads.js` admits the lookups of the reference it was given, in both
  layers, and whether an app that a saved lookup answered is published. Two to four GETs, and at most 20 pages of a lookup.
- **The saved layer first**, so that an app its maker never published is found. An id is only an id. Any other reference is a unique name
  first, and a display name only when a whole answer has no app of that unique name. The published layer is asked the same only after
  every saved answer was whole and had no such app.
- **It never chooses.** Names are compared as Dataverse compares them (letter case, most accents and trailing spaces aside). A pending
  edit makes the platform answer one app with both of its layers; that is one app. Rows that do not say who an app is - no unique name,
  two of them, no one current row - find nothing.

| `status` | What it means | With it |
|---|---|---|
| `found` | one app, from a whole answer | `matchedBy`; `app` with `id`, `name`, `uniqueName`, `published` and `unpublishedChanges`. One of the last two that could not be read is left out |
| `none` | every answer was whole, and none has it | |
| `ambiguous` | two or more apps have that name | `matchedBy`, `count`, up to 50 `candidates`, and `complete`: false when there may be more. Two apps stay two, whatever a later page would have said |
| `undecided` | an answer was not whole, so neither one app nor none is proven | `why`: `forbidden`, `failed`, `partial`, `limit` (too many pages), or `changed` (the app was deleted during the search) |

`engine/tests/app-list-hosted.test.js` holds each of these. `isEmptyShell` (`engine/read/saved-app.js`) is for the download of such an app,
which is not offered here yet: the spec of an app just created, with no table and no navigation, is taken for good only when the
validator finds nothing else wrong with it.

## The teardown preview

A hosted `app.teardown.plan` answers what removing one app would remove now, what it would keep and why, and gives a digest that a person's
approval can be bound to. The command line's, of the same name, lists the steps and lets the platform refuse what is still in use when they
run; it is unchanged (`hostedModule`, as for the sample-data plan above).

**Its hosting cell is off.** Nothing it reads proves yet that a build made a table or a relationship (`provesOrigin`, `engine/teardown/inventory-coverage.js`):
the solution holds what a maker added by hand as well. So each is undecided (`origin-unproven`), and with it every app that has a table.
The same file lists what the platform's answer about a table was shown to cover: the users of its columns, forms, views and charts.

- **Input:** `{ spec, solutionId, appId }`, the two ids from the host's own record. When the environment's app or solution of those names is another one,
  managed, or for the solution gone, all is kept and nothing more is read. What a hosted build cannot make yet is no reason to refuse a
  preview: only the shape of the spec and `enabledKinds` are.
- **Reads only.** `engine/transport/teardown-inventory-reads.js` admits lists by the names of the spec and by ids the session was told of. Which other apps
  hold something is asked by the ids found, so the cost follows the app and not the environment.
- **Read once, decided once.** `engine/teardown/inventory-discover.js` reads everything, `engine/teardown/inventory.js` decides without a read, and
  the answer and the digest are both made from that decision.
- **One check of every read** (`engine/features/tables/list-pages.js`): a refused, failed or cut off answer, a row that lacks a column that was asked for, a
  count that is not the rows, and "there are more" without a link all make it one that was not read whole.

An item is `removed` only when it is proven to be the app's (the solution holds it, nobody else's product, and a role carries the mark of this
tooling too) and proven to be used by nothing that stays. What stays protects what it needs, and that again, until nothing changes.

| `status` | What it means | `approval` |
|---|---|---|
| `ready` | all of it was read and decided, and there is something to remove | yes |
| `nothing` | nothing is there to remove | no |
| `undecided` | something was not read whole (`unread`), is ambiguous, or is of a kind this preview does not remove yet: a generative page, a row summary, a process flow, a table, a lookup on a table that stays | no |
| `not-ours` | the app or the solution is not the one the host named | no |

Each of `items` has `kind`, `name`, `outcome` (`removed`, `removed-with-table`, `absent`, `kept`, `undecided`) and, for the last two, a `reason`:

| `reason` of a kept item | |
|---|---|
| `used-by-app`, `needed-by` | another app holds it (`usedBy`), or something that stays still needs it (`neededBy`) |
| `holds-button` | a command button is on the table: the platform refuses to delete a table that has one, and the preview removes none |
| `holds-kept`, `has-own-process` | a table with something in it, or a relationship at its end, that must stay; or that a flow runs on which is not the app's |
| `table-stays`, `still-holds` | it is on a table that stays; the solution still holds something of the app that stays |
| `not-in-solution`, `part-of-table`, `other-publisher`, `managed`, `not-custom`, `existing` | it is not the app's |
| `no-marker`, `created-by-other`, `modified-by-other` | a role this tooling did not make, or that someone else changed |
| `default-view`, `last-main-form`, `no-other-form` | a table that stays keeps its default view and one main form that is on; no other form can take the place of this one without changing what is not the app's |

What is on a table that the solution holds whole, and that is kept because it is not the app's, is kept for the table's reason: the solution lists
the table once, and not what is in it.

**Never suggest removing an installed solution to free a table.** A table kept as `managed` came with an installed (managed) solution or was taken over by
one, and one kept as `holds-kept` may have a part of one in it. The answer does not name that solution. Removing it can delete the whole table with all
its rows, also where the solution was made for a single column: an export of a column holds its table, its import made the whole table managed, and its
removal deleted the table (live-verified in one environment). A host that names the solution says so beside it.

**One approval covers a table and everything in it:** its rows, columns, keys, relationships, forms, views and charts. `includes` says so, and
`beside` names the columns, forms, views, charts and business rules in it that the spec does not name, another maker's among them. They do not keep the
table: a host shows them as a warning on the same card, with the sentence that all rows of the table are deleted, and the digest covers them, so one that
appears afterwards needs a new approval. Only what is outside the table keeps it, and a part of an installed product in it (`holds-kept`): a column, key,
relationship, form, view, chart or rule. What is cut short, cannot be read or contradicts itself about the columns, keys and relationships of a table
leaves it undecided.

A business rule of the spec is an item of its own, with its own `effects`. One the spec does not have is removed under the table's approval, by `effects` of
the table: the platform deletes no table that a rule is on, and leaves the rule's activated copy behind, so each rule is switched off and deleted, and
each copy deleted, before the table. A copy without its rule, of a product, or on while its rule is off leaves the table undecided (`rule-copy-unclear`).
What the solution holds beside the app is in `other` and is not removed.

**What the platform's answers do not say** was measured, and is read otherwise:
- a view or chart that joins only the link table of an N:N is named neither by the tables nor by the relationship, and is broken once the N:N is gone. The
  link table's own answer names it, so that one is asked too: a system view or chart that stays keeps the table, or the relationship (`needed-by`);
- **no answer names a personal view, chart or dashboard, or a flow, that uses an N:N**, and not even an administrator can list another person's. So an item
  that takes an N:N along says so in `untold`, and a host shows it on the card: these would stop working, and nobody can tell which there are;
- another maker's N:N to a table that stays loses its links without a refusal, so it keeps the table;
- the list of what apps hold keeps the rows of every earlier layer of an app for good. Only a layer that an app has now counts as an app. What a layer
  holds that no app is answered for is asked about by itself: an app that this account cannot open is named there;
- the apps of a role are cut without a word to those this account can open. The answer about the role's dependents is not;
- a table with an alternate key is undecided (`contents-unproven`): nothing that refers to a key could be made to try it.

**A process flow is not decided** (`origin-unproven`), and with it the table it runs on. A build adds a flow it finds under the spec's name to its own
solution, whoever made it, so being in the solution, on a table of the app, or named `new_...` proves nothing. One that is shown to be somebody
else's is kept: a managed one, or one that another solution holds too (`in-other-solution`, and `alsoIn` names them). `backing` names the
table that would go with the flow: it holds where every record stands in it.

**A lookup on a table that stays is not decided either**, for the same reason, and removing one
takes its column, with every row's value, off a table that stays. The table it looks up stays undecided with it. One
that is managed, reused by the spec or not in the solution is kept. A lookup between two tables that both go goes with them.

**A change to something that stays is an effect of its own**, held to the same rules: the form that is switched on or made the default in place of
those that go, one for each table and once. A form that was switched on is in force only after a `publish` of its table, which puts every other saved
change of that table in force too, so that is an effect as well, and `releases` names the forms, views and charts with such a change, which the digest
binds by their versions. A pending change of the table itself or of a column can be read nowhere (of labels, only that of a choice), so `releasesMore` is always there beside
`releases`, also when that list is empty: a host shows on the card that every other saved change of the table goes live with it, other people's too, and
that those of the table and its columns cannot be listed. The digest covers it. The command line does more there, and less: it switches on every other main form of
the table and makes the first the default, whoever's they are, and publishes nothing.

**For the removal that is to replay the effects**, each measured: the delete of an app leaves its navigation, which has an effect of its own; a rule must
be switched off first, that changes its version and its activated copy's, and the copy stays until it is deleted itself (the version `as-left`: read
again after the removal's own change); a table made again under its name has another id, so a table is deleted by its id; and a flow whose delete is
refused stays switched off.

**The digest covers** the engine's version, the spec, the environment, the app with its layers and navigation, the solution, every effect in its order
with the version of the row, and what each decision rests on. The host adds who approved, until when, and for one use, and previews again before
anything is removed: another digest is another decision.

**Limits.** A preview makes at most 1,000 requests and reads at most 20 pages of a list, and the lists of its answer hold at most 10,000 entries together. What meets one is
`undecided`, and `unread` says which read it was, with `limit`: its `kind` (`requests`, `pages`, `entries`), the `maximum`, and how much was
`observed`, at least. It costs one request for each thing that would be removed, sent four at a time, two for each table, one for each link table of an N:N, and about twenty-three beside them, and
one for each thing an earlier layer of an app holds; a request that the transport sends again is counted once. How long that takes is for the host to measure against its own time limit.

`scripts/tests/teardown/teardown-plan-hosted.test.js` holds each of these, the numbers, and the effects to the command line's.

## Ports are inert declarations

A host hands the engine its ports as objects whose members are the host's functions. Reading a port, or
one of its members, is a declaration: it must run no host code and have no effect. Only a call does
something. `engine/tests/refusal-before-send.test.js` proves this for the memory host's ports, and
`scripts/tests/build/refusal-before-send.test.js` for the Node host's: reading every member leaves an empty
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
| the failure states `unknown`, or states nothing | `nothing` if the run read no member of, and called no function of, the host's ports, services, token source or SDK (its redactor apart — taken when the engine was made, and without effects by contract: "What an answer is read for"); otherwise `unknown` | the run's own contact flag, set by the one layer every such read and call goes through (`pinPorts`, the token source, the native opener, the SDK projector, the functions a run is handed as facts) |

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

## What an answer is read for

There are two readings, and a host is in one or the other by how its engine is made — never by what it hands or by its
diagnostics level.

**A host that embeds the engine** (`engine/index.js` `createEngine`, and the hosted bundle) is reached by an operation in
two ways, and the engine reads one of them. Nothing has to be handed or declared for it, and safe and full diagnostics are
read alike. This is a contract about named exits: it does not say that everything leaving the engine is read.

| DIAGNOSTIC exits — read by the engine's own rule (`engine/redaction.js`) | |
|---|---|
| what `run()` resolves with | the result, the retained warnings, the error and its cause, the policy's notices; a refusal made before the operation ran is an answer like any other. The whole result is read for known tokens and shapes; only credential-member-name masking is left off in caller-requested data |
| what `run()` rejects with (full diagnostics) | an error of the engine's making, made for that rejection: `REDACTOR_CONTRACT`; `NOT_PLAIN_DATA`; or, for any other throw outside the operation — a host's function or a defect of the engine's own, which it cannot tell apart without reading what was thrown — `RUN_FAILED` in neutral words — named with the failure's listed code instead ("A failure's code") when the engine's rule leaves that code as it is. What was thrown is neither looked into nor copied |
| the live warning hook, `run(request, { onWarning })` | each warning as it is told, under full diagnostics; under safe ones the fixed note that warnings were withheld, which passes the engine's rule too (the tokens the run knows, and shapes) and the live gate, and is not shown to the host's redactor |
| a port method that TELLS the host something (`environment.emit`, `log`, `line`, `warn`; `files.report`) | one call with all its arguments; and what a PRODUCER handed to one — a function among the arguments — answers or throws, whenever the host calls it, after the run has settled too (the build's report lines) |

| WORK interfaces — trusted, NOT read | |
|---|---|
| a port method that ASKS the host to do work, and its arguments | a request to send, a text to write, a spec to build: the work itself |
| a function lent to such a method, and what it returns | a signer (`environment.request`'s `options.tokens.get` hands the host the run's token: the host's transport builds the header), a reader or a client of the operation's, a continuation the host runs under its lease and whose answer it hands back |
| the file writers (`files.writeSafe`, `files.writeOut`, `files.persistAppliedBaseline`, the lease a teardown clears its workspace under) | content the host is asked to store. This repository's own host takes the tokens the process obtained out of everything it writes (`scripts/host/output-redaction.js`), and an embedding host is expected to do the same for what it stores |
| a native run's invocation ports (`hooks.invocation`: `http.send`, `staging.open` and what it writes, `records`, …) | the caller's own ports, which the run signs its requests and publishes its download through |
| the host's redactor itself | it is handed the tokens the run obtained, to look for them |

The engine does not mask what the host needs in order to work. `engine/tests/fixtures/port-roles.json` is the inventory:
every port method an operation declares, as told or asked; for each asked method, how many arguments a call carries and
each place a function is lent — at the top or anywhere inside what is handed, in an array or a Map too, however deep — as a signer,
a continuation or a function lent for the work; and the methods of the invocation ports as the port contracts
(`engine/ports`) declare them, whichever configuration of a port asks for a method and whether a host must offer the port
or not. `engine/tests/port-roles.test.js` holds it to the operation registry and to the contracts, and every run of the
suite is watched (`scripts/tests/helpers/port-roles-preload.js`): a function handed to a host at a role the inventory
does not list, a call that carries an argument more than the inventory lists, and anything else the watch does not look into
(a getter, a trap that throws, a call too large to look through: `!unread`), fail the run — a run that writes the inventory
again too, where only a newly seen role or argument position is not counted. The watch looks at every own key of whatever
is handed, a function's too, under its own name, and names a function wherever it is reached (one hung on itself too); only
the elements of an actual typed array, numbers by construction, are passed over. Its stated limit is a stack: it never
materializes one to inventory it. An own key `stack` of anything — an error, or any object `Error.captureStackTrace` was
handed — is written as `!stack` before its descriptor is looked up and is not looked into, so a function put there is not
inventoried; the runner and the inventory writer know that exact mark as the limit, no role and no failure. Not part of either: what
`createEngine` throws for a composition it refuses (an unknown profile, a redactor it cannot take) — no run exists yet.
`ports.redact` is captured at construction. If reading it throws, `createEngine` throws before any run exists.

| The rule on a diagnostic exit | |
|---|---|
| One hand-over | one answer; one live warning; one telling call with all its arguments. 1. the engine's rule on each piece as the run gave it; 2. the host's own redactor, `redact(text, tokens)`, when it handed one — once for each text and member name of a piece, never twice; 3. the same rule once more over the whole hand-over, with the tokens the run knows at that moment, so a token obtained while the redactor was asked about a later piece is taken out of an earlier one. The last reading is the first one's function: there is no second, different reader |
| For a token the run obtained | one of 16 characters or more: whole (also folded onto lines, or with an escape in it), each of its parts of 24 characters or more, and each spelling of 24 characters or more that `engine/contract/token-spellings.js` names (base64, percent-encoded, HTML). A shorter value is not a token to the engine, and the base64 of a token shorter than 18 characters is not among the spellings. `<token>` stands in its place |
| For a credential the run was never told about | by its shape (`engine/contract/token-shapes.js`: a JWT, an `Authorization` header, a connection string's secret field, a form's or a URL's secret parameter, a credential in its issuer's own format — Entra, Azure, npm, GitHub, a URL's password — and a long opaque run after the name of an OAuth credential, `client_secret=<run>` or a member `accessToken`; in an error, a warning, an event and a member of a result that says why something failed (`reason`, `unverified`), any value assigned to such a name: `client_secret=hunter2`), whether or not the run obtained a token. What is promised is that recognised shapes and guaranteed token spellings are masked — not that no clear text remains. The rule reads a grammar, not a secret: `Password=not-set` is taken out too, and a shape's value that begins with `<` is left as it is (a placeholder, another tool's stand-in, the rule's own `<token>` — and whatever follows it up to the value's end). A token the run obtained is taken out after a `<` as anywhere |
| A diagnostic object | a warning, an error or an event is read as its text would be: a member NAMED as a credential (`access_token`, `password`, `Authorization`, `AccountKey`, …) is taken out whatever its value, an Error there like any other, before the redactor is asked |
| What is handed back | the copy that was read: an Error becomes a plain object without its stack, a member that is not enumerable is left out. A thrown cause is read once the run has obtained a token, and not handed over before that — the engine does not look into what a host threw unless it always did, but for one look at its own data member `code` (see A failure's code) |
| A failure's code | where the cause is not handed over, `error.cause` is `{ code }` when the failure's code is one of the engine's listed codes: ONE guarded look, at the hand-over, at the failure's OWN DATA member `code` — no getter is run, nothing inherited counts, nothing is coerced, and a trap that throws means no code — finds a string on the closed list (`FAILURE_CODES`, `engine/support/refusal.js`; generated by `scripts/tests/helpers/failure-codes.js`: the build's refusals, a data fix's (`DATA_FIX_*`), the build halts' literal codes, a create stop (`create-*`), the Power Apps client's (`POWER_APPS_*`), a promotion plan's input, and `PORT_MISSING`). What is carried is the list's own string, and it is read like any other text that leaves the engine: a listed code that is a token the run knows is handed over as `<token>`, and a full rejection then says `RUN_FAILED`. What this gives up: a carried code no longer means that the engine itself selected it — a host's or a maker's object that spells a listed code is carried too — and a code deleted or replaced on the failure before the hand-over changes the answer. Not carried: any other code — the SDK's, a host's, the codes of the engine's other error classes (a command-state error, an inflate or zip-read error, a configuration or caption refusal, …) and any code not on the list; those reach an embedding host only once the run has obtained a token. The command-line behavior is unchanged. |
| The host's redactor | the one the host's ports held when the engine was made: taken once, then, and never read from the ports during a run — so admission touches no port, a refusal is read by it like any answer, and a host that changes its policy makes a new engine (assigning `ports.redact` later changes nothing). `ports.redact` is captured at construction. If reading it throws, `createEngine` throws before any run exists. In the one-object form, `null` and `undefined` mean absent; other primitives and arrays are rejected with `PORT_MISSING`. A non-callable object accepted by the port check supplies no redactor. In the two-argument form, any non-function is ignored. It must be without effects: its calls are not counted as contact with the host ("What a failure says it changed") |
| A failure of the reading | a redactor that throws, answers anything but a string, or answers a text the rule cannot read within its bound — and a text of the run's own past that bound — and a value the engine cannot observe — an answer, a warning, a value told to a telling port, a producer's answer or the message of what it threw, one classification read of a promise's `then`, a member the projection of a safe answer reads — because its own code (a getter, a Proxy's trap) throws as it is looked at, is the run's private state, set where it happens. It is known by WHERE it is thrown, never by what: every such look is guarded on the run's scope before any catch could translate what it throws, and an exception there marks the run whatever its value — an error the engine made, in this run or an earlier one, too. The descriptor-based projection of a safe answer's schema runs no accessor; the safe refused-plan path does observe `payload.errors`, through a getter where it is one. Not a failure of the reading: an explicit refusal (a value that is not plain data), a producer that throws or rejects (its promise's assimilation too), and a recipient that throws. The mark is the run's: no error object that operation code could catch and alter carries it, so it holds whether or not the operation catches the error it is handed. A producer that itself throws or rejects has failed, not the reading: the host is handed that failure's message, read, and the run is not marked. Nothing of the failed hand-over is handed. A value told that is not plain data is latched as the failure is. Every live delivery — a warning to the live hook, a telling call, a producer's answer or failure, the engine's fixed note — leaves the engine at ONE transfer boundary (`engine/redaction.js` `transfer`), which reads what is handed, then asks ONE gate what the run has latched: while anything is latched, nothing live is delivered, the engine's fixed notes included (they skip only the host's redactor, not the gate). A delivery abandoned because preparing or reading it failed is recorded on the run there, by where it happened, before control returns to the operation or the host — a value nested deeper than the reader can follow too — so a run whose operation caught it does not succeed. The host's own function is called after the gate, outside the engine's catch, so what it throws is its own and marks nothing. The promise a producer's caller is handed is the engine's own, settled only at that boundary. It is the run's in two phases. Every answer of an embedding run — an operation's, a refusal made before it ran, a full rejection, a safe fallback — passes ONE final hand-over (`finish`), which reads everything that could call back into the engine first and then decides the answer once, immediately before it is returned or thrown, with no host call or wait in between. A failure met at any moment before that decision decides the answer, whatever the operation answered — an error, a throw, or a success: for an otherwise admissible, stable plain-data payload, a fresh `REDACTOR_CONTRACT` rejection under full diagnostics and the fixed `OPERATION_FAILED` envelope under safe ones; for a changing or code-running observation the exact code is unspecified, and the run does not succeed (the edge of this promise, below). The final hand-over decides by the latch alone: what the operation threw is never recognised by its kind, so an engine-made error it saved and threw again is `RUN_FAILED` (or its listed code) like any other throw. After it, a hand-over that fails — a report line the host calls for later — fails ALONE, in the same fixed words: nothing is marked on the run, the answer it gave stands, and the next call is read afresh, after a run that failed too. A value told that is not plain data is not told, and it decides the answer: the run answers `NOT_PLAIN_DATA` whether its operation then succeeded or failed, under safe diagnostics as under full ones, so an operation's own failure cannot stand in for it; when both happened, the reading's failure decides the answer, as above. A producer whose answer is a promise is judged when that answer is read. An ordinary thenable's `then` runs in the promise-resolution job; a same-constructor Promise's override is called synchronously with one argument. Treat the override's returned value or later throw as PRODUCTION, even if it already called that argument. A failure while the settled answer is read is the reading's too: for plain data nested deeper than the reader can follow, `REDACTOR_CONTRACT` under full diagnostics and the fixed envelope under safe ones |
| Live delivery | a warning or an event is read with what the run knows when it is delivered. One delivered before the run obtained a token is not called back; the warnings the answer keeps are read again, from what the operation gave, when the run settles |
| Not asked of the redactor | the engine's constants, which carry nothing of a run: the notes that warnings were withheld or dropped, the fixed envelope of a failed safe run, and a rejection's words. The note a safe run tells the live warning hook is read by the engine's rule all the same, with the tokens the run knows — a constant today, and read so that it stays safe if it ever is not |

**The edge of this promise.** At the named embedding diagnostic exits, the engine transfers only the diagnostic payload it read, or its prescribed fixed diagnostic. Engine-owned wrappers and control fields are not foreign payloads. Work ports, signers, the redactor and composition errors are outside this promise. For an otherwise admissible, stable plain-data payload, a reading failure gives `REDACTOR_CONTRACT` under full diagnostics and the fixed `OPERATION_FAILED` envelope under safe diagnostics. For a changing or code-running observation the exact failure code is unspecified, but a live delivery withheld before the terminal decision cannot leave the run successful. A later failure affects only that delivery.

**This repository's command line** (`scripts/host/engine-node-core.js`, every command): its engines are made through the
internal factory and handed the reading the command line has always had (`scripts/host/command-line-redaction.js`): the
redactor the host hands, asked once a token was obtained (the dispatcher hands the rule of its process's guard);
`[REDACTED]` for a whole token where none is handed (the download, the teardown plan); the very values, and the Error
itself as the cause, of a run that obtained none. A command line's process guards what it writes instead
(`scripts/host/output-redaction.js`), and its commands use what a run answers before anything is written — the download
opens its read again for the app name a refusal names — so a second reading in the engine would change requests, exit
codes and bytes. The public entry, the operation descriptors and the hosted bundle have no way to that reading: the
factory's fourth argument is passed by that one module, which `scripts/tests/architecture/architecture-engine-layers.test.js` names.

`engine/tests/redaction-engine-rule.test.js` holds the first reading, under Node and through the bundled engine in a realm
that has only the language; `engine/tests/redaction-scope.test.js` and `scripts/tests/cli/bearer-echo-stand-in.test.js` the
second.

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
