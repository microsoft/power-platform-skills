'use strict';

// What the build root's `make` does before it acquires anything: admit the input, then settle the bootstrap.
//
// The bootstrap is the build command's own memoised answers to its WhoAmI and to the organization's provisioned languages
// (lib/dataverse-auth.js preflightAuth and readProvisionedLanguages). The root asks the WhoAmI at most once and never decides whether
// a read is made, so it adds no send. It refuses only where the command halts today, a WhoAmI answered 401; a WhoAmI that throws or
// answers any other failure is an identity the build does not know, and the build goes on as the command's does (it warns, and
// proceeds). The root prints nothing: it hands the outcome back and the command words it. The root never reads the languages itself:
// today's route reads them only when a reader needs them (an explicit language, a localized label, a new dashboard tile), so a read
// made here would be one today's route does not send. It hands on the command's member, whose first call is the one read.

const BOOTSTRAP_CODES = Object.freeze({ REFUSED: 'build-host-refused', FAILED: 'bootstrap-failed' });
const WORKFLOW_MODES = Object.freeze(['off', 'deferred']);
const ROLE_NAMES = Object.freeze(['commandState', 'translationExport', 'connectivity']);

const refused = (why) => Object.assign(new Error(`the build was not run on the engine route: ${why}`), { code: BOOTSTRAP_CODES.REFUSED });
const isObject = (value) => value !== null && typeof value === 'object';

// The engine route takes an apply only, never a plan or a preview (those stay on the ambient route), and the input must carry
// what the root uses without filling a default: the sealer, the bootstrap, the workflow mode and the role reservation.
function admit(input) {
  if (!isObject(input)) throw refused('no input was given');
  if (input.route !== 'engine') throw refused('the input is not an engine input');
  if (input.apply !== true) throw refused('only an apply runs on the engine route');
  if (input.previewPush !== false) throw refused('a preview runs on the ambient route');
  if (typeof input.seal !== 'function') throw refused('the input has no sealer');
  const { bootstrap } = input;
  if (!isObject(bootstrap) || typeof bootstrap.whoAmI !== 'function' || typeof bootstrap.provisionedLanguages !== 'function') throw refused('the input has no bootstrap');
  if (!WORKFLOW_MODES.includes(input.workflow)) throw refused(`the workflow mode is not one of ${WORKFLOW_MODES.join(', ')}`);
  if (!isObject(input.roles) || !ROLE_NAMES.every((name) => typeof input.roles[name] === 'boolean')) throw refused('the role reservation is not three booleans');
  return Object.freeze({ commandState: input.roles.commandState, translationExport: input.roles.translationExport, connectivity: input.roles.connectivity });
}

// A WhoAmI answer is `{ status, data }`; the command's transport also spells the status `statusCode`.
const statusOf = (answer) => (isObject(answer) ? (answer.status !== undefined ? answer.status : answer.statusCode) : undefined);

/**
 * @param {{whoAmI: () => Promise<object>, provisionedLanguages: () => Promise<number[]|null>}} bootstrap
 * @returns {Promise<Readonly<{identity: 'known'|'unknown', status: number|null, cause: unknown, provisionedLanguages: () => Promise<number[]|null>}>>}
 *   `cause` is what made the identity unknown (the throw, or the answer), by identity, for the command to word; `undefined` when known
 */
async function settleBootstrap(bootstrap) {
  let answer;
  let thrown = null;
  try { answer = await bootstrap.whoAmI(); } catch (error) { thrown = { error }; }
  const status = thrown ? null : statusOf(answer);
  if (status === 401) {
    throw Object.assign(new Error('the build was not run: Dataverse rejected the identity the build would run as (WhoAmI returned 401).'),
      { code: BOOTSTRAP_CODES.FAILED, status, cause: answer });
  }
  const known = !thrown && status >= 200 && status < 300;
  return Object.freeze({
    identity: known ? 'known' : 'unknown',
    status: thrown ? null : (typeof status === 'number' ? status : null),
    cause: known ? undefined : (thrown ? thrown.error : answer),
    provisionedLanguages: bootstrap.provisionedLanguages,
  });
}

module.exports = { admit, settleBootstrap, BOOTSTRAP_CODES };
