'use strict';
// The teardown command line's arguments (scripts/teardown-model-app.js), read: its usage text, its flag list, and what a parsed command
// line asks for, or why it is refused. Pure - the parse is the host's (host/dataverse-auth.js parseArgs, validateFlags), and printing a
// refusal and ending the process is the host's tail (scripts/host/teardown-arguments.js).

const USAGE =
  'Usage: node scripts/teardown-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--apply] [--allow-destructive] [--clear-workspace] [--workspace <dir>]\n' +
  '  Note: --workspace names the build\'s workspace (default: .maker-workspace next to the spec). Teardown fences its --changed-only snapshot there before deleting anything, and --clear-workspace removes it after a clean run; the SDK itself uses a throwaway workspace.';

// The flags this tool accepts, for validateFlags (host/dataverse-auth.js).
// Strictness matters more here than anywhere else: this tool deletes. A mistyped
// `--allow-destructiv` was previously dropped in silence, and the safety flag the operator
// believed they had passed simply did not exist.
const TEARDOWN_FLAGS = Object.freeze({
  known: Object.freeze(['env', 'spec', 'apply', 'allow-destructive', 'clear-workspace', 'workspace']),
  needValue: Object.freeze(['env', 'spec', 'workspace']),
});

/**
 * What a parsed teardown command line asks for: its flags, the environment, the spec argument (`--spec`, else the first positional) and
 * `--workspace`, each read once. Refused, with the text to print on stderr, on a flag error (`flagError`, validateFlags' answer:
 * `FLAG_INVALID`, printed with the usage text, nothing read) or a missing --env or spec (`ARGUMENT_MISSING`, the usage text alone, with
 * what was read beside it).
 * @param {{ positional: string[], flags: Record<string, unknown> }} parsed
 * @param {string | null | undefined} flagError
 * @returns {{ ok: true, flags: object, env: string, specArg: string, workspaceArg: unknown }
 *   | { ok: false, code: 'FLAG_INVALID', text: string }
 *   | { ok: false, code: 'ARGUMENT_MISSING', text: string, flags: object, env: unknown, specArg: unknown, workspaceArg: unknown }}
 */
function readTeardownArguments({ positional, flags }, flagError) {
  if (flagError) return { ok: false, code: 'FLAG_INVALID', text: `\u2717 ${flagError}\n${USAGE}\n` };
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  const workspaceArg = flags.workspace;
  if (!env || !specArg) return { ok: false, code: 'ARGUMENT_MISSING', text: USAGE + '\n', flags, env, specArg, workspaceArg };
  return { ok: true, flags, env, specArg, workspaceArg };
}

module.exports = { USAGE, TEARDOWN_FLAGS, readTeardownArguments };
