'use strict';

// Whether a human is reachable on the other end of this run: the Node binding of engine/contract/interaction-mode.js (bound for
// engine/contract/interaction-mode.js), which holds the decision and its reasons — the `--non-interactive` flag first, then
// POWER_PLATFORM_SKILLS_NONINTERACTIVE, then attended. The one thing only Node has is the process's own environment, read here
// when a caller names none, exactly as before the split; every export keeps its name and its answers.
const mode = require('../../engine/contract/interaction-mode.js');

function resolveInteractionMode(opts = {}) {
  return mode.resolveInteractionMode({ argv: opts.argv, env: opts.env || process.env });
}

module.exports = { envTruthy: mode.envTruthy, resolveInteractionMode, NONINTERACTIVE_ENV: mode.NONINTERACTIVE_ENV };