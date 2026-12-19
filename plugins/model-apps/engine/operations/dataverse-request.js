'use strict';
// dataverse.request - one Dataverse Web API request, of any method, to a path under the Web API root: the general request tool an
// agent drives with free text when no narrower operation covers what it needs. The command line is scripts/dataverse-request.js.
//
// Every guard is this operation's and holds against its typed input, whoever hosts it: the command line's own early checks of its
// arguments are not relied on. The code of every guard and of the scrubbing below is engine/transport/web-api-request.js, shared with
// dataverse.read (its GET-only half); this file keeps the port calls. In this order, each before the port is called and before any
// token is read, each refusal INVALID_INPUT naming its input field:
//   env      a Dataverse environment origin (contract/dataverse-origin.js) with no space around it, and the very environment the port
//            is bound to: the token is requested for that origin and sent nowhere else.
//   method   one HTTP method, read in upper case BEFORE any rule below (so `delete` is a DELETE): no space around it and no control
//            character (a line break would start a header line of the caller's); under safe diagnostics (a hosted run) only GET, POST,
//            PATCH, PUT or DELETE. The command line still hands any other method to its socket, which sends an HTTP token (M-SEARCH)
//            and refuses anything else in Node's own words, as it always did. A DELETE is sent only with `confirm: true`; the command
//            line passes it for a DELETE it was given, as typing DELETE there is the confirmation.
//   path     the target. The operation builds the FINAL URL itself - the bound origin, the Web API root, the path as text - and the
//            port is handed exactly that URL, never a path it resolves on its own (webApiTarget). The path is refused when it
//            has a space or a control character around or in it that the URL parser would drop or read, a backslash, a scheme, a
//            leading `//`, a `#`, or more than MAX_PATH_LENGTH characters; the URL is then parsed with the host's URL parser and
//            must have the bound origin, no credentials, no fragment, and a path under the Web API root however it is read.
//   body     under safe diagnostics: a JSON object, array or null, at most MAX_BODY_BYTES bytes as UTF-8 JSON, and none on a GET or
//            DELETE. The command line's body is whatever JSON it was given, as before.
//   timeout  when given, a finite number of milliseconds above 0 and at most MAX_TIMEOUT_MS.
//   headers  none of the caller's: the input shape has no such field, so the port sets every header itself.
//
// What the port keeps (it is the host's transport, and these are properties of how it sends): the token, the retries (the raw
// request's send rule, engine/transport/answer-evidence.js RAW_REQUEST: a POST - but the root AddSolutionComponent action - whose
// answer was lost, cut off or a server error is never sent again, as it may have been applied - but a proved deadlock's 500, which
// the service rolled back, is sent again while attempts remain and its last is returned; the port rejects with one line naming a
// read that settles it, or saying no single read can), and taking every token it sent out of an answer that is not a success. On the command line that is host/dataverse-auth.js dataverseRequest; the in-memory port (engine/tests/helpers/
// memory-environment.js) is held to the same conformance cases.
//
// What the run hands back carries no token, under either profile: the run's token goes to the port through the engine's token source
// (`tokens: 'environment'`), so the engine takes every token the run obtained out of the answer and the error (engine/redaction.js);
// and this operation takes JWT-shaped text and every token the run obtained out of whatever the port answers or throws - a plain
// string, an object, an Error with its own properties and its chain of causes - so a token the port or the environment repeats,
// one the engine never saw or one in a place the engine does not read, does not reach the caller either. A hosted answer is the data itself (the
// `requested` text class, contract/result-schema.js): the reason a caller runs the tool. It never carries the response's header map:
// asked for headers, it answers only what the engine read from them (web-api-request.js hostedAnswer, `hostedResult` below).
//
// The URL is read with the host's URL parser (the `url` engine service): the engine has none of its own and hand-rolls none.
const { WEB_API_ANSWER, HOSTED_WEB_API_ANSWER, HOSTED_INPUT_DESCRIPTIONS } = require('./shared/web-api-answer.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
// Every rule is in the shared request module, loaded at the first run: dataverse.read sends its GETs through the same rules.
const { sendWebApiRequest } = lazyFunctions(() => require('../transport/web-api-request.js'));

module.exports = {
  id: 'dataverse.request',
  summary: 'Send one Dataverse Web API request to a path under the Web API root, and answer its status and data.',
  mutates: true,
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
    required: ['env', 'method', 'path'],
    properties: {
      env: { type: 'string', description: 'the Dataverse environment origin (https://<org>.crm.dynamics.com): the one the host is bound to' },
      method: { type: 'string', description: 'the HTTP method (GET, POST, PATCH, PUT, DELETE), read in upper case' },
      path: { type: 'string', description: 'the path under /api/data/v9.2/, with its query' },
      body: { type: 'any', description: 'the JSON body, or null for none' },
      includeHeaders: { type: 'boolean', description: 'answer the response headers too' },
      timeout: { type: 'number', description: 'the request timeout in milliseconds (the port\'s default when absent)' },
      confirm: { type: 'boolean', description: 'true to send a DELETE: one is refused without it' },
    },
  },
  async run({ input, ports, failure, CODES, facts, tokens, safe = false, hosted = false }) {
    // The port is reached through these two calls alone; the shared module runs every guard above before either.
    return sendWebApiRequest({
      input, failure, CODES, facts, tokens, safe, hosted,
      boundOrigin: () => ports.environment.origin(),
      send: (request, options) => ports.environment.request(request, options),
    });
  },
  // The status is the environment's number; the data and headers are what it answered: what the caller asked for, handed back.
  result: WEB_API_ANSWER,
  // Hosted, the headers are never answered: only the facts the engine read from them, when asked for.
  hostedResult: HOSTED_WEB_API_ANSWER,
  hostedInputDescriptions: HOSTED_INPUT_DESCRIPTIONS,
};