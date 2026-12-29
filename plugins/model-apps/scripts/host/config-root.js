'use strict';
// Where the plugin keeps this user's local state on this machine: POWER_PLATFORM_SKILLS_CONFIG_DIR, or ~/.power-platform-skills. Read at each
// call, as telemetry-config.js reads it, so a process (or a test) that sets the variable gets its own.
const os = require('node:os');
const path = require('node:path');

const configRoot = () => process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR || path.join(os.homedir(), '.power-platform-skills');

module.exports = { configRoot };
