'use strict';
// The options of a plan - and, with `apply`, of an apply (app-build.js BUILD_OPTIONS): the closed list app.plan admits, each with its
// check and how the run rebuilds it for the delegate. Held here, in a file that is not an operation, because two operations take
// it: an operation's file never requires another operation's, so admitting or refusing one never loads the other.
//
// The options arrive as plain data (the engine snapshots its input): the command line's Sets arrive as lists of strings and its Maps
// as lists of [key, value] entries (scripts/host/engine-node-host.js encodes them); `rebuild` makes them the Set and Map objects
// build-model-app.js made.

const { VALIDATION_PROFILES } = require('../../contract/app-spec-data.js');

const isString = (v) => typeof v === 'string';
const isBoolean = (v) => typeof v === 'boolean';
const isStrings = (v) => Array.isArray(v) && v.every(isString);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasExactly = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
// A Map the command line made, as entries: [[key, { <field>: string | null }], ...] (configuration-artifacts.js readDeploymentBindings).
const isBindingEntries = (field) => (v) => Array.isArray(v) && v.every((entry) => Array.isArray(entry) && entry.length === 2 && isString(entry[0])
  && hasExactly(entry[1], [field]) && (entry[1][field] === null || isString(entry[1][field])));

// Each option: its check, and how run() rebuilds it for the delegate (the identity when it is plain already).
const asSet = (v) => new Set(v);
const PLAN_OPTIONS = Object.freeze({
  apply: { check: (v) => v === false },
  sampleData: { check: isBoolean },
  publish: { check: isBoolean },
  livePlan: { check: isBoolean },
  verify: { check: isBoolean },
  allowDestructive: { check: isBoolean },
  nonInteractive: { check: isBoolean },
  previewPush: { check: isBoolean },
  phases: { check: (v) => v === null || isStrings(v) },
  // The validation profile the build checks the spec with (build-model-app.js), any the validator knows - 'structural' included, which no build
  // takes: a plan made with it that adds sample rows still refuses those the build refuses (support/stages.js buildValidationOptions).
  profile: { check: (v) => VALIDATION_PROFILES.includes(v) },
  languageCode: { check: (v) => (typeof v === 'number' && Number.isFinite(v)) || isString(v) },
  appDir: { check: isString },
  env: { check: isString },
  workspaceDir: { check: isString },
  authorizedDestructive: { check: isStrings, rebuild: asSet },
  authorizedAdoption: { check: isStrings, rebuild: asSet },
  authorizedOverwrite: { check: isStrings, rebuild: asSet },
  authorizedWebResourceAdoption: { check: isStrings, rebuild: asSet },
  authorizedWebResourceOverwrite: { check: isStrings, rebuild: asSet },
  publicationRisk: { check: isStrings, rebuild: asSet },
  configurationApprovals: { check: isStrings, rebuild: asSet },
  configurationRetirements: { check: isStrings, rebuild: asSet },
  authorizedRoleGrants: { check: isStrings, rebuild: asSet },
  commandStateApprovals: {
    check: (v) => hasExactly(v, ['rows', 'tables']) && isStrings(v.rows) && isStrings(v.tables),
    rebuild: (v) => ({ rows: new Set(v.rows), tables: new Set(v.tables) }),
  },
  configurationBindings: {
    check: (v) => hasExactly(v, ['environmentVariables', 'connectionReferences', 'errors'])
      && isBindingEntries('value')(v.environmentVariables) && isBindingEntries('connectionId')(v.connectionReferences) && isStrings(v.errors),
    rebuild: (v) => ({ environmentVariables: new Map(v.environmentVariables), connectionReferences: new Map(v.connectionReferences), errors: v.errors }),
  },
});

// Every grant:role: token must match a grant the spec declares, even when the maker also gave every key the build needs.
// If the spec cannot be checked, or the checker cannot be loaded, no token is accepted. Only a request with tokens reaches the
// checker, through build/plan-run.js, which loads it on demand: a require of it here would be listed in the operation catalogue
// (engine/operations/index.js) and load with every plan and build, tokens or not.
function grantTokenFindings(spec, tokens) {
  if (!Array.isArray(tokens) || !tokens.length || !tokens.every(isString)) return [];
  let problems;
  try { problems = require('../../build/plan-run.js').checkGrantTokens(spec, tokens).problems; } catch { problems = ['the grant:role: approvals could not be checked against this spec']; }
  return problems.map((problem) => ({ code: 'not-in-enum', path: ['options', 'authorizedRoleGrants'], problem }));
}

module.exports = { PLAN_OPTIONS, grantTokenFindings };
