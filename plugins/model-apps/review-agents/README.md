# Review agents

Four reviewer prompts for changes to this plugin. Each one reads a narrow set of files, answers a fixed
list of questions, and reports findings in the format of [`../REVIEW.md`](../REVIEW.md). They are plain
Markdown prompts for a person or a coding agent.

**They are not plugin agents.** A plugin host loads agents from `agents/` (the manifest in
`.plugin/plugin.json` declares no other agent path), and the repository's
`scripts/validate-agent-interactivity.js` scans `plugins/model-apps/agents` only. Files here have no
frontmatter, so no host can mistake one for an agent definition. Do not move them into `agents/`.

| Reviewer | Run it when the change touches |
|---|---|
| [boundaries.md](boundaries.md) | `scripts/**/*.js` (not tests), `hooks/**`, `engine/**` |
| [mutation-recovery.md](mutation-recovery.md) | anything that writes to Dataverse or to local state, retries, leases, teardown |
| [contracts-release.md](contracts-release.md) | the App Spec, plan or CLI contracts, JSON results, manifests, `CHANGELOG.md`, `feature-flags.json`, `scripts/vendor/` |
| [authoring-evals.md](authoring-evals.md) | `skills/**`, `references/**`, `agents/**`, `evals/model-apps/**` |

Run every reviewer whose paths the diff touches. Each asks different questions, so running two on one file
is not double work.

## Invoking one from a coding-agent CLI

Start a sub-agent (or a fresh session) in the repository root with a prompt like:

```text
Act as the reviewer defined in plugins/model-apps/review-agents/mutation-recovery.md.
Review the diff origin/main...HEAD. Read REVIEW.md in the same plugin first.
Report only findings in the format the file requires.
```

Give it the diff range, not a pasted diff, so it can read the surrounding code. To review a single
commit, use `<sha>~1..<sha>`. On a re-review, add the earlier findings and the new range, and ask it to
apply the re-review rule in `REVIEW.md` first.

A finding without a `file:line` and a concrete failing scenario is not a finding. Drop it, or ask the
reviewer to turn it into one.
