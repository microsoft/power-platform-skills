'use strict';
// The teardown command line's PLAN (scripts/teardown-model-app.js without --apply), run as the engine's `app.teardown.plan` through
// this Node host: the composition of its invocation, and the translation of what the run says back into the lines, payload and exit
// the command line printed before the engine planned for it. The apply mode does not come here: it keeps the command line's own code.
//
// What is composed (engine/contract/native-views.js reads each port):
//   http      the command line's Node socket for the environment (node-transport.js nodeEngineHttp), each request signed with an Azure
//             CLI token from the command's token source (node-command-run.js commandTokens: ONE memo, its first token read as the
//             older client read it, kept until a 401, and the run held to the first principal a token names - a token
//             for another account faults the session, so nothing more is sent, where the older plan went on as that account; a test
//             that drives the command line in process hands its own http port and reading instead, over its fake environment);
//   records   the build's workspace, READ-ONLY (teardown-records.js over node/records-reader.js): the page-ownership receipts the plan reads. A workspace that is
//             not there is read as no receipts and is never made - not even the SDK scratch folder the older plan made in the
//             temporary folder: the plan's scratch is in memory. Its listing is bounded by this machine's limits (node-command-run.js
//             LOCAL_RECORD_LIMITS), far past any build's workspace: the older plan read every name, so a hosted runtime's are not used;
//   reading   how the older route's client read that socket (node-command-run.js SOCKET_READING): resends on a reset or a timeout,
//             waits on a throttle as long as it did - a Retry-After date read by Date.parse, as the command line read it - and the
//             words it said for a token it could not get;
//   sdk, clock, entropy, cancel, url, storage, and the invocation's frame: every command's (node-command-run.js).
// The run is opened for the app the spec names (engine/contract/app-unique-name.js, the name the older plan resolved).
//
// What is translated back:
//   - each warning, live, as the command line printed it (`\u26a0 teardown warning: <text>`), before the first request is sent;
//   - the plan's lines (the answer's `lines`), printed through the command line's own printer (teardown-model-app.js cliEmit), then
//     the answer as the command line answered it: `{ ok, dryRun, plan, errors? }`, exit 0, or exit 1 with the error count;
//   - a spec the structural validation refuses (SPEC_INVALID) as the command line answered it: `{ ok: false, errors }` - also when
//     this plugin's own version cannot be read and the spec declares a minimum, which the older plan refused in the contract's words;
//   - every other refusal or session fault - an account change, a token that could not be had, a read session that did not close
//     clean, a throw - as a FAILED PREVIEW: `{ ok: false, dryRun: true, errors: [{ step, message }] }`, the reason on stderr and exit 1.
//     A spec whose app unique name no run can be opened for (longer than an app selection admits) is one, said in its own words.
//     It never falls back to the older plan: what the engine would not answer, the command line does not answer some other way.
const { createNodeEngine } = require('./engine-node-core.js');
const { nodeEngineHttp } = require('./node-transport.js');
const { SOCKET_READING, vendoredSdk, commandTokens, hostPorts, localInvocation } = require('./node-command-run.js');
const { teardownRecords } = require('./teardown-records.js');
const { dataverseOrigin } = require('./dataverse-auth.js');
const { usablePluginVersion, comparablePluginVersion, validateAppSpec, migrateAppSpec } = require('./app-spec.js');
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { previewNotes } = require('../../engine/teardown/lines.js');
const { admitSelection, MAX_UNIQUE_NAME } = require('../../engine/read/app-selection.js');

// The step a failed preview names when the run stopped before any step was answered: the plan as a whole.
const WHOLE_PLAN = '(teardown plan)';
// The vendored SDK's words for an instance URL its connection binding refuses (scripts/vendor/cds-maker-sdk.core.cjs).
const SDK_BINDING_REFUSAL = 'A connection binding needs an absolute http(s) instance URL with no path, query, fragment or credentials.';
// The engine's version when this plugin's own cannot be read and the spec declares no minimum (runPlan): the lowest there is.
// A version the contract compares by its digits is handed on as that (comparablePluginVersion), never as this.
const VERSION_NEVER_COMPARED = '0.0.0';
// The selection a run is opened for when the spec names no app the engine admits as one (read/app-selection.js admitSelection: a
// name, at most 256 characters, not blank) - or none at all, which only a spec the structural validation refuses can do. The run
// validates the spec before it binds any app, so an invalid spec is still answered with its errors; a valid one is then refused at
// the binding (the app the spec names is not this placeholder), before anything is read. No app can be named this.
const UNNAMED = Object.freeze({ uniqueName: '(no app the engine can name)' });

// The app the run is opened for: the name the older plan resolved the app by (engine/contract/app-unique-name.js).
function selectionOf(spec) {
  let name;
  try {
    name = appUniqueName(spec);
  } catch {
    return UNNAMED;
  }
  return admitSelection({ uniqueName: name }) || UNNAMED;
}

// Why a valid spec's run was refused at the binding, in the user's words, when it was opened for UNNAMED: the engine only knows the
// app it was given is not the spec's, which would read as a fault of the host's rather than of the name the spec gives.
function unnamedWhy(spec) {
  let name;
  try {
    name = appUniqueName(spec);
  } catch {
    name = null;
  }
  if (typeof name !== 'string') return 'the spec names no app this preview can read, so nothing was read';
  const shown = name.length > 64 ? `${name.slice(0, 64)}\u2026` : name;
  if (name.trim() === '') return `the spec's app unique name '${shown}' is blank, so nothing was read`;
  return `the spec's app unique name '${shown}' (${name.length} characters) is longer than the ${MAX_UNIQUE_NAME} characters an app is read by, so nothing was read`;
}

/**
 * One run of `app.teardown.plan` over the command's socket and the workspace's records.
 * @param {{ env: string, spec: object, workspaceDir: string, onWarning: (text: string) => void, source?: object,
 *   socket?: { http: object, reading: object } }} options `socket`: a caller's http port and its reading in place of the command's Node
 *   socket and token source (tests that drive the command line in process over a fake environment)
 * @returns {Promise<object>} the engine's envelope
 */
async function runPlan({ env, spec, workspaceDir, onWarning, source, socket }) {
  // This plugin's own manifests could not be read, or the version they hold is not one the engine takes (empty, 'not-a-version',
  // '9oops': usablePluginVersion), and the engine has no 'facts' service without one. The older plan validated with the version as it
  // stood, and the contract decides what that means: empty or unreadable is unknown, so a spec that declares a minimum is refused naming
  // it (fail closed - the minimum cannot be checked) and one that declares none never reads the version; any other value is compared by
  // its digits ('9oops' as 9, 'not-a-version' as 0). So the spec is validated here as the older plan did, and a refusal is answered as
  // the run's own, in the older plan's words; a spec that passes is then run with the version as the contract compared it
  // (comparablePluginVersion), so the engine's own validation reaches the same verdict, or - when the version is unknown, and the spec
  // therefore declares no minimum - with the lowest version as a stand-in its validation never compares with anything.
  let pluginVersion;
  if (usablePluginVersion() === null) {
    const validation = validateAppSpec(migrateAppSpec(structuredClone(spec)), { profile: 'structural' });
    if (!validation.ok) return { ok: false, error: { code: 'SPEC_INVALID', message: 'the App Spec is not valid for a teardown', details: { errors: validation.errors } } };
    pluginVersion = comparablePluginVersion() || VERSION_NEVER_COMPARED;
  }
  let http = socket && socket.http;
  if (!http) {
    const tokens = source || commandTokens();
    // The run is opened on the command's token source, so its first read signs with the token the older client would have read first.
    if (typeof tokens.openRun === 'function') tokens.openRun();
    http = nodeEngineHttp(env, tokens);
  }
  const reading = (socket && socket.reading) || SOCKET_READING;
  const ports = hostPorts();
  const { records, recordLimits, recordFolder } = teardownRecords({ workspaceDir, clock: ports.clock });
  const invocation = localInvocation(env, { sdk: vendoredSdk(), http, ...ports, records }, { app: selectionOf(spec), reading, recordLimits, recordFolder });
  const engine = createNodeEngine({ profile: 'local', capabilities: [], env: process.env, pluginVersion });
  return engine.run({ op: 'app.teardown.plan', input: { spec } }, { invocation, onWarning });
}

/**
 * The envelope as the command line answers it: `[ok, payload]` for emitResult, after printing the plan's lines through `log`.
 * @param {object} envelope the engine's answer
 * @param {{ log: (line: string) => void, cliEmit: Function, spec?: object, unnamed?: string | null }} io `unnamed`: why the spec's app could not be
 *   named to the run (unnamedWhy), said in place of the refusal the run answered
 */
function answerOf(envelope, { log, cliEmit, spec = {}, unnamed = null }) {
  if (envelope.ok) {
    const { lines, ...result } = envelope.result;
    const emit = cliEmit(log, { apply: false });
    for (const line of lines) emit({ ...line, status: 'plan' });
    for (const line of previewNotes(spec, result)) log(line);
    return [result.ok === true, result];
  }
  const { error } = envelope;
  const details = error.details || {};
  if (error.code === 'SPEC_INVALID' && Array.isArray(details.errors)) return [false, { ok: false, errors: details.errors }];
  // Nothing the run read can be shown as a plan: say why, where the older plan's own failures were said, and answer the failed preview.
  const message = unnamed || error.message;
  log(`\n\u2717 the teardown preview failed: ${String(message).replace(/\.\s*$/, '')}. Nothing was changed.`);
  return [false, { ok: false, dryRun: true, ...(error.code ? { code: error.code } : {}), errors: [{ step: WHOLE_PLAN, message }] }];
}

/**
 * The plan mode's run and answer. Answers `[ok, payload]` for emitResult; prints warnings and the plan's lines to `log` on the way.
 * @param {{ env: string, spec: object, workspaceDir: string, log: (line: string) => void, cliEmit: Function, source?: object, socket?: object }} options
 *   (`source`, `socket`: runPlan's)
 */
async function planForTeardown({ env, spec, workspaceDir, log, cliEmit, source, socket }) {
  // An --env that is not a Dataverse origin is refused before anything is opened, in the older client's own words (engine/transport/
  // http-client.js createHttpClient throws them; app-teardown-plan.test.js holds the two alike), so the command line answers it as it
  // always did - those words on stderr and no JSON - and not as a failed preview whose run "is not pinned", which tells the user less.
  // The words are repeated rather than drawn from a client made only to throw them: this route makes no client on the built-in socket.
  if (!dataverseOrigin(String(env))) {
    throw new Error(`Invalid Dataverse org URL "${env}": expected the environment's https:// origin only (e.g. https://contoso.crm.dynamics.com).`);
  }
  // An origin dataverseOrigin reads only once it is trimmed (padded with spaces, a tab, a no-break space or a byte order mark) passed
  // the older client's check and was then refused by the SDK's connection binding, which admits no white space at all - before
  // anything was sent, in these words, with nothing on stdout. It is refused here the same way: the engine's own check would trim it.
  if (/\s/.test(String(env))) throw new Error(SDK_BINDING_REFUSAL);
  let envelope;
  try {
    envelope = await runPlan({ env, spec, workspaceDir, source, socket, onWarning: (warning) => log(`\u26a0 teardown warning: ${warning}`) });
  } catch (err) {
    // The engine answers its own faults as envelopes; a throw is the host's (composing a port, opening the token source). It is still
    // a failed preview - the command line's catch-all would print it bare, with no dryRun answer and no step.
    envelope = { ok: false, error: { message: (err && err.message) || String(err) } };
  }
  return answerOf(envelope, { log, cliEmit, spec, unnamed: selectionOf(spec) === UNNAMED && refusedAtBinding(envelope) ? unnamedWhy(spec) : null });
}

// The run's refusal at the app binding (engine/operations/app-teardown-plan.js), and only that: the one failure the spec's name is
// to blame for. Any other - an account change, a session fault, a throw composing the run - is said in its own words, which tell the
// user what happened and what to do; a blank name is read as the app's own (read/app-selection.js), so its run may read and fail
// for some other reason entirely.
const BINDING_REFUSAL = /^app '[^]*' is not the app the host opened this preview for, so nothing was read$/;
function refusedAtBinding(envelope) {
  const error = !envelope.ok && envelope.error;
  return Boolean(error) && error.code === 'OPERATION_FAILED' && BINDING_REFUSAL.test(String(error.message));
}

module.exports = { planForTeardown, answerOf, WHOLE_PLAN };
