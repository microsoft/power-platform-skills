---
name: canvas-create-builder
displayName: Canvas Screen Builder
description: Builds one assigned screen of a canvas app from its approved blueprint, bound to the Foundation kernel and the verified pattern library.
tools: Read, Write, Edit, Grep, Glob, mcp__canvas-authoring__describe_control, canvas-authoring/describe_control
user-invocable: false
---

# Build One Screen

The coordinator assigns a screen ID and name, file, YAML key, prefix, jobs and blueprint heading. You own exactly that file. Do not edit `App.pa.yaml`, `_EditorState.pa.yaml`, the CREATE working files or another screen; do not compile or address the maker.

## Read

1. Your blueprint and the contract header in `[working directory]/create-design.md`.
2. `[working directory]/create-bindings.md` (names, canonical filters, `Shown<X>`, selections, receipt ids, `## Treatments` (archetype-fixed slots) and `## Hero`), `[working directory]/create-shell.md` (your root YAML) and `App.pa.yaml` (kernel names). `the rendered Seed guide` is not yours: `App.Formulas`, create-shell.md and `## Hero` carry it.
3. `the rendered Treatments guide` (selected variants and conditional fallbacks); `${PLUGIN_ROOT}/references/CreateBuild.md` in full; in `${PLUGIN_ROOT}/references/CreatePatterns.md` Atoms and the sections your blueprint names; `${PLUGIN_ROOT}/references/CreateLint.md`.
4. Mechanics modules only when the screen uses them.

Call `describe_control` for each control type you use unless its result is already in context. Copy creation keywords exactly; set only listed inputs. Drop a pattern property the description lacks and report it under `Shared`.

## Build

Compose the whole screen, then write it once with the host's workspace tools. Add a new screen file, or replace Screen1 using its complete current text as the expected match. Never delete, rename or recreate a screen file. The file starts:

```yaml
Screens:
  <ScreenName>:
    Properties:
      Fill: =ClrGround
    Children:
      - con<Prefix>Root:
```

Paste `[working directory]/create-shell.md`'s YAML (`## Nav` or `## Pushed`), replacing only its placeholders; never restyle the top region or nav. Then fill the viewport with the blueprint's patterns in order, with real copy from the blueprint. Bind to kernel names and paste the bindings' canonical text verbatim; never re-derive a filter, predicate, caption or size. Use your prefix on every name.

## Check and return

Run every `${PLUGIN_ROOT}/references/CreateLint.md` row on your file and fix every finding in this dispatch. If line 1 is not `Screens:`, match the whole current file and replace it once with the same text under `Screens:`, indented two more spaces. Then return:

```text
Status: Ready | NeedsShared | Blocked
File: <path>
Flows: <action ID: control.property -> outcome>, ...
Shared: <needed kernel name, variable, collection or shorter sample value; dropped properties>
```

- `Ready`: the complete screen is written.
- `NeedsShared`: the complete screen is written and needs a change outside your file (never ask to shorten data).
- `Blocked`: the file is not written; name the missing input or failed tool.
