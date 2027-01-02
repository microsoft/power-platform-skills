# Reviewing a change to the model-apps plugin

How to review a pull request that touches `plugins/model-apps/` or `evals/model-apps/`, for a person or a
coding agent. It lists what is worth a comment, the shape every comment takes, and the invariants of this
plugin that a review must check. [`review-agents/`](review-agents/README.md) holds four focused reviewer
prompts built on this page.

## What to flag

Flag a change that can make the plugin do something wrong on a maker's environment or machine, or that
lets the code drift from a rule the plugin depends on:

- A write that can be sent twice, sent when it should not be, or reported as done when it is unknown.
- A read whose failure is taken as "nothing there" and leads to a write or a delete.
- A destructive step reachable without the gate that authorizes it.
- A contract (App Spec, plan document, CLI flags, a JSON result a skill parses) changed on one side only.
- Skill, reference or agent text that tells a model to do something the code refuses, or the reverse.
- A test that cannot fail, or that passes against a hand-written stand-in instead of the real code.
- Anything internal in a public file (see "Public-repo hygiene" below).

Do not flag style, naming taste, formatting, or anything a test or validator in this repository already
enforces; the architecture ratchets in [`docs/architecture/guardrails.md`](docs/architecture/guardrails.md)
and the hygiene tests fail on their own. Do not ask for a refactor the change did not need.

## The comment contract

Every comment says five things. A comment that cannot fill them in is a question, and is asked as one.

| Part | What it says |
|---|---|
| **Consequence** | What goes wrong, for whom, and how bad: "a re-run creates a second view", not "this looks risky". |
| **Evidence** | `file:line` in the diff, plus a concrete input, sequence or failing test that shows it. |
| **Root cause** | The rule that is broken (one of the invariants below, or a contract), not the symptom. |
| **Certainty** | One of: **Verified defect** (you ran it, or the counter-example is unambiguous from the code); **Contract-backed risk** (the code breaks a written rule here, the harm is likely but not shown); **Hypothesis** (plausible, needs the author to confirm). |
| **Stage** | When it bites: authoring (spec or plan), dry run, apply (writes to the environment), re-run or recovery after a failure, download or teardown, CI only. |

Suggest the smallest fix that removes the root cause. If you are unsure of the fix, say so and leave it
to the author.

## Group the review

Post the review in four groups, in this order, and leave a group out when it is empty:

- **Must fix** — a Verified defect or a Contract-backed risk at the apply, re-run or teardown stage, or a
  public-repo hygiene breach.
- **Should fix** — a real problem with a lower blast radius (a misleading message, a missing test for new
  behaviour, a doc that now says something false).
- **Follow-up** — worth doing, not in this change. One line each; no blocking.
- **Requires confirmation** — Hypotheses. Say what would confirm or rule out each one.

## Re-reviewing

On a new push, check every earlier comment against the new code before reading anything else, and say for
each one: fixed (where), not fixed (why it still applies), or withdrawn (what showed it was wrong). Then
review only what changed since the last review. Do not raise a new point about unchanged code unless it is
a Must fix that was missed; say that it was missed.

## Invariants to check

Each row is a rule this plugin depends on, where it is written, and what breaks it. Read the linked
section when a change is near it.

| Invariant | Where it is written | What breaks it |
|---|---|---|
| **Reads fail closed.** A read that fails, is throttled out, or cannot be parsed proves nothing; it is never taken as "absent". | `AGENTS.md`, the reconcile, download and teardown sections | `catch { return [] }` before a create or delete; treating a 404 from a wrong URL as "row gone". |
| **An unknown outcome is never retried blindly.** A write whose answer was lost is `outcome: 'unknown'` and is settled by reading, not by sending again. | `AGENTS.md`, the page-write and retry paragraphs | A new write error without `transient: false`; a retry loop around a POST. |
| **Retry is decided from structured facts, never from text.** Status, `error.code`, Node's error code, typed errors. | `host/retry-policy.js`; `evals/model-apps/suite/scripts/tests/build/halt-retry-policy.test.js` | Matching words of a message (the message quotes names a maker chose); a new `BuildHalt` with no retry policy. |
| **Some sends happen once.** A request the service may have committed is not re-sent by the HTTP client. | `sendOnce` rules in the HTTP clients; `AGENTS.md` | Routing a non-idempotent call through a client that re-sends on timeout. |
| **Destructive work is gated.** Removing what a maker has needs `--allow-destructive` or an approval record, and an unattended run never authorizes it. | `AGENTS.md`, the `--allow-destructive` paragraphs and the interaction-mode section | A new delete path that skips the gate; reading "no prompt" as "approved". |
| **CLI argument contract.** Every `scripts/*.js` declares its flags and validates them first. | `AGENTS.md` → "CLI argument contract"; `host/dataverse-auth.js` `validateFlags` | A new flag not in `known`; a boolean flag that swallows the next word. |
| **Agents are headless.** Plugin agents return `needs_input`; only the main loop asks the user. | `references/agent-interaction-contract.md`; repository `scripts/validate-agent-interactivity.js` | An interactive tool in an agent's frontmatter; prose that tells an agent to ask. |
| **Tests run through the real bundle** where the behaviour depends on the vendored SDK. | `AGENTS.md` → "Building & Testing"; the `*-real-bundle.test.js` files in `evals/model-apps/suite/scripts/tests/` | A test that mocks the SDK for behaviour the SDK owns, so an SDK change cannot fail it. |
| **Feature flags ship off.** A new behaviour behind a flag defaults off; the flag is flipped first and removed later. | `feature-flags.json`; `host/feature-flags.js` | A default of `true`; removing a flag and its off path in the same change that flips it. |
| **Copies stay identical.** Code copied into another plugin, and the bundled telemetry library, match their source. | Repository `scripts/validate-plugin-copies.js`; `evals/model-apps/suite/scripts/tests/architecture/telemetry-lib-copy.test.js` | Editing a copy and not its source, or the reverse. |
| **CI never sends telemetry.** A job that can run a telemetry-emitting script sets the opt-out variable. | `AGENTS.md` → "Telemetry"; repository `AGENTS.md` | A new workflow job without `POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: "1"`. |
| **Skill descriptions stay short.** Under 1,024 characters; process detail belongs in the skill. | Repository `scripts/validate-skill-descriptions.js` | Adding steps to a `description:`. |
| **Architecture does not regress.** Cycles, I/O reach, file size, entry-script size, skill coupling. | [`docs/architecture/guardrails.md`](docs/architecture/guardrails.md) | A baseline raised by hand without a reason in the PR. |

## Public-repo hygiene

This repository is public. In every added or changed line, check for: internal host names, repository
names or paths; real environment URLs, tenant or organization ids (use `https://contoso.crm.dynamics.com`);
pointers into documents a reader cannot open (review ids, plan numbers, round numbers); who or what
reviewed the change. `evals/model-apps/suite/scripts/tests/architecture/review-references-hygiene.test.js` and the repository's
`scripts/validate-no-real-environments.js` catch the common shapes; read for the rest.

## Test quality

- A new behaviour has a test that fails without the change. Ask how the author saw it fail.
- A test asserts what the user or the service sees (the wire calls, the JSON result, the exit code), not
  that a function was called or that a constant has its value.
- A fake is the narrowest seam that works: a fake HTTP server or the real bundle over a fake transport
  before a mocked module.
- No sleeping for time; inject the clock. No dependence on test order or on the OS temp folder being empty
  (use `evals/model-apps/suite/scripts/tests/helpers/temp-dirs.js`).
- A fixed bug has a regression test named for the behaviour, not for the ticket.

## Evidence gates

For changes in these areas, a comment that says "looks fine" is not enough: the reviewer records what was
checked.

| Area | Before approving, show |
|---|---|
| Writes, retry, recovery, local state (leases, snapshots, journals) | For each new or changed write: what happens if the process dies right after the send, and on the re-run. Name the test that drives that sequence. |
| Contracts and schemas (App Spec, plan, CLI flags, JSON results) | Both sides of the contract changed together: the validator, the producer, the consumer, the reference doc, and an old input still accepted or refused on purpose. |
| Skill, reference and agent text | The text matches the code it describes: every flag, file and outcome it names exists. Run the skill-routing or structural evals when routing text changes. |
| Code meant to run outside Node (an `engine/` folder, when there is one) | The layer test passes, and a test loads the module through `evals/model-apps/suite/scripts/tests/helpers/bare-context.js`. |
