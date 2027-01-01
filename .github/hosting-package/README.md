# What a host builds against

The model-apps engine runs in a service as well as on a maker's machine (`plugins/model-apps/docs/architecture/hosted-operations.md`). A
service is not always written in JavaScript, and it takes a release instead of this source. This folder holds what such a host needs to
build and check its own side. Nothing here is part of the installed plugin.

| File | What it is |
|---|---|
| `build.js` | Builds the package of one commit, and checks a package |
| `assemble.js`, `manifest.js` | What `build.js` runs: the files, and the manifest that names each by its hash |
| `manifest-schema.json` | The form of the manifest, as the hosting contract has it |
| `schema-check.js` | The small JSON Schema checker used here and by the tests |
| `engine-schema.json` | JSON Schema (2020-12) of every request a hosted engine takes, every answer, every error, and the ports each call needs. Generated, never edited |
| `engine-schema.js` | Makes it from the engine's own descriptors: `--write` rewrites it, `--check` says whether it is current |
| `port-shapes.js` | The shape of each port, for `engine-schema.js` |
| `hash-examples.json` | Values with their canonical text and SHA-256, and values that must be refused, for a digest that two languages compute |
| `cases.json` | The cases of the hosting contract that are shown in this repository: by what, and what is still missing |
| `portable-cases.json` | Cases as data: a request, the replies of an environment, the exact answer, the exact requests |
| `portable-runner.js` | Runs one of them in the realm of the engine, also in the script engine of a service |

## Take a package over

```
node .github/hosting-package/build.js --commit <40 characters> --out <new folder>
```

builds the package of that commit and prints its release name and the hash of `manifest.json`. The same commit gives the same bytes on every
system. No workflow publishes a package. CI builds one on Linux and on Windows, fails when they differ, and keeps the files for some days.

A service takes the files in by a pull request of its own:

1. Choose a commit of `main` and write it down.
2. Build the package of that commit. An artifact of CI may be used instead only when its manifest has the hash your own build printed: a hash
   inside an archive proves nothing about the archive.
3. Commit the files, and beside them the commit, the release name and the manifest's hash.
4. When it loads them, check the manifest against that hash, each file against the manifest, and what `packageProblems` in `manifest.js` checks,
   before any of the code runs.

Check a package with the files of its own commit: what an operation needs is compared with what the engine beside `manifest.js` declares.

The way back is the package that was pinned before.

## Read the schema

- `request.<operation>`, `result.<operation>` and `answer.<operation>` are under `$defs`; `answer.refused` is the answer to a name the engine
  does not run; `error.<CODE>` is one error with its details.
- **A result field that is not `required` and absent is not known.** Never read it as false, zero or empty. A field that is `required`, or that
  goes with a value of another one (`if`, `then`, `else`), is always there: the engine gives no answer without it.
- **A list is whole.** The engine never shortens one. A list over its bound, or with an entry it can not state, gives a failure instead.
  Only findings are cut, and they say so (`count`, `truncated`). More refusals or notices of one kind than can be read are one entry that says
  how many (`count`); one without a `count` is one thing.
- Decide by `code` and `details`, never by a `message`.
- A request is `op` and `input`, nothing beside them. The engine itself passes over another member; a host has no reason to send one.
- `x-operations` says what a call is handed beside its request: `services` once for the engine, `invocation` and its `ports` with each call.
  `later` are ports needed only when the named condition holds.
- `invocation.<operation>` and `port.<name>` say how to write them. A function is `x-method`: what it takes, what it answers, and whether it
  answers a promise. `port.http` has two forms: the engine signs with `tokens`, or the host signs reads for its `issuance`.
- What a shape can not say is in the comments of `plugins/model-apps/engine/ports/`: read `http.js` before you write a `send`.

## Read the hashing examples

Everything in `accept` gives that text and that digest. Everything in `refuse` is refused before anything is hashed, by the `rules` at the top.
This engine makes no digest yet, so its side of `refuse` has **not run**. A test here only holds each example to the fault it names.

## Run the cases

A host offers an operation only when every case that applies to it is `proven` here, and its own cases too. `partly` and `open` are not passed.
The list is about the package alone. Where the host has a part in the same case, `host` names it: the host proves that on its own side, and it
neither holds up nor replaces the proof here.

Run the portable cases in the script engine you use: evaluate `engine.js`, the SDK file and `portable-runner.js` in one realm, hand over a case as
text, and read `passed`. They are recorded from real runs over the test environment of the suite. To record them again, from
`evals/model-apps/suite`:

```
node scripts/tests/helpers/portable-cases-record.js --write
```

## When the engine changes

A change that moves the wire fails `scripts/tests/hosts/hosting-package-schema.test.js` in `evals/model-apps/suite`. The generated file says what
its sources say; that the engine does the same is what the tests run it for: every sample-data plan of the suite, every error code, and each port
changed one member at a time. Run

```
node .github/hosting-package/engine-schema.js --write
```

and read the difference as a host would, requests and answers apart:

- A new optional member of a request is an addition: an older host need not send it.
- A new member of an answer is not. Every object here is closed, so a host that checks answers by its older copy refuses it.
- A new required member, a member or a value that went away, a new value in a closed list, a narrower input or another meaning needs a look at
  every host that is out there.

Say in the pull request which it is.
