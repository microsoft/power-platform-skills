# Architecture docs

What the model-apps plugin's code looks like today and the checks that keep it from getting more tangled.
Every page here describes code that exists. A design that has not been built does not go here.

| Page | What it covers |
|---|---|
| [current-structure.md](current-structure.md) | A measured map of today's layers: entry scripts, library modules grouped by responsibility, the vendored SDK boundary, where state lives on disk. Generated from the code. |
| [guardrails.md](guardrails.md) | The architecture ratchet tests, what each one measures, how to run them and how to lower a baseline. |
| [adr/README.md](adr/README.md) | Architecture decision records: the format and the index. |

For how the two skills flow end to end, see [../architecture.md](../architecture.md). For per-component
behaviour and conventions, see [../../AGENTS.md](../../AGENTS.md). For how to review a change, see
[../../REVIEW.md](../../REVIEW.md).
