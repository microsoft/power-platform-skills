'use strict';
// What each command of the `solution.settings` operation (engine/operations/solution-settings.js) reads of a request, and what it
// needs to run: ONE definition, which the operation holds a request to before any file or environment call and the command line
// (scripts/solution-settings.js readRequest) holds its arguments to, in its own words - `nameOf` names an input as the caller knows it
// (the command line: its flag, `--package`; the operation: the input key, 'packagePath'). Data and pure functions only: the descriptor
// reads it without loading the run.

// The input keys each command reads (the command line's flags, by the operation's names). A caller's request is handed on as these
// keys only: the command line's CommonJS functions (runTemplate, runImport) never read a key the command does not use.
const COMMAND_INPUTS = Object.freeze({
  template: Object.freeze(['env', 'solution', 'packagePath', 'outPath', 'force']),
  import: Object.freeze(['env', 'packagePath', 'settingsPath']),
});

// A solution's unique name: a letter, then letters, digits and underscores (what the platform accepts; scripts/provision-solution.js
// enforces it too).
const SOLUTION_UNIQUE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,64}$/;

/**
 * The first reason `request` cannot be run as `command`, or null. An input is absent when it is undefined, and blank when it is a
 * string of white space alone. The order is the command line's: a blank value first; an import's environment, package and settings
 * file; a template's out file, then its one source, then what a named solution needs (the environment it is exported from, a unique name).
 * @param {'template'|'import'} command
 * @param {{ env?: string, solution?: string, packagePath?: string, outPath?: string, settingsPath?: string }} request
 * @param {(key: string) => string} nameOf  how the caller names an input
 * @returns {{ message: string, fields: string[] } | null}
 */
function settingsRequestProblem(command, request, nameOf) {
  // A value that is blank - empty or white space only - is a caller who named an input and did not say what it is: refused as the
  // command line refuses such a flag (host/dataverse-auth.js validateFlags: "--<flag> requires a value"), before what is missing.
  const blank = COMMAND_INPUTS[command].find((key) => typeof request[key] === 'string' && !request[key].trim());
  if (blank) return { message: `${nameOf(blank)} requires a value`, fields: [blank] };
  if (command === 'import') {
    const missing = ['env', 'packagePath', 'settingsPath'].find((key) => request[key] === undefined);
    return missing ? { message: `${nameOf(missing)} is required`, fields: [missing] } : null;
  }
  if (request.outPath === undefined) return { message: `${nameOf('outPath')} is required`, fields: ['outPath'] };
  if ((request.solution === undefined) === (request.packagePath === undefined)) {
    return {
      message: `name the solution to export with ${nameOf('solution')}, or a package with ${nameOf('packagePath')} \u2014 one of the two`,
      fields: ['solution', 'packagePath'],
    };
  }
  if (request.solution !== undefined) {
    if (!request.env) return { message: `${nameOf('solution')} needs ${nameOf('env')}: the solution is exported from that environment`, fields: ['solution', 'env'] };
    if (!SOLUTION_UNIQUE_NAME.test(request.solution)) {
      return { message: `${nameOf('solution')} must be a solution's unique name: a letter, then letters, digits and underscores (got '${request.solution}')`, fields: ['solution'] };
    }
  }
  return null;
}

module.exports = { COMMAND_INPUTS, SOLUTION_UNIQUE_NAME, settingsRequestProblem };
