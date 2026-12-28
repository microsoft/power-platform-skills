#!/usr/bin/env node
'use strict';

// Asked before this command loads any module of its own (lib/pcf-entry.js says why): was the output guard's module loaded already?
const GUARD_LOADED_BEFORE_ENTRY = require('./lib/pcf-entry.js').guardLoadedBeforeEntry();
const { parseArgs, validateFlags } = require('./host/dataverse-auth.js');
const { booleanFlagError } = require('./lib/pcf-cli-flags.js');
const { makeWritesBlocking, guardCommand } = require('./host/output-redaction.js');
// This command reads what it prints itself (lib/pcf-report.js), so the stream guard goes on where it always did: at the first token, or before the first program.
guardCommand.declined = true;
const {
  WHERE_USED_CAVEAT,
  makePcfSdk,
  findCustomControl,
  listCustomControls,
  dependentsOf,
} = require('./lib/pcf-dataverse.js');
const { errorText } = require('./lib/pcf-error-text.js');
const { resultJson, withoutCredentials, installLastStep } = require('./lib/pcf-report.js');

const USAGE = `Usage:
  node scripts/pcf-inventory.js --env <url> [--control <name>] [--include-managed] [--where-used]`;

// `workspace` is deliberately left out of USAGE (and the skills and docs) but stays accepted with its value, so that a call written for
// the released version keeps working. The value is ignored: pcf opens no SDK workspace (lib/pcf-dataverse.js). It is still a
// value-taking flag, so giving it none stays the usage error it always was.
const KNOWN = ['env', 'control', 'include-managed', 'where-used', 'workspace'];
const NEED_VALUE = ['env', 'control', 'workspace'];

// A usage message can quote what the caller typed (a control's name, a flag's value), so it passes the same reading as every other
// text the command prints.
function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(withoutCredentials(`${USAGE}\n${message}`) + '\n');
  process.exit(1);
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  const flagError = validateFlags(argv, {
    known: KNOWN,
    needValue: NEED_VALUE,
    hints: {
      control: 'registered name, usually <publisherPrefix>_<namespace>.<constructor>',
      workspace: 'accepted and ignored (pcf writes no SDK metadata cache)',
    },
  });
  if (flagError) usageError(flagError);

  const { flags } = parsed;
  if (!flags.env) usageError('--env is required');

  const env = String(flags.env);
  const booleanError = booleanFlagError(flags, ['include-managed', 'where-used']);
  if (booleanError) usageError(booleanError);
  const includeManaged = Boolean(flags['include-managed']);
  const withWhereUsed = Boolean(flags['where-used']);
  const output = { ok: true, controls: [] };
  if (withWhereUsed) output.whereUsedCaveat = WHERE_USED_CAVEAT;

  try {
    const sdk = await makePcfSdk(env);
    const controls = flags.control
      ? await readOneControl(sdk, String(flags.control))
      : await readControlList(sdk, includeManaged);

    if (!controls) {
      const controlName = String(flags.control);
      writeResult(false, {
        ...output,
        ok: false,
        error: missingControlMessage(controlName),
      });
      return;
    }

    for (const control of controls) {
      const entry = inventoryRow(control);
      if (withWhereUsed) {
        entry.whereUsed = control.id
          ? await dependentsOf(sdk, control.id)
          : { ok: false, reason: 'customcontrolid was missing from the customcontrol row' };
      }
      output.controls.push(entry);
    }
  } catch (err) {
    if (err && err.exitCode !== undefined) throw err;
    writeResult(false, { ...output, ok: false, error: errorMessage(err) });
    return;
  }

  writeResult(true, output);
}

async function readOneControl(sdk, controlName) {
  const row = await findCustomControl(sdk, controlName);
  return row ? [row] : null;
}

async function readControlList(sdk, includeManaged) {
  const rows = await listCustomControls(sdk, { includeManaged });
  return includeManaged ? rows : rows.filter(isDefaultInventoryControl);
}

function inventoryRow(control) {
  return {
    name: control.name,
    version: control.version,
    isManaged: control.isManaged,
    componentState: control.componentState,
  };
}

function isDefaultInventoryControl(control) {
  const name = String(control && control.name || '');
  // First-party platform controls exist in every org and drown out the controls a maker usually
  // owns; keep them hidden with the managed-solution rows unless --include-managed asks for the
  // complete platform inventory.
  return control && !control.isManaged && !name.startsWith('MscrmControls.') && !name.startsWith('Microsoft.');
}

function missingControlMessage(controlName) {
  const expected = controlName.includes('_') ? '<publisherPrefix>_<namespace>.<constructor>' : `<publisherPrefix>_${controlName}`;
  return `No PCF custom control named '${controlName}' was found. Registered controls use the prefixed form '${expected}' (for example, <publisherPrefix>_<namespace>.<constructor>), not just the manifest namespace and constructor.`;
}

// Everything this command prints is what Dataverse answered — a control's row, the reason a read failed — so the result is printed as
// its reporting copy (resultJson, lib/pcf-report.js): a member whose name is a credential's is withheld whole, and each other string
// is read by the shared shape grammar, after the output guard. What stood there reads `<redacted>` after its name. The same reading
// is given to what goes to stderr (withoutCredentials).
function writeResult(ok, payload) {
  // A listing of an org's controls can be megabytes, and the process exits right after printing it: blocking writes put the whole
  // text in the pipe first (on Linux and macOS a pipe's writes are queued, and process.exit does not wait for them — host/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  if (ok) {
    process.stdout.write(resultJson(payload) + '\n');
    process.exit(0);
  }
  if (payload instanceof Error) {
    const errorPayload = { ok: false, error: withoutCredentials(payload.message || String(payload)) };
    process.stdout.write(resultJson(errorPayload) + '\n');
    process.stderr.write(errorPayload.error + '\n');
  } else if (payload !== null && typeof payload === 'object') {
    process.stdout.write(resultJson(payload) + '\n');
    if (typeof payload.error === 'string' && payload.error.trim()) process.stderr.write(withoutCredentials(payload.error.trim()) + '\n');
    else process.stderr.write('Operation failed with an unstructured error; see stdout JSON\n');
  } else {
    process.stderr.write(withoutCredentials(String(payload)) + '\n');
  }
  process.exit(1);
}
// The error's message, with the reason the SDK keeps out of it when Dataverse could not be reached at all (lib/pcf-error-text.js).
function errorMessage(err) {
  return errorText(err);
}

if (require.main === module) {
  // Before anything is written: the last step reads every text this process writes to stdout and stderr, after everything else
  // has (lib/pcf-report.js) — the value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` is withheld there.
  installLastStep({ guardLoadedBeforeEntry: GUARD_LOADED_BEFORE_ENTRY });
  main().catch((err) => writeResult(false, err));
}

module.exports = { main, isDefaultInventoryControl };
