# Architecture decision records

An ADR records one architecture decision that has been made and built: the problem, the choice, and what it
costs. It is written when the code that carries out the decision lands, in the same change, so the record
and the code agree. A proposal that has not been decided or built is not an ADR and is not committed here.

## Format

File name: `NNNN-short-title.md`, numbered in order, never renumbered.

```markdown
# NNNN. Title in the imperative ("Decide retries from structured facts, not message text")

Status: Accepted | Superseded by NNNN
Date: YYYY-MM-DD

## Context
The forces at play, with links to the code and tests that show them.

## Decision
What was chosen, in one or two paragraphs.

## Consequences
What gets easier, what gets harder, and which test or ratchet enforces the decision.
```

An ADR is not edited to change its decision. A new ADR supersedes it, and the old one's status says so.

## Index

None yet.
