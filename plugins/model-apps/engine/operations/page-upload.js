'use strict';
// page.upload — one generative page created, updated or completed from its source file, published unless it is a draft, placed in an
// app's navigation when asked, and added to a solution. The command line's scripts/genpage-upload.js, as an engine operation; it
// CREATES and UPDATES pages in the environment.
//
// The order and the messages are the command line's, unchanged (engine/features/pages/page-upload-checks.js, page-upload.js): every
// check of the flags and the files before the environment is asked anything (prepareUpload), then, under the app's pages lease and its
// managed write fence when an app is named (environment.underLease), the update's guards, the write, the base marker, the placement and
// the solution (runUpload). Its I/O is its two ports, each method pinned once by the engine before run() and taken once by each phase
// (takePorts): engine/contract/page-upload-ports.js says what each is. A host that lacks one is refused CAPABILITY_UNAVAILABLE, naming
// it, before anything is read or sent. Under the hosted profile it is off (engine/profiles/hosting.json): the environment port is the
// page backend's SDK workspace on the local disk, and the files port the maker's disk.
//
// The input is the command line's flags under camelCase names (`codeFile` for --code-file); a switch is a boolean, and false is the
// switch left out. Every outcome the command line prints is the run's answer: a success is the result; a refusal of the checks is
// OPERATION_FAILED with nothing done ('nothing'), a refused lease or fence the same, and a failed write is OPERATION_FAILED with the
// printed outcome (what it left: the failure's own `outcome`, else 'unknown') — each carrying the printed payload as `details.outcome`.
// A throw of the deploy is reported by the dispatcher as OPERATION_FAILED and kept as the cause under full diagnostics.
const { R } = require('../contract/result-schema.js');
const { PAGE_UPLOAD_PORTS } = require('../contract/page-upload-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { prepareUpload, runUpload, uploadAppId, beforeDeployCode } = lazyFunctions(() => require('../features/pages/page-upload.js'));

// The command line's flags, each under its camelCase name. A switch is true, or the text the command line read after its '='.
const VALUES = ['env', 'app-id', 'code-file', 'compiled-code-file', 'page-id', 'name', 'name-file', 'data-sources', 'prompt', 'prompt-file',
  'agent-message', 'agent-message-file', 'model', 'connectors', 'actions', 'solution', 'app-dir', 'turn-id'];
const SWITCHES = ['add-to-sitemap', 'clear-data-sources', 'overwrite-deployed', 'draft'];
const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const LEFT = new Set(['nothing', 'partial', 'unknown']);

// The flags the command line would have parsed: a value as given; a switch as given — `true`, or the text after its `=`
// (`--draft=false` is the string 'false') — and one that is `false` not there. The checks read each switch as the command line's are
// read (page-upload-checks.js finishUpload): on only for `true` or 'true', and a --draft that is neither 'true' nor 'false' refused, so a
// draft never publishes and a published create never becomes a draft.
function flagsOf(input) {
  const flags = {};
  for (const flag of VALUES) if (input[camel(flag)] !== undefined) flags[flag] = input[camel(flag)];
  for (const flag of SWITCHES) if (input[camel(flag)] !== undefined && input[camel(flag)] !== false) flags[flag] = input[camel(flag)];
  return flags;
}

module.exports = {
  id: 'page.upload',
  summary: 'Create, update or complete a generative page from its source file, publish it unless it is a draft, place it in an app\'s navigation when asked, and add it to a solution.',
  mutates: true,
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  calls: PAGE_UPLOAD_PORTS.operation,
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'codeFile'],
    properties: {
      env: { type: 'string', description: 'the environment\'s origin (https://<org>.crm.dynamics.com)' },
      codeFile: { type: 'string', description: 'the page\'s source file (.tsx)' },
      compiledCodeFile: { type: 'string', description: 'not accepted: given at all, the upload is refused, because the page is compiled from the TypeScript in codeFile that the Griffel check reads' },
      appId: { type: 'string', description: 'the app the page is placed in, and whose pages lease the upload runs under' },
      pageId: { type: 'string', description: 'the page to update, or to complete when an earlier upload left it unfinished' },
      name: { type: 'string', description: 'the page\'s name' },
      nameFile: { type: 'string', description: 'a file holding the page\'s name' },
      dataSources: { type: 'string', description: 'the tables the page reads, comma-separated logical names' },
      clearDataSources: { type: ['boolean', 'string'], description: 'an update leaves the page reading no table: on for true or \'true\'; false, \'false\' or any other text is off' },
      prompt: { type: 'string', description: 'the prompt the page was made from' },
      promptFile: { type: 'string', description: 'a file holding the prompt' },
      agentMessage: { type: 'string', description: 'the agent\'s message about the page' },
      agentMessageFile: { type: 'string', description: 'a file holding the agent\'s message' },
      model: { type: 'string', description: 'the model id recorded with the page' },
      connectors: { type: 'string', description: 'a file holding the page\'s connector bindings, a JSON array' },
      actions: { type: 'string', description: 'a file holding the page\'s action bindings, a JSON array' },
      addToSitemap: { type: ['boolean', 'string'], description: 'place the page in the app\'s navigation: on for true or \'true\'; false, \'false\' or any other text is off' },
      overwriteDeployed: { type: ['boolean', 'string'], description: 'an update replaces a deployed page that changed since the base marker: on for true or \'true\'; false, \'false\' or any other text is off' },
      solution: { type: 'string', description: 'the unique name of the solution the page joins' },
      appDir: { type: 'string', description: 'the app\'s folder: its workspace holds the lease, the managed fence and the turn records' },
      draft: { type: ['boolean', 'string'], description: 'save the page (and its placement) without publishing it: on for true or \'true\', off for false or \'false\'; any other value is refused' },
      turnId: { type: 'string', description: 'the caller-held turn a retried upload resumes' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    // Each phase is handed the pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const files = {
      resolve: (p) => ports.files.resolve(p),
      linkProblem: (p) => ports.files.linkProblem(p),
      readText: (p) => ports.files.readText(p),
      readBytes: (name) => ports.files.readBytes(name),
      writeText: (p, text) => ports.files.writeText(p, text),
      readTurnRecord: (appDir, turnId) => ports.files.readTurnRecord(appDir, turnId),
      openMarker: () => ports.files.openMarker(),
      readMarker: (codeFile) => ports.files.readMarker(codeFile),
      readPlainText: (p) => ports.files.readPlainText(p),
      pageHash: (text) => ports.files.pageHash(text),
      lineDelta: (a, b) => ports.files.lineDelta(a, b),
      compareWithMarker: (marker, facts) => ports.files.compareWithMarker(marker, facts),
      deployedCopyPath: (codeFile) => ports.files.deployedCopyPath(codeFile),
      writeMarker: (codeFile, marker) => ports.files.writeMarker(codeFile, marker),
      deleteMarker: (codeFile) => ports.files.deleteMarker(codeFile),
      // The store and the backend the rules call members on are these objects themselves: each member here looks the port's up at its call.
      markerStore: () => files,
    };
    const environment = {
      solutionTarget: (name) => ports.environment.solutionTarget(name),
      read: (pageId) => ports.environment.read(pageId),
      enumeratePages: (appId, options) => ports.environment.enumeratePages(appId, options),
      baseLanguage: () => ports.environment.baseLanguage(),
      create: (request) => ports.environment.create(request),
      update: (pageId, request) => ports.environment.update(pageId, request),
      placeInApp: (appId, plan) => ports.environment.placeInApp(appId, plan),
      addToSolution: (pageId, target) => ports.environment.addToSolution(pageId, target),
      backend: () => environment,
    };
    const flags = flagsOf(input);
    const checked = await prepareUpload(flags, { files });
    if (checked.refused) {
      return failure(CODES.OPERATION_FAILED, String(checked.refused.error), { outcome: 'nothing', details: { outcome: checked.refused } });
    }
    const appId = uploadAppId(flags);
    let entered = false;
    let result;
    try {
      result = await ports.environment.underLease(appId, () => {
        entered = true;
        return runUpload(checked.prepared, { environment, files });
      });
    } catch (e) {
      // A refusal of the lease or the fence comes before the deploy reads or writes anything: the command line prints it so.
      if (entered || !appId) throw e;
      // The host marks the app's managed write fence it could not open (`fenceUnopened`); the code is the rule's (beforeDeployCode).
      const code = beforeDeployCode(e, { fenceUnopened: Boolean(e && e.fenceUnopened === true) });
      const payload = { ok: false, appId, code, outcome: 'nothing', error: String((e && e.message) || e) };
      return failure(CODES.OPERATION_FAILED, payload.error, { outcome: 'nothing', details: { outcome: payload } });
    }
    if (result.ok) return result.payload;
    // A refusal of the page's own checks, before anything was written, says so beside its payload (runUpload's nothingWritten).
    const left = result.nothingWritten === true ? 'nothing' : LEFT.has(result.payload.outcome) ? result.payload.outcome : 'unknown';
    return failure(CODES.OPERATION_FAILED, String(result.payload.error), { outcome: left, details: { outcome: result.payload } });
  },
  // The answer (result-schema.js): the page as written — its id and the app's as present or not; what the upload did as engine values;
  // a draft's state, the solution's spelling and the turn as the backend answered them, as present or not.
  result: R.object({
    ok: R.boolean,
    pageId: R.presence,
    appId: R.presence,
    overwroteDeployed: R.boolean,
    updated: R.boolean,
    unchanged: R.boolean,
    addedToSitemap: R.boolean,
    draft: R.boolean,
    publish: R.presence,
    saved: R.boolean,
    pendingPublish: R.presence,
    draftFingerprint: R.presence,
    placementState: R.presence,
    solution: R.presence,
    addedToSolution: R.boolean,
    systemSolution: R.boolean,
    turn: R.presence,
    warnings: R.counted,
  }),
};
