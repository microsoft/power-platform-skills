'use strict';
// The Node binding of the table provisioning: its logic is engine/features/tables/entity-provision.js, which takes its waits, clock,
// jitter, stderr and language reads from its caller. This file hands it the ones it used before the split, so every caller keeps the
// API it had: a caller that names none gets Node's timer, Date.now, Math.random and the process's stderr, and a language read with no
// `languages` port is dataverse-auth's own, sent on its own socket. What the module does, and why, is said there.
//
// The real ones are bound here rather than taken from host/node/ports.js on purpose: the clock and entropy ports read the clock at
// call time and their sleep is cancellable, while the module took `Date.now` and `Math.random` once per run and waited on a plain
// `setTimeout` — which is what the build's replay and frozen-clock helpers patch. Each is looked up when the call is made, as before.
// Transport-level language reads: `MakerSdkOptions.languageCode` is a construction-time option, so the LCID must be known before the
// SDK that would normally read it.
const { readOrgLanguageCode, readProvisionedLanguages } = require('./dataverse-auth.js');
const engine = require('../../engine/features/tables/entity-provision.js');

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What the module did with its arguments before the split, kept for every caller of this file:
//   - the object handed on inherits the caller's own (a spread would drop what the caller's object inherits), with the bound ports on it;
//   - a value that is not an object is read as an object with nothing in it;
//   - no arguments at all fail with the TypeError of the module's own first read of them (the engine refuses them by name instead), and a
//     sample data call with no dataModel with that of its read of the data model;
//   - each function hands back the engine's own promise, with no async wrapper of its own, so a caller's microtasks run between a
//     run's steps as they did; a wrong call is a rejected promise, as the module's async functions made it.
const over = (args, own) => Object.assign(Object.create(args !== null && (typeof args === 'object' || typeof args === 'function') ? args : Object.prototype), own);
const promised = (fn) => (args) => { try { return fn(args); } catch (err) { return Promise.reject(err); } };
// The reads that failed first before the split, in the shape that gave each TypeError its words — e.g. a parameter destructured with a
// default is "Cannot destructure property 'sdk' of '(intermediate value)(intermediate value)(intermediate value)' as it is null.".
const settleParameter = ({ sdk, provision, spec, owed, warn, sleep } = {}) => [sdk, provision, spec, owed, warn, sleep];
const sampleParameter = ({ sdk }) => sdk;
const languageParameter = ({ envUrl }) => envUrl;
const entitiesOf = (dataModel) => { const { entities } = dataModel; return entities; };

// The waits, clock and jitter of the lag of a table just created, and of every read the phase waits between: the caller's, else Node's.
const provisionDataModel = promised((args) => {
  if (args === null || args === undefined) return args.owedLengths;
  return engine.provisionDataModel(over(args, {
    now: typeof args.now === 'function' ? args.now : Date.now,
    sleep: typeof args.sleep === 'function' ? args.sleep : realSleep,
    random: typeof args.random === 'function' ? args.random : Math.random,
  }));
});

const settleOwedLengths = promised((options) => {
  if (options === null) settleParameter(options);
  return engine.settleOwedLengths(over(options, { sleep: options !== undefined && typeof options.sleep === 'function' ? options.sleep : realSleep }));
});

// The warning about sample rows with no idempotency key goes to the process's stderr, as download-model-app does.
const provisionSampleData = promised((args) => {
  if (args === null || args === undefined) sampleParameter(args);
  if (args.dataModel === null || args.dataModel === undefined) entitiesOf(args.dataModel);
  return engine.provisionSampleData(over(args, { writeStderr: typeof args.writeStderr === 'function' ? args.writeStderr : (text) => process.stderr.write(text) }));
});

// Without a `languages` port, a read the caller does not inject is dataverse-auth's; with one, the engine reads through it (and refuses
// one that lacks a read), exactly as before.
const resolveAuthoringLanguage = promised((args) => {
  if (args === null || args === undefined) languageParameter(args);
  if (args.languages !== undefined) return engine.resolveAuthoringLanguage(args);
  const { envUrl } = args;
  return engine.resolveAuthoringLanguage(over(args, {
    readOrg: args.readOrg || ((url) => readOrgLanguageCode(url)),
    provisionedLanguages: args.provisionedLanguages || (() => readProvisionedLanguages(envUrl)),
  }));
});

const { makeRunner, entityHasLocalizedLabels, mapLimit, runBestEffort, requireSuccessfulPush, pushFailed, reportPartialPush, errorCodeChain, RESET_WORKSPACE, makeEntitySetResolver, resolveLanguageCode, provisionSolution, buildSeedGroup, BuildHalt, SDK_COLUMN_TYPE, isVisualizationUnsupported, ALREADY_EXISTS_CODES, localizedLabelLcidsInSpec, checkLocalizedLabelLanguages, findExistingTable, findExistingColumns, relationshipExists, lookupsWithDefaultLabel, relationshipsInCreateOrder, statusReasonTargets } = engine;

// One object literal of names, in the order the module had before it was split: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape.
module.exports = { makeRunner, entityHasLocalizedLabels, mapLimit, runBestEffort, requireSuccessfulPush, pushFailed, reportPartialPush, errorCodeChain, RESET_WORKSPACE, makeEntitySetResolver, resolveLanguageCode, resolveAuthoringLanguage, provisionSolution, provisionDataModel, settleOwedLengths, provisionSampleData, buildSeedGroup, BuildHalt, SDK_COLUMN_TYPE, isVisualizationUnsupported, ALREADY_EXISTS_CODES, localizedLabelLcidsInSpec, checkLocalizedLabelLanguages, findExistingTable, findExistingColumns, relationshipExists, lookupsWithDefaultLabel, relationshipsInCreateOrder, statusReasonTargets };
