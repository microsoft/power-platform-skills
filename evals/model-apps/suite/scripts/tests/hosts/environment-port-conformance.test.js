'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node `environment` port of the operations that send one Web API request at a time (scripts/host/node/environment.js over
// host/dataverse-auth.js dataverseRequest, as add-page-to-solution.js and dataverse-request.js compose it) held to the conformance
// cases (engine/tests/port-conformance/environment.js) the in-memory port passes too — so the bare-V8 proof of those operations,
// which runs over the in-memory port, says what the command line's port does.
//
// Only the socket and the token read are replaced: dataverseRequest takes both as options (`request`, `getToken`), and its own
// URL, headers, retries, waits and scrubbing run as they are. The socket answers from the same scripted environment the in-memory
// port serves (its `socket` hook). A backoff is Node's own setTimeout, so it is recorded and made to elapse at once while a request runs.
const { registerEnvironmentConformance } = require('../../../engine/tests/port-conformance/environment.js');
const { createMemoryEnvironment } = require('../../../engine/tests/helpers/memory-environment.js');
const { createNodeEnvironment } = require('../../../../../../plugins/model-apps/scripts/host/node/environment.js');
const { dataverseRequest, ensureOk } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { stampAnswerEvidence } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

registerEnvironmentConformance('node', ({ origin, answers, token, refreshedToken }) => {
  const scripted = createMemoryEnvironment({ origin, answers });
  const wire = [];
  const waits = [];
  let handed = 0;
  // A scripted failure's `evidence` is what engine/transport/legacy-request.js stamps on the answers of the socket a real command line
  // sends on (host/node-transport.js); an answer scripted without it is the older socket's (makeRequest's), which carries none.
  const socket = async ({ method, url, headers, body }) => {
    wire.push({ method, url, headers: { ...headers }, body: body === undefined ? null : body });
    const { evidence, ...answer } = scripted.socket(method, url);
    // Handed over unless the answer is proved never to have left: a never-sent stamp, with no status, no cut and no body begun.
    const unsent = Boolean(evidence) && evidence.kind === 'not-sent' && evidence.status === undefined && evidence.phase !== 'during-body'
      && (answer.statusCode === undefined || answer.statusCode === null) && !answer.incompleteResponse;
    if (!unsent) handed += 1;
    return evidence ? stampAnswerEvidence(answer, evidence) : answer;
  };
  const getToken = (_origin, { fresh } = {}) => (fresh ? refreshedToken : token);
  const send = async (method, path, body, opts) => {
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn, ms, ...rest) => {
      waits.push(ms);
      return realSetTimeout(fn, 0, ...rest);
    };
    try {
      return await dataverseRequest(origin, method, path, body, { request: socket, getToken, ...opts });
    } finally {
      global.setTimeout = realSetTimeout;
    }
  };
  const port = createNodeEnvironment({ origin, send, ensureOk });
  return { port, wire: () => JSON.parse(JSON.stringify(wire)), waits: () => waits.slice(), handovers: () => handed };
});