'use strict';
// An engine read as the command line's host reads its own (scripts/host/engine-node-core.js hands the internal factory the command
// line's reading, scripts/host/command-line-redaction.js), over ports a test makes: for a test of the engine's boundary that pins
// what a command line is answered — the very values of a run that obtained no token, the Error itself as the cause. The public entry
// (engine/index.js) composes no such engine: a host that embeds the engine is read by the engine's own rule.
const { createEngineWithProfile } = require('../../../../../../plugins/model-apps/engine/create-with-profile.js');
const PROFILES = require('../../../../../../plugins/model-apps/engine/profiles/index.js');
const { openCommandLineReading } = require('../../../../../../plugins/model-apps/scripts/host/command-line-redaction.js');

/** `createEngine(ports, { profile, ...options })` of engine/index.js, with the command line's reading. */
function createCommandLineEngine(ports, { profile, ...options }) {
  return createEngineWithProfile(ports, PROFILES[profile], options, { redaction: openCommandLineReading });
}

module.exports = { createCommandLineEngine };
