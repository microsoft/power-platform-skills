'use strict';
// The Node host of the engine's data fix (engine/operations/data-fix.js): the command line's `data-fix.js plan|apply|resume|revert`
// runs the operation through the engine, over the ports made here.
//
//   environment - withSession(work): the command line's throwaway SDK workspace (host/throwaway-sdk.js) over the caller's HttpClient for
//                 the environment, made when the operation asks for it and removed after; `work` gets the origin, that client and a
//                 Maker SDK factory over any client (the runner hands the SDK a read-only view of it to plan);
//   files       - the `files` key of the Node ports (node:fs and node:path);
//   journal     - the `operations` key (private files, the plan folder made exclusively, the leases, the platform) and the clock's now(),
//                 which the runner stamps its records with.
//
//                 planRequest(): a plan's request, the one the command line already read and checked, handed by reference: a plan of
//                 named rows can name 50,000 of them, and the engine copies its input (host/engine-node-core.js encodeRequest) and keeps
//                 a snapshot of it, so the request is never in the input. Nothing changes it while the operation runs. It is handed
//                 over once: the first call takes it, and nothing here keeps it after, so the rows are free once the plan has read
//                 them (engine/data/fix-runner.js planDataFix).
const { createNodeEngine, rethrow } = require('./engine-node-core.js');
const { withThrowawaySdk } = require('./throwaway-sdk.js');
const { filesPort } = require('./node/ports/files.js');
const { clockPort } = require('./node/ports/clock.js');
const { operationsPort } = require('./node/ports/operations.js');

function optionsOf(flags) {
  const options = {};
  if (flags['batch-size'] !== undefined) options.batchSize = Number(flags['batch-size']);
  if (flags['max-throttle-wait-ms'] !== undefined) options.maxThrottleWaitMs = Number(flags['max-throttle-wait-ms']);
  return options;
}

/**
 * The operation's input, from the command line's flags: only what the verb reads, and only what was given (an absent flag is no member
 * at all). A plan's request is not in it (runDataFixOnEngine's `request`).
 * @param {string} verb plan | apply | resume | revert
 * @param {object} flags the parsed flags
 */
function dataFixInput(verb, flags) {
  const input = { verb, appDir: flags['app-dir'] };
  if (verb === 'plan') return input;
  const given = { planId: flags['plan-id'], approve: flags.approve, appUniqueName: flags.app, workspaceDir: flags.workspace };
  for (const [key, value] of Object.entries(given)) if (value !== undefined) input[key] = value;
  return { ...input, options: optionsOf(flags) };
}

/**
 * One data fix through the engine's data.fix: the runner's answer, or the runner's own throw (a DATA_FIX_* refusal, a failed request),
 * thrown again as it was thrown, so the command line prints it as it did before there was an operation.
 * @param {object} input the operation's input: { verb, appDir, planId?, approve?, appUniqueName?, workspaceDir?, options? }
 * @param {{ env: string, httpClient: object, request?: object }} session the environment's origin, the HttpClient for it, and a plan's
 *   checked request. `session.request` is taken (set to undefined): an async function keeps its arguments until it returns.
 */
async function runDataFixOnEngine(input, session) {
  const { env, httpClient } = session;
  let request = session.request;
  session.request = undefined;
  const environment = {
    planRequest: () => {
      const taken = request;
      request = undefined;
      return taken;
    },
    withSession: (work) => withThrowawaySdk({ env, httpClient, prefix: 'data-fix-' }, (make) => work({ origin: env, httpClient, makeSdk: (client) => make({ httpClient: client }) })),
  };
  const journal = { ...operationsPort(), now: clockPort().now };
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment', 'files', 'journal'], environment, files: filesPort(), journal });
  const envelope = await engine.run({ op: 'data.fix', input });
  if (!envelope.ok) rethrow(envelope);
  return envelope.result;
}

// A resume with no row left to send, of a run that ended while a batch was in flight: the batch journal settled it (the operation's status and
// counts say what it proves), its rows stay unknown and are never sent again, so the way on is a fresh plan. Said as the failure it is, under
// the code a resume of such a run had before the batch journal existed, and not only in the summary.
function stoppedInFlight({ nothingRemaining, summary, operation }) {
  if (!nothingRemaining || !summary.stoppedBy || summary.stoppedBy.code !== 'DATA_FIX_INTERRUPTED' || !operation.counts.unknown) return {};
  return {
    error: `The last run of this plan was stopped before the answer to its last request was recorded: ${operation.counts.unknown} row(s) may or may not have been written, and none is left to send. `
      + 'Plan again \u2014 a fresh plan reads the rows as they are now \u2014 and do not resume this one.',
    code: 'DATA_FIX_OUTCOME_UNKNOWN',
  };
}

module.exports = { runDataFixOnEngine, dataFixInput, stoppedInFlight };
