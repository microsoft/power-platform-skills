# Comparison with the released version

Runs the model-apps and pcf plugins of any commit beside the version makers have today, and reports every difference that no reviewed list
explains: a command that answers differently, an app or a stopped build of today's version that the new one cannot continue, an App Spec it no longer
accepts, a file left with other permissions. Everything runs on a stand-in service with made-up data. Nothing reaches an environment, needs a secret or
sends usage data.

| Check | What it does |
|---|---|
| `surface.js` | Records the suite's scenarios, selected working commands and every hook on both versions, and compares output, exit code, requests, programs, waits and files. Also compares the list of what each command accepts, and when each hook starts. |
| `cross-version.js` | Lets one version open what another left behind, in both directions: a finished app, a build stopped at a chosen request, a row repair, a control project, an app handed on twice, and one downloaded, edited, rebuilt and downloaded again. An edit counts only when the service holds it, saved and published. |
| `rows.js` | Runs whole scenarios with sample rows, and others that stop part way: a lost answer, an insert that arrives late, a second account, a renamed row, a failed key, a publish that was refused. Compares after every command what the maker sees and what is on the service. |
| `spec-check.js` | Has both versions judge about 5,500 App Specs as each command does. Reports those the released version accepts and the new one refuses. |
| `controls.js` | Plants faults on purpose. Each check must notice its own, or the result does not count. One runs the real commands of 2.30.0, 2.31.0 and 2.31.1, where such a fault was. |
| `short-check.js` | The short form for every change, on Linux: the suite's scenarios, the App Specs and six hand-overs. |

`merge.js` puts the parts of a full run together, judges the App Specs and says the verdict. `baseline.js` holds the released version to `main`.

## Run it

**In full** (11 parts and a judge on Windows): start the workflow by hand with a whole commit id,

```
gh workflow run model-apps-release-comparison.yml -f commit=<40 characters>
```

or open a pull request that changes the version of either plugin and is no draft: that is what a release is here. A first job on Linux tells that, and stops
a release that names another baseline or lacks plugin changes `main` has. A pull request that changes only the tool, or the suite's recorder, runs the controls, in one job.

**The short check** runs in `model-apps-script-tests` when the model-apps plugin, its suite or this tool changes.

**On your machine**: with Node 26.15.1, which the full run uses, from an ordinary Windows account, and after `git fetch origin main`.

```
$env:COMPARISON_ROOT = 'C:\r'      # a short path; the versions' checkouts and the results go there
node .github/release-comparison/surface.js --head HEAD --plugin model-apps --match data-fix-plan
node .github/release-comparison/cross-version.js --head HEAD --cells "P>T built verify,cut-app"
node .github/release-comparison/rows.js --head HEAD --match rows-late
node .github/release-comparison/spec-check.js --head HEAD
```

`--head` takes a commit: what is not committed is not compared. Remove the checkouts afterwards with `git worktree remove <folder>`.

## Read a result

The summary of the run and the artifact `judged` hold the verdict. `UNDER TEST` and `RELEASED` name what was compared: version, commit, and the git id of
each plugin folder.

**Just before you merge a release, by hand**: bring the branch up to date with `main`, and compare both ids again. `git rev-parse HEAD:plugins/model-apps` and
`HEAD:plugins/pcf` must be those of `UNDER TEST`. If one is not, something reached `main` after the run: start the full run again. Nothing else stops you here.

| It says | It means | Do |
|---|---|---|
| `Nothing red.` | Everything expected was judged, and every difference is explained. With `SELF-CHECK` behind it, the released version was compared with itself: nothing about a release. | |
| `RED … not reviewed`, `REFUSED NOW`, `RED cell …: refuses cleanly` | The plugin answers, refuses or leaves something otherwise. | Fix the plugin, or explain the change (below). |
| `CRASHED`, `TIMED OUT`, `crashed`, `CRASH` | **Stopped**: the command ended without a decision, by an exception, a signal or a hang. That is no refusal, which is a decision in the command's own words with nothing written. | Fix the plugin. No entry can explain it, whichever version stopped. |
| `RED cell …: FAILS` | It decided too late: something was written before it failed, or work was lost. | Fix the plugin. No entry can explain it either. |
| `RED rows: never right` | With sample rows or a page: a row was added twice, is gone, was changed, is under another row or has another value than the App Spec says, or is not there and nothing says so; a command says that nothing was written and had sent a write; another person's page was written over unasked; or a fault the scenario plans was not met, so it showed nothing. | Fix the plugin. No entry can explain it, also where the released version does the same. One case is right and not red: somebody gave a row another sample row's name, and the build that added its own row again said so (`isTakenForAnother` in `lib/row-world.js`). |
| `stale`, `explains nothing` | An entry has nothing left to explain. | Delete it. |
| `NOT COMPLETE`, `INCOMPLETE`, `INVALID`, exit 2 | **The machine or this tool**: a part is missing, hung or ran something else. It says nothing about the plugin. | Run it again. Never write an entry for it. |
| `BASELINE …` | `released.json` is not what `main` has, or the branch is behind. | Move on (below), or update the branch. |

A cell reads `<writer>><reader> <state> <command>`: T is the version under test, P the released one, R the one before. Its evidence is
`cross-…-merged/cells/<cell>.json` in the artifact: every command line, its output, its requests and the files it changed. For a scenario it is
`…-recordings.json` beside `surface.json`; for App Specs, `specs-red.json` has the id of every spec of a group, and `specs.json` the specs.
For `rows.js` it is `rows-…-merged/rows/<T or P>-<scenario>.json`: what every command said and left. `lib/row-scenarios.js` says what each scenario is.

## Explain a difference that is meant

An entry holds for exactly what somebody looked at, there are no patterns, and it needs a reason in words. An example, from red to green. The run says

```
RED surface not reviewed: preview stderr added Preview written to preview.html
```

and the changelog says that `preview-app.js` now names its file. So it is meant:

1. `gh run download <run> -n judged -D judged`, then `node .github/release-comparison/merge.js --rejudge judged` judges it with the lists of your checkout.
2. `judged/surface-…-merged/rows-again.txt` offers `["?",["preview"],"stderr","added","Preview written to preview.html",1],`. Put it under `rows` in
   `reviewed/windows.json` with a name in place of `"?"`: `"names-its-file"`.
3. Under `reasons`: `"names-its-file": { "why": "The command says where the preview is.", "affected": "Who reads stderr.", "changelog": "…", "test": "preview-app.test.js" }`.
4. Judge again: `Nothing red.`

The short check offers `scenarios/rows.txt` in its artifact `release-differences`, for `reviewed/linux.json`, which adds to the suite's
`approved-changes.json` (`supersedes` names an entry there that no longer fits). A cell comes from `cell-rows.txt` into `reviewed/cells.json`, with the words of
its one refusal; only a clean refusal can be explained. A rule that refuses specs on purpose is one row from `specs-rows.txt` in `reviewed/specs.json`, with their number and a digest of which they are.
`rows-…-merged/rows-rows.txt` offers rows for `reviewed/rows.json`: `[reason, ["<scenario>/<command>", …], part, released, tested]`, one for a line that is new or gone, with every place it is
at, and a place twice where the line is there twice. A command that says or leaves something else than when it was reviewed is offered again, with the reasons its place had before.

Three things are told and not red, without an entry:

- **A hand-over that fails in the same way in the released version**: the same words, requests and files. It is a known fault, not a new one. The short check
  holds to this too, and prints it as `NOT RED`.
- **A crash on an App Spec that both versions have**: the same command, spec, class and words. The verdict counts them for each command.
- **The forms written side by side** when a build meets a form that an earlier, stopped build left unsettled (state `cut-form`): which of them it finishes,
  and which of the two quick forms it names, is chance. Only those creates, their files in the workspace and that name are left out; every other request, file
  and word must match the released version's.

## After a release

Whoever merges the release does this the same day; until then the next release is stopped by `BASELINE`.

1. On a branch from `main`: `node .github/release-comparison/next-release.js`. It reads from `main` which version makers have now and had before, and empties the
   lists: their entries explained differences from the last release. A list left behind is refused.
2. Open a pull request with that, and merge it when its one job is green.
3. Start the full run with the release's commit and `-f self-check=true`: nothing may be red.

To hold a fix to the version before the released one, run `spec-check.js --head <commit> --before`: it uses no list and tells every group.

## Not covered

- What no recorded scenario does, commands and options that are only listed or asked for help, and what a build refuses only after it has asked the environment.
- Installs from npm (so not `pcf-ci-build.js` and `regenerate-verified-icons.js`), installation by the real hosts, macOS, and Windows' built-in Administrator.
- Configuration items (environment variables, connection references, custom APIs), two processes racing for one lease, and a stop in the middle of a file write.
- Two cases in which the released version adds a sample row twice, and the one these scenarios were made with as well, so each would be red: a row the released version added is
  renamed in the app and a newer build runs; and rows without a key that are there already get names in the App Spec.
- Two builds that run at the same time. `rows.js` has the late insert of one arrive in the other, and no more; nor more rows than a few, or columns that carry money, dates or choices.
- State that versions before R wrote. The suite's own tests cover some of it.
- A pull request that changes this tool to say something else: that is for its reviewer to see.
