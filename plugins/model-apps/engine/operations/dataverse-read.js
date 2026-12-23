'use strict';
// dataverse.read - one Dataverse Web API GET to a path under the Web API root: the read-only half of the general request tool, for a
// caller that may read the environment but must never change it. dataverse.request (dataverse-request.js) stays the tool that sends
// any method; this operation is a separate descriptor so that it can say `mutates: false` truthfully, and a profile can offer reads
// without offering writes. No command line runs it: scripts/dataverse-request.js keeps calling dataverse.request.
//
// It is ONE READ by construction, not by a check a caller can get around:
//   method   the input has no such field, and the input shape refuses one it does not know (engine/input-shape.js), so a caller
//            cannot name POST, PATCH, PUT, DELETE, HEAD or OPTIONS; the request is sent as a GET.
//   body     no such field either: a GET carries none. Nor a header: the port sets every header itself.
//   path     a READ, not any GET. Some Web API functions change stored data and are called by GET (CalculateRollupField,
//            IncrementKnowledgeArticleViewCount), and an unbound function with no parameters is addressed like a collection
//            (`GET /WhoAmI`), so the path must be one of the targets the model-app download reads, held to the same positive list a
//            read-only session is (engine/transport/read-policy.js, app.read's targets): a listed entity set or row, a listed
//            function by name, a listed metadata read, with read query options only. A `$batch` is refused besides: a batch is the
//            Web API's way to carry many requests, writes among them, inside one
//            (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api).
//            Both checks sit inside the general request's own target check (web-api-request.js webApiTarget `readOnly`), after the
//            environment, the length limit and the parse, so a path is refused in the order dataverse.request refuses one.
//   attempt  one physical send. The port's retries - a 401 answered by reading a token afresh and sending again, a 429 or 5xx
//            waited out, a failed connection sent again - are the general request's and stay its own; this operation asks the
//            port for one attempt (`once`), so a refused, throttled or failed read is answered as it came. No port follows a
//            redirect for either operation: one is answered with its status (and, on the command line, its headers).
// Every other rule is dataverse.request's own, run by the same code (engine/transport/web-api-request.js) on this input: the
// environment is the one the host is bound to, the URL is built and checked under the bound origin and the Web API root (so another
// origin, a `//host` path or a scheme is refused), and the timeout is bounded. What the port answers or throws has every JWT-shaped
// text taken out, and every token the run's token source handed out for it; a credential of another shape that only the port holds
// is not known to that code, and is not looked for. Sharing the code keeps one set of rules for both: a fix to how a path is read
// reaches the read tool too. Like every operation, this one makes its own port calls (the two arrows in run) and hands them to that
// code.
const { WEB_API_ANSWER, HOSTED_WEB_API_ANSWER, HOSTED_INPUT_DESCRIPTIONS } = require('./shared/web-api-answer.js'); // the answer's schemas are dataverse.request's own
const { lazyFunctions } = require('../support/lazy-functions.js');
const { sendWebApiRequest } = lazyFunctions(() => require('../transport/web-api-request.js'));

module.exports = {
  id: 'dataverse.read',
  summary: 'Send one Dataverse Web API GET of a target the model-app download reads, once, and answer its status and data.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['origin', 'request'] },
  services: ['url'],
  conditionalServices: [],
  uses: ['failure', 'safe', 'hosted'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'path'],
    properties: {
      env: { type: 'string', description: 'the Dataverse environment origin (https://<org>.crm.dynamics.com): the one the host is bound to' },
      path: { type: 'string', description: 'the path under /api/data/v9.2/, with its query: a target the model-app download reads, never $batch' },
      includeHeaders: { type: 'boolean', description: 'answer the response headers too' },
      timeout: { type: 'number', description: 'the request timeout in milliseconds (the port\'s default when absent)' },
    },
  },
  async run({ input, ports, failure, CODES, facts, tokens, safe = false, hosted = false }) {
    return sendWebApiRequest({
      input: { env: input.env, method: 'GET', path: input.path, body: null, includeHeaders: input.includeHeaders, timeout: input.timeout },
      failure, CODES, facts, tokens, safe, hosted, readOnly: true,
      boundOrigin: () => ports.environment.origin(),
      send: (sent, options) => ports.environment.request(sent, { ...options, once: true }),
    });
  },
  result: WEB_API_ANSWER,
  hostedResult: HOSTED_WEB_API_ANSWER,
  hostedInputDescriptions: HOSTED_INPUT_DESCRIPTIONS,
};
