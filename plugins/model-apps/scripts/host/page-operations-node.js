'use strict';
// The Node ports of `page.upload` and `page.command` (engine/operations/page-upload.js, page-command.js) for the one-process dispatcher
// (scripts/modelapps.js): what the two page command lines do around their rules - the page backend made over this machine's `az`
// transport, the app's managed write fence and its pages lease, the backend's removal - handed to the engine as port members, so
// `node scripts/modelapps.js page.upload ...` and `... page.command <verb> ...` run here. The command lines themselves (scripts/genpage-upload.js,
// scripts/genpage.js) keep calling the rules directly and are not routed through this file: their start-up stays free of the engine.
//
// Nothing here decides anything about a page. The members are the ones those scripts hand their rules (host/page-upload-node.js,
// host/page-command-node.js); this file adds only the lifecycle they keep in their own `main`, in the same order:
//   page.upload   the checks read the maker's files (no backend yet); then `environment.underLease(appId, run)` opens the app's managed
//                 fence (an app named), makes the backend (the fence's barrier gating its transport), takes the app's build and pages
//                 leases, re-reads the fence under them, and runs the deploy; the leases are let go however that ends.
//   page.command  add-to-app / remove-from-app the same, through `underLease`; every other verb makes the backend at its first call.
// `settle()` removes the backend's workspace once the engine has answered - after the leases are let go, before anything is printed, as
// the scripts dispose before they print - and answers the warnings the scripts would have put beside their result (the lease's, and the
// folder a removal left behind), which the dispatcher prints and adds to the envelope's warnings.
//
// An interrupt (SIGINT) is the lease's own business, exactly as on the command lines: the same lease module is taken the same way.
// A dispatcher line reads its flags as its script does (`pageRequest`). Unlike the scripts, it sends no telemetry.
const fs = require('node:fs');
const path = require('node:path');
const { takePorts } = require('../../engine/support/required-ports.js');
const { backendPort: uploadBackendPort, filesPort: uploadFilesPort, recordArgs } = require('./page-upload-node.js');
const { pageCommandPorts } = require('./page-command-node.js');

// The time genpage.js gives the backend's removal (its DISPOSE_WAIT_MS): a scanner's handle on the workspace is waited out that long.
const COMMAND_DISPOSE = Object.freeze({ waitMs: 10000 });

// What each operation's Node side uses: taken once, before anything is made, read or sent; a missing one is PORT_MISSING, naming it.
const COMMON_HANDS = { makeGenpageSdk: null, nodeTransport: null, withStandalonePagesLease: null, openStandaloneAppWriteFence: null, leftOnDiskWarning: null, writeFileSafe: null };
const HANDS = Object.freeze({
  'page.upload': Object.freeze({ ...COMMON_HANDS, makeThrottleBudget: null, appTurnStore: null, readTurnRecord: null, genpageBase: [], stderr: null }),
  'page.command': Object.freeze({ ...COMMON_HANDS, assertSafeOutputDir: null, assertPlainFileTarget: null, removeFileSafe: null, sameFile: null, prepareCompilerRefresh: null }),
});

// This machine's: the libraries the two scripts take them from, each function called bare, as the scripts call them - taken from its
// module at its first use, so a page line loads only what its operation reaches.
// Each module is named by a literal path, so the require graph can follow it.
const bare = (load, name) => (...args) => {
  const fn = load()[name];
  return fn(...args);
};
const sdk = () => require('./genpage-sdk.js');
const safe = () => require('./safe-fs.js');
function nodeHands() {
  return {
    makeGenpageSdk: bare(sdk, 'makeGenpageSdk'),
    readTurnRecord: bare(sdk, 'readTurnRecord'),
    nodeTransport: bare(() => require('./node-transport.js'), 'nodeTransport'),
    withStandalonePagesLease: bare(() => require('./standalone-page-lease.js'), 'withStandalonePagesLease'),
    openStandaloneAppWriteFence: bare(() => require('./managed-standalone-fence.js'), 'openStandaloneAppWriteFence'),
    leftOnDiskWarning: bare(() => require('../../engine/support/left-on-disk.js'), 'leftOnDiskWarning'),
    makeThrottleBudget: bare(() => require('../../engine/transport/throttle-budget.js'), 'makeThrottleBudget'),
    appTurnStore: bare(() => require('./page-turn-store.js'), 'appTurnStore'),
    genpageBase: require('./genpage-base.js'),
    writeFileSafe: bare(safe, 'writeFileSafe'),
    assertSafeOutputDir: bare(safe, 'assertSafeOutputDir'),
    assertPlainFileTarget: bare(safe, 'assertPlainFileTarget'),
    removeFileSafe: bare(safe, 'removeFileSafe'),
    sameFile: bare(safe, 'sameFile'),
    prepareCompilerRefresh: bare(() => require('./compiler-refresh.js'), 'prepareCompilerRefresh'),
    stderr: (text) => process.stderr.write(text),
  };
}

/**
 * The ports of one run of a page operation, and its clean-up.
 * @param {'page.upload'|'page.command'} op
 * @param {{ env: string, input: object, onWarning?: (message: string) => void }} run the environment's origin and the operation's input
 *   (the dispatcher's request), and who is told the upload's throttle and lease warnings as they happen (default: stderr, as
 *   genpage-upload.js prints them)
 * @param {object} [hands] the Node functions used (default: this machine's)
 * @returns {{ environment: object, files: object, early: () => string[], settle: () => Promise<string[]> }} `early()` the throttle and
 *   lease warnings so far, in the order given; `settle()` those and then the folder the backend's removal left, if any
 * @throws {TypeError & { code: 'PORT_MISSING' }} a hand missing, before anything is made
 */
function pageOperationPorts(op, { env, input, onWarning }, hands = nodeHands()) {
  if (!Object.prototype.hasOwnProperty.call(HANDS, op)) throw new TypeError(`pageOperationPorts: no Node ports for '${op}'`);
  const h = takePorts(`${op} on the Node host`, hands, HANDS[op]);
  const upload = op === 'page.upload';
  const appDir = upload ? input.appDir : input.args && input.args.appDir;
  const warnings = [];
  // Every throttle and lease warning is kept, in order, for the result. The upload's are also told as they happen, as genpage-upload.js
  // prints them on stderr; genpage.js prints its lease's beside its result, so a command's are told when it has answered (runPageLine).
  const tell = typeof onWarning === 'function' ? onWarning : (message, options) => (options?.flush
    ? require('./output-redaction.js').writeWarning(message, options) : h.stderr(`WARNING: ${message}\n`));
  const warn = (message, options) => {
    warnings.push(message);
    if (upload) return options === undefined ? tell(message) : tell(message, options);
  };
  let genpage = null;
  let stock = null;
  const make = (fence) => {
    const barrier = fence && fence.barrier ? { publicationBarrier: fence.barrier } : {};
    genpage = upload
      ? h.makeGenpageSdk(env, { ...h.nodeTransport(env), warn, throttle: h.makeThrottleBudget({ warn }), ...(input.turnId ? { turnBindings: h.appTurnStore(appDir) } : {}), ...barrier })
      : h.makeGenpageSdk(env, { ...h.nodeTransport(env), ...barrier });
    // A command's ports are made over the backend: a backend made again (a second underLease) is the one they call.
    stock = null;
    return genpage;
  };
  const backend = () => genpage || make(null);
  const captured = { fs, path, ...h };
  const records = () => require('./page-create-record.js');
  const commandPorts = () => stock || (stock = pageCommandPorts(backend(), captured, env, records));
  const members = upload ? Object.keys(uploadBackendPort({})) : Object.keys(pageCommandPorts({}, captured).environment);
  // The upload's own flags, as the backend port reads them (host/page-upload-node.js recordArgs: a create that places its page is handed its record and `warn`).
  const flags = upload ? { env, 'app-id': input.appId, 'add-to-sitemap': input.addToSitemap, 'page-id': input.pageId, 'turn-id': input.turnId, 'code-file': input.codeFile, 'app-dir': input.appDir, solution: input.solution } : null;
  const environment = {};
  for (const member of members) {
    environment[member] = upload ? (...args) => uploadBackendPort(backend(), ...recordArgs(flags, records, warn))[member](...args) : (...args) => commandPorts().environment[member](...args);
  }
  environment.underLease = async (appId, run) => {
    let fence = null;
    if (appId) {
      try {
        fence = h.openStandaloneAppWriteFence({ environment: env, appDir, appId });
      } catch (e) {
        // genpage.js prints the fence's error as it is. The upload's is marked as a fence not opened, and the operation names its code
        // (engine/features/pages/page-upload-checks.js beforeDeployCode), as genpage-upload.js does.
        if (!upload) throw e;
        throw Object.assign(new Error(String((e && e.message) || e)), { ...(e && e.code ? { code: e.code } : {}), fenceUnopened: true, cause: e });
      }
    }
    const made = make(fence);
    if (!appId) return run();
    return h.withStandalonePagesLease({ genpage: made, appId, appDir, warn }, (info = {}) => {
      if (fence) fence.underLease({ appUniqueName: info.appUniqueName });
      return run(info);
    });
  };
  const files = upload
    ? uploadFilesPort({ path, readFile: fs.readFileSync, chooseBase: () => h.genpageBase, captured: { writeFileSafe: h.writeFileSafe, readTurnRecord: h.readTurnRecord, appTurnStore: h.appTurnStore } })
    : pageCommandPorts({}, captured).files;
  const settle = async () => {
    if (!genpage) return warnings.slice();
    let left = null;
    try { left = h.leftOnDiskWarning(await (upload ? genpage.dispose() : genpage.dispose(COMMAND_DISPOSE))); } catch { /* the backend's own folder; nothing to say when it cannot even answer */ }
    return left ? [...warnings, left] : warnings.slice();
  };
  return { environment, files, early: () => warnings.slice(), settle };
}

const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * One dispatcher line of a page operation -> its request, read as the page script reads its command line. Throws `usage(message)` for a
 * line the script would refuse as a usage error.
 *   page.upload  [genpage-upload.js flags]  ->  { op, input: the flags in camelCase, each as parsed (a switch `true`, or the text after
 *                                               its `=`), env } - a word that is not a flag is passed over, as the script passes it over
 *   page.command <verb> [genpage.js flags]  ->  { op, input: { verb, args }, env }
 */
function pageRequest(op, argv, usage) {
  if (op === 'page.upload') {
    const { parseArgs, validateFlags } = require('./dataverse-auth.js');
    const { KNOWN, NEED_VALUE } = require('../../engine/features/pages/page-upload-checks.js');
    const flagError = validateFlags(argv, { known: KNOWN, needValue: NEED_VALUE });
    if (flagError) throw usage(flagError);
    const { flags } = parseArgs(argv);
    const input = {};
    for (const [flag, value] of Object.entries(flags)) input[camel(flag)] = value;
    return { op, input, env: typeof flags.env === 'string' ? flags.env : '' };
  }
  const { parseCommand, UsageError } = require('../genpage.js');
  let command;
  try {
    command = parseCommand(argv);
  } catch (error) {
    if (error instanceof UsageError) throw usage(error.message);
    throw error;
  }
  // `types` is handed its --detail word; the operation names the backend's level for it (page-commands.js DETAIL_LEVELS).
  return { op, input: { verb: command.verb, args: command.args }, env: command.env };
}

// Carry the run's warnings into what it answers, as the scripts put them beside their result: the throttle and lease warnings, then the
// result's own, then the folder the backend's removal left. A run that answered with no result of its own (a throw) has nowhere to carry them.
function carried(envelope, early, late) {
  if (!early.length && !late.length) return envelope;
  const add = (payload) => ({ ...payload, warnings: [...early, ...(Array.isArray(payload.warnings) ? payload.warnings : []), ...late] });
  const answer = { ...envelope, warnings: [...(envelope.warnings || []), ...early, ...late] };
  if (envelope.ok && envelope.result && typeof envelope.result === 'object') answer.result = add(envelope.result);
  const outcome = !envelope.ok && envelope.error && envelope.error.details && envelope.error.details.outcome;
  if (outcome && typeof outcome === 'object') answer.error = { ...envelope.error, details: { ...envelope.error.details, outcome: add(outcome) } };
  return answer;
}

/**
 * Run one page line (a request from `pageRequest`) on an engine of its own: the dispatcher's engine holds its ports for every line, and
 * these are one run's - the backend, made over the line's environment, is removed once the run has answered. The engine is made without
 * the dispatcher's defaults, so a page line loads none of the build's ports. The throttle and lease warnings, and the folder the removal
 * left, are told to `onWarning` (the upload's first ones as they happen, as genpage-upload.js prints them) and carried in the answer:
 * its warnings, and its result's - or its refusal's - in the order the scripts put them in theirs.
 */
async function runPageLine({ op, input, env }, { onWarning }, hands = undefined) {
  const { createNodeEngine } = require('./engine-node-core.js');
  const ports = pageOperationPorts(op, { env, input, onWarning }, hands);
  let envelope;
  try {
    envelope = await createNodeEngine({ env: process.env, environment: ports.environment, files: ports.files }).run({ op, input }, { onWarning });
  } finally {
    const early = ports.early();
    const settled = await ports.settle();
    const late = settled.slice(early.length);
    for (const warning of op === 'page.upload' ? late : settled) onWarning(warning);
    if (envelope) envelope = carried(envelope, early, late);
  }
  return envelope;
}

module.exports = { pageOperationPorts, pageRequest, runPageLine, nodeHands, HANDS };
