'use strict';
// app.create — a model-driven app that opens on the given generative pages: one area, "Main", one group, "Pages", one sub-area per
// page; the app (component 80), its site map (62) and each page join the solution; the app is published only when asked. The command
// line's scripts/apps.js `create`, as an engine operation; it CREATES an app in the environment.
//
// The order and the messages are the command line's, unchanged (engine/features/app/app-create.js): every check, then the app and its
// site map in one create, the solution, the publish; a failure after the create began reads back what it left. Its I/O is its
// environment port, each method pinned once by the engine before run() and read once by the run (takePorts):
// engine/contract/app-create-ports.js says what each is. A host that lacks one is refused CAPABILITY_UNAVAILABLE, naming it, before
// anything is read or sent. Under the hosted profile it is off (engine/profiles/hosting.json): the environment port is an az token and
// SDK workspaces on the local disk.
//
// Refused INVALID_INPUT before any port is called: a request its command cannot run — no page list of ids, no name, solution or
// environment (a blank environment too), a description, unique name or publish of another type — and then, in the command line's own
// order and words, each check that needs no environment (no page, a page id that is not a GUID or is given twice, a name, description
// or unique name the platform would refuse). A blank name or solution is not refused here: the command line hands one on (`--name ' '`
// trims to it) and the environment's own check answers it, as it always did. Every other outcome the command line prints is the run's
// answer: a success is the result; a refused check against the environment, or a failed read or write (with what it left, read back),
// is OPERATION_FAILED carrying the printed outcome as its details; a throw is reported by the dispatcher as OPERATION_FAILED and kept
// as the cause under full diagnostics.
const { R } = require('../contract/result-schema.js');
const { APP_CREATE_PORTS } = require('../contract/app-create-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { inputRefusal, appCreateRun } = lazyFunctions(() => require('../features/app/app-create.js'));
// The printed outcome of a refusal (the feature's `failure`), under another name: the run's own `failure` is the engine's.
const outcomeOf = lazyFunctions(() => require('../features/app/app-create.js')).failure;

const text = (value) => typeof value === 'string';
// The field each check that needs no environment is about, for the safe answer's finding.
const REFUSED_FIELD = Object.freeze({
  PAGE_ID_REQUIRED: 'pageIds', PAGE_ID_INVALID: 'pageIds', PAGE_ID_DUPLICATE: 'pageIds',
  NAME_TOO_LONG: 'name', DESCRIPTION_TOO_LONG: 'description', UNIQUE_NAME_INVALID: 'uniqueName',
});

// What the command line always hands on; a request without it is one the command cannot run. Null when the request has it all.
function requestProblem(input) {
  if (!Array.isArray(input.pageIds) || !input.pageIds.every(text)) return 'pageIds';
  if (!text(input.name)) return 'name';
  if (!text(input.solution)) return 'solution';
  if (!text(input.env) || input.env.trim() === '') return 'env';
  for (const key of ['description', 'uniqueName']) if (input[key] !== undefined && !text(input[key])) return key;
  if (input.publish !== undefined && typeof input.publish !== 'boolean') return 'publish';
  return null;
}

module.exports = {
  id: 'app.create',
  summary: 'Create a model-driven app that opens on the given generative pages, add it, its site map and its pages to a solution, and publish it when asked.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: APP_CREATE_PORTS,
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'name', 'solution', 'pageIds'],
    properties: {
      env: { type: 'string', description: 'the environment\'s origin (https://<org>.crm.dynamics.com)' },
      name: { type: 'string', description: 'the app\'s display name (at most 100 characters)' },
      solution: { type: 'string', description: 'the unique name of an existing unmanaged solution the app, its site map and its pages join' },
      pageIds: { type: 'array', description: 'the generative pages\' ids, at least one, in the navigation\'s order' },
      uniqueName: { type: 'string', description: 'the app\'s unique name; derived from the name when not given' },
      description: { type: 'string', description: 'the app\'s description (at most 2000 characters)' },
      publish: { type: 'boolean', description: 'publish the app; without it the app is left unpublished' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    const problem = requestProblem(input);
    if (problem) {
      return failure(CODES.INVALID_INPUT, `'${problem}' is missing or not of its type. Nothing was read, written or sent.`, {
        details: { field: problem },
        safe: { findings: [{ code: 'invalid', path: [problem] }] },
      });
    }
    const refusal = inputRefusal(input);
    if (refusal) {
      return failure(CODES.INVALID_INPUT, refusal.message, {
        details: { outcome: outcomeOf(refusal, { written: false }) },
        safe: { findings: [{ code: 'invalid', path: [REFUSED_FIELD[refusal.code]] }] },
      });
    }
    // The run is handed the pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const environment = {
      withThrowawaySdk: (env, fn) => ports.environment.withThrowawaySdk(env, fn),
      readViewPins: (env, pages) => ports.environment.readViewPins(env, pages),
      randomHex: () => ports.environment.randomHex(),
      newId: () => ports.environment.newId(),
    };
    const outcome = await appCreateRun({ environment }).create(input);
    if (outcome.ok) return outcome;
    // What the failure left, as the printed outcome's `written` says it (read back from the platform): a row this run made is there
    // ('partial'), none is ('nothing'), or it could not be told ('unknown'). A failure before any write prints `written: false`.
    const left = outcome.written === true ? 'partial' : outcome.written === false ? 'nothing' : 'unknown';
    return failure(CODES.OPERATION_FAILED, String(outcome.error), { outcome: left, details: { outcome } });
  },
  // The answer (result-schema.js): the app as made — its name as asked; its ids, unique name, solution spelling, language and page
  // titles as the environment answered (or the run chose) them, as present or not; the two facts and the solution's as engine values.
  result: R.object({
    ok: R.boolean,
    appId: R.presence,
    uniqueName: R.presence,
    name: R.authored,
    published: R.boolean,
    unpublishedChanges: R.boolean,
    solution: R.presence,
    addedToSolution: R.boolean,
    inSolution: R.list(R.engine(['app', 'sitemap', 'pages'])),
    systemSolution: R.boolean,
    sitemapId: R.presence,
    languageCode: R.presence,
    navigation: R.object({
      area: R.engine(['Main']),
      group: R.engine(['Pages']),
      pages: R.list(R.object({ pageId: R.presence, title: R.presence })),
    }),
    dataSources: R.presence,
    pinnedViews: R.presence,
    warnings: R.presence,
  }),
};
