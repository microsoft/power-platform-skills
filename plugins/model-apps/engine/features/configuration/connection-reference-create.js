'use strict';
// connectionReference.create's rules and its run: create - or find and keep - one Dataverse connection reference through the maker SDK
// and the configuration helper the App Spec build writes `connectionReferences` through, then settle what the helper answered into one
// message for the maker. Moved from scripts/create-connection-reference.js unchanged in order and wording; the command line's contract
// (what it sends, prints and exits with) is described at the head of that script and pinned by
// scripts/tests/write-faults-create-connection-reference.test.js.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. Its I/O is the operation's environment port
// (engine/contract/connection-reference-create-ports.js), each method read once here (takePorts).
const { takePorts } = require('../../support/required-ports.js');
const { CONNECTION_REFERENCE_PORTS } = require('../../contract/connection-reference-create-ports.js');
const { tokenLike } = require('../../contract/page-bindings.js');

const MESSAGES = Object.freeze({
  CONNECTION_REFERENCE_CONNECTOR_MISMATCH: 'a connection reference with this logical name already exists for a different connector, and its connector cannot be changed (choose another logical name)',
});

// The server's own message is quoted only when it reads as a plain sentence. Dataverse can echo a request header, a URL
// or a submitted value back in error.message, e.g.
//   { error: { code: '0x80048d19', message: 'Invalid header: Authorization: Bearer <token>' } }
// and stderr is captured into build logs and transcripts. So a message shaped like a credential (contract/page-bindings.js
// tokenLike: a known token prefix, an authorization scheme with a value, a long run of letters and digits), an address
// (`://`, `www.`, an `@`), a `name=value` pair, or one holding a control character (a second, forged line) or longer than
// a sentence is replaced by fixed text. A plain message (`Invalid connector id`) is kept byte for byte.
const UNSAFE_SERVER_MESSAGE = 'the server refused the request; its message is not shown because it may quote a credential or an address';
function safeServerMessage(message) {
  if (typeof message !== 'string' || !message) return null;
  if (message.length > 300 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(message) || /:\/\/|www\.|@|[A-Za-z0-9_]=\S/i.test(message) || tokenLike(message)) {
    return UNSAFE_SERVER_MESSAGE;
  }
  return message;
}

// The server's refusal of the last write, kept as the established refusal line. The client hands a non-2xx answer to
// the SDK as `{ status, headers, body }`, the body parsed when it is JSON, e.g.
//   { status: 400, body: { error: { code: '0x80040203', message: 'Invalid connector id' } } }
// Only `body.error.message` is kept: the SDK's own error text around it can quote the request URL. The host's refusalText
// formats the line exactly as the raw POST this command used to send did (host/dataverse-auth.js ensureOk), the 401
// identity advice included.
function refusalLine(logicalName, answer, refusalText) {
  const message = safeServerMessage(answer && answer.body && answer.body.error ? answer.body.error.message : null);
  const text = refusalText({ status: answer.status, data: message ? { error: { message } } : null }, `Create connection reference ${logicalName}`);
  return typeof text === 'string' ? text : `Create connection reference ${logicalName} failed: HTTP ${answer.status}`;
}

// The HTTP client the SDK writes through, noting the last non-2xx answer to a write (a GET is a read, not a refusal), and an acknowledged
// AddSolutionComponent: the reference's solution membership is a durable write of its own, made before the reference is read and saved.
function noting(client, seen) {
  const wrapped = {};
  for (const [name, value] of Object.entries(client)) {
    wrapped[name] = typeof value !== 'function' ? value : async (...args) => {
      const answer = await value(...args);
      const status = answer && typeof answer.status === 'number' ? answer.status : null;
      if (name !== 'get' && status !== null && (status < 200 || status >= 300)) seen.refusal = answer;
      if (name === 'post' && status !== null && status >= 200 && status < 300 && /\/AddSolutionComponent\b/.test(String(args[0]))) seen.memberAdded = true;
      return answer;
    };
  }
  return wrapped;
}

// One message for the maker from the helper's result for this one reference: { ok: true, connectionReferenceId, logicalName }, or
// { ok: false, message, outcome } - the text the command line prints, and what the run left, as the engine's error outcome says it:
// 'nothing' when no write was sent or the server refused the one sent, 'unknown' when a write's answer was lost or could not be read
// back, 'partial' when a refusal came after a write the helper saved or after the reference was added to its solution (the add stays).
function settle(plan, result, logicalName, seen, refusalText) {
  const what = `Create connection reference ${logicalName}`;
  const failed = (message, outcome = 'nothing') => ({ ok: false, message, outcome });
  // A failed lookup comes back in the plan, before any write: this run sent nothing, which says nothing about an
  // earlier run whose answer was lost. A create port's resolver that stopped at the identity's own id names it.
  const unread = plan.unknown[0];
  if (unread) return failed(`${what} failed: it could not be read (${unread.code}), so this run sent nothing. A write an earlier run made may still have been saved${unread.id ? ` as connectionreferences(${unread.id})` : ''}: check the environment for connection reference ${logicalName} before running this again.`);
  const unknown = result.unknown[0];
  if (unknown) {
    const id = (unknown.handle && unknown.handle.ids && unknown.handle.ids.id) || unknown.id;
    const cause = unknown.cause ? `, ${unknown.cause}` : '';
    return failed(`${what} failed: the outcome is unknown (${unknown.code}${cause}). The write may have been saved${id ? ` as connectionreferences(${id})` : ''}. Check the environment for connection reference ${logicalName} before running this again.`, 'unknown');
  }
  const refused = result.refused[0];
  if (refused) {
    const left = result.saved.length || seen.memberAdded ? 'partial' : 'nothing';
    if (refused.code === 'DESTRUCTIVE_CHANGE_UNAUTHORIZED' && refused.authorize) {
      return failed(`${what} failed: it is bound to another connection, and rebinding it replaces that binding. To rebind it, run this again with ${refused.authorize.map((t) => `--authorize ${t}`).join(' ')} added. Nothing was written.`, left);
    }
    if (MESSAGES[refused.code]) return failed(`${what} failed: ${MESSAGES[refused.code]}. Nothing was written.`, left);
    if (seen.refusal) return failed(refusalLine(logicalName, seen.refusal, refusalText), left);
    return failed(`${what} failed (${refused.code}). Nothing was written.`, left);
  }
  const done = [...result.saved, ...result.unchanged].find((line) => line.kind === 'connectionReference' && line.id);
  // A write that answered without the reference it made: whether it was saved is not known.
  if (!done) return failed(`${what} failed: the reference could not be confirmed (UNEXPECTED_ERROR).`, 'unknown');
  return { ok: true, connectionReferenceId: done.id, logicalName };
}

/**
 * The run over the operation's ports, each method read once here (takePorts).
 * @param {object} ports - { environment } (engine/contract/connection-reference-create-ports.js)
 * @returns {{ create(request: object): Promise<object> }} create({ env, logicalName, connectorId, connectionId?, displayName?, solution?,
 *   authorized? (Set) }) answers what settle answers
 */
function createConnectionReferenceRun(ports) {
  const { environment } = takePorts('createConnectionReferenceRun', ports, CONNECTION_REFERENCE_PORTS);
  async function create({ env, logicalName, connectorId, connectionId, displayName, solution, authorized }) {
    const entry = { logicalName, connectorId, ...(displayName ? { name: displayName } : {}) };
    const spec = { connectionReferences: [entry] };
    const bindings = environment.readDeploymentBindings(connectionId ? { ConnectionReferences: [{ LogicalName: logicalName, ConnectionId: connectionId }] } : undefined, spec);
    const seen = {};
    const client = noting(environment.client(env), seen);
    return environment.withThrowawaySdk({ env, httpClient: client, prefix: 'create-connection-reference-' }, async (make) => {
      const sdk = make(solution ? { solutionUniqueName: solution } : {});
      // The SDK writes an artifact to its workspace before pushing it, so the throwaway workspace is initialised first.
      await sdk.initWorkspace();
      // The logical name is the identity, so a rerun finds the reference it made by that name and writes nothing. No record of the
      // references made is kept, so the logical name stays the reference: one found by name at another id (made by hand, by an
      // earlier version, or under another --solution) is reused, never refused. The create port is the context's own (the host's).
      const ctx = environment.configurationContext({ sdk, bindings, solutionUniqueName: solution, authorizedDestructive: authorized, reuseNamesakes: true });
      const plan = await environment.planConfiguration(spec, ctx);
      if (plan.unknown.length) return settle(plan, { saved: [], unchanged: [], refused: [], unknown: [] }, logicalName, seen, environment.refusalText);
      return settle(plan, await environment.applyConfiguration(plan, ctx), logicalName, seen, environment.refusalText);
    });
  }
  return Object.freeze({ create });
}

module.exports = { createConnectionReferenceRun, safeServerMessage, settle, noting, MESSAGES, UNSAFE_SERVER_MESSAGE };
