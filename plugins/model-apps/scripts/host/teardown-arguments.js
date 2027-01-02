'use strict';

// The teardown command line's arguments (teardown-model-app.js): what they ask for, or why they are refused, is the engine's
// (engine/teardown/arguments.js readTeardownArguments, with the usage text and the flag list); printing a refusal and ending the
// process is this tail. The blocking-writes switch and the process are the entry's, handed in, so a test that drives the entry with
// its own stand-ins (helpers/cli-harness.js loadCli, helpers/reach-cli.js) reaches this module through them and its exit is the
// stand-in's. The entry calls validateFlags itself, so the flag probe of the capability ledger (tests/helpers/flag-probe-preload.js)
// still finds the list where every entry hands it over.

const { TEARDOWN_FLAGS, readTeardownArguments } = require('../../engine/teardown/arguments.js');

// The flags, the environment, the spec argument and `--workspace` of the parsed command line, or the process ended with exit 1: a flag
// error is printed with the usage text after both streams are made blocking; a missing --env or spec prints the usage text alone.
function teardownArguments(parsed, flagError, { makeWritesBlocking, proc }) {
  let read = readTeardownArguments(parsed, flagError);
  if (read.code === 'FLAG_INVALID') {
    makeWritesBlocking(proc.stdout, proc.stderr);
    proc.stderr.write(read.text);
    proc.exit(1);
    // A stand-in exit returns: the rest of the command line is then read as if the flags were fine, as it always was.
    read = readTeardownArguments(parsed, null);
  }
  if (!read.ok) {
    proc.stderr.write(read.text);
    proc.exit(1);
  }
  return { flags: read.flags, env: read.env, specArg: read.specArg, workspaceArg: read.workspaceArg, choice: read.choice };
}

module.exports = { TEARDOWN_FLAGS, teardownArguments };
