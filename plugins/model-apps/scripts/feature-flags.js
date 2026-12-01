#!/usr/bin/env node
'use strict';

// The feature-flag command line the skills, the agents and the README run, so an LLM-driven step can gate on the exit code:
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" <flag>   → prints "enabled" + exit 0, or "disabled" + exit 1
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js"          → the usage line on stderr + exit 2
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" --list   → every known flag's state, status and source, then a warning per bad
//                                                             entry of feature-flags.json on stderr; exit 0
// The flags, their precedence and the file checks are engine/contract/feature-flags.js; this file hands them the same two Node ports
// lib/feature-flags.js does (process.env, read when a decision is made, and the plugin root's feature-flags.json), then reads the arguments,
// writes and exits. lib/feature-flags.js still runs this when it is itself run, because a session that read an older skill or the README may
// call the command by that path. This file does NOT require lib/feature-flags.js: that forwarder is a require of this file, so a require
// back would put the two in a require cycle (architecture import-graph ratchet). The few lines of port wiring are the price of that.

const fs = require('node:fs');
const path = require('node:path');
const rules = require('../engine/contract/feature-flags.js');

// The committed flag file at the plugin root, one up from scripts/ — the file lib/feature-flags.js' FLAGS_PATH names.
const FLAGS_PATH = path.resolve(__dirname, '..', 'feature-flags.json');

// The flags file as an object: {} when it cannot be read (fail-closed); an invalid one is {} too (parseFlagsText).
function readFlagsFile(flagsPath) {
  let text;
  try {
    text = fs.readFileSync(flagsPath, 'utf8');
  } catch {
    return {};
  }
  return rules.parseFlagsText(text);
}

const nodePorts = () => ({ env: process.env, readFlags: (flagsPath) => readFlagsFile(flagsPath || FLAGS_PATH) });

// The checks of the flags file, under a name of its own: the capability ledger probes every entry script whose source calls a function
// named validateFlags as if it were the command-line flag check of lib/dataverse-auth.js (helpers/capability-ledger.js), and this
// command line parses its own arguments.
const flagsFileWarnings = rules.validateFlags;

function main(argv) {
  const arg = argv[0];
  if (arg === '--list') {
    // The list ends with a warning for each bad entry of the flags file, and the process exits right after it: the writes are
    // made blocking first, or a pipe on Linux and macOS takes only what fits at once (output-redaction.js).
    require('./lib/output-redaction.js').makeWritesBlocking(process.stdout, process.stderr);
    for (const { flag, enabled, source, status } of rules.describe({}, nodePorts())) {
      process.stdout.write(
        `${flag}: ${enabled ? 'enabled' : 'disabled'} (status: ${status}, source: ${source})\n`
      );
      process.stdout.write(`  ${rules.FLAGS[flag].summary}\n`);
      process.stdout.write(`  enable: ${rules.FLAGS[flag].enableEnv} (or set "${flag}": true in feature-flags.json)\n`);
    }
    for (const w of flagsFileWarnings(readFlagsFile(FLAGS_PATH))) {
      process.stderr.write(`warning: ${w}\n`);
    }
    process.exit(0);
  }
  if (!arg) {
    process.stderr.write('Usage: node feature-flags.js <flag> | --list\n');
    process.exit(2);
  }
  const on = rules.isEnabled(arg, {}, nodePorts());
  process.stdout.write((on ? 'enabled' : 'disabled') + '\n');
  process.exit(on ? 0 : 1);
}

module.exports = { main };

if (require.main === module) main(process.argv.slice(2));
