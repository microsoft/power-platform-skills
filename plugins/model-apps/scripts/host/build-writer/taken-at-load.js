'use strict';
// The library functions the writer's steps, run and entry took when they loaded, while they lived in this folder (as
// scripts/tests/helpers/record-writer-library-calls.js records them): the receipt guard (the entry, whose old path is gone: the
// command's facade takes it), the configuration runtime and its sweep (the run) and the solution's provisioner (the steps). The writer now lives in the engine and is handed them as the
// command's defaults (host/sdk-build.js nodeWriterDefaults), so they are taken here instead, by whichever loads first: the command's
// facade, or one of the retained paths beside this file (each takes, when it loads, what it took then). A library export replaced
// after that does not reach a build, as it did not before the writer moved; one replaced before any of them loaded does.
// Process-wide on purpose: a module loads once per process, and so did each of these takes.
const taken = new Map();

// What was taken under `name` first; `value` when nothing was.
function takeAtLoad(name, value) {
  if (!taken.has(name)) taken.set(name, value);
  return taken.get(name);
}

module.exports = { takeAtLoad };
