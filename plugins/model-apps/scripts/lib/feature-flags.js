#!/usr/bin/env node
'use strict';

// Kept for released commands. Released versions of this plugin told makers and agents to run this very path — their README
// (`node scripts/lib/feature-flags.js --list`), the genpage skill, its edit flow and the Custom API agent
// (`node "${PLUGIN_ROOT}/scripts/lib/feature-flags.js" <flag>`) — and a session that read one of them, or an automation written from it,
// still runs it after the plugin updates. It must answer exactly as it did: `enabled` + exit 0, `disabled` + exit 1, the usage line on
// stderr + exit 2, and the `--list` lines + exit 0.
//
// It holds no logic, and it IS the implementation's export object, not a copy: require() of this path returns the very object
// scripts/host/feature-flags.js exports. A released caller that replaces a member through this path (a test preload that stubs
// exitIfDataverseOperationsDisabled, say) therefore reaches the plugin's own scripts, which require the host module, as it did when this
// was the module. The host module runs its command line when Node started THIS file too (it compares require.main with this path).
// Node's CommonJS export reader follows `module.exports = require(...)` as a re-export, so an ES module importing this path still gets
// every name by name.
module.exports = require('../host/feature-flags.js');
