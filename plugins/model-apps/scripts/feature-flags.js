#!/usr/bin/env node
'use strict';

// The feature-flag command line the skills, the agents and the README run, so an LLM-driven step can gate on the exit code:
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" <flag>   → prints "enabled" + exit 0, or "disabled" + exit 1
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js"          → the usage line on stderr + exit 2
//   node "${PLUGIN_ROOT}/scripts/feature-flags.js" --list   → every known flag's state, status and source, then a warning per bad
//                                                             entry of feature-flags.json on stderr; exit 0
// The flags, their precedence and the file checks are engine/contract/feature-flags.js; lib/feature-flags.js binds them to process.env and
// the plugin root's feature-flags.json. This file only reads the arguments, writes and exits. lib/feature-flags.js still runs this when it is
// itself run, because a session that read an older skill or the README may call the command by that path.

const fs = require('node:fs');
const flags = require('./lib/feature-flags.js');
const rules = require('../engine/contract/feature-flags.js');

// The flags file as an object, for --list's warnings: {} when it cannot be read; an invalid one is {} too (parseFlagsText). It is
// lib/feature-flags.js' own read, made here because that binding's exports are pinned (leaf-goldens) and do not include it.
function readFlagsFile(flagsPath) {
  let text;
  try {
    text = fs.readFileSync(flagsPath, 'utf8');
  } catch {
    return {};
  }
  return rules.parseFlagsText(text);
}

function main(argv) {
  const arg = argv[0];
  if (arg === '--list') {
    // The list ends with a warning for each bad entry of the flags file, and the process exits right after it: the writes are
    // made blocking first, or a pipe on Linux and macOS takes only what fits at once (output-redaction.js).
    require('./lib/output-redaction.js').makeWritesBlocking(process.stdout, process.stderr);
    for (const { flag, enabled, source, status } of flags.describe()) {
      process.stdout.write(
        `${flag}: ${enabled ? 'enabled' : 'disabled'} (status: ${status}, source: ${source})\n`
      );
      process.stdout.write(`  ${flags.FLAGS[flag].summary}\n`);
      process.stdout.write(`  enable: ${flags.FLAGS[flag].enableEnv} (or set "${flag}": true in feature-flags.json)\n`);
    }
    for (const w of flags.validateFlags(readFlagsFile(flags.FLAGS_PATH))) {
      process.stderr.write(`warning: ${w}\n`);
    }
    process.exit(0);
  }
  if (!arg) {
    process.stderr.write('Usage: node feature-flags.js <flag> | --list\n');
    process.exit(2);
  }
  const on = flags.isEnabled(arg);
  process.stdout.write((on ? 'enabled' : 'disabled') + '\n');
  process.exit(on ? 0 : 1);
}

module.exports = { main };

if (require.main === module) main(process.argv.slice(2));
