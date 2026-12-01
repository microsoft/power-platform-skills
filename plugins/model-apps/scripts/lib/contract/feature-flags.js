'use strict';
// The feature flags' rules, bound for engine/contract/feature-flags.js: the catalog, the precedence (an environment override, then the
// committed file, then OFF) and the checks of the file. They need no Node: the environment and the committed file are handed in as
// ports by scripts/lib/feature-flags.js — its header says what the flags are and how they are set — which binds them to process.env and
// the plugin root's feature-flags.json, and keeps the command line the skills run (`node scripts/lib/feature-flags.js <flag>`).
//
// The ports, read only when a decision needs them, as before the split:
//   env                   the environment variables to read an override from, when the caller gives none (`opts.env`)
//   readFlags(flagsPath)  the committed flags as an object — {} when the file is missing, unreadable or not JSON (fail-closed);
//                         `flagsPath` is the caller's `opts.flagsPath`, undefined for the committed file
// Both are checked when a decision is asked for, before anything is read: a host that forgot one must be told so, not answered OFF.
const { requirePorts } = require('../../../engine/support/required-ports.js');

const PORTS = Object.freeze({ env: [], readFlags: null });

// Catalog of every flag the skill knows about, with lifecycle status so makers
// and devs can see what is experimental / in-progress vs GA. `status` is one of
// 'experimental' | 'in-progress' | 'ga'. Keep this the single source of truth —
// feature-flags.json only carries the on/off value; this catalog carries the
// metadata (what it enables, what it depends on, how to turn it on).
const FLAGS = {
  'custom-telemetry': {
    status: 'in-progress',
    summary:
      'Custom page telemetry — a generated page reporting its own events, metrics, traces and ' +
      "exceptions to the customer's Application Insights resource via an optional props.appInsights " +
      'surface, emitted only when the maker explicitly asks to measure or track something.',
    dependencies:
      'the page telemetry facade in the UCI host runtime, the GenUX authoring control, ' +
      'the AIBuilder CoderAgent telemetry prompt, and the ' +
      'GenUxEnableCustomTelemetry ECS setting — all live in PROD.',
    enableEnv: 'GENPAGE_ENABLE_CUSTOM_TELEMETRY=1',
  },
  'dataverse-operations': {
    status: 'experimental',
    summary:
      'Built-in Dataverse operation authoring — offers exactly WhoAmI and RetrieveVersion, two reviewed unbound Functions with no ' +
      'inputs, as explicitly selected, user-triggered page bindings called with dataApi.executeFunction. The offer comes from a ' +
      'fixed catalogue: it does not check the environment, the player runtime or the signed-in user privileges.',
    dependencies:
      'the shared pai-gen-ux-action-runtime and a host runtime that implements executeFunction, the page `actionBindings` ' +
      'the plugin writes into config.json (genpage-upload.js --actions), and the GenUxPluginActionAllowList ECS setting.',
    enableEnv: 'GENPAGE_ENABLE_DATAVERSE_OPERATIONS=1',
  },
};

// Flag names the skill knows about, derived from the catalog. Used to validate the
// committed file (catch typo'd keys that would silently stay OFF — or, after a flip
// to true, an unintended key) and to enumerate state via `describe()`.
const KNOWN_FLAGS = Object.keys(FLAGS);

// Truthy env values follow the common CLI convention (dotnet/bash style):
// 1/true/yes/on enable; 0/false/no/off disable; anything else (including unset
// or empty) returns null so the caller defers to the next precedence layer
// rather than guessing.
function parseBool(value) {
  if (value == null) return null;
  const v = String(value).trim().toLowerCase();
  if (v === '') return null;
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return null;
}

// 'dataverse-operations' -> GENPAGE_ENABLE_DATAVERSE_OPERATIONS. Non-alphanumeric runs in a flag name
// collapse to a single '_' so multi-word flags still map to a legal env var name.
function envVarName(flag) {
  return 'GENPAGE_ENABLE_' + String(flag).toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

// The flags file's text as a flags object: what the committed file holds, or {} when it is not JSON or not an object, so a corrupt file
// can never silently enable an unreleased feature.
function parseFlagsText(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Returns whether a named feature flag is enabled.
 *
 * @param {string} flag  Flag name (e.g. 'dataverse-operations').
 * @param {object} [opts]
 * @param {object} [opts.env]            Env source (defaults to the `env` port).
 * @param {object} [opts.flags]           Pre-loaded flags map (skips file read).
 * @param {string} [opts.flagsPath]       Alternate flags file, handed to `readFlags`.
 * @param {{ env: object, readFlags: (flagsPath?: string) => object }} ports
 * @returns {boolean}
 */
function isEnabled(flag, opts = {}, ports) {
  requirePorts('isEnabled', ports, PORTS);
  if (!Object.prototype.hasOwnProperty.call(FLAGS, flag)) return false;

  const env = opts.env || ports.env;
  const envValue = parseBool(env[envVarName(flag)]);
  if (envValue !== null) return envValue; // env override wins for known flags only

  const flags = opts.flags || ports.readFlags(opts.flagsPath);
  // Strictly === true; anything else (false, missing, non-boolean) is OFF.
  return flags[flag] === true;
}

// Returns the effective state of every known flag plus where the value came from
// (env override / committed file / default). Powers the `--list` command and any
// observability that wants to record the gate decision in a workflow log.
function describe(opts = {}, ports) {
  requirePorts('describe', ports, PORTS);
  const env = opts.env || ports.env;
  const flags = opts.flags || ports.readFlags(opts.flagsPath);
  return KNOWN_FLAGS.map((flag) => {
    const envVal = parseBool(env[envVarName(flag)]);
    const source = envVal !== null
      ? 'env'
      : Object.prototype.hasOwnProperty.call(flags, flag)
        ? 'file'
        : 'default';
    return { flag, enabled: isEnabled(flag, { env, flags }, ports), source, status: FLAGS[flag].status };
  });
}

// Returns human-readable warnings for a flags object: unknown keys (typos that
// would silently do nothing) and non-boolean values. Keys starting with '_' are
// treated as documentation (the committed file uses `_comment`). Returns [] when
// the file is clean.
function validateFlags(flags) {
  const warnings = [];
  for (const [key, value] of Object.entries(flags || {})) {
    if (key.startsWith('_')) continue;
    if (!KNOWN_FLAGS.includes(key)) {
      warnings.push(`unknown flag "${key}" (known flags: ${KNOWN_FLAGS.join(', ')})`);
    } else if (typeof value !== 'boolean') {
      warnings.push(`flag "${key}" should be a boolean, got ${typeof value} (${JSON.stringify(value)})`);
    }
  }
  return warnings;
}

// The one line list-dataverse-operations.js prints when the built-in operation gate is OFF. Byte-stable: the skill text quotes it, and a test
// reads it through a pipe. It says what OFF does NOT mean — existing bindings stay, and the platform's own governance still decides a call.
function dataverseOperationsDisabledMessage() {
  return (
    'Dataverse built-in operation authoring is disabled (feature flag "dataverse-operations" is OFF). ' +
    'Set GENPAGE_ENABLE_DATAVERSE_OPERATIONS=1 to offer WhoAmI and RetrieveVersion. ' +
    'Existing bindings are preserved; runtime governance and user privileges still apply.'
  );
}

module.exports = {
  isEnabled,
  describe,
  validateFlags,
  dataverseOperationsDisabledMessage,
  parseFlagsText,
  envVarName,
  parseBool,
  FLAGS,
  KNOWN_FLAGS,
};
