'use strict';

// The teardown command line's arguments (teardown-model-app.js): its usage text, its flag list and what a refused command line
// prints, all before anything is read. Kept apart from the entry so the entry stays within its size ratchet. The blocking-writes
// switch and the process are the entry's, handed in, so a test that drives the entry with its own stand-ins (helpers/cli-harness.js
// loadCli, helpers/reach-cli.js) reaches this module through them and its exit is the stand-in's; this module requires nothing.

const USAGE =
  'Usage: node scripts/teardown-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--apply] [--allow-destructive] [--clear-workspace] [--workspace <dir>]\n' +
  '  Note: --workspace names the build\'s workspace (default: .maker-workspace next to the spec). Teardown fences its --changed-only snapshot there before deleting anything, and --clear-workspace removes it after a clean run; the SDK itself uses a throwaway workspace.';

// The flags this tool accepts, for validateFlags (lib/dataverse-auth.js). The entry makes that call itself, so the flag probe of the
// capability ledger (tests/helpers/flag-probe-preload.js) still finds the list where every entry hands it over.
// Strictness matters more here than anywhere else: this tool deletes. A mistyped
// `--allow-destructiv` was previously dropped in silence, and the safety flag the operator
// believed they had passed simply did not exist.
const TEARDOWN_FLAGS = Object.freeze({
  known: Object.freeze(['env', 'spec', 'apply', 'allow-destructive', 'clear-workspace', 'workspace']),
  needValue: Object.freeze(['env', 'spec', 'workspace']),
});

// The flags, the environment, the spec argument (`--spec`, else the first positional) and `--workspace` of the parsed command line,
// or the process ended with exit 1: a flag error (validateFlags' answer) is printed with the usage text after both streams are made
// blocking; a missing --env or spec prints the usage text alone.
function teardownArguments({ positional, flags }, flagError, { makeWritesBlocking, proc }) {
  if (flagError) {
    makeWritesBlocking(proc.stdout, proc.stderr);
    proc.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    proc.exit(1);
  }
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  const workspaceArg = flags.workspace;
  if (!env || !specArg) {
    proc.stderr.write(USAGE + '\n');
    proc.exit(1);
  }
  return { flags, env, specArg, workspaceArg };
}

module.exports = { TEARDOWN_FLAGS, teardownArguments };
