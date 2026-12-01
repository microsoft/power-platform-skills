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
const isObject = (value) => value !== null && typeof value === 'object';

// The waits, clock and jitter of the lag of a table just created, and of every read the phase waits between: the caller's, else Node's.
// Anything that is not an object is handed on as it is, so a wrong call fails the way it always did.
async function provisionDataModel(args) {
  if (!isObject(args)) return engine.provisionDataModel(args);
  return engine.provisionDataModel({
    ...args,
    now: typeof args.now === 'function' ? args.now : Date.now,
    sleep: typeof args.sleep === 'function' ? args.sleep : realSleep,
    random: typeof args.random === 'function' ? args.random : Math.random,
  });
}

async function settleOwedLengths(options = {}) {
  if (!isObject(options)) return engine.settleOwedLengths(options);
  return engine.settleOwedLengths({ ...options, sleep: typeof options.sleep === 'function' ? options.sleep : realSleep });
}

// The warning about sample rows with no idempotency key goes to the process's stderr, as download-model-app does.
async function provisionSampleData(args) {
  if (!isObject(args)) return engine.provisionSampleData(args);
  return engine.provisionSampleData({ ...args, writeStderr: typeof args.writeStderr === 'function' ? args.writeStderr : (text) => process.stderr.write(text) });
}

// Without a `languages` port, a read the caller does not inject is dataverse-auth's; with one, the engine reads through it (and refuses
// one that lacks a read), exactly as before.
async function resolveAuthoringLanguage(args) {
  if (!isObject(args) || args.languages !== undefined) return engine.resolveAuthoringLanguage(args);
  const { envUrl } = args;
  return engine.resolveAuthoringLanguage({
    ...args,
    readOrg: args.readOrg || ((url) => readOrgLanguageCode(url)),
    provisionedLanguages: args.provisionedLanguages || (() => readProvisionedLanguages(envUrl)),
  });
}

const { makeRunner, entityHasLocalizedLabels, mapLimit, runBestEffort, requireSuccessfulPush, pushFailed, reportPartialPush, errorCodeChain, RESET_WORKSPACE, makeEntitySetResolver, resolveLanguageCode, provisionSolution, buildSeedGroup, BuildHalt, SDK_COLUMN_TYPE, isVisualizationUnsupported, ALREADY_EXISTS_CODES, localizedLabelLcidsInSpec, checkLocalizedLabelLanguages, findExistingTable, findExistingColumns, relationshipExists, lookupsWithDefaultLabel, relationshipsInCreateOrder, statusReasonTargets } = engine;

// One object literal of names, in the order the module had before it was split: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape.
module.exports = { makeRunner, entityHasLocalizedLabels, mapLimit, runBestEffort, requireSuccessfulPush, pushFailed, reportPartialPush, errorCodeChain, RESET_WORKSPACE, makeEntitySetResolver, resolveLanguageCode, resolveAuthoringLanguage, provisionSolution, provisionDataModel, settleOwedLengths, provisionSampleData, buildSeedGroup, BuildHalt, SDK_COLUMN_TYPE, isVisualizationUnsupported, ALREADY_EXISTS_CODES, localizedLabelLcidsInSpec, checkLocalizedLabelLanguages, findExistingTable, findExistingColumns, relationshipExists, lookupsWithDefaultLabel, relationshipsInCreateOrder, statusReasonTargets };
