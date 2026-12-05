# Architecture guardrails

Tests that stop the code from getting more tangled while many people and coding agents change it at once.
They are ordinary `node:test` files, so `node scripts/run-tests.js` runs them with the rest of the suite. All the measuring lives in one helper, `scripts/tests/helpers/architecture.js`; a new rule
should reuse its reader and graph rather than add a regular expression of its own.

## Run them

```bash
cd plugins/model-apps
node --test scripts/tests/architecture-ratchets.test.js     # the ratchets on the real tree
node --test scripts/tests/architecture-checker.test.js      # fixtures proving each ratchet bites
node --test scripts/tests/architecture-engine-layers.test.js
node --test scripts/tests/architecture-engine-graph.test.js  # the engine folder graph
node --test scripts/tests/architecture-leaf-aliases.test.js # fixtures for the leaf-alias ratchet
node --test scripts/tests/architecture-docs.test.js         # current-structure.md matches the code
node --test scripts/tests/bare-context.test.js
node --test scripts/tests/read-closure.test.js              # what app.read still runs outside engine/
node --test scripts/tests/op-closure.test.js                # the same, for each other engine operation
node --test scripts/tests/test-stamps.test.js               # every test file is stamped; test-map.md matches
```

## How a ratchet works

Each ratchet has a baseline in `scripts/tests/architecture-baselines/<name>.json` holding today's numbers.

- **A number above its baseline fails.** The message names what grew, by how much, and what to do instead.
  Fix the code. Raising a baseline is a hand edit of the JSON, visible in the diff, and needs the reviewer
  to agree that the growth is necessary.
- **A number below its baseline also fails**, and tells you to lower it. That is one command:

  ```bash
  cd plugins/model-apps
  node scripts/tests/helpers/architecture.js --lower
  ```

  It rewrites the baselines with every lower number, removes entries that are gone, records new entries
  that are within the rule, and **never raises a number**. Commit the baseline files it changed. Failing on
  an improvement keeps the ratchet tight: a baseline left above the measurement is slack the next change
  could spend without anyone noticing.

Two changes merged in parallel can each lower a baseline; resolve a conflict in a baseline file by taking
the lower number, or by running `--lower` again after the merge.

## The ratchets

### import-graph

The require graph of `scripts/**` (without `tests/`, `vendor/`, `_vendor-build/`) and of `engine/**` if it
exists. Every `require` with a literal path is an edge, including one made inside a function: a lazy
require still runs when the function does. The vendored SDK is a leaf that brings the built-ins it
requires itself (it requires `fs`).

- `cycles`: require cycles, found as strongly connected components (Tarjan) of two or more modules, plus
  a module that requires itself. Three numbers are held: the modules inside cycles, the requires between
  them, and the size of the largest cycle. The number of cycles is not held: cutting one large cycle into
  several small ones is progress, and raises it.
- `hardIoKinds`, per module: how many of the hard I/O built-ins (`fs`, `child_process`, `os`, `http`,
  `https`, `net`, `vm`, `zlib`, `async_hooks`) the module's transitive requires reach. 0 means the module
  computes only. A module that starts reaching one more fails, and the message prints the require path to
  it. `path`, `util`, `crypto` and `url` do not count: they compute.
- `closureSize` for `scripts/host/app-spec.js` and `engine/contract/spec-lint.js`: how many modules each
  pulls in. They validate and lint an App Spec, so the less they carry, the easier they are to run
  elsewhere.

`architecture-ratchets.test.js` also fails on a `require` whose argument is not a literal (it hides an edge
from every rule here) outside the two files that load a module chosen at run time on purpose.

### ambient-use

Library modules under `scripts/lib/` that use ambient Node authority directly: `node:async_hooks`,
`process.*`, or `node:fs`. One entry per module and kind. A module that starts using one fails.

### size-budget

Production files (`scripts/**`, `engine/**`, `hooks/**`) over 600 lines, with their line counts. A file on
the list may grow 25 lines past its baseline: a focused fix in a large file often brings a guard and the
comment that explains it, and the allowance cannot accumulate because the baseline only moves down. A
file that was not over 600 lines and now is fails.

### entry-scripts

Lines in each `scripts/*.js` entry script. No tolerance. An entry script should parse its flags, call
one library function and print the result; logic belongs in `scripts/lib/`. A new entry script up to 100
lines is recorded by `--lower`; a longer one fails.

### skill-coupling

For each Markdown file under `skills/`, `references/` and `agents/`: how many distinct `scripts/*.js`
entry scripts it names (`scripts/build-model-app.js`, or `build-model-app.js` on its own; a library path
such as `host/verify-spec.js` does not count). Every name is a contract between prose and a command line.
A new document that names an entry script fails.

### leaf-aliases

A module that moved into the engine can leave a **leaf alias** at its old path: a `scripts/lib` module that is
only `'use strict';`, a comment saying why the path remains, and `module.exports = require('<path into engine/>');`.
A module that moved from `scripts/lib` to a composition module under `scripts/host/` (not an adapter under
`scripts/host/node/`) leaves the same kind of alias.
The baseline records each alias (`aliases`), and, for every first-party module that is not a test (this
plugin, PCF, and the evaluation code of both) which requires it, each exported member it uses (`uses`:
`<old path> <- <importer> :: <member>`; `*` when it takes the whole object, e.g. passes it on or spreads it).
No tolerance, and `--lower` records nothing new. It fails when:

- an alias gains an importer or a member: require the engine module by its engine path instead;
- an alias holds anything but the re-export, or has no comment (`impure`);
- a new alias appears: only a move leaves one, and that change records it;
- an alias has no importer left: delete it, unless the top-level `keep` of the baseline names it with the
  reason the path is still needed (a PCF byte-copy pair, a script path a skill tells the maker to run). A
  `keep` entry that is no longer needed is removed by `--lower`.

A host wrapper left at the old path of a moved module (it adds what only Node has, such as a URL parser or
zlib) is not an alias. The top-level `wrappers` of the baseline names each one with its reason, and its
uses are recorded and held the same way. `architecture-leaf-aliases.test.js` breaks each rule once.

### engine-crossings

What an engine operation (`engine/operations/*.js`) still asks of something outside the engine: each call it makes
on a port (`<capability>.<method>(…)`), counted once per place it is written, and each member of the `legacy` port it
declares (`legacy.<member>`, from the operation's `legacy: [...]` list; the engine hands an operation only the legacy
members it declares, frozen, so the list is all it can reach). Keys are `<operation file> <crossing>`.
The count is exact because the rule is an allow-list: an operation is the literal `module.exports = { … }` with plain
property names and one method `async run({ input, ports, … }) {` whose parameter is a single pattern of plain view
names (`CONTEXT_VIEWS` in `engine/bindings.js`; no rename, nesting, rest, or default other than a literal), and
`ports` appears elsewhere only as the direct call `ports.<capability>.<method>(…)`. Every other reference to `ports`
or to the context fails as a `form` that no baseline entry can record: renamed, passed on, returned, assigned, spread,
read as a member, called optionally, through `.call`/`.bind` or with `new`, and `arguments`, `this`, `eval`,
`with`, `Reflect`, `Function`, `.caller`/`.callee` or a second `module.exports`/`exports` anywhere in the file.

No tolerance, and the list only shrinks: `--lower` removes a crossing that is gone and never records a new one.
Every recorded crossing needs a reason in the baseline's `why`, saying why it still crosses and what would end it; a
crossing without one fails, and so does a new crossing. The authoring operations (`spec.validate`, `spec.lint`,
`spec.render`) run in the engine, and keep two narrow local-only seams: lint's check of the page and web resource
source files in a given app folder (`files.appSourceFileErrors`), and the design document's read of an environment's
app access (`environment.readAppAccess`). Each applies only when its input is given (`appDir`, `envUrl`), as a
conditional capability: a host that does not bind it answers such a request `CAPABILITY_UNAVAILABLE`, and runs the rest
of the operation in the engine. Each is also a profile cell (`spec.lint.appDir`, `spec.render.envUrl`, in
`OPERATION_VARIANTS`): `hosting` sets both `off`, so a hosted engine refuses them `NOT_ENABLED_IN_PROFILE` before any
port or per-call hook is read, even when its host supplies `files` or `environment` for other operations. What else
they need is declared too: the engine services (`services`, `conditionalServices`: the validator's URL parser and the
running plugin's version), refused by name as `SERVICE_UNAVAILABLE` at admission when the host did not give one, and
the views run() is handed (`uses`, `tokens`), so a run gets a frozen context of exactly those, and only a run whose
tokens go to a port its input needs reads the token source, the identity or the redactor.
A native operation (`native: true`, today `app.read` and `app.teardown.plan`) is handed no port at all: it declares the views it may call
(`views: [...]`, each one of the catalogue in `engine/contract/native-views.js`, checked by the registry at load), and
the engine hands it frozen groups holding only those members. Its crossings are its declared views, in the baseline's
own `declared` group (`<operation file> <view>`, counted once however often it is called), and not counted again among
the `crossings`. A call to a view its `views` do not declare, and a declared view no call names, each fail as a `form`
no baseline entry can record; a new declared view is a hand edit with its reason, and one that goes is removed by
`--lower`, its reason with it.
`architecture-checker.test.js` plants a new crossing, one shape per rejected form and each way a native operation's views can drift, and checks that each fails, and
checks that every registered operation passes.

### read-closure

The modules outside `engine/` that `readModelApp` (app.read, `engine/read/model-app.js`, which `scripts/download-model-app.js`
calls) still runs: none, and the baseline is empty. It is
measured, not read from requires: the static closure of the read is far wider than what a read executes.
`scripts/tests/helpers/read-closure-driver.js` runs the read over every download trace scenario, a cold read with an
ambiguous page, the lifecycle download, a page with bindings and a theme, and a column under field security, with
`read-closure.js` hooked into the module loader. A module counts when the read calls one of its exported functions, or
first loads it, while the read (not the SDK or a reader it was handed) is on the stack. A leaf alias is not counted;
a host wrapper is. A frozen exported member cannot be wrapped, so a call to one is not seen. `readModelApp` is measured
by wrapping it in the exports of its own module. `constants` lists the modules whose top-level destructuring require in
`download-model-app.js` takes a value that is not a function (a table, a regular expression, a number), which a call
measurement cannot see; the read's own modules are in `engine/`, which requires nothing outside it.

Both lists only shrink, and with their own command, because the measurement runs the driver in a separate process:

```bash
cd plugins/model-apps
node scripts/tests/helpers/read-closure-baseline.js --lower
```

`read-closure.test.js` fails when the read starts to run a module the baseline does not list (use the engine module,
or move this one there), and when one it lists is no longer run (lower it). The list covers what the driver reaches:
a path no scenario takes is not measured, so add a scenario when a read path is added.

### op-closure (one per operation)

The same measurement for the other operations the engine is to own: `app.plan`, `app.build`, `app.verify`,
`app.teardown.plan`, `app.teardown`, `app.teardown.engine`, `data.plan` and `data.add`, each with its own
`architecture-baselines/<op>-closure.json`. The recorder is `scripts/tests/helpers/op-closure.js` (`read-closure.js`
is now a thin wrapper over it, with the read's result unchanged). An operation counts from the call that starts it:
`buildModelApp` (a dry run is app.plan, an apply app.build, and a run whose phases are the data stage's and include
sample-data is data.plan or data.add),
`verifySpec` and `verifyDeployment`, `teardownModelApp` with `--apply`, the engine's `app.plan` and `app.verify` routes, and
the registered `app.teardown.plan`, which the driver dispatches natively (`createEngine(...).run` over the Node host's ports)
inside a scope, and `runEntry` handed a socket with `--apply`: the teardown's apply on the engine route, the route the
command line runs (`main()` hands it the process socket), measured as `app.teardown.engine` beside the older route's
`app.teardown`, which stays until that route is deleted. `scripts/tests/helpers/op-closure-driver.js` drives each over the fake lifecycle org: a dry run, a
lifecycle build, rebuild and edit, the data stage planned and applied, the engine routes, the harness verify, and a
teardown planned and applied, then last the same apply on the engine route over a fresh org of its own (its build counts
as `app.build`). It runs in a temp folder of its own, so whether an operation makes the shared scratch
folder (and, on Windows, its access list) does not depend on what else is running.

The innermost operation owns a call. Verification that a build runs inline counts as `app.verify`, and the build's
sample-data phase as `data.add`, not `app.build`; the driver output's `nests` counts those inner runs. What an operation
is handed (deps, the SDK a factory made, a reader its caller made) is counted apart, as `injected`; a reader
`readerFor` made is the operation's own code. The ports a driver hands a native run (`hook.hand`: the records reader, the
http port, a copy of the vendored SDK core) are handed too, so the work behind them is the host's, not the operation's.
Making a Node port is the host's work as well, and only that is excused: the recorder's `portMakers` name its makers by
export (`nodePorts`, each `scripts/host/node/ports/<key>.js` `<key>Port`, `createNodeClock` and `createNodeUrl`) and, for
each, the adapter constructors it wraps (`filesPort` → `createNodeStateFiles`, `locksPort` → `createNodeStateLocks` and
`createRefusedStateLocks`, `languagesPort` → `createNodeLanguages`, `scratchPort` → `createNodeScratch`, `clockPort` →
`createNodeClock`, `urlPort` → `createNodeUrl`; the rest wrap none). A maker's call, and a call to one of those
constructors made by the maker's own module before the maker returns, are recorded apart, as `made` (as `madeInjected`
when the maker itself runs inside a host factory's call, so its modules stay out of the operation's constants scan).
Everything else still counts: another export (`leaseHelpersNow`, `loadLeaseHelpers`), a module it loads (the store
`managedBindingsPort` answers, the helpers `receiptsPort` keeps), an accessor or callback its caller handed it (even one
that calls a listed constructor), and anything the maker queued that runs after it returned. What it returns is not
treated as handed, so a call the operation makes on a made port that crosses an export counts however the port's
members are defined. A composition that builds the ports inside an operation is still counted.
`architecture-engine-layers.test.js` makes each listed maker in a fresh process, on every branch of its options, and
fails unless it is pure: no file, environment, clock, timer, random, os or child-process work (spied on the objects that
own those APIs, prototypes included), a module load only where the case names the module, no such work at the top level
of a module it loads, and every listed constructor run by one of its cases. It also fails unless each maker answers a
frozen port of its own functions, and unless the list matches the files of `scripts/host/node/ports/`. The recorder
fixture (`scripts/tests/fixtures/op-closure-recorder/`) pins each case that must still count.
`data.add` is measured through `--stage data` (an apply refuses the
sample-data phase alone), so it includes the solution and data-model phases.

The recorder wraps each underlying function once, so a re-export is the same object as its source and a call to it
counts for the module that defines it (a `scripts/lib/` shim that only re-exports engine code is not on any list). A
function handed to an operation is wrapped in a Proxy of its own and is not identical to the original.

The call measurement has three blind spots:

- **Non-function exports.** A module used only for a table, regex or number is never called. `constants` covers it
  with a static scan of the entry files and of every executed module for top-level destructured
  `const { … } = require('./…')` values that are not functions. Other spellings are not seen.
- **Top-level initialisation.** A module's top-level code runs when it is first loaded, which may be before or outside
  any operation. A first load during an operation counts as `executed`; what that code does is not counted for the
  operation. A `require` of a module that is already loaded is not seen at all, so a new require whose functions the
  operation never calls moves no baseline. The import-graph ratchet catches such an edge only if it adds a cycle, a new
  kind of hard I/O to a module's closure, or a module to the closure of `scripts/host/app-spec.js` or
  `engine/contract/spec-lint.js` (the two closure sizes it holds).
- **Frozen members.** A Proxy must return a non-writable, non-configurable property unchanged, so its calls are not
  seen. The recorder lists such members as `blind`. A blind member outside `engine/` marks every measurement
  incomplete.

```bash
cd plugins/model-apps
node scripts/tests/helpers/op-closure-baseline.js --lower      # lowers every operation's baseline in one drive
```

`op-closure.test.js` fails, per operation, on a module the baseline does not list and on one it lists that no longer
runs. It also checks the drive against `OPERATIONS[op].steps`. Each required step must have run as that operation,
entered and completed its entries the required number of times, and had none fail. Otherwise a step that stopped
reaching the code, or reached a neighbour's (a dry run where the apply was meant), would look like a shrink.
`--lower` refuses, writing nothing, when the drive has such a problem or the measurement is incomplete. `OP_CLOSURE_COVERAGE=1 node scripts/tests/helpers/op-closure-driver.js` adds V8 line
coverage per operation, and `node scripts/tests/helpers/op-closure-wide.js <out.json>` runs the feature tests under the
recorder to show what the driver does not reach. Both are for analysis and are not run by any test.

## The engine file rule

`architecture-engine-layers.test.js` checks files under `engine/` (not `engine/tests/`). It passes when
the folder is absent or empty. Inside it:

- No Node built-in, no package, and nothing outside `engine/` except `scripts/vendor/cds-maker-sdk.v2.core.cjs`.
- No `process`, `AsyncLocalStorage`, `Date.now()`, `performance.now()`, `Math.random()`, argument-less
  `new Date()`, or `require` with a computed argument.
- No global that a bare V8 host lacks: `Buffer`, `new URL`, timers, `TextEncoder`/`TextDecoder`, `fetch`,
  `globalThis`, `__dirname`, `__filename`.
- No code built from text (`eval`, `new Function`, `import()`). One file is exempt and says why in the
  checker: the module that evaluates the compiler script the host supplies.
- No module-level state: no top-level `let` or `var`, and no top-level collection that starts empty
  (`const cache = new Map()`). A table written with its members is a constant and is allowed.
- The vendored SDK is taken only by the layers that run an operation: `contract`, `codec`, `support`,
  `ports` and `profiles` are pure and never require it (`vendored-sdk`).

Which folder may require which is not this check's: it has one owner, the folder graph below. The fixture
tests in the same file break each rule once and check that it is reported; their folder requires (a feature
reaching up to `operations`, `support` reaching sideways, `ports` requiring `pages`) are checked
through the folder graph, and the file rule is shown to report none of them.

## The engine folder graph

`architecture-engine-graph.test.js` checks the layout the engine is moving to over the whole require graph
of `engine/**` (not `engine/tests/`), where the file rule above looks at one file at a time. The rules
live in `ENGINE_GRAPH_RULES` in the helper, each with the reason it exists.

- **Tiers.** `operations` → the operation families (`build`, `verify`, `read`, `teardown`, `data`) →
  `features` → `managed` → `state` | `gates` → `transport` → `context` → `contract` | `codec` | `support` | `ports`.
  A module requires its own folder or a lower tier. A require to a higher tier is `upward`. A require
  between two folders of one tier (two families, `state` and `gates`, two of the lowest folders) is
  `lateral`: it fails unless that exact require is listed in `ENGINE_SAME_TIER_ALLOWED` with a `why`
  (an entry without one throws). `managed` is the layer every artifact kind builds on (the create lane, the
  managed bindings, the published-layer readers), so it sits below the kinds; `state` holds the record families
  (a pure codec plus records-port calls), below `managed` and beside the gates.
  Each artifact kind under `features/` is a unit of its own, ordered by `FEATURE_KINDS` (`charts`, `security`,
  `solution`, `tables`, `views`, `ai`, `pages`, `forms`, `app`, `dashboards`, `commands`, `process-flows`,
  `configuration`): a kind may require the kinds before it, never one after it, and a module directly in
  `features/` requires no kind. The order was read off the requires the writer's modules make between kinds, so
  moving them adds no lateral require. `features/managed` is last only until the managed layer moves to
  `engine/managed/`; the two `ENGINE_SAME_TIER_ALLOWED` entries are published-layer readers that go with it.
  In the lowest tier `support` is the leaf: `contract`,
  `codec` and `ports` may require it, and it requires only itself; any other require between two of the
  lowest folders is `lateral`. So `ports` (each port's contract and the checkers that judge what a host
  hands the engine) requires only its own modules and `support`: a port checker that reached a contract or
  a codec module would judge a host by what the engine means rather than by the port.
- **Side folders** state what they may require and who may require them: `pages` requires `support`, and
  features, families and operations may require it; `compat` requires only `context` (the request scope) and
  `contract` (the typed-outcome mark), `profiles` requires nothing, and only the engine root requires either.
  Anything else is `forbidden`, as is a production module that requires `engine/tests`.
- **Root files** are the facade: `index.js` may require everything; `render-catalog.js` (staged: only a test runs
  it yet) requires only `index.js`; `policy.js` and `redaction.js` only `errors.js`; `services.js` (the engine services and their refusal)
  `errors.js`, `contract` and `ports`; `bindings.js` (what an admitted operation is handed) `policy.js` and `services.js`;
  `errors.js`, `input-shape.js` and `tokens.js` nothing. No folder requires a root file (that is `upward`).
- **Reach.** A module that gets, through a chain, to a folder its own folder could not get to through
  allowed requires is reported as `reaches`, with the chain, for every module the bad edge spreads to. A
  recorded edge therefore cannot quietly gain importers.
- **Cycles.** Every require between two modules of one require cycle is one `cycles` entry, keyed importer →
  imported, so a new require between modules already in the cycle fails like a new cycle does.
- **Unruled.** A folder or root file with no rule fails, so nothing new arrives unchecked. A require into one is
  `forbidden` where it is written; that is how a folder holding only data (a `.json` file, which the
  JavaScript inventory does not list) is caught.

It is a ratchet with no tolerance: `architecture-baselines/engine-graph.json` holds the violations that
existed when the check arrived (the eight requires of one cycle of five `contract` modules), they may only go,
and `--lower` never records a new one. The bundler is not this check: it supports CommonJS cycles on purpose.

The folder graph, the import graph, the leaf-alias ratchet and the host-adapter rule below read literal loads only:
`require('…')` and `module.require('…')`. A computed loader is not theirs to catch: the engine file rule reports a
computed `require` (or `module.require`) in any engine file outside `engine/tests`, and the strict bundler refuses
every loader form but a literal `require` in the modules the bundled entry reaches. Code outside `engine/` has no
check for a computed loader.

### Who may use the Node host adapters

`scripts/host/node/` holds simple Node implementations of the engine's ports: `http`, `clock`, `entropy`, `cancel`
and `url`. They are the outermost ring. Only the code that composes a host chooses them: files under
`scripts/host/`, the entry scripts directly under `scripts/`, and tests under `scripts/tests/`. Nothing under
`engine/` (its tests included), `scripts/lib/` or `hooks/` may require them; such code takes its ports from its
caller. The same test file checks this rule on the plugin and on a fixture that breaks it in each place.
While the fold is in progress (see "Folding the writer into the engine" below) one require is allowed outside the ring:
a `scripts/lib/` module whose logic moved to `engine/` may stay at its path as a thin binding that requires
`scripts/host/node/ports.js`, the shared factory of Node ports, or one of its key modules
`scripts/host/node/ports/<key>.js` (one file directly in that folder), and nothing else from the ring
(`mayBindNodePorts`), and only when a unit recorded it as a split (its source, its moved place or one of its products;
see below): any other library file requiring the factory or a key module is reported, folding or not. Hooks, the engine and other adapters are still reported. Code outside the ring that requires
such a binding directly is not, because the binding exists so its callers keep the API they had; a route that reaches
the factory through a binding from inside the ring (an engine test requiring a test helper that requires the binding)
is still followed and reported. The strict run (`MODEL_APPS_FOLD_STRICT=1`) allows no binding at all.
The command line's own host, `scripts/host/engine-node-core.js` (and `scripts/host/engine-node-host.js`, which adds the
one-process dispatcher's default ports), is such a composition: it gives the engine `url` once, as an engine service
(`createEngine(ports, { services: { url, facts } })`), which the App Spec contract's URL rules use. Where conformant
parsers disagree (a host with an ACE `xn--` label that does not decode: some refuse the URL, some keep it), the
contract does not take the parser's answer and refuses the URL on every host (`engine/contract/punycode-label.js`);
`engine/tests/contract-url-verdicts.test.js` holds every answer the facts corpus licenses to one recorded verdict. Whether a label
that decodes is valid IDNA the engine does not decide (it would need the parser's Unicode tables): such an input is a
licensed disagreement marked `verdict: 'host'` and left out of the verdict corpus, so for local runs the verdict is
Node's, as before; a host with another parser must reproduce the facts corpus, or the engine must bring its own parser,
before any operation that judges URLs is routed to it. Neither module has a
path under `scripts/lib/`: both were made here, so there is no older path to keep working. A composition module that does move
here from `scripts/lib/` may leave a leaf alias at its old path (recorded like the engine's aliases above). Such an alias is part of the ring, so a caller outside it that requires the
old path is reported there, and an alias that gains code of its own is reported at its own require.
`scripts/tests/host-node-conformance.test.js` holds the adapters to the engine's port conformance cases.
Two more adapters there each serve the command line in one place, and no build: `storage` (made by `scripts/host/node-command-run.js` for the download's read and the teardown preview; the SDK's workspace storage in temporary folders that
are made strictly and recorded, a session ended through the SDK's own drain, and a text budget that is never below
what is on the disk; `scripts/tests/host-node-storage.test.js`) and `sources` (the download reads the earlier `app-spec.json` of its output folder through it; an immutable capture of an app's source folder, read with
each entry's identity checked from the granted folder down; `scripts/tests/host-node-sources.test.js` runs the
sources conformance cases on a real folder and the cases they cannot reach: links, junctions, hard links, short and
wrongly cased names, entries swapped between their listing and their read, and a process swapping a folder in a loop).
Its header states what it does not show: confinement beneath the granted folder on any platform (Linux opens through
each folder's descriptor, elsewhere each open is checked from the root down), so its hosting profile is refused everywhere.
A third, `records`, is used for reads only (a teardown reads the page-ownership receipts through `records-reader.js`); no caller takes a lease or writes through it: the records of one workspace folder in today's files, through
today's lock and write helpers (`scripts/host/node/records.js`; its logical names are spelled as file names without aliases
by `scripts/host/node/records-names.js`). Its folder is anchored by (device, inode), compared before and after every call; it holds
no handle on the folder, so a folder deleted and made again under a reused inode is not detected (stated in the headers of
`records.js` and `records-reader.js`). It gives the record, snapshot, app and pages families, and the records today's
writers write without a lock of their own (`scripts/host/node/records-unguarded.js`): the distrust markers, the
page-ownership records, the published-pages record and `last-applied.json`. A page record is written only under the live
app or pages lease its row names, lent by the same records instance, as today's callers write it inside those leases; the
baseline under none, as a download writes it. It does not give compare-and-swap or hosting. `scripts/tests/host-node-records.test.js` runs the records conformance cases on a real
folder and the name map, case, long-path and read-only cases. `scripts/tests/host-node-records-parity.test.js` compares each
write with today's module in two folders, step by step, the locks held and the folder after. It also runs the two modules
on one folder at once, in this process and from another, and kills a write after each of its steps.
`scripts/tests/host-node-records-families.test.js` does the same, without the kills or a second process, for the record
kinds written whole under their own lease;
`scripts/tests/host-node-records-teardown.test.js` for a teardown's release when another teardown is live or the
teardown failed (its id dropped, the snapshot tombstoned again, its generation rotated);
`scripts/tests/host-node-records-quarantine.test.js` for the configuration quarantine (`scripts/host/node/records-install.js`
installs an exclusively created record under its name); and `scripts/tests/host-node-records-pages.test.js` for the page
records under today's build and pages leases, and for those leases alone, whose lock files the adapter takes as today does.
The in-memory host and this adapter run one records conformance suite, the page kinds included.
`scripts/tests/host-node-compose.test.js` composes every adapter here as the engine composes a host: each passes its
checker, the ports with no Node adapter yet (the SDK, the compiler, the authority, staging, the grant and the sinks) and
each operation's unmet needs are named and may only shrink, the default unguarded grant (every page action the namespace
names) is pinned — the needs name record families, not grant actions, so a switched writer shows the grant it uses — and
no view, nor anything one of its methods answers or lends, is a raw Node object.

**Nothing is switched.** No caller in `scripts/` or `hooks/` composes `storage`, `sources` or `records` today; the command
line keeps today's modules. A caller moves to an adapter only in a change of its own that shows, for that caller: its
recorded runs unchanged (the script-output recordings and lifecycle trails it drives), the parity, mixed-writer and
killed-write tests of every record family it writes passing on Windows, Linux and macOS, a released build of today's
module and the adapter writing the same folder at once, and the adapter's lacks for that caller's records closed or
shown not to matter to it. Where today's module decides for its caller and the port only answers, the caller decides
itself before it moves: a page-ownership record of that identity with other contents is `conflict` (today keeps a
teardown record and refuses a creation receipt), a retirement removes the name without reading it first, and a staged
second name of a quarantine file is refused as unsafe where today removes it.

`scripts/host/node-transport.js` is the one composition of the `http` adapter for the command line's Dataverse
requests: `nodeTransport(envUrl)` returns `{ request }`, the adapter under `engine/transport/legacy-request.js`,
which an entry script hands to `createAzHttpClient` or `dataverseRequest` in one line. That is how `scripts/lib`
gets the socket without requiring the adapter. `scripts/tests/transport-wire-parity.test.js` holds what it puts on
the wire against the older helper (`makeRequest` in `scripts/host/dataverse-auth.js`), byte for byte, with the two
listed differences in a body's framing (a body is always length-framed; a caller's `Content-Length` is written after its
other headers), and what it reads from an answer, which is what the older helper read: an answer's first 1000 header
lines (Node's request client dropped those past the 1000th, so a late `ETag` or `Retry-After` is still not seen), merged
into the object Node itself makes of them (a `__proto__` line is dropped, as Node drops it). The port's outcome still
carries every line; only the command line's composition reads the older view. Its limits on an answer are the widest Node's parser reads (any
three-digit status), so the command line reads and retries every answer as it did; a hosting host keeps the narrower
hosted limits of `engine/ports/http.js`. So are its limits on a request (`requestLimits`): any number of header lines
and a URL of any length, as Node's request client sends them, where a hosting host keeps the hosted ones. Likewise a reply that repeats a singleton header (ETag, OData-EntityId,
Retry-After, Content-Type) with values that differ is read as the older helper read it (the first, or the OData-EntityIds
joined), where a hosting host reads it as an answer it cannot read. Its timing is the older helper's as well, because
the adapter runs as Node's request client (`asNodeRequestClient`): a body goes to Node in one write, so an upload that
outlasts the idle limit times out and a final answer that arrives before the body is out leaves Node to finish it; the
idle limit is handed to Node as given; and a protocol switch (a `101` with `Upgrade`), or an end Node reports by `close`
alone, leaves the request waiting as it did. The port settles such a request and gives back its bytes and its cancel
subscription first, and the composition keeps the caller waiting outside the port, so the next request on the same
transport goes out. `scripts/tests/transport-retry-matrix.test.js` holds each write's sends and ending against the older
helper in all three retry loops, idle failures included. Every request sent through one composition shares one deadline,
one no clock reaches (it arms no timer, so it ends nothing the older helper did not), and one cancellation.

The run's own transport (`engine/transport/run-transport.js`), as `app.read` composes it, is held against this composition
in `scripts/tests/run-transport-node-parity.test.js`: the same answers from a loopback socket, sent through both, give the
same answers, waits, sends and token failure, except for a named list of differences, each pinned on both sides — the run's
one throttle budget, its HTTP date reader, a repeated singleton header and more header lines than the hosted answer limits
allow (each read as an answer it cannot read), the invocation's `maxResponseBytes`, a reset read not sent again (the port is
given no host words for the failure), the port's fixed words for a local failure (no address or host name, so two failures of
one code read alike), and a file's bytes as a `Uint8Array`. These are the differences of a hosting composition. The download
command line sends through the run's transport (see "The command line's download" below) and hands it the reading of its
own socket (`reading` of `createRunTransport`: `NODE_SOCKET_READING` in `scripts/host/node-transport.js`, or
`requestReading` in `scripts/host/request-http.js` over a caller's transport) — Node's failure words, so a reset or a timed-out
read is sent again with the same backoff; `Date.parse`; the local answer limits and header reading; Buffers; and the
transport's own `sleep`, ended by the session's close. The older client's want of a throttle budget (each wait capped at 60 s,
silently) is not the reading's: it is the download session's gated setting, `throttleBudget` off for `app.read` on the local
profile (`SESSION_SETTINGS` in `engine/transport/read-policy.js`, the one table of how each operation's sessions retry and
wait; a hosted `app.read` keeps the run's budget). With them the command line has
none of these differences: the parity test holds the local composition to the older helper with no exception, and
`scripts/tests/download-retry-parity.test.js` holds the download itself to the older read for a reset once and every time, a
429 with `Retry-After` in seconds and as a date, a 503 once, and a timeout once and every time. Every resend still passes the
session's hand-off check (`engine/tests/run-transport-reading.test.js`). A reading is the local profile's only: a hosted
invocation that brings one is refused (`engine/native-views.js`).

The places that still send on the older helper are the **builtin-socket** ratchet
(`architecture-baselines/builtin-socket.json`): each `<file> -> <name>` site in `scripts/` or `hooks/` that calls
`makeRequest`, or calls `dataverseRequest` (or a reader that defaults to it) without handing it a socket, with a
`why` for each. No tolerance, and `--lower` records nothing new; a site without a `why`, or a `why` with no site,
fails. `scripts/tests/transport-entry-socket.test.js` holds that every entry script a recorded run drives (the
script-output recordings and the lifecycle trails) composes the Node socket itself, and runs each one's recorded cases
under a dispatch spy (`scripts/tests/helpers/socket-spy-preload.js`) that names the socket every request leaves on,
so a run's own Dataverse requests go out on one socket. `dataverse-request.js` sends its one request on the older
helper when the adapter would frame it differently (a `GET` or `DELETE` with a body) or does not take its method (the
user's, when it is not upper-case letters only), so the request is sent, or refused, as before. Two listed sites still use the older helper inside such a process: the completion event's
identity read (`lib/telemetry/skill-completed.js`, one read after the operation, PCF ships it byte for byte), and
the Power Apps API client (`host/power-apps-service-client.js`, a different host). Both helpers use Node's global
agent, so they share its connections. `check-auth.js`, which PCF also ships byte for byte, stays whole on the
older helper.

#### Adding a Node port key

This is the one description of how a port key is added; `scripts/host/node/ports.js` and `AGENTS.md` point here.
Each key of the Node ports is one module, `scripts/host/node/ports/<key>.js`, and `ports.js` only composes them. The
split is structural, not just lazy: the import-graph measure counts a `require` inside a function too, so an adapter
named in `ports.js` itself would be charged to every importer of the factory. A binding that needs one port requires
that key's module alone; a caller that wants the whole set calls `nodePorts()`, which makes each key the first time
it is read and keeps it for that set. To add a key:

1. Write `scripts/host/node/ports/<key>.js` exporting exactly one function, `<key>Port(options)`, that answers a
   frozen port object. It takes its options under the names `nodePorts` takes them, and its header says which reads
   it makes when called rather than when made.
2. If every importer of `ports.js` may reach what the key reaches, add one line to `KEYS` in `ports.js`:
   `<key>: (options) => require('./ports/<key>.js').<key>Port(options)`. A key present only when the caller hands in
   what it needs goes in `GIVEN` instead (made in the `nodePorts` call, so an unusable option is refused there). A key
   whose adapter would grow the factory's closure (`scratch` reaches `child_process`) is not composed: its bindings
   require the key module.
3. Record the key module as a split product in the unit's `scripts/tests/fold-moves/<unit>.json`, under `"splits"`:
   of `scripts/host/node/ports.js` when it is composed, of the binding that requires it otherwise. A product shares
   its source's budget in the relaxed sets (`measureFoldSets`); an unrecorded file that brings a built-in is reported.

Nothing else of `scripts/host/node/` goes into `ports.js`: `architecture-engine-layers.test.js` fails when the factory
requires anything but `./ports/<key>.js`, when a composed key has no module, or when a key module has another shape.
A merge that brings a key in the old shape (an adapter called in `ports.js` itself) fails there; convert it with the
three steps above.

## Folding the writer into the engine

While the writer's library modules move into `engine/`, several units of work change the tree at once, each in a
branch of its own. Two things keep their merges free of conflicts.

**The fold switch** (`scripts/tests/helpers/fold-switch.js`, `FOLD_IN_PROGRESS`). While it is on, a ratchet that got
better than its baseline passes without `--lower`, and one that got worse still fails; a module moved by the move tool
keeps its numbers, because the recorded moves (`scripts/tests/fold-moves/<unit>.json`) are applied to every baseline
key. "Better" is measured on sets, not counts, where a count could hide a swap: the Node built-ins each product file (the
entry scripts under `scripts/`, `scripts/host/`, `scripts/lib/`, `engine/` without its tests, and `hooks/`) requires
and reaches, its ambient reads, and the requires inside cycles must each be a subset of what the
last integration recorded (`scripts/tests/fold-moves/baseline/sets.json`), so one finding removed never pays for a
different one added, and a new product file may bring none (a new Node adapter under
`scripts/host/node/` included: record it as a product of the split it serves). A module split in two records its products
(`{ "splits": { "<source>": ["<product>", …] } }` in the unit's record); only those products share the source's budget,
here and in the one-route ratchet. The drift tests of the generated files (`current-structure.md`, `test-map.md`,
`engine/operations/index.js`, `engine/contract/request-operations.js`, the operation rows of `engine/profiles/*.json`)
are skipped, and so is the check that every state location in the structure document is still owned by the module it
names (a moved owner is renamed there at integration); the writers pin lists its writers through the moves, and while
relaxed a writer that is gone is not reported (it is at integration). The route oracle's recordings are compared with
only the module path of each stack-derived frame (`by`, `from`, `createdBy`, and `at` before its `#symbol`) renamed
through the moves; the symbol, every frame and every other byte are compared exactly. Today's non-off hosting cells are
pinned in `helpers/operations-catalog.js` (`HOSTING_NOT_OFF`), so a skipped drift test cannot hide one turned off.
The header of the file lists every relaxation and why. A unit therefore never edits a baseline, a generated file, a
recording or another unit's moves record. `MODEL_APPS_FOLD_STRICT=1` turns every relaxation off for one run, the route
oracle runner and the Node-factory allowance included; the integrator runs the suite that way after each merge. The
last unit of the fold turns the switch off and deletes it, its uses and `scripts/tests/fold-moves/` in one change
(`fold-ship-gate.test.js` fails while only one of the two is done).

**One file per operation.** Each operation is declared in its own file under `engine/operations/`; the operation
index, the request operation lists and the profiles' operation rows are generated from those files at integration,
so two units adding operations touch different files.

**The move tool** (`scripts/tests/helpers/move-module.js`, run from `plugins/model-apps`; its header has every option):

```bash
# Would these modules satisfy the engine file rule and the tier rule at their planned places? (exit 1 on a finding)
node scripts/tests/helpers/move-module.js --check scripts/lib/x.js=engine/support/x.js scripts/lib/y.js=engine/state/y.js
# Move a batch, rewriting every reference; --dry-run prints the plan. A batch is refused whole when a module fails
# the rules or product code keeps a reference the tool cannot rewrite.
node scripts/tests/helpers/move-module.js --unit U05 scripts/lib/x.js engine/support/x.js [--dry-run]
# A module pcf copies moves only with --pcf, which moves the copy, rewrites pcf's own requires and updates COPY_SETS.
node scripts/tests/helpers/move-module.js --unit U05 --pcf scripts/lib/z.js engine/contract/z.js
# After merging another unit's moves: rewrite what still names their old paths.
node scripts/tests/helpers/move-module.js --repoint
# The integrator, on each unit's move commit: is it a pure move? Replays the commit's recorded batch with this tool in a
# temporary worktree at its parent and compares trees; each difference is printed as a hand edit and exits 1.
node scripts/tests/helpers/move-module.js --verify-move <commit> [--allow <file listing accepted paths>]
# The integrator only, after each merge: repoint, regenerate, fold the moves into the baselines; then the strict suite.
node scripts/tests/helpers/move-module.js --integrate
MODEL_APPS_FOLD_STRICT=1 node scripts/run-tests.js
```

The tool never rewrites a baseline, a generated document, a recording or a vendored bundle. In code it rewrites a
string only from a base it can prove for that file, only when the string names a file moved in this batch, and only
when the rewritten target exists after the move: a relative require (or `require.resolve`, `import`), resolved from
the file's own folder; a `path.join`/`resolve` from `__dirname`; a join on a constant the tool resolved
(`const SCRIPTS = path.join(__dirname, '..')`); a require stand-in keyed by the spec a product file writes
(`id === './lib/x.js'`, rewritten only when every product file writing that spec writes it for one change); and a
plugin-relative path anywhere. It never guesses among several bases, and a string that merely contains `/` is not a
path: a bare `'lib/x.js'` in a table or a label, a relative string outside a require, or a join on a constant it could
not resolve is listed with file and line for a hand edit, not rewritten. In Markdown a short form (`lib/x.js`) is
rewritten too. A string passed to `requireDowngrade` names a file of an older release and is never touched. What it
lists in product code refuses the move (`--force` goes on); elsewhere it does not. A test file (`*.test.js`) cannot
be moved to a name the runner would not collect. A batch is atomic, its pcf step included: any refusal or failure leaves both plugins as they were. A move
removes the folder it empties. `--verify-move` replays with the tool version it runs, so a commit made with an older
version of the tool shows what the versions do differently as hand edits; that is intended: the integrator reads them,
and accepts them with `--allow` (one path per line) only after reading. The moves record and `fold-moves/baseline/`
may differ from the replay only as the tool writes them; `--allow` never accepts a path there. While the fold is on, a module split into port-taking logic may stay at
its library path as a binding over `scripts/host/node/ports.js` or one of its key modules (see "Who may use the Node
host adapters" and, for a new key, "Adding a Node port key").

## Proving a module runs without Node

`scripts/tests/helpers/bare-context.js` loads a set of CommonJS files into a `vm` context with no Node
globals and returns the entry's exports. A require of anything outside the set throws. Its header lists
the caveats (values come from another realm; it is a portability probe, not a sandbox).

## The engine as one script, and the two strict checks

`scripts/host/bundle-engine.js` turns `engine/` into one classic script for a host with no module system:
`node scripts/host/bundle-engine.js --out <file> [--entry index.js]` (or `bundleEngine({ root, entry })` →
`{ code, sha256, modules }`). Its completion value is the entry's exports. `bundleEngine({ root, entries: { name: path } })`
bundles several entries as one module graph (a module they share is one copy, as under Node), for a strict test that
needs them in one realm. It parses each module with the vendored
TypeScript parser and accepts one loader form only: a direct call `require('<string literal>')` of the module's own
`require`. Anything else that could load or locate code is refused, naming the file and line: a computed name,
`require` read as a value, `import()`, `import.meta`, `module.require` / `module.parent` / `module.children`, a
top-level `arguments`, `__dirname`, `__filename` and `eval`. The entry and every dependency pass one validator:
a forward-slash relative name, inside the folder both lexically and after resolving links, `.js` or `.json`, not
under `tests/`, and no symlink or junction below the root. The entry must be spelled as such a name: an absolute,
drive-letter, backslash or trailing-slash form is refused, not mapped into the folder. A package or the vendored SDK
is refused too, because the host loads the SDK and hands it in. A `with` statement is refused, and after building,
each module and the whole bundle are compiled as JavaScript without being run, so syntax the TypeScript parser
tolerates but JavaScript does not (a type annotation) is refused with its file and line. The output is deterministic
(sorted modules, `\n` line ends, no timestamps) and is never committed.

- **Check (a)** (`engine/tests/strict-bundle.test.js`) has a static half and a run-time half.
  - The static half scans the bundle with the vendored TypeScript parser and a scope resolver
    (`engine/build/js-scopes.js`, used from `engine/tests/helpers/strict-realm.js`). It reports:
    - every free name outside the allow-list, including guarded host probes;
    - a write to any global;
    - top-level `this` and sloppy mode;
    - `Date` and `Math` used other than in their pure forms (`new Date(<one argument>)`, `Date.UTC`,
      `Date.parse(<argument>)`, and named pure `Math` members). So an alias, such as `const D = Date` or a
      destructured `now`, is a finding, and so is a string literal without a UTC offset supplied directly as the
      argument of `new Date` or `Date.parse` (redundant parentheses stripped). Text reached any other way is left to
      the run-time half;
    - by member name on any object: `.constructor`, the local-time and time-zone methods of `Date`, and the
      locale methods. A constant computed key (`x['constructor']`, `{ ['constructor']: c } = x`) counts as the name.
      These are conservative names, not data-flow: they over-flag (`new Error().constructor`, `Reflect.ownKeys(Math)`)
      and miss what no name shows (`x[k]` with `k` computed at run time, `Reflect.get(f, 'constructor')`,
      `Object.getOwnPropertyDescriptor(p, 'constructor').value`). For those the run-time half is the check, on the
      paths it drives.

    Every other engine file is held to the same rule against the shrink-only
    `engine/tests/fixtures/strict-scan-baseline.json`. It is a multiset of sites, so one waiver covers one
    occurrence.
  - The run-time half runs the bundle in a `vm` realm that holds only the allowed globals. Each of these throws and
    is recorded:
    - any other read, and any write, definition or deletion on the global;
    - code made from text, including through any function's `constructor`;
    - the clock and `Math.random`;
    - `new Date(x)` unless `x` is a number, a `Date`, or strict UTC text, and `Date.parse(x)` unless `x` is
      strict UTC text (a number or a `Date` is refused there). Strict UTC text is `YYYY-MM-DDTHH:mm[:ss[.sss]]` then
      `Z` or `±HH:mm`. Anything else (an object, text without an offset) is refused before any conversion, and
      `Date.parse()` with no argument is refused rather than answered `NaN`;
    - the local-time and locale methods, however they are reached.

    Each call must answer exactly as the engine under Node does. The event loop is then drained for 16 turns. An
    event that arrives late fails the check, and so does a change to the global object or its prototype that is
    still present when the drain compares them with their state after setup (one made and undone in between is not
    seen).
- **The read in check (a)'s realm** (`scripts/tests/strict-read-model-app.test.js`): `readModelApp`'s bundle runs over
  the recorded downloads — the lifecycle's and the theme family's, each first replayed from its stored schedule and
  required to give its recorded trace. Its SDK, page client, earlier-spec readers and theme port are fakes that answer
  only with what the command line's read was answered (`scripts/tests/helpers/read-recording.js`); a request with no
  recorded answer, or a recorded answer never asked for, fails. The result, the warning and progress lines and the page
  tree must equal the command line's, and the same driver under Node must agree. The SDK and the theme gate are not
  in the realm: the read is handed recorded answers (the gate's own strict checks are the `gate-pairs` tests).
- **Check (b)** (`engine/tests/strict-sdk.test.js`): the vendored SDK core is hash-checked against
  `cds-maker-sdk.provenance.json` before it runs. It runs in a realm of its own with only its documented host bootstrap
  (`scripts/tests/helpers/sdk-host-bootstrap.js`, with timers the test owns). That realm keeps `Function` and
  code from text, because the core needs them to load. The engine bundles run in check (a)'s realm. Everything
  handed to them crosses `engine/tests/helpers/realm-bridge.js` as proxies made in the engine's realm. A
  `constructor` read through the bridge is refused, except on an array, which answers the engine realm's `Array`.
  A code maker reached any other way is refused when called. The bridge's header states what crosses and how, and
  a test pins it. Receivers, callbacks, re-entry, iteration and error identity hold. Some brands do not cross:
  - a promise is a thenable, not a `Promise`;
  - an SDK error is not an `Error` of the engine realm;
  - an array passes `Array.isArray` but not `instanceof Array`;
  - a typed array other than `Uint8Array` is a plain proxy;
  - a `Uint8Array` crosses as a fresh copy.

  The compat layer builds an SDK from the core with no request sent, and check (a)'s calls run again. A check (b)
  test grades in a fixed order (`settleThenJudge`): it drains both realms first, then requires the test's own
  scheduler and the fake Web API to be quiescent, and only then grades I/O, the workspace and both realms' records.
  - In the engine realm, any event fails the check.
  - In the SDK realm, an event not from the core's own frames fails it: one from the bridge, a host function, code
    made from text, or no frame at all. What the core's frames touch is pinned.

  Operations that send go at the marked place, against `engine/tests/helpers/strict-web-api.js`. There, every
  attempt is recorded before any of its arguments is read, so a malformed one still fails the test. Each attempt
  must match a declared expectation exactly on method, URL, query, declared headers and body. The query is
  compared as literal text, so percent-encoding is compared as written. Order is free only where an expectation
  says `queryInAnyOrder`. Each delayed answer is in flight until it is delivered. An expectation is validated whole
  when it is declared: an unknown key, a mode flag that is not a boolean (`anyQuery: 'false'`) or a missing or `null`
  answer is refused at `expect`. The answer is copied then, and a failure while building or scheduling it when it is
  due is recorded and rejects, so it never counts as a completed reply. Neither face throws synchronously.

  The first operation that sends is an operation's SDK sessions (`engine/tests/strict-sessions.test.js`, sharing
  the realms and the judge through `engine/tests/helpers/strict-sdk-realms.js`). The session root, the decorator,
  the compat layer, the memory storage port and a cancel source are each evaluated from their own bundle in the
  engine realm, and the operation's code runs there too. For app.read under `local` and under `hosting` (the
  declaration and the storage purposes come from `engine/ports/requirements.js`), a read session is opened over
  the real core, reads through the read-only facade, has a write refused before it is sent, and is closed: the
  outcome is ok with no leak, the storage trail is exactly the SDK's workspace setup between one open and one
  release, and no sleep is taken. A theme family captures through its theme reads port; a write family is refused before anything opens. A planted
  read the test did not expect fails the judge.

  The registered app.read runs there end to end (`scripts/tests/strict-app-read.test.js`). The engine bundle's
  `createEngine(…).run({ op: 'app.read' })` runs over the real core, the real gate and the real page parser. It is
  answered from a recording of the command line's own download, through one global order:
  - every request the command line sent is sent, in the same order, and no other;
  - the staged `app-spec.json` and page files are the command line's bytes;
  - the parser is loaded once, through the compiler port.
  Two of the recorded requests swapped are refused at the first.

  **The realm rule for the sdk port.** The sdk port hands the engine one of two things:
  - (a) an SDK that runs in the engine's own realm: the host evaluates the SDK bundle in the same realm as the
    engine bundle;
  - (b) results that the host's sdk adapter has marshalled into plain data of the engine's realm at the port: a
    JSON-equivalent copy made by host code, before the engine sees it.

  A live object graph of another realm is never admitted. The read-only facade
  (`engine/transport/read-only-session.js`) enforces it, not the test bridge: it copies every SDK answer with the
  clone's `ownRealm` option (`engine/support/clone.js`), which admits only this realm's `Object.prototype`,
  `Array.prototype` and `Uint8Array.prototype`, compared by identity before any member is read. An object with NO
  prototype names no realm, so at this boundary — and only here — it is refused too (the clone's `nullPrototype: false`):
  the SDK's results are JSON-shaped, and a case (b) adapter marshals into ordinary objects. The general clone used
  elsewhere keeps its cross-realm behaviour and keeps a null-prototype object. Three negative controls hand the engine a raw
  graph of another realm with NO bridge in the way, and all are refused (`SESSION_RESULT_UNAPPROVED`) while the
  same data of the engine's realm is copied:
  - `engine/tests/read-only-session.test.js`: an object, an array, bytes, a page with its mark, and each nested;
  - `engine/tests/app-read-op.test.js`: a core whose answer is another realm's, through the composed root, gate
    view, checked transport and sending client; the read stops and nothing is staged;
  - the same file: after the real query, an array of this realm holding null-prototype rows made in another realm;
    the read stops after that query and nothing is staged, while the general clone still copies such a row.

  The facade also admits each member's arguments by shape (`ARGUMENT_SHAPES`): the texts a member takes, then an
  optional plain options object, copied and frozen under the same rule. Anything else, or an extra argument, is
  refused (`SESSION_ARGUMENT_UNAPPROVED`) before the SDK is reached. A page view is frozen with a null prototype,
  and a theme scope's seal revokes its themed facade at once, so a method captured from it is refused from the seal
  on.

  The identity assumptions left on what the sdk port hands over:
  - `engine/support/teardown.js` awaits a value only when its prototype is this realm's `Promise.prototype`. A
    foreign promise is not awaited; it is copied, and so refused.
  - Result prototypes are compared with this realm's (`ownRealm` above).
  - `engine/transport/sdk-facade.js` tests `instanceof Error` on errors of the engine's own transport (engine
    realm), and `instanceof` the core's own `SdkError` (in case (b) the adapter supplies twins). A mismatch changes
    only the wording: the facade copies an error's primitive fields and nothing else.
  - The other `instanceof` and prototype checks in the read (`app-inventory.js`, `session-root.js`,
    `staging-publish.js`) apply to values the engine or another port made, not to sdk-port objects.

  Check (b) keeps the core in a realm of its own, so its app.read proof is case (b), and
  `engine/tests/helpers/sdk-marshalling-adapter.js` is the host's adapter. It offers exactly the members the
  read-only facades (app.read's and app.teardown.plan's) and the themed child scope use, plus the factories and the three error classes the compat layer
  needs. A member's answer is rebuilt in the engine's realm from an encoding of its own data properties. A
  function, an accessor, a class instance or a cycle is refused at the adapter. An SDK error reaches the engine as a
  twin with its primitive fields. The engine's code is the same in both cases.

  Case (a) is not used because the core does not load in the engine's realm with only what the hosting contract
  provides (ECMAScript's own globals, and the documented bootstrap for the SDK):
  - its bundled lodash finds the global object through `global`, `self` or `Function("return this")()`, so it needs
    a global naming the global object, or code from text;
  - it and its XML library read `globalThis` and `Function`, which the strict engine realm withholds.

What they do not prove:
- The run-time halves see only the paths the calls drive. The static scan covers the rest, but only for the names
  and forms it knows.
- The drain is bounded at 16 event-loop turns. A promise chain that stays in the microtask queue finishes within
  one turn. A chain that hops through more host turns than that, or waits on a timer nobody fires, is not judged.
  Check (b)'s judge drains, then checks that the test's manual scheduler holds no timer and the HTTP double has no
  answer in flight; it verifies nothing about other promise chains.
- The static scan checks `Date` text only when it is a literal supplied directly as the argument. Other text is
  checked at run time, on driven paths.
- A `vm` context is Node's V8, so neither check is evidence about any particular embedding engine or service.
- Check (b) proves only that, on the driven paths (the hand-over and check (a)'s calls, which send nothing, and
  the session proof's one read, and the registered app.read), the engine asks for nothing outside the allow-list.
  A real host must meet the realm rule: one realm, without the bridge's differences (case (a)), or its own
  marshalling adapter (case (b)). Neither is proved here for a particular host. It also supplies what the SDK
  needs (pinned in the tests). The session proof's clock never lets time pass, so the bounded waits of a drain or a cancellation are
  proved only by `engine/tests/session-root.test.js` under Node.
- The SDK realm records the bootstrap globals the core reads. A frame that only describes one with
  `Object.getOwnPropertyDescriptor` records nothing.
- The bundler trusts its tree, which must not change while it runs: a path is validated, then read in a separate
  step. It refuses a link at or below the root's children. It cannot see a root that is itself a link, a link above
  the root, or a hard link.
- Validate, lint and the app, form and doc renders run in the realm in full. Lint's app-folder check and the doc's
  environment read (the two local-only seams, see `engine-crossings`) are driven only through a files port the
  driver defines; the environment read is not driven.

## An operation's SDK sessions

`engine/gates/session-root.js` opens the read SDK sessions an operation declares, hands them to it, and closes
them in a fixed order on every path: open, use, drain, dispose, release. The declaration is snapshot and admitted
before anything opens. Storage is released only after its session drained and its SDK was disposed. Storage whose
work had not drained is kept, reported, and handed back with a release that itself waits for the drain and the
disposal. Storage whose disposal or release failed is quarantined: reported, never released, never reused. Work still under way when the operation is done is
reported as a leak, not swallowed. Teardown is total by construction: every clean-up step (each revoke, transport
close, dispose and release, the drain's timer, the unsubscribe) runs through one runner, `engine/support/teardown.js`,
so a step that throws, rejects or answers anything but nothing is reported by family and step name and stops no
other step; each step runs once. The runner never reads a step's answer (no `then`, accessor or trap runs): it
learns only "done" or "failed", and what follows (may the storage be released after the disposal) comes from its own
record, with unknown treated as failure. A drain clock that fails, or fulfils outside its contract, is reported too. A write family and a child view are refused by name. Each family's requests go through ONE gate run: the SDK is made
once over the checked client, unbound, and used only as the run's root view sees it, so a request carries that view's
ticket and the gate's handoff check at the final send refuses any other. The session takes its gate as an engine-issued binding
(`engine/transport/gate-binding.js`): the run transport's one issuer is claimed by the root that composes it, each gate
run issues its connection through it, and a session takes only a connection issued for that transport, for the
`dataverse` role, once. A look-alike, a proxy over an issued connection, another run's or a second take is refused
with nothing read off it; the decisions and handoff check called are the run's own (`engine/tests/run-transport.test.js`). A theme family (`theme: true`) is also handed
a theme reads port: each capture is a `themeRead` child scope of the run, judged and counted at the send, through a
facade of the theme surface made for that scope and revoked with it.

A read session is read-only by construction:
- Every attempt the HTTP client makes (retries and the one after a 401 refresh included) passes one fence in
  `engine/transport/run-transport.js` before it reaches the `http` port: the request is snapshot, its
  Authorization must be the one the engine just signed with, and the session's policy must admit the snapshot,
  which is then what is sent. A closed session refuses, and closing it ends its backoff waits. Closure is checked
  again after the dispatch observers, immediately before the port, so an observer that closes the session or
  cancels the run stops that send.
- The policy (`engine/transport/read-policy.js`) admits READ TARGETS, not verbs, and is the operation's own
  (`READ_TARGETS['app.read']`): a GET with no body, to the pinned origin under its Web API root, whose target is a
  listed entity set, a function listed by name and bound to a listed set, a listed metadata navigation or attribute
  cast, or the listed unbound function with its named parameters. Query options (`$select`, `$filter`, `$orderby`,
  `$expand`, `$top`, `$skiptoken`) are not pinned, so a read the recordings never held (the business rules of a
  solution that holds a process, field security for secured columns) cannot fail a real download. The list is DERIVED:
  `engine/tests/read-policy-inventory.test.js` extracts every target in the source forms its walk RECOGNISES — literal
  and resolvable URL arguments at the read calls it recognises, in the engine code the operation's entry points reach
  (followed through their requires), and the vendored SDK's read members the facade exposes (a walk of their literals) —
  holds the URL each recognised read call is handed to those listed paths, and fails when one is not listed, or a listed
  one is no longer requested. That is a CI check on the forms it reads, not a proof over every form: CI may miss a read
  through an aliased receiver, an element access or a computed target with no path text. At run time any UNLISTED
  TARGET such a read sends is refused by the session's admission below, which is the guarantee: it judges the requests
  a session sends, not the source syntax that built them, so the form itself is not refused. An unlisted target (an unbound function such as `WhoAmI`), `$batch`, a method-override
  header, another API version and a body are refused before the send (`READ_ONLY_SESSION_WRITE_REFUSED`);
  `scripts/tests/read-policy-download-wire.test.js` admits every request of the recorded download exactly as it leaves
  the client.
- The list is a boundary on WHAT KIND of request leaves a read session — a read, of a target a read of a model-driven
  app needs — not on WHICH DATA it may return. A listed entity set can be read whole, and an `$expand` reaches whatever
  that set relates to, because query options are not pinned (above). On the local profile — the command line, signed
  in as the maker — the only bound on the rows and columns a read returns is the signed-in account's own Dataverse
  permissions (its security roles, and column security): the engine reads what that account could read itself, with
  the same token, so the policy neither widens nor narrows it. A host that reads on someone else's behalf must bound
  the data itself; the read policy is not a data-access list and does not do that for it.
- The SDK is made over a checked transport (`engine/transport/read-only-session.js`) that applies the same policy
  to the caller's request, and the operation holds a frozen facade with exactly `READ_MODEL_APP_SURFACE`.
  `scripts/tests/read-only-surface.test.js` holds that surface to what `readModelApp` uses. A read answers an
  owned copy of plain data and a failure an error made by the facade (a synchronous failure, `apiUrl`'s included,
  too), so the SDK, its client and its transport are never reachable from the facade. Nothing the SDK answers is
  assimilated as a promise: only a native promise is waited on, and the copy is made before the facade's promise
  resolves, so no `then` the engine did not make is read or called.
- A continuation link is followed only by the LOGICAL CALL that read the page that issued it
  (`engine/transport/continuation-chain.js`): the session root opens each facade member call, and each chain a raw
  pager declares through the facade's own `dataverse.chain()`, as a child scope of the gate run whose `readCall` token
  every request of the call carries (`engine/gates/read-calls.js`). A refused follow, or a page a call was handed and
  never read, fails the run even when the operation caught the refusal and answered. Within one call the guarantee is
  count-based: a link is followed at most as many times as pages of the call issued it, by any pager of the call that
  holds it; which of the SDK's pagers inside one call follows is not visible to the engine (that needs the SDK to name
  its pager). Pinned through the composed root,
  gate, checked transport and sending client by `engine/tests/session-root-continuations.test.js`.
- A read the ENGINE refuses faults the invocation's session where it is refused, whoever catches the error
  (`engine/gates/session-fault.js`), in ANY scope — a theme read scope's too: the read policy, an unissued, stale,
  repeated or cyclic continuation, a gate or fence refusal, a scope or handle the gate refuses to open, a facade argument
  or answer it cannot admit, and any call after close or cancel. Every refusal site of the read session reaches the one
  sink, and `engine/tests/refusal-fault-sink.test.js` derives that inventory from the source (each site told, funnelled
  to a caller that tells, or a failure the client answered), so a refusal added without the sink fails. The theme
  capture's own latch serves the capture's verdict only; it is no substitute. The first fault
  wins — over a later cancel, and over leaks and release failures found as the sessions close (they stay reported in
  their lists); a refusal raised once the run was cancelled is the cancel's own consequence (the cancel revoked every
  session and scope), so a cancelled run with no earlier fault stays cancelled
  (`scripts/tests/app-read-first-fault.test.js`). A faulted session fails the run with that fault, named as `details.faultCode` from a closed list under safe
  diagnostics too (`SESSION_FAULT_CODES` in `engine/errors.js`). The fault is asked where effects happen: in the turn of
  the staging commit itself, after every write and read settled and immediately before the port is asked to commit
  (`engine/read/staging-publish.js`), so a refusal latched while publish waits leaves nothing visible; and again at the
  run's final settlement once the operation returned (`engine/create-with-profile.js`), so a refusal after an
  acknowledged commit fails the run with the publication's facts (`outcome: 'unknown'`, `error.publication`) — never a
  success, never "changed nothing" (`scripts/tests/app-read-fault-commit.test.js`). A link a call was handed and never followed, or a follow claimed and
  never answered, is a fault at settlement too (`READ_CONTINUATION_UNFINISHED`, raised by the session root as the
  root's fault, so a producer that goes on past the failed session still cannot publish). A claim is settled once its
  request was ANSWERED, whatever the answer says. A server or transport failure (an HTTP 4xx or 5xx, a reset) is not an engine fault: the operation
  does what the command line does with it (`scripts/tests/app-read-server-failure.test.js`), and so is what an answer
  SAYS (a theme answer naming another app, a settings link out of its collection, a page with no `value`, a page
  linking to itself): a judgment of content is the reader's, as on the command line, which records the theme as lossy
  with the same answer (`scripts/tests/app-read-fault-sink.test.js`, which also refuses a stale theme transport the SDK
  swallowed). A repeated link a pager detects itself, before it sends, and a link to another origin the SDK refuses
  before it sends, are the pager's own failures, not refusals; each anomaly sends, warns and publishes what the command
  line does with the same answers (`scripts/tests/app-read-chain-settlement.test.js`).
- The strict proof (`engine/tests/strict-sessions.test.js`) sends a real PATCH at each of the two fences with the
  other removed; each refuses it on its own.

The policy has the signature of the HTTP client's per-send scope admission check, so a write scope's admission and
the read policy are checks of the same kind, at the same final send.

Two operations use the root, both registered natively. The first is `app.read` (`engine/operations/app-read.js`). A native operation is
admitted on the host's per-call invocation ports and handed views over them (`engine/native-views.js`): the session
root, the earlier spec's one capture, the staging publication and a page compiler loaded only when a page needs it. Its
session closes before anything is published, and only a session that closed clean publishes. `hosting` does not offer
it yet (its profile cell is off). The run is bound to the app the host opened it for: the invocation names it
(`app: { uniqueName, appId? }`, else the run is refused as the capability `selection`), the app the request resolves to is
compared with it as each part is known — the id once resolved, the unique name once a lookup has it, before anything of
the app is read — and the publication commits only a bound read (`engine/read/app-selection.js`), so the host's deployed
baseline cannot name another app than the spec. The id is the authority, and the unique name first read for it is bound
with it: the published lookup's, or — for a draft, whose published lookup has no row — the saved layer's. An absent name
binds nothing and refuses nothing (the draft contract); any later reply naming another unique name for the same id refuses
the read as `APP_IDENTITY_CHANGED` before the app's inventory, manifest or pages are read, so the page manifest, the spec and
the baseline all name the bound app. Pinned by `engine/tests/app-read-op.test.js` and, on the composed path,
`scripts/tests/app-read-identity.test.js`.

The second is `app.teardown.plan` (`engine/operations/app-teardown-plan.js`), the preview of what a teardown would remove.
Each native operation is handed its own row of `NATIVE_RUNS` (`engine/native-views.js`): the views it may be offered, its
admission fact and its scratch. The preview is offered only `session.read`, `records.list` and `records.read` — never
the staging, the earlier spec or the page compiler — and its scratch is a private in-memory store made per run, so the
host's storage port is never called and nothing is written to disk, not even a temporary folder. The records view is
READ-ONLY over whatever records port the host offers (the Node host's is `scripts/host/node/records-reader.js`, composed in
`scripts/host/teardown-records.js`, which never creates the workspace): it lists only the page-ownership prefix and reads only a
record by its exact name, each answer checked by the port contract's taker through `engine/gates/record-checks.js` — the checks
the teardown's page readers (`engine/teardown/page-readers.js`) put around a records port for a run with no read session — and
it is live only while the run's read session runs — a call before or after it,
an answer that lands after it, or a call still outstanding when it ends faults the run, as the read session's refusals do.
The records it reads are bound to the run's canonical origin and the app's unique name; incomplete ownership evidence
(a malformed or misnamed record, a name a file system may fold onto a record's — another case, Unicode form, or dots or
spaces at its end — more names than the profile's bounds, or this app's creation records naming one page under more than one
key with different names to corroborate it by, which would make what the teardown deletes depend on the order they are read
in) fails the preview
rather than shrinking it. The bounds on the records (how many page-ownership names, how many names a listing enumerates, how large
one record and all of them may be) are settings the host composition hands in per profile: `hosting` keeps 256 names, 4,096
enumerated, 32 MiB and 64 MiB (`RECORD_LIMITS`, `engine/contract/page-ownership-names.js`); the command line hands in its own
(`LOCAL_RECORD_LIMITS`, `scripts/host/node-command-run.js`: 65,536 names, 1,048,576 enumerated, 32 MiB and 64 MiB), and on the
command line every one of these refusals — too many names, too many enumerated, the records too large together — names the
workspace folder (`recordFolder`, its base name only) and says what to do. Its reads have a read policy of their own (`engine/transport/teardown-read-shapes.js`, never
app.read's): a bodyless GET on the pinned origin under `/api/data/v9.0/` to a target in a closed list of entity sets and named
functions, with the command line's headers; query options are named from a closed list but their values are not pinned, and
`$batch`, navigation, `$value` and method tunnelling are refused. The list is derived — `scripts/tests/teardown-plan-read-inventory.test.js`
walks the code the preview reaches and places every send it meets: a target, a computed one listed by hand with what it can
request, or a failure (an absolute URL, a write, a value the walk cannot trace to a path, a forward it does not know); it fails
when the list lacks a target or holds one nothing requests. The SDK members the preview's facade offers are held to what that
code calls them with (`TEARDOWN_PLAN_SURFACE.calledWith`, `engine/transport/read-only-session.js`, derived by the same walk):
another table, an option it never passes, no options, or a lookup of an app other than the run's is refused before the SDK is
called. Its reads
retry as the command line's do, a reset read included (`resendSafeReads`, `engine/transport/answer-evidence.js`
`mayResendSafeRead`): a GET's repeat cannot apply anything. A 429 is waited out as the command line's client does — its
Retry-After capped at a minute a wait, no run budget, nothing announced (`throttleBudget` off for this operation on
every profile, `SESSION_SETTINGS` in `engine/transport/read-policy.js`) — and a read the client stopped retrying is handed back with its status, the client's two
marks on its body left out of the copy (`answerMarks`), so the preview fails as the command line's does rather than the run.
Pinned against the command line's attempts and waits by
`scripts/tests/teardown-plan-retry.test.js`, with one declared difference for a run with no host reading: a Retry-After date
without its weekday, which the command line's `Date.parse` reads and such a run's transport reads as no date (it waits its own
backoff). The command line's own run hands in its socket's reading (`scripts/host/node-command-run.js` `SOCKET_READING`) and reads
every date form as `Date.parse` does — a two-digit year pivoted, an asctime date in the host's local time, a date without its
weekday read — pinned on the spawned command line, each date with a clock frozen 20 s before it (both sides of the two-digit-year
pivot: 49 read as 2049 and 50 as 1950, each waiting its 20 s, with a 2050 clock showing 50 is still read as the past) in a time
zone that is not UTC, so the exact wait is compared rather than the minute's cap, by
`scripts/tests/teardown-plan-command-pairs.test.js`. `hosting` does not offer it yet (its profile cell is off), and it is refused
there before any port is called. Pinned by `scripts/tests/teardown-plan-native-differential.test.js` (the command line's recorded
plan, case by case, through the registered operation), `scripts/tests/teardown-plan-engine.test.js` (the workspace evidence the
plan reads: a workspace never made, retired, denied and released records, name spellings),
`scripts/tests/teardown-plan-command-records.test.js` (where it answers otherwise than the command line on the same folder: bytes
that are not UTF-8, the folder's enumeration order, a record rewritten between its listing and its read), `scripts/tests/teardown-plan-admission.test.js` (the views, the scratch and the
records view's lifetime), `scripts/tests/teardown-plan-bounds.test.js` (each side of each bound of the evidence) and
`scripts/tests/teardown-plan-effects.test.js` (no write request, no staging or storage call, and no file-system mutation, TEMP
included, attempted through the `node:fs` entries its preload wraps — on the plan and on the failure paths it runs — in a process
whose file-system trap is armed before its first module loads and logs until the preload's own exit listener, the first; a public
`node:fs` mutator the preload does not wrap, such as `mkdtempDisposable`, is not trapped. Each guard has a planted control; the
records port's is structural — the port the engine is handed offers only `list` and `read` — and its control hands one more
method. The host's own log sees a forbidden send made past the engine's port, not how many times an allowed GET was sent);
`scripts/tests/strict-teardown-plan.test.js` runs it in the strict realm over the real SDK, in the command line's global order.

The teardown command line's PLAN mode (`scripts/teardown-model-app.js` without `--apply`) runs this operation through
`scripts/host/app-teardown-plan.js`, composed of the download's Node pieces (`scripts/host/node-command-run.js`: one token memo per
command, the token kept until a 401, the run held to the first token that names a principal — a token that names none binds
nothing, so the account it stands for is not compared until a token names one). The apply mode keeps the
command line's own code. Nothing the engine refuses falls back to the older plan: a refusal or session fault is answered as a
FAILED PREVIEW (`{ ok: false, dryRun: true, errors: [{ step, message }] }`, exit 1). Where the command line's input itself was
refused before, it still is in the same words: an `--env` padded with white space (the SDK's binding refusal, nothing sent), and a
spec that declares a minimum plugin version when this plugin's own version cannot be read or is not a version — an empty one, or
`not-a-version` (one that declares none is planned as before). A version the engine does not take but the contract compares by its
digits (`9oops` as 9, `not-a-version` as 0) is handed to the engine as those digits (`comparablePluginVersion`,
`scripts/host/app-spec.js`), so a minimum it meets is planned as before; only an empty or unreadable one is unknown.
The download validates its spec the same way as it did before it moved onto the engine (the engine is handed the version as the
contract compares it, an unknown one as one that meets no floor the download writes, and a refusal is worded with the version as it
stands, `enginePluginVersion` and `ownVersionWords`): its old/new records are the download oracle's `version-*` cases, recorded from
the last release before that move. The spawned old/new pairs (`scripts/tests/teardown-plan-command-pairs.test.js`, and
`scripts/tests/teardown-plan-command-records.test.js` where the page-ownership records differ) pin every declared difference from
the older plan:
- the signed-in account changing mid-run — also after or between tokens that name no principal, and with a blank app unique
  name — stops the preview (the older plan went on as the other account);
- an app unique name longer than an app selection admits is a failed preview (the older plan planned with it);
- the preview makes no scratch workspace, so it sweeps no killed run's workspace either;
- a receipt that is not UTF-8 text, or rewritten between its listing and its use, is refused (the older plan planned with U+FFFD
  in the name, or with the bytes it read last);
- candidates, and the ids in the one read that looks them up, follow the receipts' names rather than the volume's order;
- this app's creation receipts (or its pending creations) naming one page under more than one key fail the preview, naming the
  page and the receipts, in either volume order, when the keys give different names to corroborate the page by (for a receipt,
  the spec's name for its key and the receipt's own; for a pending creation, the names it sent) and no teardown receipt of the
  ownership scan marks the page (the older plan followed the volume's order, and in one order said it would delete the page and in
  the other that it was kept); keys that give the same names plan as before. Only the teardown receipts the preview itself marks
  pages by — those of its first scan, the ownership records — exempt a page: one written between that scan and the second, of the
  pending creations, exempts nothing, so pending creations that disagree beside it fail the preview too (the older plan, and the
  apply, decided such a page by the volume's order). Where the preview succeeds, the pages it marks for deletion are exactly
  those the apply's own resolver selects on the same inputs, with the workspace listed in either order and records that appeared
  between the plan's two scans appearing between the resolver's (scripts/tests/helpers/teardown-plan-oracle.js deleteMembership,
  on every recorded case, every spawned pair and every released record set; what the environment holds beyond the fake, such as an
  added manifest page, is held for the resolver too);
- a record larger than 32 MiB, records larger than 64 MiB together, more than 65,536 page-ownership names or more than 1,048,576
  names in the workspace folder are refused, saying what to do (the older plan read them all; at each count limit both plan alike);
- a receipt this account may not read fails both, the new words naming the file and that access was denied rather than its full
  path and an internal code;
- a receipt that is not valid JSON or begins with a byte order mark fails both, the new words naming the file and saying `not valid
  JSON:` with the reason (the older plan: the full path and the parser's own words);
- a workspace folder this account may not list fails both, the new words naming the folder and that access was denied (the older
  plan: the operating system's error with the full path);
- a receipt, correctly named, whose environment fingerprint is a list holding the fingerprint is refused as malformed (the older
  plan passed over it as another environment's);
- a continuation link into another table of the same environment is refused before it is sent (the older plan followed it).
`scripts/tests/teardown-plan-oracle.test.js` holds the older plan to the immutable recorded cases and the command
line to each case's approved record (`<case>.approved.json`).

A cancellation owns every effect of the run. The views ask the cancel signal before each effect they start and again after
each answer they await: the earlier spec's snapshot (a handle is then released, not read), the staging open (a session opened
as the cancel came is aborted at once), each staging write and read, and the page parser's load. A cancel that came while a
port answered therefore starts nothing more. Because the publication hands each write, read and the commit to the port a
promise turn after the view's check, it asks again in that turn, right before the port call (`beforeHandoff`; the commit asks
the signal itself): a cancel that lands in between leaves the call unmade — the port sees `cancel → abort`, and an undispatched
commit leaves the publication `none`. The publication tracks every write and read it hands over and aborts the session
only once all of them have settled, on an abort and on a write past the bounds alike, so a host is never told to discard a
session while a call of it is in flight. That wait has no clock of its own: a call the host never settles is bounded by the
run's deadline. Pinned at the real boundaries by `engine/tests/app-read-op.test.js` (snapshot, staging open),
`scripts/tests/app-read-cancel.test.js` (a page file staged, a staged file read back, the parser loaded, and a cancel
landing between each staging view's check and its write, read or commit — a whole recorded read on the composed path) and
`engine/tests/staging-publish.test.js` (a held write and read before an abort).

The last read of a staged page is as confined as the first. The Node staging port remembers the size and SHA-256 of the
bytes it wrote for each page, and both its read-back and the read the commit publishes from re-check the file: a plain,
single-name file under the session's folder, with one link, of exactly that size and that hash. A staged file replaced by a
hard link, or rewritten in place, before the commit is refused (`UNSAFE_OUTPUT`) and the page tree is not touched. Pinned by
`scripts/tests/host-node-staging.test.js`. A token a SUCCESSFUL service reply echoes inside data the read publishes (the
app's description, a page's source) is that reply's data — the transport scrubs only an answer that is not a success — so the
published files are masked exactly as today's writers mask them: `writeFileSafe` and `writeFileAtomic` take every token the
process noted out of what they write (`host/output-redaction.js`), the Node host's tokens port notes the token it obtains
(`host/node/engine-node-tokens.js`), and the Node staging port holds a page's last read to the masked bytes it put on disk. The
command line and the registered read over the Node host's token source and staging leave the same spec, `page.tsx` and
baseline bytes (the echo as `Bearer <token>`), and the safe answer, the warning hook and the host's events stay free of the
token: `scripts/tests/app-read-masking.test.js`. The masking is the HOST's: a host that publishes without the same masking
must refuse such output instead.

What a publication did survives the settlement. The run's staging publication is evidence the invocation owns
(`engine/native-views.js` `published()`), not part of the operation's answer. Once its commit was dispatched, every failed
answer of the run is settled with it (`withPublication`): the operation's own failure, a throw the engine settles, a warning or
result refused as not plain data, an identity change, and the fixed fallback envelope. None of them says the run changed
nothing, and each carries the facts as `error.publication` (`{ state, confirmed?, unknown?, baseline? }`). A commit that
stopped part-way keeps the outcome `unknown`, because the failed step's effect is not known, and names its confirmed prefix and
that step. Pinned by `scripts/tests/app-read-settlement.test.js`, a whole recorded read on the composed path with one fault
injected after the publish, under safe and full diagnostics. A success is held to the same evidence and is read once: the
operation's answer is copied into an owned plain value (own data properties only; an accessor, a Proxy that is not plain data, a
class instance or a cycle is refused), that copy is checked and that copy is delivered, so no getter or trap can answer the
delivery differently from the check (`ownedSuccess` in `engine/native-views.js`). The `publication` it names must be exactly
what the commit did: `none` after an acknowledged commit, `published` for a commit never made, or `none` beside any other member
(a `baseline`, `dispatched`) is settled as `OPERATION_FAILED` with the facts (outcome `unknown` after a commit, `nothing`
without one). The delivered publication is rebuilt from the evidence, exactly `{ state: 'none' }` without a commit:
`scripts/tests/app-read-publication.test.js`.

The command line's download runs through it (`scripts/host/app-read-download.js` composes the Node host's ports for one
invocation; `scripts/host/request-http.js` is the port over a caller's own transport). `--include-managed
--managed-manifest`, which restores the declared components a build settled from that build's binding store, runs there too:
the restore is made inside the run's own read session, between the read and the one publication, and only a local `app.read`
may ask for it (`engine/transport/read-policy.js` `MANAGED_READ_TARGETS` lists each read it adds, with the recording that needs
it; a plain download sends and is refused exactly as before, and a hosting run gains nothing). Either flag alone is refused
before sign-in. The managed recordings of `scripts/tests/download-oracle.test.js` were recorded on the older read and replay
identical on this route (`scripts/tests/download-oracle-managed.test.js`). There is no other read to fall back to: the
older read's seam in main is gone, the handed-SDK read (`makeDownloadSdk`, `runDownload`, `downloadApp`) lives only in the
test seam `scripts/tests/helpers/handed-sdk-download.js`, which no product module may import, and the command line makes no
SDK or client of its own. A test double of an SDK or client the command line does not take is refused by name
(`REFUSED_DOUBLES`). Pinned by `scripts/tests/download-engine-route.test.js` and `scripts/tests/architecture-one-route.test.js`.

Besides the differences named here and under the run's transport above, the switched download differs from the older read
in three ways, each pinned:

- An id or a display name is refused by the run naming the app it found, and the run is opened once more for that app,
  so the reads before the app was known (the language, the resolution) are sent again
  (`scripts/tests/download-engine-route.test.js`).
- A failure answer's body is returned without the session's client marks (`engine/tests/read-only-session.test.js`).
- Inside the hidden staging folder only, the pages are written straight to `<staging>/pages/` rather than into a swap
  folder renamed into place, so one fewer temporary name is drawn. The schedule replays were recorded again on this route
  with that as the only difference: each download trace lost its one swap-folder rename (and one from its record-operation
  count) and its staging folder's seeded names; requests, schedules, releases, records, streams, outcomes and the files left
  behind are byte-identical (the replays are `scripts/tests/schedule-replay-{in-order,seeded,theme}.test.js`). The staging folder is removed at the run's commit rather
  than as soon as the read ends, so when it cannot be removed, the warning naming it comes after the run's own warnings (a
  lossy download's dropped subareas, validation warnings) rather than before them: the same lines, that one moved
  (`scripts/tests/download-engine-route.test.js`).

The command line's download captures a theme
through the gate run's explicit `themeRead` scope (`engine/gates/theme-read-session.js`); the root composes the same
scope for a theme family (`engine/tests/session-root.test.js`; with the real SDK, `engine/tests/strict-sessions.test.js`).

The explicit capture matches the ambient one it replaced, sends and outcome, except in two approved ways. Both make the
capture stricter, on histories a real service does not produce, and each has a negative control:

- A continuation link to another collection is refused before it is fetched. The ambient route fetched it and took its
  rows. Pinned by `scripts/tests/download-theme-route.test.js`; control in `gate-pairs-theme.test.js` (the same-path
  check planted away).
- A read the capture started that is still in flight when the SDK answers is waited for, and the verdict is taken on the
  sealed scope. A required read (the app, the setting definitions, the publisher, a setting's value) is judged per
  logical call: one that settles failed — an HTTP error, a transport error such as a reset, a refusal at its
  admission or at its scope's view (made after the scope closed, or carrying another scope's ticket), a refusal by the
  session's checked transport between the view and the client (its options, the read policy, its page chain: noted once,
  for the call's ticket, through the gate run's `refusedRead`, while its caller gets that refusal unchanged), a
  cancellation, a malformed answer — sets a latch for the whole capture. A scope closed before its seal (the run cancelled, or a new
  attempt begun) is not by itself a failed read: with no required read settled failed it latches nothing. A failure the HTTP client
  re-sends and recovers inside that one call is not a failure. One invariant governs the latch: it only ever turns a
  capture that would conclude (captured or omitted, with or without a logo) into `APP_THEME_READ_INCOMPLETE`, and that
  conclusion is taken after every read has settled; it never changes the code of a refusal. A refusal (an error that
  propagates out of the capture, or an answer that refuses, such as the "no theme" sentinel or a missing logo) is
  decided from the scope's incomplete state as it stood when it was reached, as on the ambient route: a read settling
  while the capture drains cannot re-code it. Its code and sends are the ambient route's, and a strict download writes
  nothing (with `--allow-lossy-download` the field is left out, with a warning). No error is compared with a failed
  read. A capture never recovers a failed required read: nothing read after it (another page, the same query again, a
  full replay, an earlier request answering later) changes the verdict; the caller re-runs the capture. The ambient
  route could report a capture while such a read was still failing, or after the SDK had swallowed its failure. The
  SDK's own web resource reads (the logo and the theme content) stay optional, exactly as before: their failure is the
  SDK's warning and never sets the latch. The operation's strict logo lookup is another read: its failure refuses a
  strict download and is a warning in a lossy one, on both routes. The classification is explicit in
  `engine/gates/theme-read.js`. Pinned by `scripts/tests/app-theme.test.js` and `engine/tests/gate-theme-read.test.js`;
  controls: the port's join and seal made no-ops, and a seal with no failed read.

Any other difference between the two routes is a wiring error. The route pairs and the command-line pairs over the real
SDK (strict and `--allow-lossy-download`) check for one.

The engine's download reads the earlier `app-spec.json` in the output folder once, through the host's `sources` port
(`engine/read/prior-snapshot.js`), and never from the live folder. That makes one more approved difference from the
command line's readers, and it too has a negative control:

- An earlier spec that is a symbolic link or a hard link (the host answers it `unsafe`) is read through by nothing. The
  command line refuses such a file for its page keys, with a warning, but reads its authored `languageCode` and
  `minimumPluginVersion` floor through the link: at the pin probe before sign-in, and at the late reads. The engine
  keeps no page key (the same warning), pins no language and preserves no floor, so the download goes on exactly as for
  a folder with no earlier spec, the org language read included. It reports one structured fact,
  `PRIOR_SPEC_UNSAFE_NOT_PRESERVED` with the closed list `notPreserved: ['languageCode', 'minimumPluginVersion']`, at
  the first point that consults the spec: right after the page-keys warning when the app has pages. The fact names no
  path; a command-line shim words it with the file's name. Whether the final write may replace a linked spec is still
  decided by the write's own check, unchanged. Pinned by `scripts/tests/download-prior-snapshot.test.js`; control: an
  ordinary earlier spec preserves both values exactly as the command line's readers do, and reports no fact.

The command line's download has a differential oracle (`scripts/tests/download-oracle.test.js`, cases and record in
`scripts/tests/helpers/download-oracle.js`). Each case runs `scripts/download-model-app.js` as a maker runs it: its own
process, sign-in probe, Azure CLI token and socket, against a fake environment on loopback TLS with one socket, so the
order of requests is the code's alone. It must answer exactly its golden (in the repository's
`evals/model-apps/engine/recordings/download-oracle/`): exit
code, both streams and every file left behind (as bytes: text when exact UTF-8, else base64; a large non-text file by size
and digest), and every request in dispatch order with the authority it was addressed to, its header pairs exactly as sent
(name casing, order and repeats) and its body as bytes. Every record holds one socket dispatch per request. Only the work
folder, the loopback port and the Node version are normalized; the fake's GUIDs come from a seeded stream. The record
covers one schedule (one socket, every answer at once): no answer is held back and no page read is held; those orders
are the schedule replays' and the engine's app.read replays'. The cases
cover strict and `--allow-lossy-download` runs, the theme (paged, failing, and a continuation to another collection), and
an earlier spec, ordinary or linked, for each reason the download reads one: the language, and the floor for table,
Main-form and theme membership. The goldens were recorded from the command line before its download moved to the
engine (`--scripts <dir>` runs an exported earlier commit's command line), and the switched command line answers them;
`node scripts/tests/record-download-oracle.js`
(the only writer, refused under CI) writes a missing one and never changes one that exists. The linked-spec difference above is the only one the switch may show. Each linked case's
expected record on the new route is derived from goldens alone (the twin's requests, headers and sockets, plus one warning matched by pattern)
and pinned by digest in `<case>.approved.json`. Controls: today's record does not match it, and the ordinary earlier spec
keeps both values. The theme's two differences are already the command line's, so its goldens carry them.

## The explicit dispatch facets

The dashboard create receipt and the publish permit have an explicit form
(`engine/gates/dispatch-facets.js`, on the gate run of `engine/gates/gate-run.js`). An apply sends through it:
`build-model-app.js --apply` (the write root `scripts/host/build-root.js` makes from the parts of
`scripts/host/build-write-parts.js`, which carry the dispatch kit) and `teardown-model-app.js --apply`
(`scripts/host/teardown-apply.js`) both write through `engine/gates/write-root.js`, whose gate run engages the
facets. The in-process barrier (`scripts/host/publication-barrier.js` and the attempt send observer) stays beside it
for what does not apply: a plan, a preview, and the scripts that make no write root. A build's apply has no other path:
it runs on the engine host alone (`engine/build/host-select.js`).

Because a caller sends through the facets, `scripts/tests/gate-dispatch.test.js` must list no known gap. A gap
there would be a test named `known gap: …`, asserting a wrong result, its comment stating the right one. The
list is empty (its ceiling 0, never raised): an opening found later is closed, not listed.

One difference from the in-process barrier is declared, for a build's apply and a teardown's alike: a `PublishXml` that
names a held table beside an unheld one is refused unsent (`gate-scope-refused`), where the in-process barrier sends it
without the held table. The session prepares its call before the barrier screens it, and a prepared call is not
trimmed (`engine/gates/final-leave.js`; `scripts/tests/decided-dispatch.test.js`). It is a backstop, not a path: a
build asks the barrier per table before it records a publish and again before it sends one, and its managed
publisher publishes one table per request (`scripts/tests/managed-publish-once.test.js`, "under a hold the build
composes no publish naming the held table beside another"; `scripts/tests/publish-scope-real-bundle.test.js`, "a held
table is left out of the tables published before the app"); a teardown's reset publishes ask per table first
(`scripts/tests/teardown-apply-routes.test.js`).

Closed, each by the tests named (and only as far as they drive it):

- what a screen answers is read once, closed, into the run's decision (pass, withhold, trim), and every local
  answer is generated by the gate from that decision — a thenable, an accessor or an unknown shape is refused
  (`engine/gates/leave-loop.js`; `scripts/tests/gate-dispatch.test.js`);
- holds and pins are read again at each exit, after the last outside code of a pass: a barrier whose count of
  changes moved meanwhile recomputes the pass, at most a fixed number of times, then refuses
  (`engine/gates/leave-loop.js`);
- a write is decided again after its dispatch observers ran, each gated request is held to the credential issued
  for its own attempt and to the mode (text or bytes) it was admitted in (`engine/gates/final-leave.js`;
  `scripts/tests/gate-claim-ownership.test.js`);
- a carrier is handed down one edge at a time: a layer below that hands it back into a view or a front it
  already passed through is refused there, and the call leaves once (`engine/context/scope-lineage.js`);
- a dashboard create receipt's identity is computed by the gate on its own copy of the bytes that leave — a
  direct POST to `systemforms` read as one canonical path, its `formid` the root, its canonical-JSON hash the
  receipt's, through the connection it was issued for; a receipt POST whose path the gate cannot read as one is
  refused. A reply is acknowledged, or noted not started, only when it is complete and of its kind (a 200, 201 or
  204; a status of 400 or more) and the kit answers exactly `true` (`engine/gates/dispatch-facets.js`);

- a call's claim is minted at each controlled ingress (the view's method, the SDK's own entries, an entry-checked
  read) before its options, the URL port, the body's serializer or a composed policy run, reserves the publish
  permit then, and is let go once on every exit that does not leave, in the same turn; a ticket carried by options
  other than its own call's is refused unsent (`engine/gates/claim.js`; `scripts/tests/gate-claim-ownership.test.js`);
- what leaves is built from the admission's own facts after the pin screen, which is shown a frozen copy: an owned
  header snapshot (no caller list or object is referenced), and later-derived headers only from a closed list
  (the client's Authorization and Content-Length, and its Accept and OData-version defaults at their own values), each
  checked at the handoff; header values are compared typed, in the admission,
  at the handoff and in the trim adapter;
- for a session that sends through its own port (`handoffCheck`), every attempt (a retry and a 401 re-send
  included) makes both forms of its port call first — the one the gate expects and the one the transport prepares
  (header form and body bytes). Then, in one stack with nothing awaited: the callbacks (the session's policy and
  observers, then the gate's workflow recheck and create pins), then one block over owned data (closure and
  signature, the run's liveness, sent once, the derived headers held to the credential issued, the prepared call
  compared with the expected one), the books, and the captured send. Nothing is encoded or normalised after the
  last callback. `engine/tests/hand-off-path.test.js` derives that path from source as far as the captured port
  method, with planted awaits, callbacks, second senders, a late normalisation and a late encoding as its negative
  controls; `scripts/tests/hand-off-order.test.js` observes the same order on a real session. Both read this code
  path; neither proves what a port does with the call.

Not proven by these: a booked send shows the request was handed to the port, not that the port accepted it or wrote
its bytes; and a consumer that hands its own socket to the fence (`fence`) is checked up to that socket, which
encodes the request itself.

The list only shrinks. A test in the same file fails when a known-gap test and the list differ, or when the
list is longer than its ceiling (now 0); an opening found later is closed, not listed. The final-leave choke
point shared by every facet holds these:

- (a) the logical call is reserved at its first engine-side entry, before body serialization and before
  composed policies run;
- (b) the gate owns copies of the body and of the effect-bearing headers, taken at admission, and builds
  what the socket receives only from them;
- (c) every caller-supplied answer (a screen decision, an ownership reader, targets) is validated as a
  closed plain value: thenables, accessors and unknown shapes are refused;
- (d) barrier state (holds, pins, windows) is read again synchronously inside the choke point, immediately
  before the socket and immediately before any refusal or withheld notification;
- (e) ownership and targets are computed by gate code on the final bytes;
- (f) a request is acknowledged only for what (b)–(e) checked.

## The SDK bundle's typed outcomes: no known gap

The vendored SDK bundle (since 2.30.0) answers a push with typed outcomes, and `engine/transport/push-result.js` reads
them. Every consumer opening that `scripts/tests/push-consumers-differential.test.js` once pinned as a known gap is
closed: its list of known gaps is empty and its ceiling is 0. A gap found later is closed in the change that finds it,
never listed. Each closed gap's test runs on the vendored bundle and asserts what now happens.

What a push made comes only from its completed answer. A create path that hands the SDK's answer on
(`scripts/host/creates-passthrough.js`), the checked push (`engine/contract/declared-reconcile.js` `pushChecked`) and the
stable create port read an adopted or unchanged row as a match, never a create: the row is bound as adopted, so no
created origin is recorded for it and a later teardown does not count it as the build's to remove. A form or dashboard
whose push wrote nothing records no root and no child as created. A push that may have written carries its receipt —
the ids written for certain, the write not known, the workspace's recording state, and the server's and the workspace's
causes (`engine/support/push-facts.js` `writeReceiptOf`) — and an enrichment whose manifest the workspace did not record
stops naming every view it cannot vouch for.

Closed earlier, each by a test in the same file that runs on the vendored bundle: the limiter reports a final outcome in
flight over a first-in-time failure that would run the attempt again (`engine/support/map-limit.js`); a failed app-pin
repair answers the repair push's final error; a page create answered final keeps that verdict in its pending record
(`final: true`, `scripts/host/page-ownership-records.js` `recordPageVerdict`), so no later build sends it again — the
page backend refuses a resumed create that carries it (`GENPAGE_CREATE_FINAL`) until the page is reviewed and the
record removed; a form or view create answered final holds its table on the invocation's publication barrier before
the attempt's error is chosen, so neither the halt's settle nor a later attempt publishes that table; and the default
views' enrichment is deferred and inspected on every route of an SDK that answers typed outcomes
(`engine/features/views/default-view-enrich-step.js`) — a table held for a view that may hold an unrecorded write is not enriched
again by the invocation, and the teardown's own reset of such a view stops the run, not ok, before any relationship
delete (cause `write-unrecorded`). The hold outlives the invocation: an applied build also writes it to the workspace
(`scripts/host/default-view-holds.js`, `default-view-holds.json`, keyed by the environment's origin fingerprint), every
later build of that workspace loads it into its barrier before its first phase, and a later teardown stops, not ok, before
its first step. It is released by hand, as a page verdict is: fetch the view with overwrite, review it, then remove its
entry.

These are not one consumer's gaps. A final outcome has to veto the whole attempt: the limiter's other workers, the
outer retry, publish, clean-up and a restart. That is built once at the run level, on the write composition root.
The invocation's publication barrier carries ONE registry of final outcomes (`engine/support/push-facts.js`
`noteFinalOutcome`, `finalOutcomesOf`). It is filled at one choke point: on an SDK that answers typed outcomes, the
build's provisioning SDK has its `pushArtifact`, `pushPrepared` and `pushAll` read where the build chooses that SDK
(`engine/managed/final-outcome-veto.js`, installed by `sdk-build.js` `createCallInputs`, on the same object so the lease
still knows its base by identity). A final answer, thrown or returned by value (a partial row, a batch item), is written
to the registry and its publish scope (its table, or a dashboard by its id) blocked on the barrier before the caller
sees it — so before the limiter chooses the attempt's error, before any phase's catch, and for every later publish and
the clean-up after the last attempt. The outer retry (`build-model-app.js`) never runs an attempt again once the
registry holds an entry, whatever error the attempt reports. A failed app-pin repair answered final by value throws
that final error as a thrown one does (`engine/features/app/app-pin-recovery.js`).
On an SDK that answers typed outcomes, the transport sends each write once, decided before its first dispatch: the
SDK facade marks every write that SDK sends (`engine/transport/push-result.js` `sendsWritesOnce`, on the options object
itself so a gate's ticket and the request scope stay on it), and the client sends a marked write once but for a service
protection refusal that asked for a wait (`Retry-After`), a 401 and a send proved never to have left
(`engine/transport/answer-evidence.js` `writesOnce`, `refusedUnstarted`). A 5xx, a deadlock victim, the customization
lock's 429, a 408 and a lost answer are handed back as they came. Today's bundle marks nothing, so today's transport
re-sends as it always did. Two readers follow the same rule. A create's HTTP 429, which that SDK types unknown, keeps the build's own
words for it on every route (`engine/support/push-facts.js` `answerBeneath` hands `rateLimitedCreate` the client's
answer). A page write the service protection limits declined to start (HTTP 429 with `0x80072322`, `0x80072321` or
`0x80072326`) is the one write answer still waited out and sent again, and only when it carries a `Retry-After` that asks for a wait
(`engine/features/pages/typed-push.js` `refusedToStart`); any other 429 at a page write, the customization lock's
among them, stays final and is sent once.

The list stays empty. A test in the same file fails when a known-gap test is registered, or when the list is longer than
its ceiling of 0; its negative control plants an unlisted gap and shows it caught.

## Teardown stops at the first survivor

A teardown step whose deletes are conditional (a handler marked `guarded: true` in `host/sdk-teardown.js`; none is yet,
so today's results are unchanged) reads each answer through `engine/teardown/delete-outcomes.js` as one of five classes:
deleted, absent (only on a confirming read of that exact row), foreign (kept on purpose, never inferred from a 5xx's or a
transport failure's text), protected (an owned row that changed) or unresolved (an owned row whose fate could not be read:
no concrete version, a 401/403, an answer that proves nothing, a listing that is not whole). The classification is total
and fails closed.

A protected or unresolved owned row ends the teardown at the step that met it: nothing after it runs — no other delete, no
parent, table, choice or solution delete, no evidence clean-up. The run is incomplete with a nonzero exit, names the kept
row and its cause, keeps the tombstone and the page evidence, and refuses `--clear-workspace`. Nothing about the survivor is
persisted, so no store is opened and no file is read or written for it: a re-run reads live state again and stops again
while the row is still changed.

The rule holds by construction, through one run guard (`engine/teardown/run-guard.js`) per run:

- **Every effect goes through `guard.effect`.** That covers every delete, resolve, listing and confirming read, every
  publish (the deferred flush in `finally` too), deferred form settling, page bookkeeping, evidence writes and manifest
  removal. `guard.stop` records the survivor first, before any bookkeeping or I/O, and latches; after that `guard.effect`
  runs nothing and returns a typed `STOPPED` marker. An error thrown during or after a stop cannot replace the survivor:
  the result always carries `survivors`, and the command-line follow-ups only read it.
- **A source scan proves it.** `scripts/tests/helpers/teardown-effects.js` fails when an SDK send, a resolve/delete/confirm
  call, a workspace or record writer, or a publish in the runner is reachable outside `guard.effect`. Its `PURE` allow-list
  names the few helpers that are handed the SDK or a sink but perform no effect: capability checks, text formatting and
  in-memory bookkeeping.
- **The plan is checked before the first effect.** Every guarded child must come before every step that would cascade
  over it. A guarded relationship from a table to itself, which today is scheduled after its table, makes the plan refused
  rather than run as `table → relationship`. Which kinds are guarded is read once and frozen, so discovery cannot change
  it. Once any kind is guarded, the evidence clean-up is moved after the last step.
- **Listings are validated to the leaf.** A listing whose envelope or any member is not a whole row (`{}`, `null`,
  `kept: [{}]`) is unresolved. "Undeletable" and foreign come only from a signal positively identified for that operation.
- **One id, one attempt.** A run-wide id map is consulted by every handler. A second resolution of an id is "already
  handled".
- **Only an acknowledged delete consumes evidence.** Pending-create evidence is consumed only by a delete this run sent
  and the service acknowledged. Proven absence never consumes it. When a later stop happens, what earlier steps already
  settled is reported under `settled`.

With no kind guarded (today) the guard is a pass-through. It keeps the same plan and adds no promise turn (`effect` is
synchronous, which the scheduling-marker test proves). Unguarded duplicates are sent again, as before, and pending
creations are consumed as before. The run-wide map and acknowledged-only consumption apply once any kind is guarded.
Tests: `scripts/tests/teardown-delete-outcomes.test.js` and `scripts/tests/teardown-run-guard.test.js`.

## The structure doc

[current-structure.md](current-structure.md) is generated by `scripts/tests/helpers/architecture-map.js`.
After a change that moves modules or many lines, run

```bash
node scripts/tests/helpers/architecture-map.js --write
```

and commit the result. `architecture-docs.test.js` fails when the doc drifts.

[test-map.md](test-map.md) is generated the same way from the test stamps (AGENTS.md "Test stamps"), with
`node scripts/tests/helpers/test-stamps.js --write`; `test-stamps.test.js` fails when it drifts.

## The capability ledger

The restructure promises that nothing the local CLI does today is lost. [capability-ledger.json](capability-ledger.json) makes that a
test: it lists every capability that exists today and, for each, what serves it (an engine operation `op:<id>`, an entry script
`script:<name>`, or `agent` for a skill step no script of ours performs), the profile entry that classifies it (`operations.<id>` or
`features.<key>` in `engine/profiles/*.json`) and at least one test that exercises it. Its sections and where each is read from:

| Section | What exists today, read from |
|---|---|
| `documented` | the `###` sections of [app-builder-capabilities.md](../app-builder-capabilities.md), with the evidence mark each ends in |
| `specFeatures` | the App Spec keys the validator and linter read (their source), and `engine/contract/spec-features.js` |
| `featureFlags` | `KNOWN_FLAGS` in `scripts/host/feature-flags.js` |
| `scripts` | every `scripts/*.js`, with the flags it accepts: probed from the script itself (`helpers/flag-probe-preload.js` replaces `validateFlags` and records the list the script hands it); for a script that parses its own argv, `sourceFlags`, checked against its source |
| `hooks` | every hook `hooks/hooks.json` runs (no engine profile classifies a hook, so their `profile` is empty) |
| `journeys` | the `##`/`###` headings of the app-builder and genpage skills' journey documents, each a `journey` or `guidance` |

For each flag and subcommand of a script, `passedBy` names a test that actually runs the script with it — a recording under
`scripts/tests/golden/` whose argv has it, or a test block that drives the script and passes it as a quoted literal
(`'--workspace'`, `"--env=…"`). A test that only mentions the script does not count. The check fails when the named test stops
passing it; a flag no test passes yet is listed under `untestedFlags`. The ledger reads flags and test text, not behaviour, so a flag
that is still accepted but ignored is caught only by a test that asserts what the flag changes.

`scripts/tests/capability-ledger.test.js` fails when something that exists has no row, when a row names a script, operation,
profile entry or test that does not exist (or a test that never mentions the row), when a script or flag disappears without
being marked retired with a reason, and when the `local` profile turns off anything a row uses. Each message says what to do.

After adding a script, flag, App Spec section, documented capability or skill heading, run

```bash
node scripts/tests/helpers/capability-ledger.js --write
```

It adds the new rows, refreshes what it can derive (a script's flags, the operations it calls, the flags no test passes —
`untestedFlags`, a list that should only shrink) and leaves `"TODO"` for what a person decides. It never removes a row: to
remove a capability on purpose, set `"retired": "<why, and what replaces it>"` on its row, or add the flag to the row's
`retiredFlags` with the reason.

The helper is plugin-agnostic: `helpers/capability-ledger.config.js` says where this plugin's capabilities are read from. The PCF
plugin carries verbatim copies of `capability-ledger.js` and `flag-probe-preload.js` (checked by `scripts/validate-plugin-copies.js`)
with its own config and ledger (`plugins/pcf/docs/capability-ledger.json`), so an edit to either helper is copied there in the same
change.
