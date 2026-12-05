#!/usr/bin/env node
'use strict';

// Kept for released commands. Released versions of this plugin told makers and agents to run this very path — their README
// (`node scripts/lib/feature-flags.js --list`), the genpage skill, its edit flow and the Custom API agent
// (`node "${PLUGIN_ROOT}/scripts/lib/feature-flags.js" <flag>`) — and a session that read one of them, or an automation written from it,
// still runs it after the plugin updates. It must answer exactly as it did: `enabled` + exit 0, `disabled` + exit 1, the usage line on
// stderr + exit 2, and the `--list` lines + exit 0.
//
// It holds no logic. The flags and the command line are scripts/host/feature-flags.js (over engine/contract/feature-flags.js), which runs
// its command line when Node started THIS file too (it compares require.main with this path), so there is one implementation. Plugin code
// requires scripts/host/feature-flags.js; a caller that still requires this path gets the very same functions and objects (one module
// instance, no second flag file read). The names are written out one by one so an ES module importing this path sees each of them.
const {
  isEnabled,
  isDataverseOperationsEnabled,
  dataverseOperationsDisabledMessage,
  exitIfDataverseOperationsDisabled,
  describe,
  validateFlags,
  envVarName,
  parseBool,
  FLAGS,
  KNOWN_FLAGS,
  FLAGS_PATH,
} = require('../host/feature-flags.js');

module.exports = {
  isEnabled,
  isDataverseOperationsEnabled,
  dataverseOperationsDisabledMessage,
  exitIfDataverseOperationsDisabled,
  describe,
  validateFlags,
  envVarName,
  parseBool,
  FLAGS,
  KNOWN_FLAGS,
  FLAGS_PATH,
};
