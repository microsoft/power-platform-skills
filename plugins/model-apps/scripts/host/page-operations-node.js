'use strict';
// The Node ports of `page.upload` and `page.command` (engine/operations/page-upload.js, page-command.js) for the one-process dispatcher
// (scripts/modelapps.js): what the two page command lines do around their rules — the page backend made over this machine's `az`
// transport, the app's managed write fence and its pages lease, the backend's removal — handed to the engine as port members, so
// `node scripts/modelapps.js page.upload …` and `… page.command <verb> …` run here. The command lines themselves (scripts/genpage-upload.js,
// scripts/genpage.js) keep calling the rules directly and are not routed through this file: their start-up stays free of the engine.
//
// Nothing here decides anything about a page. The members are the ones those scripts hand their rules (host/page-upload-node.js,
// host/page-command-node.js); this file adds only the lifecycle they keep in their own `main`, in the same order:
//   page.upload   the checks read the maker's files (no backend yet); then `environment.underLease(appId, run)` opens the app's managed
//                 fence (an app named), makes the backend (the fence's barrier gating its transport), takes the app's build and pages
//                 leases, re-reads the fence under them, and runs the deploy; the leases are let go however that ends.
//   page.command  add-to-app / remove-from-app the same, through `underLease`; every other verb makes the backend at its first call.
// `settle()` removes the backend's workspace once the engine has answered — after the leases are let go, before anything is printed, as
// the scripts dispose before they print — and answers the warnings the scripts would have put beside their result (the lease's, and the
// folder a removal left behind), which the dispatcher prints and adds to the envelope's warnings.
//
// An interrupt (SIGINT) is the lease's own business, exactly as on the command lines: the same lease module is taken the same way.
// A dispatcher line reads its flags as its script does (`pageRequest`). Unlike the scripts, it sends no telemetry.
const fs = require('node:fs');
const path = require('node:path');
const { takePorts } = require('../../engine/support/required-ports.js');
const { backendPort: uploadBackendPort, filesPort: uploadFilesPort } = require('./page-upload-node.js');
const { pageCommandPorts } = require('./page-command-node.js');

// The time genpage.js gives the backend's removal (its DISPOSE_WAIT_MS): a scanner's handle on the workspace is waited out that long.
const COMMAND_DISPOSE = Object.freeze({ waitMs: 10000 });
// genpage.js's `--detail` words and the backend's names for them (its DETAILS): `types` hands the backend the name.
const DETAILS = Object.freeze({ none: 'None', colors: 'ColorsDefaultsConstraints', descriptions: 'ColorsDefaultsConstraintsDescriptions' });

// What each operation's Node side uses: taken once, before anything is made, read or sent; a missing one is PORT_MISSING, naming it.
const COMMON_HANDS = { makeGenpageSdk: null, nodeTransport: null, withStandalonePagesLease: null, openStandaloneAppWriteFence: null, leftOnDiskWarning: null, writeFileSafe: null };
const HANDS = Object.freeze({
  'page.upload': Object.freeze({ ...COMMON_HANDS, makeThrottleBudget: null, appTurnStore: null, readTurnRecord: null, genpageBase: [], stderr: null }),
  'page.command': Object.freeze({ ...COMMON_HANDS, assertSafeOutputDir: null, assertPlainFileTarget: null, removeFileSafe: null, sameFile: null, prepareCompilerRefresh: null }),
});

// This machine's: the libraries the two scripts take them from, each function called bare, as the scripts call them — taken from its
// module at its first use, so a page line loads only what its operation reaches.
// Each module is named by a literal path, so the require graph can follow it.
const bare = (load, name) => (...args) => {
  const fn = load()[name];
  return fn(...args);
};
const sdk = () => require('../lib/genpage-sdk.js');
const safe = () => require('../lib/safe-fs.js');
function nodeHands() {
  return {
    makeGenpageSdk: bare(sdk, 'makeGenpageSdk'),
    readTurnRecord: bare(sdk, 'readTurnRecord'),
    nodeTransport: bare(() => require('./node-transport.js'), 'nodeTransport'),
    withStandalonePagesLease: bare(() => require('../lib/standalone-page-lease.js'), 'withStandalonePagesLease'),
    openStandaloneAppWriteFence: bare(() => require('../lib/managed-standalone-fence.js'), 'openStandaloneAppWriteFence'),
    leftOnDiskWarning: bare(() => require('../../engine/support/left-on-disk.js'), 'leftOnDiskWarning'),
    makeThrottleBudget: bare(() => require('../../engine/transport/throttle-budget.js'), 'makeThrottleBudget'),
    appTurnStore: bare(() => require('../lib/page-turn-store.js'), 'appTurnStore'),
    genpageBase: require('../lib/genpage-base.js'),
    writeFileSafe: bare(safe, 'writeFileSafe'),
    assertSafeOutputDir: bare(safe, 'assertSafeOutputDir'),
    assertPlainFileTarget: bare(safe, 'assertPlainFileTarget'),
    removeFileSafe: bare(safe, 'removeFileSafe'),
    sameFile: bare(safe, 'sameFile'),
    prepareCompilerRefresh: bare(() => require('../lib/compiler-refresh.js'), 'prepareCompilerRefresh'),
    stderr: (text) => process.stderr.write(text),
  };
}

/**
 * The ports of one run of a page operation, and its clean-up.
 * @param {'page.upload'|'page.command'} op
 * @param {{ env: string, input: object }} run the environment's origin and the operation's input (the dispatcher's request)
 * @param {object} [hands] the Node functions used (default: this machine's)
 * @returns {{ environment: object, files: object, settle: () => Promise<string[]> }}
 * @throws {TypeError & { code: 'PORT_MISSING' }} a hand missing, before anything is made
 */
function pageOperationPorts(op, { env, input }, hands = nodeHands()) {
  if (!Object.prototype.hasOwnProperty.call(HANDS, op)) throw new TypeError(`pageOperationPorts: no Node ports for '${op}'`);
  const h = takePorts(`${op} on the Node host`, hands, HANDS[op]);
  const upload = op === 'page.upload';
  const appDir = upload ? input.appDir : input.args && input.args.appDir;
  const warnings = [];
  // The upload's throttle and lease warnings go to stderr as the upload prints them; genpage.js keeps its lease's for the result.
  const warn = upload ? (message) => h.stderr(`WARNING: ${message}\n`) : (message) => warnings.push(message);
  let genpage = null;
  let stock = null;
  const make = (fence) => {
    const barrier = fence && fence.barrier ? { publicationBarrier: fence.barrier } : {};
    genpage = upload
      ? h.makeGenpageSdk(env, { ...h.nodeTransport(env), warn, throttle: h.makeThrottleBudget({ warn }), ...(input.turnId ? { turnBindings: h.appTurnStore(appDir) } : {}), ...barrier })
      : h.makeGenpageSdk(env, { ...h.nodeTransport(env), ...barrier });
    return genpage;
  };
  const backend = () => genpage || make(null);
  const captured = { fs, path, ...h };
  const commandPorts = () => stock || (stock = pageCommandPorts(backend(), captured));
  const members = upload ? Object.keys(uploadBackendPort({})) : Object.keys(pageCommandPorts({}, captured).environment);
  const environment = {};
  for (const member of members) {
    environment[member] = upload ? (...args) => uploadBackendPort(backend())[member](...args) : (...args) => commandPorts().environment[member](...args);
  }
  environment.underLease = async (appId, run) => {
    let fence = null;
    if (appId) {
      try {
        fence = h.openStandaloneAppWriteFence({ environment: env, appDir, appId });
      } catch (e) {
        // The upload names an unreadable store so when its error has no code of its own (genpage-upload.js); genpage.js prints the error.
        if (!upload || (e && e.code)) throw e;
        throw Object.assign(new Error(String((e && e.message) || e)), { code: 'managed-binding-store-unreadable', outcome: 'nothing', cause: e });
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
    if (!genpage) return warnings;
    let left = null;
    try { left = h.leftOnDiskWarning(await (upload ? genpage.dispose() : genpage.dispose(COMMAND_DISPOSE))); } catch { /* the backend's own folder; nothing to say when it cannot even answer */ }
    return left ? [...warnings, left] : warnings;
  };
  return { environment, files, settle };
}

const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * One dispatcher line of a page operation → its request, read as the page script reads its command line. Throws `usage(message)` for a
 * line the script would refuse as a usage error.
 *   page.upload  [genpage-upload.js flags]  →  { op, input: the flags in camelCase (a switch `true`), env }
 *   page.command <verb> [genpage.js flags]  →  { op, input: { verb, args }, env }
 */
function pageRequest(op, argv, usage) {
  if (op === 'page.upload') {
    const { parseArgs, validateFlags } = require('../lib/dataverse-auth.js');
    const { KNOWN, NEED_VALUE } = require('../../engine/features/pages/page-upload-checks.js');
    const flagError = validateFlags(argv, { known: KNOWN, needValue: NEED_VALUE });
    if (flagError) throw usage(flagError);
    const { positional, flags } = parseArgs(argv);
    if (positional.length) throw usage(`unexpected argument '${positional[0]}'`);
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
  const args = command.verb === 'types' ? { ...command.args, detailLevel: DETAILS[command.args.detail] } : command.args;
  return { op, input: { verb: command.verb, args }, env: command.env };
}

/**
 * Run one page line (a request from `pageRequest`) on an engine of its own: the dispatcher's engine holds its ports for every line, and
 * these are one run's — the backend, made over the line's environment, is removed once the run has answered. The engine is made without
 * the dispatcher's defaults, so a page line loads none of the build's ports. The warnings `settle()` answers are told to `onWarning` and
 * added to the envelope's warnings.
 */
async function runPageLine({ op, input, env }, { onWarning }) {
  const { createNodeEngine } = require('./engine-node-core.js');
  const ports = pageOperationPorts(op, { env, input });
  let envelope;
  try {
    envelope = await createNodeEngine({ env: process.env, environment: ports.environment, files: ports.files }).run({ op, input }, { onWarning });
  } finally {
    const warnings = await ports.settle();
    for (const warning of warnings) onWarning(warning);
    if (envelope && warnings.length) envelope.warnings = [...(envelope.warnings || []), ...warnings];
  }
  return envelope;
}

module.exports = { pageOperationPorts, pageRequest, runPageLine, nodeHands, HANDS };
