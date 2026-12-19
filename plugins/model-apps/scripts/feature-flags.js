#!/usr/bin/env node
'use strict';

// The feature-flag command line the skills, the agents and the README run, so an LLM-driven step can gate on the exit code:
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" <flag>   -> prints "enabled" + exit 0, or "disabled" + exit 1
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js"          -> the usage line on stderr + exit 2
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" --list   -> every known flag's state, status and source, then a warning per bad
//                                                             entry of feature-flags.json on stderr; exit 0
// The flags, their precedence and the file checks are engine/contract/feature-flags.js; host/feature-flags.js is their Node binding (process.env,
// read when a decision is made, and the plugin root's feature-flags.json) and holds the command line, which it runs when this file is the module
// Node started with. The command line stays in the binding rather than here so that the binding - which the verify and teardown readers load -
// never requires an entry script, its exports stay what its importers had, and scripts/lib/feature-flags.js - the path released versions gave,
// kept for the commands they wrote - answers the same through it.

require('./host/feature-flags.js');
