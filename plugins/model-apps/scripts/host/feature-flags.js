#!/usr/bin/env node
'use strict';

// Central feature-flag gate for the /genpage skill.
//
// WHY: a GenPage capability typically spans several repos that ship on independent
// cadences — a pac CLI verb, a host/authoring runtime, and a maker/admin ECS setting.
// Until ALL of them are live in PROD, the skill must behave exactly as it did before
// the capability existed. A committed, default-OFF flag lets us merge the skill code
// ahead of release and flip it on in a follow-up (or per-run via env var) once
// its dependencies are available.
//
// A flag is flipped to `true` FIRST and removed in a later change, not both at once.
// Flipping is reversible in one line if the rollout turns out to be incomplete in some
// tenant; deleting the gate in the same change that enables the feature leaves no way
// back except a revert. Once a release has shipped with the flag on and no rollback was
// needed, remove it so unknown flags fail closed instead of staying permanently probed.
// `custom-api` went that way: on by default since 2.18.0, with its platform dependencies
// live in every region, it was removed, so Custom API discovery, authoring and upload are
// always available and GENPAGE_ENABLE_CUSTOM_API no longer means anything. Nothing may ask
// for it any more: as an unknown flag it would read as disabled.
//
// Precedence (highest first), mirroring the telemetry opt-out convention in
// AGENTS.md where an env var overrides committed config:
//   1. env var  GENPAGE_ENABLE_<FLAG>
//   2. committed feature-flags.json at the plugin root
//   3. default: false  (fail-closed — unknown/unset flags are OFF)
//
// CLI probe (so an LLM-driven skill step can gate on the exit code): scripts/feature-flags.js
//   node scripts/feature-flags.js <flag>
//     prints "enabled"  + exit 0  when the flag is ON
//     prints "disabled" + exit 1  when the flag is OFF

const fs = require('node:fs');
const path = require('node:path');

// The committed flag file lives at the plugin root; from scripts/host that's two up.
const FLAGS_PATH = path.resolve(__dirname, '..', '..', 'feature-flags.json');

// The catalog, the precedence and the checks are engine/contract/feature-flags.js, which needs no
// Node; this module is its Node binding — the environment is process.env and the committed file is read here — and the command line.
const rules = require('../../engine/contract/feature-flags.js');
const { FLAGS, KNOWN_FLAGS, envVarName, parseBool, validateFlags, dataverseOperationsDisabledMessage } = rules;

function readFlagsFile(flagsPath) {
  let text;
  try {
    text = fs.readFileSync(flagsPath, 'utf8');
  } catch {
    // A missing or unreadable config is fail-closed: treat as no flags set (an invalid one is, in parseFlagsText).
    return {};
  }
  return rules.parseFlagsText(text);
}

// The ports the rules read, made when a decision is made: process.env is read then, as it was before the split.
const nodePorts = () => ({ env: process.env, readFlags: (flagsPath) => readFlagsFile(flagsPath || FLAGS_PATH) });

/** Whether a named feature flag is enabled; see engine/contract/feature-flags.js isEnabled. */
function isEnabled(flag, opts) {
  return rules.isEnabled(flag, opts, nodePorts());
}

// The built-in operation gate: it decides the offer and the authoring of WhoAmI and RetrieveVersion only (references/dataverse-operations.md).
function isDataverseOperationsEnabled(opts) {
  return isEnabled('dataverse-operations', opts);
}

// The fail-closed gate for list-dataverse-operations.js: exit 3 = "feature off", with one constant line. The line goes to stderr and the
// process ends at once, so the write is made blocking first — on Linux and macOS a pipe's writes are otherwise queued and the exit cuts them off
// (output-redaction.js). `exit`/`write` are injectable for unit testing.
function exitIfDataverseOperationsDisabled(opts = {}) {
  if (isDataverseOperationsEnabled(opts)) return undefined;
  require('../lib/output-redaction.js').makeWritesBlocking(process.stderr);
  const exit = opts.exit || process.exit;
  const write = opts.write || ((s) => process.stderr.write(s));
  write(dataverseOperationsDisabledMessage() + '\n');
  return exit(3);
}

/** The effective state of every known flag and where it came from; see engine/contract/feature-flags.js describe. */
function describe(opts) {
  return rules.describe(opts, nodePorts());
}

// The command line (scripts/feature-flags.js runs it; see that file for the three forms). It lives here, not in the entry, so the binding the
// verify and teardown readers load (through host/engine-node-core.js) requires no command-line script: a require of the entry from here would be
// a route from those readers to a command line (build-engine-borrowers.test.js). It is not exported: the binding's exports stay what its
// importers had (fixtures/leaf-goldens.json pins them).
function main(argv) {
  const arg = argv[0];
  if (arg === '--list') {
    // The list ends with a warning for each bad entry of the flags file, and the process exits right after it: the writes are
    // made blocking first, or a pipe on Linux and macOS takes only what fits at once (output-redaction.js).
    require('../lib/output-redaction.js').makeWritesBlocking(process.stdout, process.stderr);
    for (const { flag, enabled, source, status } of describe({})) {
      process.stdout.write(
        `${flag}: ${enabled ? 'enabled' : 'disabled'} (status: ${status}, source: ${source})\n`
      );
      process.stdout.write(`  ${FLAGS[flag].summary}\n`);
      process.stdout.write(`  enable: ${FLAGS[flag].enableEnv} (or set "${flag}": true in feature-flags.json)\n`);
    }
    for (const w of validateFlags(readFlagsFile(FLAGS_PATH))) {
      process.stderr.write(`warning: ${w}\n`);
    }
    process.exit(0);
  }
  if (!arg) {
    process.stderr.write('Usage: node feature-flags.js <flag> | --list\n');
    process.exit(2);
  }
  const on = isEnabled(arg, {});
  process.stdout.write((on ? 'enabled' : 'disabled') + '\n');
  process.exit(on ? 0 : 1);
}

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

// Run as a command through either entry, each of which only requires this file: scripts/feature-flags.js, the one the skills and the README now
// give, and scripts/lib/feature-flags.js, the one released versions gave (their README, the genpage skill and its agents ran
// `node scripts/lib/feature-flags.js <flag>`), which a session that read an older skill, or an automation written from the older README, still
// calls. Both answer with the same output and exit code (and so does this file when Node starts it itself). require.main is the module Node
// started with; the paths are compared as Node resolved them (real paths), so a plugin folder reached through a link still matches.
const ENTRY_SCRIPTS = [path.join(__dirname, '..', 'feature-flags.js'), path.join(__dirname, '..', 'lib', 'feature-flags.js')];
if (require.main === module || (require.main && ENTRY_SCRIPTS.includes(require.main.filename))) main(process.argv.slice(2));
