# Comparison with the released version

Runs the model-apps and pcf plugins of any commit beside the version makers have today, and reports every difference that no reviewed list
explains. It finds what a test of the new version alone cannot see: a command that answers differently, an app or a stopped build of today's version
that the new one cannot continue, an App Spec it no longer accepts, a file left with other permissions.

Everything runs on a stand-in service with made-up data. Nothing reaches an environment, needs a secret or sends usage data.

| Check | What it does |
|---|---|
| `surface.js` | Records scenarios of every command and option of both plugins on both versions, and compares output, exit code, requests, programs, waits and files, and when each hook starts. Also reports a credential, request address or private folder that only the new version lets out. |
| `cross-version.js` | Lets one version open what another left behind, in both directions: a finished app, a build stopped at a chosen request, a row repair, a control project, an app handed on twice. |
| `spec-check.js` | Has both versions judge about 5,500 App Specs as a build (with and without `--sample-data`), lint, `spec.validate`, a teardown, a verification and a preview do. Reports those the released version accepts and the new one refuses. |
| `controls.js` | Plants faults on purpose. Each check must notice its own, or the result does not count. One runs the real commands of 2.30.0, 2.31.0 and 2.31.1, where such a fault was. |
| `short-check.js` | The short form for every change, on Linux: the suite's scenarios, `spec-check.js`, the documented command lines and six hand-overs. |

`merge.js` puts the parts of a full run together, judges the App Specs and says the verdict. `baseline.js` holds the released version to `main`.

## Run it

**In full** (22 parts and a judge on Windows): start the workflow `model-apps-release-comparison` by hand and give it a whole commit id.

```
gh workflow run model-apps-release-comparison.yml -f commit=<40 characters>
```

It also starts by itself on a pull request that changes the version of either plugin, once it is no draft: that is what a release is here. A first job on
Linux tells that before any Windows job starts. A pull request that changes only the tool runs the controls, in one job. The tool comes from the branch the
workflow is started on, the plugins from the commit you give.

**The short check** runs in `model-apps-script-tests` on every model-apps change.

**On your machine**, for a few scenarios or states: with Node 26.15.1, which the full run uses, and from an ordinary Windows account, not the built-in
Administrator, for whom Windows writes access lists in another way.

```
$env:COMPARISON_ROOT = 'C:\r'      # a short path; the versions' checkouts and the results go there
node .github/release-comparison/surface.js --head HEAD --plugin model-apps --match data-fix-plan
node .github/release-comparison/cross-version.js --head HEAD --states built --commands verify,rebuild
node .github/release-comparison/controls.js --head HEAD --only rules
node .github/release-comparison/spec-check.js --head HEAD
```

`--head` takes a commit: what is not committed is not compared. The commits in `released.json` must be there (`git fetch origin main`).
`cross-version.js` alone also ends red for what the released version does in the same words, and says so; only `merge.js` leaves that out of its
verdict. Remove the checkouts afterwards with `git worktree remove <folder>`.

## Read a result

The summary of the run and the artifact `judged` hold the verdict.

- **`UNDER TEST` and `RELEASED`** name what was compared: version, commit, and the git id of each plugin folder. The verdict holds for every commit with
  the same two folder ids, a squashed merge for example: `git rev-parse <commit>:plugins/model-apps`.
- **`Nothing red.`** Every expected cell, scenario, control and App Spec was judged, and every difference is explained. **With `SELF-CHECK` behind it, the
  released version was compared with itself: that says something of this tool, and nothing of a release.**
- **`RED … not reviewed`** A difference no list explains. Either the plugin is wrong, or the change is meant and needs a row.
- **`RED … stale`** A row that explains nothing any more. Delete it.
- **`RED cell P>T <state> <command>`** The new version (T) cannot open what the released one (P) left; `T>P` is the way back, and `relay` an app handed
  on twice. R is the version before the released one. `refuses cleanly` changed nothing; `CRASHED` and `TIMED OUT` are no refusals.
- **`RED … comes out, and not of the released version`** A credential, a request address or a private folder in an output or a file.
- **`RED specs refused now`** (`REFUSED NOW` in the short check) App Specs the released version accepts and the new one refuses: how many, by which
  commands, what is said, and one of them. `accepted now, refused before` is only told, never red.
- **`NOT COMPLETE`**, **`INCOMPLETE`** A part is missing, hung or ran something else. Run it again; this says nothing about the plugin.
- **`NOT DECIDED HERE`** The machine was too slow for one check. Run that part again.
- **`BASELINE …`** `released.json` does not name the version that `main` has.

## Explain a difference that is meant

First look at it: `surface.json` in the artifact holds the exact values, and the recordings beside it what stands around them. **If the change is not one
you meant, fix the plugin.** A list entry only for one you can give a reason for.

1. Download the artifact and judge it again on your machine, with the lists of your checkout:
   `gh run download <run> -n judged -D judged`, then `node .github/release-comparison/merge.js --rejudge judged`.
2. `rows-again.txt` in its `surface-…-merged` or `pcf-…-merged` folder has a row for each difference. Move the ones that are meant to
   `reviewed/windows.json`, under `rows`, and put the name of a reason in place of `"?"`.
3. Write that reason under `reasons`: `why` it is right, who is `affected`, the `changelog` line or `null`, and the `test` that holds it.
4. Judge again until nothing is red.

For the short check, the artifact `release-differences` has `rows.txt`, and the list is `reviewed/linux.json`. It adds to the suite's
`approved-changes.json`; an entry there that is spelled for Windows, or that a later change overtook, is named under `supersedes`.

A cell goes from `cell-rows.txt` into `reviewed/cells.json`, with the words of its one refusal or failure. Another failure of that cell is red.

A rule that refuses specs on purpose is **one row** in `reviewed/specs.json` for all the specs it refuses in the same words: copy it from
`specs-rows.txt`. It holds their number and a digest of which they are, so the same words for one spec more, or for another one, are
red again. Look at those specs before you write the new number. New specs in the suite can be the reason too.

## Move to the next release

When a release is merged:

```
node .github/release-comparison/next-release.js <its commit on main>
```

It takes only the commit that brought the versions `main` has now. Commit the result, and start the full run once with the same commit and
`-f self-check=true`: nothing may be red. The next release cannot be compared before this is done, or as part of it.

What the release refused first is no news beside itself. To hold a fix of it to the version before, run `spec-check.js --head <commit> --before`: it uses
no list and tells every group.

`released.json` is the only place that names the released version. That command also **empties the reviewed lists**: their rows explained differences from
the last release, and none of them is a difference from this one. Each list names the release it belongs to, and one that was left behind is refused, so an
old row can neither pile up nor hide a new difference. Of the suite's `approved-changes.json`, which is only ever added to, the short check reads just what
was added since the release.

## Not covered

- Windows' built-in Administrator. Makers run as normal users.
- Installation by the real hosts, and macOS.
- What no recorded scenario does, what a build refuses only after it has asked the environment, and any rule that none of the specs meets.
- A pull request that changes this tool or its workflow to say something else: that is for its reviewer to see.
- The states listed under `NOT_COVERED` in `lib/states.js`.
